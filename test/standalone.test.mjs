import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildCliInvocation,
  extractOpenCodeError,
  parseAgyModels,
  parseCliOutput,
  parseCodexModelsJson,
  parseOpenCodeModels,
} from '../dist/lib/cli-agents/adapters.js'
import { resolveShortcutTarget } from '../dist/lib/shortcut.js'
import { createStandaloneServer } from '../dist/server/index.js'
import { makeRepo } from './helpers.mjs'

test('buildCliInvocation configures opencode, codex, agy, and claude CLIs', () => {
  const opencode = buildCliInvocation('opencode', { prompt: 'fix bug' })
  assert.equal(opencode.command, 'opencode')
  assert.ok(opencode.args.includes('run'))
  assert.ok(opencode.args.includes('json'))
  assert.ok(!opencode.args.includes('--auto'))
  assert.equal(opencode.stdinText, 'fix bug')

  const codex = buildCliInvocation('codex', { prompt: 'fix bug' })
  assert.equal(codex.command, 'codex')
  assert.ok(codex.args.includes('exec'))
  assert.ok(codex.args.includes('--sandbox'))
  assert.ok(codex.args.includes('workspace-write'))
  assert.ok(codex.args.includes('-c'))
  assert.ok(codex.args.includes('approval_policy="never"'))
  assert.ok(!codex.args.includes('--approve-for-me'))
  assert.equal(codex.stdinText, 'fix bug')

  const agy = buildCliInvocation('agy', { prompt: 'fix bug' })
  assert.equal(agy.command, 'agy')
  assert.ok(agy.args.includes('--input-format'))
  assert.equal(agy.args.filter(arg => arg === 'stream-json').length, 2)
  assert.ok(agy.args.includes('--mode'))
  assert.ok(agy.args.includes('accept-edits'))
  assert.deepEqual(JSON.parse(agy.stdinText), { event: 'user', message: { content: 'fix bug' } })

  const claude = buildCliInvocation('claude', { prompt: 'fix bug' })
  assert.equal(claude.command, 'claude')
  assert.ok(claude.args.includes('stream-json'))
  assert.ok(claude.args.includes('acceptEdits'))
  assert.ok(!claude.args.includes('bypassPermissions'))
  assert.equal(claude.stdinText, 'fix bug')

  const auto = buildCliInvocation('codex', { prompt: 'fix bug', allowAutoApprove: true })
  if (process.platform === 'win32') {
    assert.ok(auto.args.includes('--sandbox'))
    assert.ok(auto.args.includes('danger-full-access'))
    assert.ok(auto.args.includes('-c'))
    assert.ok(auto.args.includes('approval_policy="never"'))
    assert.ok(!auto.args.includes('--approve-for-me'))
  } else {
    assert.ok(auto.args.includes('--approve-for-me'))
    assert.ok(!auto.args.includes('-c'))
  }
  assert.ok(buildCliInvocation('opencode', { prompt: 'fix bug', allowAutoApprove: true }).args.includes('--auto'))
  assert.ok(buildCliInvocation('claude', { prompt: 'fix bug', allowAutoApprove: true }).args.includes('bypassPermissions'))
  assert.ok(buildCliInvocation('agy', { prompt: 'fix bug', allowAutoApprove: true }).args.includes('auto'))

  const opencodeModel = buildCliInvocation('opencode', { prompt: 'fix bug', model: 'deepseek/deepseek-v4-pro' })
  assert.deepEqual(opencodeModel.args.slice(-2), ['-m', 'deepseek/deepseek-v4-pro'])

  const codexModel = buildCliInvocation('codex', { prompt: 'fix bug', model: 'o4-mini' })
  assert.deepEqual(codexModel.args.slice(-3), ['-m', 'o4-mini', '-'])

  const agyModel = buildCliInvocation('agy', { prompt: 'fix bug', model: 'gemini-4-neon-high' })
  assert.deepEqual(agyModel.args.slice(-2), ['--model', 'gemini-4-neon-high'])

  const claudeModel = buildCliInvocation('claude', { prompt: 'fix bug', model: 'sonnet' })
  assert.deepEqual(claudeModel.args.slice(-2), ['--model', 'sonnet'])
})

test('parseOpenCodeModels, parseAgyModels, and extractOpenCodeError handle real CLI output', () => {
  const ocModels = parseOpenCodeModels([
    'INFO loading providers',
    'opencode/big-pickle',
    'deepseek/deepseek-v4-pro',
    'deepseek/deepseek-v4-pro',
    'zai-coding-plan/glm-5.4',
  ].join('\n'))
  assert.deepEqual(ocModels, [
    { id: 'opencode/big-pickle', label: 'opencode/big-pickle' },
    { id: 'deepseek/deepseek-v4-pro', label: 'deepseek/deepseek-v4-pro' },
    { id: 'zai-coding-plan/glm-5.4', label: 'zai-coding-plan/glm-5.4' },
  ])

  const agyModels = parseAgyModels([
    'Fetching available models...',
    'gemini-4-neon-high           Gemini Neon (High)',
    'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)',
    'gemini-4-neon-high           Duplicate',
  ].join('\n'))
  assert.deepEqual(agyModels, [
    { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  ])

  const codexModels = parseCodexModelsJson(JSON.stringify({
    models: [
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
      { slug: 'gpt-6.3-astra', display_name: 'Duplicate', visibility: 'list' },
      { slug: 'deepseek-v4-pro', display_name: 'deepseek-v4-pro', visibility: 'list' },
    ],
  }))
  assert.deepEqual(codexModels, [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra (gpt-6.3-astra)' },
    { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro' },
  ])

  const errJson = JSON.stringify({
    type: 'error',
    timestamp: 1797845066300,
    sessionID: 'ses_d681561c0ffeA71Eebcin366b7',
    error: {
      name: 'UnknownError',
      data: {
        message: 'Unexpected server error. Check server logs for details.',
        ref: 'err_2f83de67',
      },
    },
  })
  assert.equal(
    extractOpenCodeError(errJson),
    'UnknownError: Unexpected server error. Check server logs for details. (ref: err_2f83de67)',
  )
  assert.equal(extractOpenCodeError('{"type":"text","part":{"text":"ok"}}'), '')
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
    assert.match(setCookie, /bf_token_\d+=/)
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

    const badModelsRes = await fetch(`${base}/api/dsh-git-bugfix/engines/models?engine=invalid`, { headers: { cookie } })
    assert.equal(badModelsRes.status, 400)

    const claudeModelsRes = await fetch(`${base}/api/dsh-git-bugfix/engines/models?engine=claude`, { headers: { cookie } })
    assert.equal(claudeModelsRes.status, 200)
    const claudeModelsJson = await claudeModelsRes.json()
    assert.equal(claudeModelsJson.ok, true)
    assert.equal(claudeModelsJson.source, 'alias')
    assert.ok(Array.isArray(claudeModelsJson.models) && claudeModelsJson.models.length >= 3)

    const saveModelRes = await fetch(`${base}/api/dsh-git-bugfix/settings`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: `standalone:${repo.path}`,
        cwd: repo.path,
        subagentProvider: 'opencode',
        subagentModel: 'deepseek/deepseek-v4-pro',
      }),
    })
    const saveModelJson = await saveModelRes.json()
    assert.equal(saveModelJson.ok, true)
    assert.equal(saveModelJson.state.settings.subagentProvider, 'opencode')
    assert.equal(saveModelJson.state.settings.subagentModel, 'deepseek/deepseek-v4-pro')
    assert.equal(saveModelJson.state.settings.subagentModels.opencode, 'deepseek/deepseek-v4-pro')

    // Switching provider without explicit subagentModel restores that engine's remembered model (empty if unset).
    const switchRes = await fetch(`${base}/api/dsh-git-bugfix/settings`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: `standalone:${repo.path}`,
        cwd: repo.path,
        subagentProvider: 'claude',
      }),
    })
    const switchJson = await switchRes.json()
    assert.equal(switchJson.ok, true)
    assert.equal(switchJson.state.settings.subagentProvider, 'claude')
    assert.equal(switchJson.state.settings.subagentModel, '')

    const saveClaudeRes = await fetch(`${base}/api/dsh-git-bugfix/settings`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: `standalone:${repo.path}`,
        cwd: repo.path,
        subagentProvider: 'claude',
        subagentModel: 'sonnet',
      }),
    })
    const saveClaudeJson = await saveClaudeRes.json()
    assert.equal(saveClaudeJson.ok, true)
    assert.equal(saveClaudeJson.state.settings.subagentModels.claude, 'sonnet')

    const switchBackRes = await fetch(`${base}/api/dsh-git-bugfix/settings`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: `standalone:${repo.path}`,
        cwd: repo.path,
        subagentProvider: 'opencode',
      }),
    })
    const switchBackJson = await switchBackRes.json()
    assert.equal(switchBackJson.ok, true)
    assert.equal(switchBackJson.state.settings.subagentProvider, 'opencode')
    assert.equal(switchBackJson.state.settings.subagentModel, 'deepseek/deepseek-v4-pro')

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

test('server mode enforces auth token, login/logout, allowedRoots, publicOrigins, and blocks shutdown', async () => {
  await assert.rejects(
    () => createStandaloneServer({ host: '0.0.0.0', port: 0, serverMode: true }),
    /16/,
  )

  const allowedRepo = await makeRepo('server-allowed')
  const outsideRepo = await makeRepo('server-outside')
  const regDir = await mkdtemp(path.join(os.tmpdir(), 'bf-srv-reg-'))
  const registryPath = path.join(regDir, 'workspaces.json')
  const secret = 'team-secret-token-123456'
  const handle = await createStandaloneServer({
    host: '127.0.0.1',
    port: 0,
    serverMode: true,
    authToken: secret,
    publicOrigins: ['https://bugfix.internal.example'],
    allowedRoots: [allowedRepo.path],
    initialCwd: allowedRepo.path,
    registryPath,
  })
  try {
    const base = `http://${handle.host}:${handle.port}`
    assert.equal(handle.url, 'https://bugfix.internal.example/')

    // Unauthenticated GET / serves login HTML page in server mode.
    const loginHtmlRes = await fetch(`${base}/`)
    assert.equal(loginHtmlRes.status, 200)
    const loginHtml = await loginHtmlRes.text()
    assert.match(loginHtml, /\/api\/dsh-git-bugfix\/auth\/login/)

    // Wrong token is rejected.
    const badLogin = await fetch(`${base}/api/dsh-git-bugfix/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token' }),
    })
    assert.equal(badLogin.status, 401)

    // Matching publicOrigin works for login and sets cookie.
    const okLogin = await fetch(`${base}/api/dsh-git-bugfix/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://bugfix.internal.example',
      },
      body: JSON.stringify({ token: secret }),
    })
    assert.equal(okLogin.status, 200)
    const setCookie = okLogin.headers.get('set-cookie') ?? ''
    assert.match(setCookie, /bf_token_/)
    const cookie = setCookie.split(';')[0]

    // /workspaces reports serverMode: true.
    const wsRes = await fetch(`${base}/api/dsh-git-bugfix/workspaces`, { headers: { cookie } })
    const wsJson = await wsRes.json()
    assert.equal(wsJson.ok, true)
    assert.equal(wsJson.serverMode, true)

    // Local-only shutdown is blocked in server mode.
    const shutdownRes = await fetch(`${base}/api/dsh-git-bugfix/shutdown`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ force: true }),
    })
    assert.equal(shutdownRes.status, 403)

    // allowedRoots blocks browsing/adding/state outside whitelist.
    const browseOutside = await fetch(
      `${base}/api/dsh-git-bugfix/workspaces/browse?path=${encodeURIComponent(outsideRepo.path)}`,
      { headers: { cookie } },
    )
    assert.equal(browseOutside.status, 400)

    const addOutside = await fetch(`${base}/api/dsh-git-bugfix/workspaces/add`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ path: outsideRepo.path }),
    })
    assert.equal(addOutside.status, 400)

    const stateOutside = await fetch(
      `${base}/api/dsh-git-bugfix/state?sessionId=s1&cwd=${encodeURIComponent(outsideRepo.path)}`,
      { headers: { cookie } },
    )
    assert.equal(stateOutside.status, 403)

    // Allowed repo inside whitelist works.
    const stateAllowed = await fetch(
      `${base}/api/dsh-git-bugfix/state?sessionId=s1&cwd=${encodeURIComponent(allowedRepo.path)}`,
      { headers: { cookie } },
    )
    assert.equal(stateAllowed.status, 200)

    // Logout clears cookie.
    const logoutRes = await fetch(`${base}/api/dsh-git-bugfix/auth/logout`, {
      method: 'POST',
      headers: { cookie },
    })
    assert.equal(logoutRes.status, 200)
    assert.match(logoutRes.headers.get('set-cookie') ?? '', /Max-Age=0/)
  } finally {
    await handle.close()
    await rm(regDir, { recursive: true, force: true })
    await allowedRepo.remove()
    await outsideRepo.remove()
  }
})

test('resolveShortcutTarget launches standalone CLI in default browser via node or ELECTRON_RUN_AS_NODE', async () => {
  const entry = 'D:\\pkg\\dist\\cli.js'

  const nodeTarget = await resolveShortcutTarget(entry, {
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
    isElectron: false,
    systemRoot: 'C:\\Windows',
  })
  assert.equal(nodeTarget.targetPath, 'C:\\Program Files\\nodejs\\node.exe')
  assert.equal(nodeTarget.arguments, `"${entry}"`)
  assert.ok(!nodeTarget.arguments.includes('--app'))
  assert.ok(nodeTarget.iconLocation.endsWith('shell32.dll,13'))

  const electronWithNode = await resolveShortcutTarget(entry, {
    execPath: 'C:\\Program Files\\DSH\\DeepSeek Harness.exe',
    isElectron: true,
    findNodeExe: async () => 'C:\\Program Files\\nodejs\\node.exe',
    systemRoot: 'C:\\Windows',
  })
  assert.equal(electronWithNode.targetPath, 'C:\\Program Files\\nodejs\\node.exe')
  assert.equal(electronWithNode.arguments, `"${entry}"`)
  assert.ok(!electronWithNode.arguments.includes('--app'))

  const electronFallback = await resolveShortcutTarget(entry, {
    execPath: 'C:\\Program Files\\DSH\\DeepSeek Harness.exe',
    isElectron: true,
    findNodeExe: async () => null,
    comSpec: 'C:\\Windows\\System32\\cmd.exe',
    systemRoot: 'C:\\Windows',
  })
  assert.equal(electronFallback.targetPath, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(
    electronFallback.arguments,
    `/c set "ELECTRON_RUN_AS_NODE=1" && "C:\\Program Files\\DSH\\DeepSeek Harness.exe" "${entry}"`,
  )
  assert.ok(!electronFallback.arguments.includes('--app'))
})
