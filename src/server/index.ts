import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectCliEngines, isCliEngineId, listCliModels } from '../lib/cli-agents/adapters.js'
import { createStandaloneContext } from '../lib/cli-agents/context.js'
import { Fixer, FixerError } from '../lib/fixer.js'
import { hasActiveFixes } from '../lib/fixer/runtime.js'
import { createFixerRoutes, jsonResponse } from '../lib/http-routes.js'
import { RepoStore } from '../lib/state.js'
import { createWorkspaceStore } from './workspaces.js'

const COOKIE_NAME = 'bf_token'
const MAX_BODY_BYTES = 32 * 1024 * 1024

export interface StandaloneServerOptions {
  port?: number
  host?: string
  initialCwd?: string
  webBundlePath?: string
  registryPath?: string
  fallbackToRandomPort?: boolean
  autoShutdownMs?: number
  onShutdown?: () => void
}

export interface StandaloneServerHandle {
  server: http.Server
  host: string
  port: number
  token: string
  url: string
  close: () => Promise<void>
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    try {
      result[key] = decodeURIComponent(value)
    } catch {
      result[key] = value
    }
  }
  return result
}

function tokenMatches(candidate: string, expected: string): boolean {
  if (candidate.length !== expected.length) return false
  try {
    return timingSafeEqual(Buffer.from(candidate, 'utf8'), Buffer.from(expected, 'utf8'))
  } catch {
    return false
  }
}

function allowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false
  const lower = hostHeader.toLowerCase()
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`
}

function allowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true
  const lower = originHeader.toLowerCase()
  return lower === `http://127.0.0.1:${port}` || lower === `http://localhost:${port}`
}

async function readNodeBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_BODY_BYTES) throw new FixerError('body-too-large', '请求内容过大')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

async function sendWebResponse(res: ServerResponse, webRes: Response): Promise<void> {
  const headers: Record<string, string> = {}
  webRes.headers.forEach((value, key) => {
    headers[key] = value
  })
  res.writeHead(webRes.status, headers)
  const buf = Buffer.from(await webRes.arrayBuffer())
  res.end(buf)
}

function htmlPage(): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    '  <title>AI 缺陷自动修复台</title>',
    '</head>',
    '<body>',
    '  <div id="root"></div>',
    '  <script src="/assets/web.js"></script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

async function listenWithFallback(
  server: http.Server,
  host: string,
  requestedPort: number,
  fallbackToRandomPort: boolean,
): Promise<number> {
  const tryListen = (port: number) => new Promise<number>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      const addr = server.address()
      resolve(typeof addr === 'object' && addr !== null ? addr.port : port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
  try {
    return await tryListen(requestedPort)
  } catch (err) {
    if (fallbackToRandomPort && requestedPort > 0 && (err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      return await tryListen(0)
    }
    throw err
  }
}

export async function createStandaloneServer(options: StandaloneServerOptions = {}): Promise<StandaloneServerHandle> {
  const host = options.host ?? '127.0.0.1'
  const requestedPort = options.port ?? 0
  const autoShutdownMs = options.autoShutdownMs ?? 0
  const token = randomBytes(24).toString('hex')
  const workspaces = createWorkspaceStore(options.registryPath)
  const defaultBundle = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web.js')
  const webBundlePath = options.webBundlePath ?? defaultBundle

  if (options.initialCwd) {
    await workspaces.add(options.initialCwd).catch(() => {})
  }

  const logger = {
    info: (msg: unknown) => console.log(String(msg)),
    warn: (msg: unknown) => console.warn(String(msg)),
    error: (msg: unknown) => console.error(String(msg)),
  }
  const ctx = createStandaloneContext({ logger })
  const store = new RepoStore({ ctx, logger })
  const fixer = new Fixer({ ctx, store })
  const routes = createFixerRoutes(fixer, logger)
  const routeMap = new Map(routes.map(entry => [`${entry.method} ${entry.path}`, entry]))

  let activeClients = 0
  const sseResponses = new Set<ServerResponse>()
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let shuttingDown = false
  let actualPort = requestedPort

  const hasAnyActiveWork = (): boolean => {
    for (const record of store.records.values()) {
      if (hasActiveFixes(record as any) || record.batch?.running === true || record.merge?.aiResolving === true) {
        return true
      }
    }
    return false
  }

  const abortAllActiveWork = () => {
    for (const record of store.records.values()) {
      const runtime = (record as any).runtime
      if (runtime?.active instanceof Map) {
        for (const entry of runtime.active.values()) {
          try { entry?.controller?.abort?.(new Error('服务已退出')) } catch { /* ignore */ }
          try { void entry?.activation?.dispose?.()?.catch?.(() => {}) } catch { /* ignore */ }
        }
      }
    }
  }

  const clearTimers = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
    if (startupTimer !== undefined) {
      clearTimeout(startupTimer)
      startupTimer = undefined
    }
  }

  const closeServer = () => new Promise<void>(resolve => {
    clearTimers()
    abortAllActiveWork()
    for (const sse of sseResponses) {
      try {
        sse.write('event: shutdown\ndata: {}\n\n')
        sse.end()
      } catch { /* ignore */ }
    }
    sseResponses.clear()
    server.close(() => resolve())
    server.closeAllConnections?.()
  })

  const triggerShutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    void closeServer().then(() => {
      options.onShutdown?.()
    })
  }

  const scheduleIdleShutdown = (delayMs: number) => {
    if (shuttingDown || autoShutdownMs <= 0) return
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (shuttingDown || activeClients > 0) return
      if (hasAnyActiveWork()) {
        scheduleIdleShutdown(5000)
        return
      }
      triggerShutdown()
    }, delayMs)
    idleTimer.unref?.()
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHost(req.headers.host, actualPort)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'Forbidden host header' }))
        return
      }
      const method = (req.method ?? 'GET').toUpperCase()
      const parsedUrl = new URL(req.url ?? '/', `http://${host}:${actualPort}`)
      const pathname = parsedUrl.pathname
      const cookies = parseCookies(req.headers.cookie)
      const queryToken = parsedUrl.searchParams.get('token') ?? ''
      const headerToken = typeof req.headers['x-bugfix-token'] === 'string' ? req.headers['x-bugfix-token'] : ''
      const cookieToken = cookies[COOKIE_NAME] ?? ''
      const hasQueryToken = tokenMatches(queryToken, token)
      const hasHeaderToken = tokenMatches(headerToken, token)
      const hasCookieToken = tokenMatches(cookieToken, token)
      const authed = hasQueryToken || hasHeaderToken || hasCookieToken

      if (method === 'GET' && pathname === '/') {
        if (!authed) {
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Unauthorized: open the URL printed by git-bugfix CLI (including ?token=...).')
          return
        }
        if (hasQueryToken) {
          res.writeHead(302, {
            location: '/',
            'set-cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`,
            'cache-control': 'no-store',
          })
          res.end()
          return
        }
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(htmlPage())
        return
      }

      if (!authed) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'unauthorized', error: '未授权访问' }, 401))
        return
      }

      // Guard cookie-authenticated state-changing requests against cross-port localhost CSRF.
      if (method === 'POST') {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
        const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined
        if (!allowedOrigin(origin, actualPort)) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-origin', error: 'Forbidden origin' }, 403))
          return
        }
        if (!origin && !hasHeaderToken && fetchSite !== undefined && fetchSite !== 'same-origin') {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-origin', error: 'Forbidden cross-site request' }, 403))
          return
        }
      }

      if (method === 'GET' && pathname === '/assets/web.js') {
        const script = await readFile(webBundlePath, 'utf8')
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(script)
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        })
        res.write(': connected\n\n')
        activeClients += 1
        clearTimers()
        sseResponses.add(res)
        const ping = setInterval(() => {
          try { res.write(': ping\n\n') } catch { /* ignore */ }
        }, 15_000)
        ping.unref?.()
        req.once('close', () => {
          clearInterval(ping)
          sseResponses.delete(res)
          activeClients = Math.max(0, activeClients - 1)
          if (activeClients === 0 && autoShutdownMs > 0 && !shuttingDown) {
            scheduleIdleShutdown(autoShutdownMs)
          }
        })
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/shutdown') {
        const raw = await readNodeBody(req)
        const body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {}
        if (hasAnyActiveWork() && body?.force !== true) {
          await sendWebResponse(res, jsonResponse({
            ok: false,
            code: 'active-fixes',
            active: true,
            error: '当前有缺陷正在修复中，确认要强制退出服务吗？',
          }))
          return
        }
        await sendWebResponse(res, jsonResponse({ ok: true, shuttingDown: true }))
        setTimeout(() => triggerShutdown(), 120).unref?.()
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/engines') {
        const engines = await detectCliEngines()
        await sendWebResponse(res, jsonResponse({ ok: true, engines }))
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/engines/models') {
        const engine = parsedUrl.searchParams.get('engine') ?? ''
        const refresh = parsedUrl.searchParams.get('refresh') === '1'
        if (!isCliEngineId(engine)) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'invalid-engine', error: '无效的 AI 引擎' }, 400))
          return
        }
        const result = await listCliModels(engine, { refresh })
        await sendWebResponse(res, jsonResponse({ ok: true, ...result }))
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/workspaces') {
        const list = await workspaces.list()
        await sendWebResponse(res, jsonResponse({ ok: true, workspaces: list }))
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/workspaces/browse') {
        const dirPath = parsedUrl.searchParams.get('path') ?? ''
        const listing = await workspaces.browse(dirPath)
        await sendWebResponse(res, jsonResponse({ ok: true, ...listing }))
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/workspaces/add') {
        const raw = await readNodeBody(req)
        const body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {}
        const added = await workspaces.add(typeof body?.path === 'string' ? body.path : '')
        await sendWebResponse(res, jsonResponse({ ok: true, ...added }))
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/workspaces/remove') {
        const raw = await readNodeBody(req)
        const body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {}
        const list = await workspaces.remove(typeof body?.root === 'string' ? body.root : '')
        await sendWebResponse(res, jsonResponse({ ok: true, workspaces: list }))
        return
      }

      const handler = routeMap.get(`${method} ${pathname}`)
      if (!handler) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'not-found', error: 'Not found' }, 404))
        return
      }

      const webHeaders = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') webHeaders.set(key, value)
        else if (Array.isArray(value)) webHeaders.set(key, value.join(', '))
      }
      const bodyBuf = method === 'GET' || method === 'HEAD' ? undefined : await readNodeBody(req)
      const webRequest = new Request(parsedUrl.toString(), {
        method,
        headers: webHeaders,
        body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
      })
      const webResponse = await handler.fetch(webRequest)
      await sendWebResponse(res, webResponse)
    } catch (error) {
      if (error instanceof FixerError) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: error.code, error: error.message }, 400))
        return
      }
      await sendWebResponse(res, jsonResponse({
        ok: false,
        code: 'internal',
        error: error instanceof Error ? error.message : String(error),
      }, 500))
    }
  })

  actualPort = await listenWithFallback(server, host, requestedPort, options.fallbackToRandomPort === true)
  if (autoShutdownMs > 0) {
    startupTimer = setTimeout(() => {
      startupTimer = undefined
      if (activeClients === 0 && !shuttingDown) scheduleIdleShutdown(0)
    }, Math.max(autoShutdownMs * 3, 45_000))
    startupTimer.unref?.()
  }

  const url = `http://${host}:${actualPort}/?token=${token}`
  return {
    server,
    host,
    port: actualPort,
    token,
    url,
    close: async () => {
      shuttingDown = true
      await closeServer()
    },
  }
}
