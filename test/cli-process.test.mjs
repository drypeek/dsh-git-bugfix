import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { probeCommand, runCliCapture, runCliProcess } from '../dist/lib/cli-agents/process.js'

const nodeCommand = process.execPath
const cwd = path.resolve(os.tmpdir())

test('CLI process rejects an already-aborted signal and invalid NUL arguments', async () => {
  const controller = new AbortController()
  controller.abort()
  const aborted = await runCliProcess({
    command: nodeCommand,
    args: ['-e', 'setTimeout(() => {}, 1000)'],
    cwd,
    stdinText: '',
    signal: controller.signal,
  })
  assert.equal(aborted.aborted, true)
  assert.equal(aborted.code, 130)

  const invalid = await runCliProcess({
    command: nodeCommand,
    args: ['\0'],
    cwd,
    stdinText: '',
  })
  assert.equal(invalid.aborted, false)
  assert.match(invalid.spawnError ?? '', /NUL/)
})

test('CLI process cancellation kills the child and reports aborted', async () => {
  const controller = new AbortController()
  const pending = runCliProcess({
    command: nodeCommand,
    args: ['-e', 'setTimeout(function () {}, 30000)'],
    cwd,
    stdinText: '',
    signal: controller.signal,
    timeoutMs: 60_000,
  })
  setTimeout(() => controller.abort(), 50).unref()
  const result = await pending
  assert.equal(result.aborted, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.code, 130)
})

test('CLI capture limits output by UTF-8 bytes and reports missing commands', async () => {
  const capture = await runCliCapture(nodeCommand, ['-e', 'process.stdout.write("é".repeat(200000))'])
  assert.equal(capture.code, 0)
  assert.ok(Buffer.byteLength(capture.stdout, 'utf8') <= 256 * 1024)

  const missing = await runCliProcess({
    command: `dsh-git-bugfix-command-${process.pid}-missing`,
    args: [],
    cwd,
    stdinText: '',
  })
  assert.equal(missing.aborted, false)
  assert.notEqual(missing.spawnError, undefined)
})

test('CLI process turns an output limit into an explicit spawnError', async () => {
  const result = await runCliProcess({
    command: nodeCommand,
    args: ['-e', 'process.stdout.write("x".repeat(8 * 1024 * 1024 + 1))'],
    cwd,
    stdinText: '',
    timeoutMs: 30_000,
  })
  assert.equal(result.code, 0)
  assert.match(result.spawnError ?? '', /输出超过/)
})

test('CLI probing marks an absent executable unavailable', async () => {
  const result = await probeCommand(`dsh-git-bugfix-command-${process.pid}-missing`)
  assert.equal(result.available, false)
  assert.equal(result.version, '')
})
