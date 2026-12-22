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
import { createWorkspaceStore, isPathWithinRoots, normalizeAllowedRoots } from './workspaces.js'
import { repositoryBusy } from '../lib/fixer/operations.js'

const MAX_BODY_BYTES = 32 * 1024 * 1024

export interface StandaloneServerOptions {
  port?: number
  host?: string
  serverMode?: boolean
  authToken?: string
  publicOrigins?: string[]
  allowedRoots?: string[]
  initialCwd?: string
  allowAutoApprove?: boolean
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

function isLoopbackHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

function isSecureRequest(req: IncomingMessage, serverMode: boolean): boolean {
  if ((req.socket as { encrypted?: boolean })?.encrypted === true) return true
  if (!serverMode) return false
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase()
  return proto === 'https'
}

function cookieHeader(port: number, value: string, secure: boolean, maxAge?: number): string {
  const parts = [
    `bf_token_${port}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
  ]
  if (secure) parts.push('Secure')
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`)
  return parts.join('; ')
}

function loginPage(): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    '  <title>AI 缺陷自动修复台 - 登录</title>',
    '  <style>',
    '    * { box-sizing: border-box; }',
    '    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f5f7fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: #111827; }',
    '    .card { width: 100%; max-width: 360px; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px; box-shadow: 0 8px 24px rgba(17, 24, 39, 0.06); }',
    '    h1 { margin: 0 0 6px; font-size: 18px; }',
    '    p { margin: 0 0 18px; font-size: 13px; color: #6b7280; line-height: 1.5; }',
    '    input { width: 100%; height: 38px; padding: 0 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; outline: none; }',
    '    input:focus { border-color: #18181b; }',
    '    button { margin-top: 12px; width: 100%; height: 38px; border: none; border-radius: 8px; background: #18181b; color: #fff; font-size: 14px; font-weight: 500; cursor: pointer; }',
    '    button:hover { background: #27272a; }',
    '    button:disabled { opacity: 0.6; cursor: not-allowed; }',
    '    .err { margin-top: 10px; font-size: 12px; color: #dc2626; min-height: 16px; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <form class="card" id="loginForm">',
    '    <h1>AI 缺陷自动修复台</h1>',
    '    <p>请输入服务器访问密钥（BUGFIX_AUTH_TOKEN）以继续。</p>',
    '    <input id="tokenInput" type="password" autocomplete="current-password" placeholder="输入访问密钥 / Access Token" autofocus required />',
    '    <button id="submitBtn" type="submit">登录 / Sign In</button>',
    '    <div class="err" id="errBox"></div>',
    '  </form>',
    '  <script>',
    '    const form = document.getElementById("loginForm");',
    '    const input = document.getElementById("tokenInput");',
    '    const btn = document.getElementById("submitBtn");',
    '    const err = document.getElementById("errBox");',
    '    form.addEventListener("submit", async (e) => {',
    '      e.preventDefault();',
    '      err.textContent = "";',
    '      btn.disabled = true;',
    '      try {',
    '        const res = await fetch("/api/dsh-git-bugfix/auth/login", {',
    '          method: "POST",',
    '          headers: { "content-type": "application/json" },',
    '          body: JSON.stringify({ token: input.value.trim() }),',
    '        });',
    '        const data = await res.json().catch(() => null);',
    '        if (res.ok && data && data.ok === true) { window.location.href = "/"; return; }',
    '        err.textContent = (data && data.error) || "访问密钥无效";',
    '      } catch (e2) {',
    '        err.textContent = "网络请求失败，请重试";',
    '      } finally {',
    '        btn.disabled = false;',
    '      }',
    '    });',
    '  </script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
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

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readNodeBody(req)).toString('utf8').trim()
  if (!text) return {}
  try {
    const body = JSON.parse(text)
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch { /* handled below */ }
  throw new FixerError('invalid-json', '请求 JSON 格式无效')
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
  const host = (options.host ?? '127.0.0.1').trim() || '127.0.0.1'
  const serverMode = options.serverMode === true
  const explicitToken = options.authToken?.trim() ?? ''
  if (!isLoopbackHost(host) && explicitToken.length < 16) {
    throw new Error('监听非本机地址时必须设置至少 16 位的访问密钥（BUGFIX_AUTH_TOKEN 或 --auth-token）')
  }
  const requestedPort = options.port ?? 0
  const autoShutdownMs = serverMode ? 0 : (options.autoShutdownMs ?? 0)
  const token = explicitToken || randomBytes(24).toString('hex')
  const allowedRoots = normalizeAllowedRoots(options.allowedRoots)
  const extraHosts = new Set<string>()
  const extraOrigins = new Set<string>()
  for (const rawOrigin of options.publicOrigins ?? []) {
    const trimmed = rawOrigin.trim()
    if (trimmed === '') continue
    try {
      const parsed = new URL(trimmed)
      extraHosts.add(parsed.host.toLowerCase())
      extraOrigins.add(parsed.origin.toLowerCase())
    } catch {
      throw new Error(`无效的 public-origin 地址：${trimmed}`)
    }
  }
  const isHostAllowed = (hostHeader: string | undefined, port: number): boolean => {
    if (!hostHeader) return false
    const lower = hostHeader.toLowerCase()
    if (lower === `127.0.0.1:${port}` || lower === `localhost:${port}` || lower === `[::1]:${port}`) return true
    if (host !== '0.0.0.0' && host !== '::' && lower === `${host.toLowerCase()}:${port}`) return true
    if (extraHosts.has(lower)) return true
    if (serverMode && (host === '0.0.0.0' || host === '::') && extraHosts.size === 0) {
      const match = lower.match(/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d+)$/)
      if (match && match[1] === String(port)) return true
    }
    return false
  }
  const isOriginAllowed = (originHeader: string | undefined, hostHeader: string | undefined, port: number): boolean => {
    if (!originHeader) return true
    const lower = originHeader.toLowerCase()
    if (lower === `http://127.0.0.1:${port}` || lower === `http://localhost:${port}` || lower === `http://[::1]:${port}`) return true
    if (extraOrigins.has(lower)) return true
    if (serverMode && hostHeader && isHostAllowed(hostHeader, port)) {
      const hostLower = hostHeader.toLowerCase()
      if (lower === `http://${hostLower}` || lower === `https://${hostLower}`) return true
    }
    return false
  }
  const workspaces = createWorkspaceStore(options.registryPath, { allowedRoots })
  const defaultBundle = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web.js')
  const webBundlePath = options.webBundlePath ?? defaultBundle

  let initialRoot = ''
  let invalidStartup = ''
  if (options.initialCwd) {
    try {
      initialRoot = (await workspaces.add(options.initialCwd)).workspace.root
    } catch (error) {
      invalidStartup = error instanceof Error ? error.message : String(error)
    }
  }
  const allowAutoApprove = options.allowAutoApprove === true

  const logger = {
    info: (msg: unknown) => console.log(String(msg)),
    warn: (msg: unknown) => console.warn(String(msg)),
    error: (msg: unknown) => console.error(String(msg)),
  }
  const ctx = createStandaloneContext({ logger, allowAutoApprove })
  const store = new RepoStore({ ctx, logger })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const routes = createFixerRoutes(fixer, logger)
  const routeMap = new Map(routes.map(entry => [`${entry.method} ${entry.path}`, entry]))

  let activeClients = 0
  const sseResponses = new Set<ServerResponse>()
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let shuttingDown = false
  let actualPort = requestedPort

  let requestsInProgress = 0
  const hasAnyActiveWork = (): boolean => {
    if (requestsInProgress > 0) return true
    for (const record of store.records.values()) {
      if (hasActiveFixes(record) || record.batch.running || record.runtime.mergeAi
        || record.runtime.briefPromise || repositoryBusy(record)) {
        return true
      }
    }
    return false
  }

  const abortAllActiveWork = () => {
    for (const record of store.records.values()) {
      const runtime = record.runtime
      if (record.batch.running) {
        record.batch.aborted = true
        runtime.queue.length = 0
      }
      for (const entry of [...runtime.active.values(), ...runtime.waiters.values()]) {
        if (entry.finalizing || entry.kind === 'withdraw') continue
        entry.nextGuidance = ''
        entry.controller.abort(new Error('服务正在关闭'))
      }
      if (runtime.mergeAi && !runtime.mergeAi.committing) {
        runtime.mergeAi.cancelled = true
        runtime.mergeAi.controller.abort(new Error('服务正在关闭'))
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

  let closing: Promise<void> | undefined
  const closeServer = () => closing ??= (async () => {
    shuttingDown = true
    clearTimers()
    for (const sse of sseResponses) {
      try { sse.end('event: shutdown\ndata: {}\n\n') } catch { /* disconnected */ }
    }
    sseResponses.clear()
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    // Drop partial uploads too. Admitted handlers and CLI tasks are drained below.
    server.closeAllConnections()
    abortAllActiveWork()
    await ctx.stopCli()
    // A route admitted before shutdown may still be reserving a runner.
    while (hasAnyActiveWork()) {
      abortAllActiveWork()
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    for (const record of store.records.values()) {
      await Promise.allSettled([record.runtime.applyChain, record.runtime.batchPromise, record.saveChain])
    }
    await closed
  })()

  const triggerShutdown = () => {
    if (shuttingDown) return
    void closeServer().then(() => options.onShutdown?.())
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
    let tracked = false
    try {
      if (shuttingDown) {
        res.writeHead(503).end()
        return
      }
      if (!isHostAllowed(req.headers.host, actualPort)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'Forbidden host header' }))
        return
      }
      const method = (req.method ?? 'GET').toUpperCase()
      const parsedUrl = new URL(req.url ?? '/', `http://${host}:${actualPort}`)
      const pathname = parsedUrl.pathname
      if ((method === 'POST' && pathname !== '/api/dsh-git-bugfix/shutdown') || pathname === '/api/dsh-git-bugfix/state') {
        tracked = true
        requestsInProgress++
      }
      const cookies = parseCookies(req.headers.cookie)
      const queryToken = parsedUrl.searchParams.get('token') ?? ''
      const headerToken = typeof req.headers['x-bugfix-token'] === 'string' ? req.headers['x-bugfix-token'] : ''
      const cookieToken = cookies[`bf_token_${actualPort}`] ?? ''
      const hasQueryToken = tokenMatches(queryToken, token)
      const hasHeaderToken = tokenMatches(headerToken, token)
      const hasCookieToken = tokenMatches(cookieToken, token)
      const authed = hasQueryToken || hasHeaderToken || hasCookieToken
      const secure = isSecureRequest(req, serverMode)

      const guardCsrf = (): boolean => {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
        const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined
        if (!isOriginAllowed(origin, req.headers.host, actualPort)) return false
        if (!origin && !hasHeaderToken && fetchSite !== undefined && fetchSite !== 'same-origin') return false
        return true
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/auth/login') {
        if (!guardCsrf()) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-origin', error: 'Forbidden origin' }, 403))
          return
        }
        const body = await readJson(req)
        const candidate = typeof body?.token === 'string' ? body.token.trim() : ''
        if (!tokenMatches(candidate, token)) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'invalid-token', error: '访问密钥无效' }, 401))
          return
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': cookieHeader(actualPort, token, secure),
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ ok: true }))
        return
      }

      if (method === 'GET' && pathname === '/') {
        if (!authed) {
          if (serverMode) {
            res.writeHead(200, {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store',
            })
            res.end(loginPage())
            return
          }
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Unauthorized: open the URL printed by git-bugfix CLI (including ?token=...).')
          return
        }
        if (hasQueryToken) {
          res.writeHead(302, {
            location: '/',
            'set-cookie': cookieHeader(actualPort, token, secure),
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
      if (method === 'POST' && !guardCsrf()) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-origin', error: 'Forbidden origin' }, 403))
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/auth/logout') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': cookieHeader(actualPort, '', secure, 0),
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ ok: true }))
        return
      }

      if (serverMode && method === 'POST' && pathname === '/api/dsh-git-bugfix/shortcut') {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-in-server-mode', error: '服务器模式下不支持创建桌面快捷方式' }, 403))
        return
      }

      if (serverMode && method === 'POST' && pathname === '/api/dsh-git-bugfix/cleanup/open') {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-in-server-mode', error: '服务器模式下不支持打开本机目录' }, 403))
        return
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
        if (serverMode) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-in-server-mode', error: '服务器模式下不支持从页面关闭服务' }, 403))
          return
        }
        const body = await readJson(req)
        if (shuttingDown) {
          res.writeHead(503).end()
          return
        }
        if (hasAnyActiveWork() && body?.force !== true) {
          await sendWebResponse(res, jsonResponse({
            ok: false,
            code: 'active-fixes',
            active: true,
            error: '当前有缺陷正在修复中，确认要强制退出服务吗？',
          }))
          return
        }
        shuttingDown = true
        const finishShutdown = () => {
          res.off('close', finishShutdown)
          res.off('finish', finishShutdown)
          void closeServer().then(() => options.onShutdown?.())
        }
        res.once('finish', finishShutdown)
        res.once('close', finishShutdown)
        await sendWebResponse(res, jsonResponse({ ok: true, shuttingDown: true }))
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
        await sendWebResponse(res, jsonResponse({ ok: true, workspaces: list, initialRoot, invalidStartup, allowAutoApprove, serverMode }))
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/workspaces/browse') {
        const dirPath = parsedUrl.searchParams.get('path') ?? ''
        const listing = await workspaces.browse(dirPath)
        await sendWebResponse(res, jsonResponse({ ok: true, ...listing }))
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/workspaces/add') {
        const body = await readJson(req)
        const added = await workspaces.add(typeof body?.path === 'string' ? body.path : '')
        await sendWebResponse(res, jsonResponse({ ok: true, ...added }))
        return
      }

      if (method === 'POST' && pathname === '/api/dsh-git-bugfix/workspaces/remove') {
        const body = await readJson(req)
        const list = await workspaces.remove(typeof body?.root === 'string' ? body.root : '')
        await sendWebResponse(res, jsonResponse({ ok: true, workspaces: list, initialRoot, invalidStartup, allowAutoApprove, serverMode }))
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
      if (allowedRoots.length > 0) {
        const queryCwd = parsedUrl.searchParams.get('cwd') ?? ''
        if (queryCwd.trim() !== '' && !isPathWithinRoots(queryCwd, allowedRoots)) {
          await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-path', error: '不允许访问白名单目录之外的仓库' }, 403))
          return
        }
        const ct = String(req.headers['content-type'] ?? '').toLowerCase()
        if (bodyBuf && bodyBuf.length > 0 && ct.includes('application/json')) {
          try {
            const parsedBody = JSON.parse(bodyBuf.toString('utf8'))
            if (typeof parsedBody?.cwd === 'string' && parsedBody.cwd.trim() !== '' && !isPathWithinRoots(parsedBody.cwd, allowedRoots)) {
              await sendWebResponse(res, jsonResponse({ ok: false, code: 'forbidden-path', error: '不允许访问白名单目录之外的仓库' }, 403))
              return
            }
          } catch { /* let route handler report invalid JSON */ }
        }
      }
      const webRequest = new Request(parsedUrl.toString(), {
        method,
        headers: webHeaders,
        body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
      })
      const webResponse = await handler.fetch(webRequest)
      await sendWebResponse(res, webResponse)
    } catch (error) {
      if (error instanceof FixerError) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: error.code, error: error.message }, error.code === 'body-too-large' ? 413 : 400))
        return
      }
      await sendWebResponse(res, jsonResponse({
        ok: false,
        code: 'internal',
        error: error instanceof Error ? error.message : String(error),
      }, 500))
    } finally {
      if (tracked) requestsInProgress--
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

  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const firstPublicOrigin = options.publicOrigins?.map(item => item.trim()).find(Boolean)
  const url = serverMode
    ? `${(firstPublicOrigin ?? `http://${displayHost}:${actualPort}`).replace(/\/+$/, '')}/`
    : `http://${displayHost}:${actualPort}/?token=${token}`
  return {
    server,
    host,
    port: actualPort,
    token,
    url,
    close: closeServer,
  }
}
