import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCliInvocation,
  extractAgyError,
  extractClaudeError,
  extractCodexError,
  extractOpenCodeError,
  parseCliOutput,
} from '../dist/lib/cli-agents/adapters.js'

test('parses the current Antigravity stream-json protocol', () => {
  const stream = [
    JSON.stringify({ event: 'init', conversation_id: 'c1', init: { cwd: '/repo' } }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'agy ' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'result' },
    }),
    JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: 'agy result\n', conversation_id: 'c1' },
    }),
  ].join('\n')

  assert.equal(parseCliOutput('agy', stream), 'agy result')
  assert.equal(extractAgyError(stream), '')
})

test('fails closed on a provider error after an earlier successful text event', () => {
  const openCodeStream = [
    JSON.stringify({ type: 'text', part: { text: '{"status":"fixed"}' } }),
    JSON.stringify({ type: 'error', error: { name: 'ProviderError', data: { message: 'upstream failed' } } }),
  ].join('\n')
  assert.equal(extractOpenCodeError(openCodeStream), 'ProviderError: upstream failed')

  const agyError = [
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'stale' } }),
    JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'permission denied' } }),
  ].join('\n')
  assert.equal(extractAgyError(agyError), 'permission denied')

  const codexError = [
    JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"status":"fixed"}' } }),
    JSON.stringify({ type: 'turn.failed', error: { message: 'sandbox denied command' } }),
  ].join('\n')
  assert.equal(extractCodexError(codexError), 'sandbox denied command')

  const claudeError = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '{"status":"fixed"}' }] } }),
    JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['tool failed'] }),
  ].join('\n')
  assert.equal(extractClaudeError(claudeError), 'tool failed')

  const claudeAuthError = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: true,
    result: 'Not logged in · Please run /login',
  })
  assert.equal(extractClaudeError(claudeAuthError), 'Not logged in · Please run /login')
})

test('rejects a stream that has no terminal event', () => {
  assert.equal(extractAgyError(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'partial' } })), 'agy CLI 输出缺少终态 result 事件')
  assert.equal(extractCodexError(JSON.stringify({ type: 'turn.started' })), 'codex CLI 输出缺少终态 turn.completed/turn.failed 事件')
  assert.equal(extractClaudeError(JSON.stringify({ type: 'assistant', message: { content: [] } })), 'claude CLI 输出缺少终态 result 事件')
})

test('rejects unsafe model ids before spawning a CLI', () => {
  assert.throws(
    () => buildCliInvocation('codex', { prompt: 'fix', model: `model${String.fromCharCode(0)}id` }),
    /非法控制字符/,
  )
  assert.throws(
    () => buildCliInvocation('codex', { prompt: 'fix', model: 'x'.repeat(201) }),
    /过长/,
  )
})

test('a zero-exit OpenCode error after fixed text never reaches Git auto-apply', { timeout: 45000 }, async () => {
  const { makeRepo, run, workRoot } = await import('./helpers.mjs')
  const { createStandaloneContext } = await import('../dist/lib/cli-agents/context.js')
  const { RepoStore } = await import('../dist/lib/state.js')
  const { Fixer } = await import('../dist/lib/fixer.js')
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const path = await import('node:path')
  const repo = await makeRepo('opencode-failure')
  const bin = await mkdtemp(path.join(workRoot, 'fake-cli-'))
  const original = process.env.PATH
  const ctx = createStandaloneContext()
  try {
    const body = [
      '#!/usr/bin/env node',
      "import { writeFileSync } from 'node:fs'",
      "writeFileSync('partial.txt', 'not complete')",
      "console.log(JSON.stringify({type:'text',part:{text:JSON.stringify({status:'fixed',summary:'early',detail:'partial'})}}))",
      "console.log(JSON.stringify({type:'error',error:{message:'provider interrupted'}}))",
    ].join('\n')
    const windows = process.platform === 'win32'
    await writeFile(path.join(bin, windows ? 'fake.mjs' : 'opencode'), body, { mode: 0o755 })
    if (windows) await writeFile(path.join(bin, 'opencode.cmd'), '@echo off\r\nnode "%~dp0fake.mjs"\r\n')
    process.env.PATH = bin + path.delimiter + original
    const store = new RepoStore({ ctx })
    const fixer = new Fixer({ ctx, store, autoBrief: false })
    const request = { sessionId: 'standalone:test', cwd: repo.path }
    await fixer.updateSettings(request, { baseBranch: 'main', subagentProvider: 'opencode' })
    const { bug } = await fixer.importText(request, { title: 'provider failed' })
    await fixer.startSingle(request, bug.key)
    const record = await fixer.recordFor(request)
    const deadline = Date.now() + 30000
    while ((record.runtime.active.size || record.runtime.waiters.size) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    await record.saveChain
    assert.equal(bug.fix.status, 'failed')
    assert.match(bug.fix.detail, /provider interrupted/)
    assert.equal(bug.fix.commitSha, '')
    assert.equal(record.integration, null)
    assert.equal((await run(repo.path, ['rev-list', '--all', '--count'])).stdout.trim(), '1')
  } finally {
    process.env.PATH = original
    await ctx.stopCli()
    await repo.remove()
    await rm(bin, { recursive: true, force: true })
  }
})
