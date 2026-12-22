import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createStandaloneServer } from '../dist/server/index.js'
import { apply } from '../dist/index.js'
import { resolveSubagentProvider } from '../dist/lib/fixer/subagent.js'
import { Fixer } from '../dist/lib/fixer.js'
import { makeRepo } from './helpers.mjs'

const url = (server, route) => new URL('/api/dsh-git-bugfix/' + route, server.url)
const auth = server => ({ 'x-bugfix-token': server.token })
const post = (server, route, body) => fetch(url(server, route), {
  method: 'POST', headers: auth(server), body: JSON.stringify(body),
})
async function getCookie(server) {
  const login = await fetch(server.url, { redirect: 'manual' })
  return login.headers.get('set-cookie').split(';')[0]
}

test('each Web instance authenticates separately and selects its own initial repository', async t => {
  const a = await makeRepo('first')
  const b = await makeRepo('second')
  const registryPath = path.join(a.path, 'workspaces.json')
  const servers = []
  t.after(async () => {
    await Promise.all(servers.map(s => s.close()))
    await Promise.all([a.remove(), b.remove()])
  })
  for (const initialCwd of [a.path, b.path, path.join(b.path, 'missing')]) {
    servers.push(await createStandaloneServer({ initialCwd, registryPath }))
  }
  const cookies = await Promise.all(servers.map(getCookie))
  assert.equal(new Set(cookies.map(c => c.split('=')[0])).size, 3)
  for (const [index, server] of servers.entries()) {
    const res = await fetch(url(server, 'workspaces'), { headers: { cookie: cookies.join('; ') } })
    assert.equal(res.status, 200)
    const list = await res.json()
    assert.equal(list.allowAutoApprove, false)
    if (index === 2) {
      assert.equal(list.initialRoot, '')
      assert.ok(list.invalidStartup)
    } else {
      assert.equal(path.resolve(list.initialRoot), [a.path, b.path][index])
      assert.equal(list.invalidStartup, '')
    }
  }
  assert.equal((await fetch(url(servers[0], 'workspaces'), { headers: { cookie: cookies[1] } })).status, 401)
})

test('invalid JSON gets 400 on native endpoints without shutting down the server', async t => {
  const server = await createStandaloneServer()
  t.after(() => server.close())
  for (const route of ['workspaces/add', 'workspaces/remove', 'shutdown']) {
    for (const body of ['{', 'null', '[]']) {
      const res = await fetch(url(server, route), { method: 'POST', headers: auth(server), body })
      assert.equal(res.status, 400)
      assert.equal((await res.json()).code, 'invalid-json')
    }
  }
})

test('shutdown waits for in-flight work, including manual project briefs', async t => {
  let start, finish
  const started = new Promise(resolve => { start = resolve })
  const pending = new Promise(resolve => { finish = resolve })
  t.mock.method(Fixer.prototype, 'rebuildBrief', async function () {
    assert.equal(this.autoBrief, false)
    start()
    await pending
    return {}
  })
  const server = await createStandaloneServer()
  t.after(async () => { finish(); await server.close() })
  const refresh = post(server, 'brief/refresh', {}).catch(() => {})
  await started
  const refusal = await (await post(server, 'shutdown', {})).json()
  assert.equal(refusal.code, 'active-fixes')
  const forced = await (await post(server, 'shutdown', { force: true })).json()
  assert.equal(forced.shuttingDown, true)
  let closed = false
  const drained = server.close().then(() => { closed = true })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(closed, false)
  finish()
  await Promise.all([drained, refresh])
  assert.equal(server.server.listening, false)
})

test('DSH keeps its built-in provider without overwriting Web model preferences', async t => {
  const repo = await makeRepo('provider-scope')
  t.after(() => repo.remove())
  const facts = { cwd: repo.path, sessionId: 'desktop' }
  const web = await createStandaloneServer()
  try {
    const result = await post(web, 'settings', { ...facts, subagentProvider: 'codex', subagentModel: 'sample' })
    assert.equal((await result.json()).ok, true)
  } finally {
    await web.close()
  }
  const ctx = { get() {}, effect: fn => fn(), connection: { fetch: { register(route) { routes.set(route.path, route.fetch) } } } }
  const routes = new Map()
  apply(ctx)
  const save = routes.get('/api/dsh-git-bugfix/settings')
  const res = await save(new Request('http://localhost/settings', {
    method: 'POST', body: JSON.stringify({ ...facts, parallel: 2, subagentProvider: 'spawn' }),
  }))
  const data = await res.json()
  assert.equal(data.state.settings.subagentProvider, 'spawn')
  const stored = JSON.parse(await readFile(path.join(repo.path, '.dsh-git-bugfix/state.json'), 'utf8'))
  assert.equal(stored.settings.parallel, 2)
  assert.equal(stored.settings.subagentProvider, 'codex')
  assert.equal(stored.settings.subagentModel, 'sample')
  assert.equal(resolveSubagentProvider(stored, ctx), 'spawn')
  assert.equal(resolveSubagentProvider(stored), 'codex')
})

test('detached CLI reports readiness over IPC and exits on authenticated shutdown', { timeout: 45000 }, async t => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { readdir } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  const repo = await makeRepo('ipc-launch')
  t.after(() => repo.remove())
  const entry = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [entry, '--no-open', '--lang', 'en'], {
    cwd: repo.path,
    windowsHide: true,
    env: { ...process.env, HOME: repo.path, USERPROFILE: repo.path, TEMP: repo.path, TMP: repo.path, TMPDIR: repo.path },
    timeout: 35000,
  })
  const launch = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+/)?.[0]
  assert.ok(launch, 'detached service must report a login URL')
  const server = { url: launch, token: new URL(launch).searchParams.get('token') }
  try {
    const response = await fetch(url(server, 'workspaces'), { headers: auth(server) })
    assert.equal(response.status, 200)
    assert.equal(path.resolve((await response.json()).initialRoot), repo.path)
    assert.equal((await readdir(repo.path)).some(name => name.startsWith('git-bugfix-ready-')), false)
  } finally {
    assert.equal((await (await post(server, 'shutdown', {})).json()).shuttingDown, true)
  }
})

test('a stale Web writer must refresh before appending and never overwrites earlier edits', async t => {
  const repo = await makeRepo('stale-web')
  const a = await createStandaloneServer()
  const b = await createStandaloneServer()
  t.after(async () => { await Promise.all([a.close(), b.close()]); await repo.remove() })
  const facts = { sessionId: 'test', cwd: repo.path }
  const state = async server => {
    const response = await fetch(url(server, 'state?' + new URLSearchParams(facts)), { headers: auth(server) })
    assert.equal(response.status, 200)
    return (await response.json()).state
  }
  const append = (server, title) => post(server, 'import-text', { ...facts, mode: 'append', title })
  await Promise.all([state(a), state(b)])
  assert.equal((await append(a, 'X')).status, 200)
  const stale = await append(b, 'Y')
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).code, 'state-stale')
  assert.deepEqual((await state(b)).bugs.map(bug => bug.title), ['X'])
  assert.equal((await append(b, 'Y')).status, 200)
  assert.deepEqual((await state(a)).bugs.map(bug => bug.title).sort(), ['X', 'Y'])
})
