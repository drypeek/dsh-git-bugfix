import assert from 'node:assert/strict'
import { lstat, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { Fixer } from '../dist/lib/fixer.js'
import { RepoStore } from '../dist/lib/state.js'
import { readConflictFile } from '../dist/lib/fixer/integration.js'
import { workspaceSnapshot } from '../dist/lib/git.js'
import { commitAll, makeRepo, run } from './helpers.mjs'

async function makeConflict(name) {
  const repo = await makeRepo(name)
  await run(repo.path, ['switch', '-c', 'topic'])
  await writeFile(join(repo.path, 'src.txt'), 'export const value = 2\n', 'utf8')
  await commitAll(repo.path, 'topic change')
  await run(repo.path, ['switch', 'main'])
  await writeFile(join(repo.path, 'src.txt'), 'export const value = 3\n', 'utf8')
  await commitAll(repo.path, 'main change')
  const merged = await run(repo.path, ['merge', '--no-ff', '--no-edit', 'topic'])
  assert.notEqual(merged.code, 0, 'fixture merge must conflict')
  return repo
}

function mergeRecord(repo, files) {
  return {
    root: repo.path,
    integration: { branch: 'topic', baseBranch: 'main', worktree: repo.path },
    merge: {
      kind: 'integration-merge',
      key: '',
      dir: repo.path,
      files,
      branch: 'main',
      temp: false,
    },
  }
}

test('workspaceSnapshot detects changed index object entries', async () => {
  const repo = await makeRepo('merge-index-guard')
  try {
    const before = await workspaceSnapshot(repo.path)
    await writeFile(join(repo.path, 'src.txt'), 'export const value = 42\n', 'utf8')
    await run(repo.path, ['add', '--', 'src.txt'])
    const after = await workspaceSnapshot(repo.path)
    assert.equal(before.index.get('src.txt') === after.index.get('src.txt'), false)
    assert.ok(after.staged.has('src.txt'))
  } finally {
    await repo.remove()
  }
})

test('conflict preview only reads current conflict files and is size bounded', async () => {
  const repo = await makeConflict('merge-preview-guard')
  try {
    const record = mergeRecord(repo, ['src.txt'])
    const preview = await readConflictFile(record, 'src.txt')
    assert.equal(preview.comparison.kind, 'conflict')
    await assert.rejects(
      () => readConflictFile(record, 'README.md'),
      error => error.code === 'invalid-path',
    )

    await writeFile(join(repo.path, 'src.txt'), `${'x'.repeat(300 * 1024)}\n`, 'utf8')
    const truncated = await readConflictFile(record, 'src.txt')
    assert.equal(truncated.truncated, true)
    assert.ok(truncated.comparison.lines.length > 0)
  } finally {
    await run(repo.path, ['merge', '--abort'])
    await repo.remove()
  }
})

test('conflict preview rejects a symlinked conflict path', async t => {
  const repo = await makeConflict('merge-preview-symlink')
  try {
    const outside = repo.path + '-outside.txt'
    const link = join(repo.path, 'linked.txt')
    await writeFile(outside, 'outside\n', 'utf8')
    try {
      await symlink(outside, link)
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EACCES')) {
        t.skip('symlinks require elevated permission on this platform')
        return
      }
      throw error
    }
    assert.equal((await lstat(link)).isSymbolicLink(), true)
    const record = mergeRecord(repo, ['linked.txt'])
    await assert.rejects(
      () => readConflictFile(record, 'linked.txt'),
      error => error.code === 'invalid-path',
    )
  } finally {
    await run(repo.path, ['merge', '--abort'])
    await rm(repo.path + '-outside.txt', { force: true })
    await repo.remove()
  }
})

test('AI cannot replace a staged non-conflict blob or accept it after reloading the merge', async () => {
  const repo = await makeConflict('ai-index-scope')
  try {
    const request = { sessionId: 'session', cwd: repo.path }
    const initialHead = (await run(repo.path, ['rev-parse', 'HEAD'])).stdout.trim()
    const stageNote = async text => {
      await writeFile(join(repo.path, 'note.txt'), text)
      assert.equal((await run(repo.path, ['add', '--', 'note.txt'])).code, 0)
    }
    await stageNote('already merged')
    let started = 0
    const ctx = {
      get(name) {
        if (name === 'agents') return { get: () => ({}) }
        if (name === 'subagents') return {
          async startActivation() {
            started++
            await writeFile(join(repo.path, 'src.txt'), 'resolved')
            if (started === 1) await stageNote('unrelated replacement')
            return {
              result: Promise.resolve({ stopReason: 'completed', structured: { status: 'fixed' } }),
              async dispose() {},
            }
          },
        }
      },
    }
    const fixer = new Fixer({ ctx, store: new RepoStore({ ctx }) })
    const record = await fixer.recordFor(request)
    Object.assign(record, mergeRecord(repo, ['src.txt']))
    record.integration.worktree = ''
    record.integration.status = 'active'
    const paused = await fixer.resolveMergeWithAi(request)
    assert.equal(paused.resolved, false)
    assert.match(paused.message, /note\.txt/)
    assert.equal((await run(repo.path, ['rev-parse', 'HEAD'])).stdout.trim(), initialHead)
    const reloaded = new Fixer({ ctx, store: new RepoStore({ ctx }) })
    await assert.rejects(reloaded.resolveMergeWithAi(request), { code: 'merge-index-changed' })
    assert.equal(started, 1)
    await stageNote('already merged')
    const done = await reloaded.resolveMergeWithAi(request)
    assert.equal(done.resolved, true)
    assert.equal((await run(repo.path, ['show', 'HEAD:note.txt'])).stdout.trim(), 'already merged')
  } finally {
    await repo.remove()
  }
})
