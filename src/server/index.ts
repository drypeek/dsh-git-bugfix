import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectCliEngines } from '../lib/cli-agents/adapters.js'
import { createStandaloneContext } from '../lib/cli-agents/context.js'
import { Fixer, FixerError } from '../lib/fixer.js'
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
    result[key] = decodeURIComponent(value)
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
  if (!hostHeader) return true
  const lower = hostHeader.toLowerCase()
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`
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
    '  <title>Git Bugfix Workbench</title>',
    '</head>',
    '<body>',
    '  <div id="root"></div>',
    '  <script src="/assets/web.js"></script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

export async function createStandaloneServer(options: StandaloneServerOptions = {}): Promise<StandaloneServerHandle> {
  const host = options.host ?? '127.0.0.1'
  const requestedPort = options.port ?? 0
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

  let actualPort = requestedPort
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
      const authed = tokenMatches(queryToken, token) || tokenMatches(headerToken, token) || tokenMatches(cookieToken, token)

      if (method === 'GET' && pathname === '/') {
        if (!authed) {
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Unauthorized: open the URL printed by git-bugfix CLI (including ?token=...).')
          return
        }
        const headers: Record<string, string> = {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        }
        if (tokenMatches(queryToken, token)) {
          headers['set-cookie'] = `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`
        }
        res.writeHead(200, headers)
        res.end(htmlPage())
        return
      }

      if (!authed) {
        await sendWebResponse(res, jsonResponse({ ok: false, code: 'unauthorized', error: '未授权访问' }, 401))
        return
      }

      if (method === 'GET' && pathname === '/assets/web.js') {
        const script = await readFile(webBundlePath, 'utf8')
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(script)
        return
      }

      if (method === 'GET' && pathname === '/api/dsh-git-bugfix/engines') {
        const engines = await detectCliEngines()
        await sendWebResponse(res, jsonResponse({ ok: true, engines }))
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

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(requestedPort, host, () => {
      server.removeListener('error', reject)
      const addr = server.address()
      actualPort = typeof addr === 'object' && addr !== null ? addr.port : requestedPort
      resolve()
    })
  })

  const url = `http://${host}:${actualPort}/?token=${token}`
  return {
    server,
    host,
    port: actualPort,
    token,
    url,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  }
}
