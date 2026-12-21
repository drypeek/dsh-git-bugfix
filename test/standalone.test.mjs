import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCliInvocation, parseCliOutput } from '../dist/lib/cli-agents/adapters.js'
import { createStandaloneServer } from '../dist/server/index.js'
import { makeRepo } from './helpers.mjs'

test('buildCliInvocation configures opencode, codex, agy, and claude CLIs', () => {
  const opencode = buildCliInvocation('opencode', { prompt: 'fix bug' })
  assert.equal(opencode.command, 'opencode')
  assert.ok(opencode.args.includes('run'))
  assert.ok(opencode.args.includes('json'))
  assert.equal(opencode.stdinText, 'fix bug')

  const codex = buildCliInvocation('codex', { prompt: 'fix bug' })
  assert.equal(codex.command, 'codex')
  assert.ok(codex.args.includes('exec'))
  assert.equal(codex.stdinText, 'fix bug')

  const agy = buildCliInvocation('agy', { prompt: 'fix bug' })
  assert.equal(agy.command, 'agy')
  assert.ok(agy.args.includes('-p'))
  assert.ok(agy.args.includes('stream-json'))
  assert.equal(agy.stdinText, 'fix bug')

  const claude = buildCliInvocation('claude', { prompt: 'fix bug' })
  assert.equal(claude.command, 'claude')
  assert.ok(claude.args.includes('stream-json'))
  assert.equal(claude.stdinText, 'fix bug')
})

test('parseCliOutput extracts final text from opencode, codex, agy, and claude JSON streams', () => {
  const opencodeStream = [
    JSON.stringify({ type: 'step_start' }),
    JSON.stringify({ type: 'text', part: { text: 'opencode ' } }),
    JSON.stringify({ type: 'text', part: { text: 'result' } }),
  ].join('\n')
  assert.equal(parseCliOutput('opencode', opencodeStream), 'opencode result')

  const codexStream = [
    JSON.stringify({ type: 'thread.started' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'codex result' } }),
  ].join('\n')
  assert.equal(parseCliOutput('codex', codexStream), 'codex result')

  const agyStream = [
    JSON.stringify({ type: 'message', role: 'user', content: 'ignore me' }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'agy ' }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'result' }),
  ].join('\n')
  assert.equal(parseCliOutput('agy', agyStream), 'agy result')

  const claudeStream = [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'result', result: 'done ```json\n{"status":"fixed"}\n```' }),
  ].join('\n')
  assert.equal(parseCliOutput('claude', claudeStream), 'done ```json\n{"status":"fixed"}\n```')

  assert.equal(parseCliOutput('codex', 'plain fallback output'), 'plain fallback output')
})

test('standalone server enforces token auth, redirects to clean URL, blocks cross-port CSRF, and handles malformed cookies', async () => {
  const repo = await makeRepo('standalone-server')
  const regDir = await mkdtemp(path.join(os.tmpdir(), 'bf-reg-'))
  const registryPath = path.join(regDir, 'workspaces.json')
  const handle = await createStandaloneServer({
    port: 0,
    initialCwd: repo.path,
    registryPath,
  })
  try {
    const base = `http://${handle.host}:${handle.port}`

    const unauth = await fetch(`${base}/api/dsh-git-bugfix/workspaces`)
    assert.equal(unauth.status, 401)

    const loginRes = await fetch(handle.url, { redirect: 'manual' })
    assert.equal(loginRes.status, 302)
    assert.equal(loginRes.headers.get('location'), '/')
    const setCookie = loginRes.headers.get('set-cookie') ?? ''
    assert.match(setCookie, /bf_token=/)
    const cookie = setCookie.split(';')[0]

    // Malformed unrelated cookie on localhost must not cause HTTP 500.
    const rootRes = await fetch(`${base}/`, { headers: { cookie: `broken=%E0%A4%A; ${cookie}` } })
    assert.equal(rootRes.status, 200)
    const html = await rootRes.text()
    assert.match(html, /\/assets\/web\.js/)

    // Cross-port CSRF POST must be rejected with 403.
    const csrfRes = await fetch(`${base}/api/dsh-git-bugfix/shutdown`, {
      method: 'POST',
      headers: { cookie, origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(csrfRes.status, 403)

    const webRes = await fetch(`${base}/assets/web.js`, { headers: { cookie } })
    assert.equal(webRes.status, 200)
    assert.ok((await webRes.text()).length > 1000)

    const enginesRes = await fetch(`${base}/api/dsh-git-bugfix/engines`, { headers: { cookie } })
    assert.equal(enginesRes.status, 200)
    const enginesJson = await enginesRes.json()
    assert.equal(enginesJson.ok, true)
    assert.deepEqual(enginesJson.engines.map(e => e.id), ['opencode', 'codex', 'agy', 'claude'])

    const wsRes = await fetch(`${base}/api/dsh-git-bugfix/workspaces`, { headers: { cookie } })
    const wsJson = await wsRes.json()
    assert.equal(wsJson.ok, true)
    assert.equal(wsJson.workspaces.length, 1)
    assert.equal(wsJson.workspaces[0].root.toLowerCase(), repo.path.toLowerCase())

    const stateRes = await fetch(
      `${base}/api/dsh-git-bugfix/state?sessionId=${encodeURIComponent(`standalone:${repo.path}`)}&cwd=${encodeURIComponent(repo.path)}`,
      { headers: { cookie } },
    )
    assert.equal(stateRes.status, 200)
    const stateJson = await stateRes.json()
    assert.equal(stateJson.ok, true)
    assert.equal(stateJson.state.repo.root.toLowerCase(), repo.path.toLowerCase())

    const delRes = await fetch(`${base}/api/dsh-git-bugfix/workspaces/remove`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ root: repo.path }),
    })
    const delJson = await delRes.json()
    assert.equal(delJson.ok, true)
    assert.equal(delJson.workspaces.length, 0)
  } finally {
    await handle.close()
    await rm(regDir, { recursive: true, force: true })
    await repo.remove()
  }
})

test('standalone server supports explicit /shutdown and SSE idle auto-shutdown', async () => {
  let explicitCalled = false
  const s1 = await createStandaloneServer({
    port: 0,
    onShutdown: () => { explicitCalled = true },
  })
  const base1 = `http://${s1.host}:${s1.port}`
  const r1 = await fetch(`${base1}/api/dsh-git-bugfix/shutdown`, {
    method: 'POST',
    headers: { 'x-bugfix-token': s1.token, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  const j1 = await r1.json()
  assert.equal(j1.ok, true)
  assert.equal(j1.shuttingDown, true)
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(explicitCalled, true)

  let idleCalled = false
  const s2 = await createStandaloneServer({
    port: 0,
    autoShutdownMs: 120,
    onShutdown: () => { idleCalled = true },
  })
  const base2 = `http://${s2.host}:${s2.port}`
  const controller = new AbortController()
  const sseRes = await fetch(`${base2}/api/dsh-git-bugfix/events`, {
    headers: { 'x-bugfix-token': s2.token },
    signal: controller.signal,
  })
  assert.equal(sseRes.status, 200)
  assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/)
  controller.abort()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(idleCalled, true)
})
