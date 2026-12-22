import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { RepoStore } from '../dist/lib/state.js'
import { withFileLock } from '../dist/lib/file-lock.js'
import { makeRepo } from './helpers.mjs'

const logger = { warn() {} }

function runNode(source, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, ...args], {
      cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

test('separate RepoStore instances reject stale writes and recover after reload', async () => {
  const repo = await makeRepo('state-cross-instance')
  try {
    const first = new RepoStore({ ctx: {}, logger })
    const second = new RepoStore({ ctx: {}, logger })
    const left = (await first.ensure(repo.path)).record
    const right = (await second.ensure(repo.path)).record
    left.settings.parallel = 2
    await first.save(left)

    right.settings.verify = true
    await assert.rejects(second.save(right), error => error?.code === 'state-stale')

    await second.reload(right)
    right.settings.verify = true
    await second.save(right)
    const persisted = JSON.parse(await readFile(path.join(repo.path, '.dsh-git-bugfix', 'state.json'), 'utf8'))
    assert.equal(persisted.settings.parallel, 2)
    assert.equal(persisted.settings.verify, true)
  } finally {
    await repo.remove()
  }
})

test('withFileLock serializes independent Node processes', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dsh-file-lock-'))
  const lockFile = path.join(directory, 'state.lock')
  const outputFile = path.join(directory, 'events.txt')
  const source = `
    import { appendFile } from 'node:fs/promises'
    import { withFileLock } from ${JSON.stringify(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'lib', 'file-lock.js')).href)}
    const lock = process.argv[1]
    const output = process.argv[2]
    const name = process.argv[3]
    await withFileLock(lock, async () => {
      await appendFile(output, name + ':start\\n')
      await new Promise(resolve => setTimeout(resolve, 120))
      await appendFile(output, name + ':end\\n')
    })
  `
  try {
    const [a, b] = await Promise.all([
      runNode(source, [lockFile, outputFile, 'a']),
      runNode(source, [lockFile, outputFile, 'b']),
    ])
    assert.equal(a.code, 0, a.stderr)
    assert.equal(b.code, 0, b.stderr)
    const events = (await readFile(outputFile, 'utf8')).trim().split(/\r?\n/)
    assert.equal(events.length, 4)
    assert.match(events[0], /^[ab]:start$/)
    assert.equal(events[1], events[0].replace(':start', ':end'))
    assert.match(events[2], /^[ab]:start$/)
    assert.equal(events[3], events[2].replace(':start', ':end'))
    assert.notEqual(events[0][0], events[2][0])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a detached runner holds its cross-instance lease until final persistence', async () => {
  const { withRepositoryLease, retainBackground } = await import('../dist/lib/fixer/operations.js')
  const repo = await makeRepo('lease')
  const store = new RepoStore({ ctx: {}, logger })
  const other = new RepoStore({ ctx: {}, logger })
  const record = (await store.ensure(repo.path)).record
  const rival = (await other.ensure(repo.path)).record
  let finish
  const task = new Promise(resolve => { finish = resolve })
  let runner
  try {
    await withRepositoryLease(store, record, async () => {
      runner = retainBackground(record, task)
    })
    await withRepositoryLease(store, record, async () => {})
    await assert.rejects(withRepositoryLease(other, rival, async () => assert.fail('entered busy repo')), { code: 'repository-busy' })
    finish()
    await runner
    await withRepositoryLease(other, rival, async () => {})
  } finally {
    finish()
    await runner
    await repo.remove()
  }
})
