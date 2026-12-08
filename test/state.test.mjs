import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readBugList } from '../lib/xlsx.js'
import { RepoStore, clampParallel, snapshot } from '../lib/state.js'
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
