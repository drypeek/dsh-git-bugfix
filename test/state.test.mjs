import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readBugList } from '../dist/lib/xlsx.js'
import { RepoStore, clampParallel, snapshot } from '../dist/lib/state.js'
import { makeRepo } from './helpers.mjs'

const logger = { warn() {} }

test('failed persistence rejects and a later save can recover', async () => {
  const repo = await makeRepo('save-error')
  try {
    const store = new RepoStore({ ctx: {}, logger })
    const record = (await store.ensure(repo.path)).record
    const target = join(repo.path, '.dsh-git-bugfix', 'state.json')
    await mkdir(target, { recursive: true })
    await assert.rejects(store.save(record))
    await rm(target, { recursive: true })
    await store.save(record)
    assert.equal(JSON.parse(await readFile(target, 'utf8')).version, 1)
  } finally {
    await repo.remove()
  }
})

test('concurrent cold starts share one in-memory repository record', async () => {
  const repo = await makeRepo('state-concurrent-load')
  try {
    const store = new RepoStore({ ctx: {}, logger })
    const resolved = await Promise.all(
      Array.from({ length: 8 }, () => store.ensure(repo.path)),
    )
    assert.equal(new Set(resolved.map(item => item.record)).size, 1)
  } finally {
    await repo.remove()
  }
})

test('a malformed state file is reported and never replaced by an empty state', async () => {
  const repo = await makeRepo('state-corrupt')
  try {
    const stateDir = join(repo.path, '.dsh-git-bugfix')
    const statePath = join(stateDir, 'state.json')
    await mkdir(stateDir, { recursive: true })
    const original = '{ this is not valid json'
    await writeFile(statePath, original, 'utf8')
    const store = new RepoStore({ ctx: {}, logger })
    await assert.rejects(
      store.ensure(repo.path),
      error => error.code === 'state-corrupt',
    )
    assert.equal(await readFile(statePath, 'utf8'), original)
  } finally {
    await repo.remove()
  }
})

test('an oversized state file is rejected without being replaced', async () => {
  const repo = await makeRepo('state-too-large')
  try {
    const stateDir = join(repo.path, '.dsh-git-bugfix')
    const statePath = join(stateDir, 'state.json')
    await mkdir(stateDir, { recursive: true })
    const original = Buffer.alloc(32 * 1024 * 1024 + 1, 0x20)
    await writeFile(statePath, original)
    const store = new RepoStore({ ctx: {}, logger })
    await assert.rejects(
      store.ensure(repo.path),
      error => error.code === 'state-too-large',
    )
    assert.equal((await readFile(statePath)).length, original.length)
  } finally {
    await repo.remove()
  }
})

test('state directories redirected by a junction are rejected', async t => {
  const repo = await makeRepo('state-junction')
  try {
    const outside = join(repo.path, 'outside-state')
    await mkdir(outside)
    try {
      await symlink(outside, join(repo.path, '.dsh-git-bugfix'), 'junction')
    } catch (error) {
      if (error?.code === 'EPERM') {
        t.skip('Windows junction creation requires the test process to have link privileges')
        return
      }
      throw error
    }
    const store = new RepoStore({ ctx: {}, logger })
    await assert.rejects(
      store.ensure(repo.path),
      error => error.code === 'state-path-invalid',
    )
    assert.equal(existsSync(join(outside, 'state.json')), false)
  } finally {
    await repo.remove()
  }
})

test('owned branch metadata persists and old per-defect branches are recovered', async () => {
  const repo = await makeRepo('state-owned-branches')
  try {
    const stateDir = join(repo.path, '.dsh-git-bugfix')
    const statePath = join(stateDir, 'state.json')
    await mkdir(stateDir, { recursive: true })
    await writeFile(statePath, JSON.stringify({
      version: 1,
      bugs: [{
        key: 'bug-1',
        row: 1,
        id: '1',
        title: 'old',
        fix: {
          status: 'done',
          branch: 'bugfix/bug-1-a1b2c3',
          baseSha: 'base-sha',
        },
      }],
    }), 'utf8')
    const store = new RepoStore({ ctx: {}, logger })
    const record = (await store.ensure(repo.path)).record
    assert.equal(record.ownedBranches['bugfix/bug-1-a1b2c3'], 'base-sha')
    record.ownedBranches['bugfix/round-2026'] = 'round-sha'
    await store.save(record)
    const stored = JSON.parse(await readFile(statePath, 'utf8'))
    assert.equal(stored.ownedBranches['bugfix/round-2026'], 'round-sha')
  } finally {
    await repo.remove()
  }
})

/**
 * Ensure the repository has a local bug-fix skill the scanner can find.
 * @param {string} root - repository root.
 * @returns {Promise<string>} skill file path.
 */
async function writeSkill(root) {
  const directory = join(root, '.agents', 'skills', 'bug-fix-workflow')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'SKILL.md')
  await writeFile(file, [
    '---',
    'name: bug-fix-workflow',
    'description: 团队缺陷修复流程：先复现再修复并编译验证',
    '---',
    '',
    '# 缺陷修复流程',
    '',
    '1. 先阅读缺陷描述并定位代码。',
    '2. 做最小修改。',
    '3. 运行编译验证。',
  ].join('\n'), 'utf8')
  return file
}

test('clampParallel bounds user input', () => {
  assert.equal(clampParallel(undefined), 1)
  assert.equal(clampParallel(0), 1)
  assert.equal(clampParallel(3.9), 3)
  assert.equal(clampParallel(99), 8)
})

test('a repository record persists imported defects and settings', async () => {
  const repo = await makeRepo('state')
  try {
    const skillPath = await writeSkill(repo.path)
    const store = new RepoStore({ ctx: { get() {} }, logger })
    const resolved = await store.ensure(repo.path)
    assert.ok(resolved.record !== undefined)
    const record = resolved.record
    assert.equal(record.branch, 'main')
    assert.equal(record.skills.length, 1)
    assert.equal(record.skills[0].name, 'bug-fix-workflow')
    assert.equal(record.settings.skillPath, skillPath)

    const buffer = await readFile(new URL('./fixtures/bugs.xlsx', import.meta.url))
    const parsed = readBugList(buffer)
    const counts = store.importDefects(record, parsed.bugs)
    assert.equal(counts.imported, 3)
    assert.equal(record.bugs.length, 3)
    assert.equal(record.bugs[0].fix.status, 'idle')

    record.bugs[0].fix.status = 'done'
    record.bugs[0].fix.summary = '已修复价格计算'
    record.settings.parallel = 4
    record.settings.verify = true
    record.settings.baseBranch = 'main'
    await store.save(record)

    const reloaded = await new RepoStore({ ctx: { get() {} }, logger }).ensure(repo.path)
    const again = reloaded.record
    assert.equal(again.settings.parallel, 4)
    assert.equal(again.settings.verify, true)
    assert.equal(again.settings.baseBranch, 'main')
    assert.equal(again.settings.commitTemplate, '')
    assert.equal(again.settings.autoApply, true)
    assert.equal(again.bugs.length, 3)
    // Imported defects are ordered by numeric sequence ascending.
    assert.deepEqual(again.bugs.map(bug => bug.id), ['1001', '1002', '1003'])
    assert.match(again.bugs[0].title, /^【示例】示例模块/)
    assert.equal(again.bugs[0].fix.status, 'done')
    assert.equal(again.bugs[0].fix.summary, '已修复价格计算')

    // Re-importing the same list must keep the fix history of matching defects.
    const importedAgain = store.importDefects(again, parsed.bugs)
    assert.equal(importedAgain.updated, 3)
    assert.equal(again.bugs[0].fix.status, 'done')

    const view = snapshot(again)
    assert.equal(view.ok, true)
    assert.equal(view.repo.isGit, true)
    assert.equal(view.counts.done, 1)
    assert.equal(view.counts.idle, 2)
    assert.equal(view.settingsComplete, true)
    assert.equal(view.settings.baseBranch, 'main')
    assert.match(view.commitPreview, /^fix\(bug-\d+\): /)
    assert.equal(view.defaultCommitTemplate, 'fix(bug-{id}): {title}')
    assert.ok(view.branches.some(branch => branch.name === 'main' && branch.current === true))
    assert.equal(view.skills[0].selected, true)
  } finally {
    await repo.remove()
  }
})

test('an interrupted fix is reported as failed after a restart', async () => {
  const repo = await makeRepo('state-restart')
  try {
    await writeSkill(repo.path)
    const store = new RepoStore({ ctx: { get() {} }, logger })
    const record = (await store.ensure(repo.path)).record
    const buffer = await readFile(new URL('./fixtures/bugs.xlsx', import.meta.url))
    store.importDefects(record, readBugList(buffer).bugs)
    record.bugs[0].fix.status = 'running'
    await store.save(record)

    const reopened = (await new RepoStore({ ctx: { get() {} }, logger }).ensure(repo.path)).record
    assert.equal(reopened.bugs[0].fix.status, 'failed')
    assert.match(reopened.bugs[0].fix.error, /进程中断/)
  } finally {
    await repo.remove()
  }
})
