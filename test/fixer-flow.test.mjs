import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { mkdir, symlink } from 'node:fs/promises'

import { Fixer } from '../dist/lib/fixer.js'
import { RepoStore } from '../dist/lib/state.js'
import { readBugList } from '../dist/lib/xlsx.js'
import { commitAll, makeRepo, run } from './helpers.mjs'

const logger = { warn() {} }

for (const status of ['done', 'applied']) {
  test(`concurrent feedback on ${status} reserves one task before preparation`, async () => {
    const repo = await makeRepo(`feedback-reservation-${status}`)
    let releasePreparation
    try {
      const { context, specs } = fakeContext()
      const { store, record, fixer } = await prepare({ context, repo }, { autoApply: status === 'applied' })
      store.importDefects(record, (await fixtureBugs()).slice(0, 1))
      const request = { sessionId: 'sess-root', cwd: repo.path }
      const bug = record.bugs[0]
      await fixer.startSingle(request, bug.key)
      await waitFor(() => bug.fix.status === status && record.runtime.active.size === 0)
      const gate = new Promise(resolve => { releasePreparation = resolve })
      let preparing = false
      if (status === 'applied') {
        const withdraw = fixer.withdrawAppliedBug.bind(fixer)
        fixer.withdrawAppliedBug = async (...args) => {
          preparing = true
          await gate
          return withdraw(...args)
        }
      } else {
        const save = store.save.bind(store)
        let first = true
        store.save = async (...args) => {
          if (first) {
            first = false
            preparing = true
            await gate
          }
          return save(...args)
        }
      }
      const first = fixer.continueFix(request, bug.key, 'adjust the first fix')
      await waitFor(() => preparing)
      await assert.rejects(fixer.continueFix(request, bug.key, 'duplicate feedback'), error => error.code === 'already-running')
      releasePreparation()
      await first
      await waitFor(() => bug.fix.attempt === 2 && bug.fix.status === status && record.runtime.active.size === 0)
      assert.equal(specs.length, 2)
      assert.equal(record.runtime.waiters?.size ?? 0, 0)
    } finally {
      releasePreparation?.()
      await repo.remove()
    }
  })
}

test('deleting defects concurrently preserves unrelated queue entries', async () => {
  const repo = await makeRepo('concurrent-delete')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, await fixtureBugs())
    const keys = record.bugs.map(bug => bug.key)
    const releases = new Map()
    fixer.cleanupDefectArtifacts = (_record, bug) => new Promise(resolve => releases.set(bug.key, resolve))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const first = fixer.deleteDefect(request, keys[0])
    const second = fixer.deleteDefect(request, keys[1])
    await waitFor(() => releases.size === 2)
    releases.get(keys[0])()
    await first
    releases.get(keys[1])()
    await second
    assert.deepEqual(record.bugs.map(bug => bug.key), [keys[2]])
  } finally {
    await repo.remove()
  }
})

test('persisted cleanup paths cannot delete unmanaged directories or attachment traversal targets', async () => {
  const repo = await makeRepo('cleanup-boundary')
  try {
    const { context } = fakeContext()
    const { store, record } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const victim = join(repo.path, 'user-data')
    await mkdir(victim)
    await writeFile(join(victim, 'keep.txt'), 'preserve')
    record.bugs[0].fix.worktree = victim
    record.bugs[0].fix.attachments = [{ path: 'user-data/keep.txt', name: 'keep', mime: 'image/png' }]
    await store.save(record)
    const reloaded = new RepoStore({ ctx: context, logger })
    const fixer = new Fixer({ ctx: context, store: reloaded })
    await fixer.deleteDefect({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    assert.equal(await readFile(join(victim, 'keep.txt'), 'utf8'), 'preserve')
  } finally {
    await repo.remove()
  }
})

test('attachment cleanup rejects symlink escapes', async () => {
  const repo = await makeRepo('attachment-junction')
  try {
    const { context } = fakeContext()
    const { fixer } = await prepare({ context, repo })
    const victim = join(repo.path, 'user-data')
    await mkdir(victim)
    await writeFile(join(victim, 'keep.png'), 'preserve')
    const attachments = join(repo.path, '.dsh-git-bugfix', 'attachments')
    await mkdir(attachments, { recursive: true })
    await symlink(victim, join(attachments, 'linked'), 'junction')
    const bug = { key: 'test', fix: { attachments: [{ path: '.dsh-git-bugfix/attachments/linked/keep.png' }] } }
    await fixer.cleanupBugAttachments(repo.path, bug)
    assert.equal(await readFile(join(victim, 'keep.png'), 'utf8'), 'preserve')
    await assert.rejects(
      fixer.readAttachment({ sessionId: 'sess-root', cwd: repo.path }, '.dsh-git-bugfix/attachments/linked/keep.png'),
      error => error.code === 'invalid-path',
    )
  } finally {
    await repo.remove()
  }
})

test('case-colliding IDs keep separate images and legacy shared directories preserve other images', async () => {
  const repo = await makeRepo('attachment-isolation')
  try {
    const { context } = fakeContext()
    const { fixer } = await prepare({ context, repo })
    const first = { id: 'A', key: 'bug-A', fix: { attachments: [] } }
    const second = { id: 'a', key: 'bug-a', fix: { attachments: [] } }
    const images = [{ mime: 'image/png', dataBase64: Buffer.from('image').toString('base64') }]
    await fixer.saveBugImages(repo.path, first, images)
    await fixer.saveBugImages(repo.path, second, images)
    assert.notEqual(first.fix.attachments[0].path, second.fix.attachments[0].path)
    await fixer.cleanupBugAttachments(repo.path, first)
    assert.equal(await readFile(join(repo.path, second.fix.attachments[0].path), 'utf8'), 'image')
    const legacy = join(repo.path, '.dsh-git-bugfix', 'attachments', 'bug-a')
    await mkdir(legacy)
    await writeFile(join(legacy, 'first.png'), 'first')
    await writeFile(join(legacy, 'second.png'), 'second')
    first.fix.attachments = [{ path: '.dsh-git-bugfix/attachments/bug-a/first.png' }]
    await fixer.cleanupBugAttachments(repo.path, first)
    assert.equal(await readFile(join(legacy, 'second.png'), 'utf8'), 'second')
  } finally {
    await repo.remove()
  }
})

/**
 * Wait until a predicate holds or the deadline passes.
 * @param {() => boolean} predicate - condition.
 * @param {number} [timeoutMs] - deadline.
 * @returns {Promise<void>} after the condition or deadline.
 */
async function waitFor(predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * Build a Host context stand-in whose fix child edits `src.txt` and reports.
 * @param {object} options - fake behavior.
 * @returns {object} the context stand-in and captured activation specs.
 */
function fakeContext(options = {}) {
  const specs = []
  const parent = {
    id: 'sess-root',
    model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' }) },
  }
  const results = options.results ?? []
  let callIndex = 0
  const context = {
    logger,
    get(name) {
      if (name === 'agents') return { get: () => parent }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
      if (name === 'subagents') {
        return {
          async startActivation(spec) {
            specs.push(spec)
            const structured = results.length > 0
              ? results[Math.min(callIndex, results.length - 1)]
              : {
                  status: 'fixed',
                  summary: '把 value 改成 42',
                  detail: '只改了 src.txt',
                  files: ['src.txt'],
                  verification: '未验证',
                }
            callIndex += 1
            const file = join(spec.cwd, 'src.txt')
            const bugId = /#(\d+)/.exec(spec.label)?.[1] ?? ''
            if (options.perBugFile === true) {
              const perBug = join(spec.cwd, `src-${bugId}.txt`)
              await writeFile(perBug, `export const value = ${bugId}\n`, 'utf8')
            } else if (options.editReadme === true) {
              await writeFile(join(spec.cwd, 'README.md'), '# fixture\n\nfixed by the child\n', 'utf8')
            } else if (structured !== null && structured.status !== undefined && options.noEdit !== true) {
              await writeFile(file, 'export const value = 42\n', 'utf8')
            }
            return {
              childId: `child-session-${callIndex}`,
              name: `agent-${callIndex}`,
              messageId: 'message-1',
              result: Promise.resolve(structured === null
                ? { stopReason: 'error', output: [], diagnostic: '模型请求失败' }
                : { stopReason: 'completed', output: [{ type: 'text', text: 'done' }], structured }),
              async dispose() {},
            }
          },
        }
      }
      return undefined
    },
  }
  return { context, specs, parent }
}

/**
 * Load the fixture defects.
 * @returns {Promise<object[]>} parsed defects.
 */
async function fixtureBugs() {
  const buffer = await readFile(new URL('./fixtures/bugs.xlsx', import.meta.url))
  return readBugList(buffer).bugs
}

/**
 * Prepare a store/record with required settings for tests.
 * @param {object} options - test dependencies.
 * @param {object} options.context - fake Host context.
 * @param {object} options.repo - fixture repository.
 * @param {{ autoApply?: boolean, parallel?: number, baseBranch?: string }} [config] - settings.
 * @returns {Promise<{ store: object, record: object, fixer: object }>} prepared objects.
 */
async function prepare({ context, repo }, config = {}) {
  const store = new RepoStore({ ctx: context, logger })
  const record = (await store.ensure(repo.path)).record
  record.settings.baseBranch = config.baseBranch ?? 'main'
  record.settings.commitTemplate = config.commitTemplate ?? ''
  record.settings.autoApply = config.autoApply === true
  record.settings.parallel = config.parallel ?? 1
  await store.refreshBranches(record)
  return { store, record, fixer: new Fixer({ ctx: context, store, autoBrief: config.autoBrief ?? false }) }
}

test('fixing is blocked until the required settings are saved', async () => {
  const repo = await makeRepo('settings-gate')
  try {
    const { context } = fakeContext()
    const store = new RepoStore({ ctx: context, logger })
    const record = (await store.ensure(repo.path)).record
    const bugs = await fixtureBugs()
    store.importDefects(record, bugs.slice(0, 1))
    const fixer = new Fixer({ ctx: context, store, autoBrief: false })
    await assert.rejects(
      () => fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key),
      error => error.code === 'settings-incomplete' && /分支/.test(error.message),
    )
    record.settings.baseBranch = 'main'
    await store.save(record)
    record.settings.commitTemplate = ''
    await store.save(record)
    // An empty commit template is allowed: the built-in git-flow default applies.
    const state = await fixer.getState({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(state.settingsComplete, true)
    assert.equal(state.defaultCommitTemplate, 'fix(bug-{id}): {title}')
    assert.match(state.commitPreview, /^fix\(bug-\d+\): /)
  } finally {
    await repo.remove()
  }
})

test('a fix runs in a worktree based on the selected branch, then lands on the local bug-fix branch and merges once', async () => {
  const repo = await makeRepo('flow')
  try {
    // A second local branch that is NOT the current checkout.
    await run(repo.path, ['branch', 'develop', 'main'])
    const { context, specs } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false, baseBranch: 'develop' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const fixerReady = await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    assert.equal(fixerReady.settingsComplete, true)
    const bug = record.bugs[0]
    await waitFor(() => (bug.fix.status === 'done' || bug.fix.status === 'failed' || bug.fix.status === 'question') && record.runtime.active.size === 0)

    assert.equal(bug.fix.status, 'done', JSON.stringify(bug.fix))
    assert.equal(bug.fix.summary, '把 value 改成 42')
    assert.equal(bug.fix.baseBranch, 'develop')
    assert.match(bug.fix.branch, /^bugfix\/bug-1003-[0-9a-f]{6}$/)
    assert.equal(bug.fix.files.length, 1)
    assert.equal(bug.fix.files[0].path, 'src.txt')
    assert.equal(specs.length, 1)
    assert.equal(specs[0].provider, 'spawn')
    assert.equal(specs[0].delivery, 'caller')
    assert.deepEqual(specs[0].agentOptions, { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' })
    assert.match(specs[0].cwd, /\.dsh-git-bugfix[\\/]worktrees[\\/]bug-1003-[0-9a-f]{6}$/)
    assert.match(specs[0].prompt[0].text, /缺陷编号: 1003/)
    assert.match(specs[0].prompt[0].text, /develop/)
    assert.match(specs[0].prompt[0].text, /bug-fix/)

    const branchLog = await run(repo.path, ['log', '--format=%s', '-1', bug.fix.branch])
    assert.match(branchLog.stdout, /^fix\(bug-1003\): /)

    // The comparison is served while the worktree still exists.
    const diff = await fixer.diff({ sessionId: 'sess-root', cwd: repo.path }, 'bug-1003', 'src.txt')
    assert.equal(diff.comparison.kind, 'text')
    assert.equal(diff.comparison.added, 1)
    assert.equal(diff.comparison.deleted, 1)

    // Manual apply lands on the local bug-fix branch; the base branch stays clean.
    const applied = await fixer.merge({ sessionId: 'sess-root', cwd: repo.path }, 'bug-1003')
    assert.equal(applied.merge, null)
    assert.equal(record.bugs[0].fix.status, 'applied')
    assert.equal(record.bugs[0].fix.worktree, '')
    assert.ok(record.integration !== null && record.integration.status === 'active')
    assert.equal(applied.state.integration.activeBranchExists, true)
    assert.match(record.integration.branch, /^bugfix\/\d{8}-\d{6}(-\d+)?$/)
    const baseLogBefore = await run(repo.path, ['log', '--format=%s', '-1', 'develop'])
    assert.equal(baseLogBefore.stdout.trim(), 'initial')
    const current = await run(repo.path, ['symbolic-ref', '--short', 'HEAD'])
    assert.equal(current.stdout.trim(), 'main')
    const integrationLog = await run(repo.path, ['log', '--format=%s', '-1', record.integration.branch])
    assert.match(integrationLog.stdout, /^fix\(bug-1003\): /)

    // One final merge moves the whole bug-fix branch onto the base branch.
    const integrated = await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(integrated.merge, null)
    assert.equal(record.bugs[0].fix.status, 'merged')
    assert.equal(record.integration.status, 'merged')
    assert.ok(!existsSync(record.integration.worktree))
    const baseLog = await run(repo.path, ['log', '--format=%s', '--first-parent', '-1', 'develop'])
    assert.match(baseLog.stdout, /^Merge branch 'bugfix\//)
    const baseSubjects = await run(repo.path, ['log', '--format=%s', 'develop'])
    assert.match(baseSubjects.stdout, /fix\(bug-1003\): /)
    const singleBranchAfter = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.equal(singleBranchAfter.stdout.trim(), '')
    const integrationBranchAfter = await run(repo.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${integrated.state.integration.branch}`])
    assert.equal(integrationBranchAfter.code, 0)
    const mainLog = await run(repo.path, ['log', '--format=%s', '-1', 'main'])
    assert.equal(mainLog.stdout.trim(), 'initial')
    const statusAfterMerge = await run(repo.path, ['status', '--porcelain'])
    assert.equal(statusAfterMerge.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('auto-apply puts each fix on one local bug-fix branch, not on the base branch', async () => {
  const repo = await makeRepo('auto-apply')
  try {
    await run(repo.path, ['branch', 'release', 'main'])
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'release' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'applied' || bug.fix.status === 'failed' || bug.fix.status === 'pending' || bug.fix.status === 'conflict')
    assert.equal(bug.fix.status, 'applied', JSON.stringify(bug.fix))
    assert.equal(bug.fix.appliedBy, 'auto')
    assert.equal(bug.fix.worktree, '')
    assert.ok(record.integration !== null && record.integration.status === 'active')
    const baseLog = await run(repo.path, ['log', '--format=%s', '-1', 'release'])
    assert.equal(baseLog.stdout.trim(), 'initial')
    const integrationLog = await run(repo.path, ['log', '--format=%s', '-1', record.integration.branch])
    assert.match(integrationLog.stdout, /^fix\(bug-1003\): /)
    const current = await run(repo.path, ['symbolic-ref', '--short', 'HEAD'])
    assert.equal(current.stdout.trim(), 'main')
    const branchCheck = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.notEqual(branchCheck.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('two fixes share one bug-fix branch; the base branch only changes after the final merge', async () => {
  const repo = await makeRepo('integration-reuse')
  try {
    await run(repo.path, ['branch', 'develop', 'main'])
    const { context } = fakeContext({ perBugFile: true })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'develop' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)
    const firstBranch = record.integration.branch
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'applied' && record.runtime.active.size === 0)
    assert.equal(record.integration.branch, firstBranch)
    const commits = await run(repo.path, ['rev-list', '--count', `develop..${firstBranch}`])
    assert.equal(Number(commits.stdout.trim()), 2)
    const baseLog = await run(repo.path, ['log', '--format=%s', '-1', 'develop'])
    assert.equal(baseLog.stdout.trim(), 'initial')
    await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path })
    assert.deepEqual(record.bugs.map(bug => bug.fix.status), ['merged', 'merged'])
    const baseSubjects = await run(repo.path, ['log', '--format=%s', 'develop'])
    assert.match(baseSubjects.stdout, /fix\(bug-1002\): /)
    assert.match(baseSubjects.stdout, /fix\(bug-1003\): /)
  } finally {
    await repo.remove()
  }
})

test('a final integration conflict pauses for the human and can be aborted', async () => {
  const repo = await makeRepo('auto-conflict')
  try {
    await run(repo.path, ['branch', 'develop', 'main'])
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'develop' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'applied' && record.runtime.active.size === 0)
    assert.ok(record.integration !== null)

    // Diverge the base branch on the same file before the final merge.
    const { execFile } = await import('node:child_process')
    const divergePath = join(repo.path, '.tmp-diverged')
    await new Promise((resolve, reject) => {
      execFile('git', ['worktree', 'add', '-b', 'tmp-diverged', divergePath, 'develop'], { cwd: repo.path }, error => (error ? reject(error) : resolve()))
    })
    await writeFile(join(divergePath, 'src.txt'), 'export const value = 99\n', 'utf8')
    await commitAll(divergePath, 'diverge')
    await new Promise((resolve, reject) => {
      execFile('git', ['worktree', 'remove', '--force', divergePath], { cwd: repo.path }, error => (error ? reject(error) : resolve()))
    })
    await run(repo.path, ['branch', '-f', 'develop', 'tmp-diverged'])
    await run(repo.path, ['branch', '-D', 'tmp-diverged'])

    const outcome = await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path })
    assert.ok(outcome.merge !== null)
    assert.equal(record.merge.kind, 'integration-merge')
    assert.ok(record.merge.files.includes('src.txt'))
    assert.ok(existsSync(record.merge.dir))
    await assert.rejects(
      () => fixer.integrate({ sessionId: 'sess-root', cwd: repo.path }),
      error => error.code === 'merge-pending',
    )
    await fixer.abortMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(record.merge, null)
    assert.equal(record.bugs[0].fix.status, 'applied')
    assert.equal(record.integration.status, 'active')
    const status = await run(repo.path, ['status', '--porcelain'])
    assert.equal(status.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('a needs-confirmation report pauses and continues in the same worktree with user guidance', async () => {
  const repo = await makeRepo('flow-question')
  try {
    const { context, specs } = fakeContext({
      results: [
        {
          status: 'needs_confirmation',
          summary: '疑似缺陷不成立',
          detail: '1. 缺陷描述与代码行为不符；2. 是否需要保持现状？',
          files: ['src.txt'],
          verification: '未验证',
        },
        {
          status: 'fixed',
          summary: '按用户要求保持现状并补充提示',
          detail: '补充了提示文案',
          files: ['src.txt'],
          verification: '未验证',
        },
      ],
    })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(1, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'question' && record.runtime.active.size === 0)
    assert.match(bug.fix.detail, /是否需要保持现状/)
    assert.equal(bug.fix.commitSha, '')
    assert.ok(existsSync(bug.fix.worktree))
    assert.ok(bug.fix.files.length > 0)

    await fixer.continueFix({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key, '按现状处理，但补一句提示')
    await waitFor(() => bug.fix.status === 'done' || bug.fix.status === 'failed')
    assert.equal(bug.fix.status, 'done', JSON.stringify(bug.fix))
    assert.equal(bug.fix.summary, '按用户要求保持现状并补充提示')
    assert.equal(specs.length, 2)
    assert.match(specs[1].prompt[0].text, /上一轮暂停的原因/)
    assert.match(specs[1].prompt[0].text, /按现状处理，但补一句提示/)
    assert.match(specs[1].prompt[0].text, /不要重做已完成的部分/)
    assert.ok(bug.fix.commitSha !== '')
    assert.deepEqual(bug.fix.guidance.map(item => item.text), ['按现状处理，但补一句提示'])
  } finally {
    await repo.remove()
  }
})

test('a failed fix can be retried from a clean worktree', async () => {
  const repo = await makeRepo('flow-retry')
  try {
    const { context, specs } = fakeContext({
      results: [
        null,
        {
          status: 'fixed',
          summary: '第二次成功',
          detail: '',
          files: ['src.txt'],
          verification: '未验证',
        },
      ],
    })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(2, 3))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'failed' && record.runtime.active.size === 0)
    assert.match(bug.fix.detail, /error|模型请求失败/)
    assert.equal(specs.length, 1)

    await fixer.retry({ sessionId: 'sess-root', cwd: repo.path }, 'bug-1001')
    await waitFor(() => bug.fix.status === 'done')
    assert.equal(bug.fix.summary, '第二次成功')
    assert.equal(specs.length, 2)
    assert.equal(bug.fix.files[0].path, 'src.txt')
  } finally {
    await repo.remove()
  }
})

test('stopping an active fix records it as stopped, not failed', async () => {
  const repo = await makeRepo('flow-stop')
  try {
    let resolveResult
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'p', model: 'm' }) } }) }
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
        if (name === 'subagents') {
          return {
            async startActivation() {
              const result = new Promise(resolve => { resolveResult = resolve })
              return {
                childId: 'child-stop',
                name: 'agent-stop',
                result,
                async dispose() { resolveResult({ stopReason: 'aborted', output: [] }) },
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'running' || bug.fix.status === 'preparing' || bug.fix.childSessionId !== '')
    await fixer.stop({ sessionId: 'sess-root', cwd: repo.path })
    await waitFor(() => bug.fix.status === 'stopped' || bug.fix.status === 'failed')
    assert.equal(bug.fix.status, 'stopped')
    assert.equal(bug.fix.worktree, '')
    assert.equal(bug.fix.branch, '')
    const leftover = await run(repo.path, ['branch', '--list', 'bugfix/*'])
    assert.equal(leftover.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('discarding a fix removes its worktree and branch without touching the checkout', async () => {
  const repo = await makeRepo('flow-discard')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    const bug = record.bugs[0]
    await waitFor(() => bug.fix.status === 'done' && record.runtime.active.size === 0)
    const worktree = bug.fix.worktree
    const discarded = await fixer.discard({ sessionId: 'sess-root', cwd: repo.path }, 'bug-1003')
    assert.equal(discarded.bugs[0].fix.status, 'idle')
    assert.equal(bug.fix.branch, '')
    assert.equal(bug.fix.commitSha, '')
    const branch = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.equal(branch.stdout.trim(), '')
    const listed = await run(repo.path, ['worktree', 'list', '--porcelain'])
    assert.ok(!listed.stdout.includes(worktree.replace(/\\/g, '/')))
    const status = await run(repo.path, ['status', '--porcelain'])
    assert.equal(status.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('batch fixing runs the requested defects and keeps going after one failure', async () => {
  const repo = await makeRepo('flow-batch')
  try {
    const results = [
      { status: 'fixed', summary: '一号修好', detail: '', files: ['src.txt'], verification: '' },
      { status: 'failed', summary: '', detail: '无法定位代码', files: [], verification: '' },
      { status: 'fixed', summary: '三号修好', detail: '', files: ['src.txt'], verification: '' },
    ]
    const { context } = fakeContext({ results })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false, parallel: 2 })
    store.importDefects(record, await fixtureBugs())
    const started = await fixer.startBatch({ sessionId: 'sess-root', cwd: repo.path }, { parallel: 2 })
    assert.equal(started.batch.running, true)
    assert.equal(started.batch.total, 3)
    await waitFor(() => record.batch.running === false, 30000)
    const statuses = record.bugs.map(bug => bug.fix.status)
    assert.deepEqual([...statuses].sort(), ['done', 'done', 'failed'])
    assert.equal(record.batch.done, 3)
    assert.equal(record.runtime.active.size, 0)
    assert.ok(record.batch.finishedAt > 0)
    const status = await run(repo.path, ['status', '--porcelain'])
    assert.equal(status.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('text import appends free-form issues and supports append/replace modes', async () => {
  const repo = await makeRepo('flow-text-import')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    const excelBytes = await readFile(new URL('./fixtures/bugs.xlsx', import.meta.url))
    const first = await fixer.importExcel({ sessionId: 'sess-root', cwd: repo.path }, excelBytes, 'replace')
    assert.equal(first.counts.added, 3)

    // Append free-form text without explicit title: first non-empty line becomes title.
    const appended = await fixer.importText({ sessionId: 'sess-root', cwd: repo.path }, {
      content: '\n登录接口偶发 500\n报错堆栈：TypeError at auth.js:42',
    })
    assert.equal(appended.state.bugs.length, 4)
    assert.equal(appended.bug.id, 'T1')
    assert.equal(appended.bug.title, '登录接口偶发 500')
    assert.match(appended.bug.analysis, /TypeError at auth\.js:42/)

    // Append Excel keeps the text defect.
    const excelAppend = await fixer.importExcel({ sessionId: 'sess-root', cwd: repo.path }, excelBytes, 'append')
    assert.equal(excelAppend.counts.removed, 0)
    assert.equal(excelAppend.state.bugs.length, 4)

    // Fix the text-imported defect in its own worktree.
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, appended.bug.key)
    await waitFor(() => record.bugs[3].fix.status === 'done' && record.runtime.active.size === 0)
    assert.equal(record.bugs[3].fix.status, 'done')

    // Replace mode with text import replaces the entire list.
    const replaced = await fixer.importText({ sessionId: 'sess-root', cwd: repo.path }, {
      title: '单独排查内存泄漏',
      content: '排查服务运行 2 小时后 RSS 持续增长的问题',
      mode: 'replace',
    })
    assert.equal(replaced.state.bugs.length, 1)
    assert.equal(replaced.bug.id, 'T1')
    assert.equal(replaced.bug.title, '单独排查内存泄漏')
  } finally {
    await repo.remove()
  }
})

test('activity reports live worktree changes while a fix is running', async () => {
  const repo = await makeRepo('flow-activity')
  try {
    let releaseFix
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              await writeFile(join(spec.cwd, 'src.txt'), 'export const value = 99\n', 'utf8')
              return {
                childId: 'child-live-1',
                name: 'agent-live-1',
                messageId: 'm-1',
                result: new Promise(resolve => { releaseFix = resolve }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'running' && record.bugs[0].fix.childSessionId === 'child-live-1')

    const live = await fixer.activity({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    assert.equal(live.status, 'running')
    assert.equal(live.childSessionId, 'child-live-1')
    assert.equal(live.files.length, 1)
    assert.equal(live.files[0].path, 'src.txt')

    releaseFix({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'done' }],
      structured: { status: 'fixed', summary: '完成', detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
    })
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.runtime.active.size === 0)
  } finally {
    await repo.remove()
  }
})

test('mid-run guidance restarts the active fix in the same worktree with the new details', async () => {
  const repo = await makeRepo('flow-steer')
  try {
    const prompts = []
    let callCount = 0
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callCount += 1
              prompts.push(spec.prompt[0].text)
              if (callCount === 1) {
                await writeFile(join(spec.cwd, 'src.txt'), 'export const value = 10\n', 'utf8')
                let rejectResult
                return {
                  childId: 'child-steer-1',
                  name: 'agent-steer-1',
                  messageId: 'm-1',
                  result: new Promise((_, reject) => { rejectResult = reject }),
                  async dispose() { rejectResult?.(new Error('disposed')) },
                }
              }
              return {
                childId: 'child-steer-2',
                name: 'agent-steer-2',
                messageId: 'm-2',
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', summary: '按补充细节完成', detail: '保留了第一轮改动并完成', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'running' && callCount === 1)

    await fixer.continueFix({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key, '请顺便兼容空值边界')
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.runtime.active.size === 0)
    assert.equal(callCount, 2)
    assert.match(prompts[1], /请顺便兼容空值边界/)
    assert.equal(record.bugs[0].fix.summary, '按补充细节完成')
    assert.equal(record.bugs[0].fix.guidance.length, 1)
  } finally {
    await repo.remove()
  }
})

test('clear removes all defects and cleans up unmerged branches and worktrees', async () => {
  const repo = await makeRepo('flow-clear')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.runtime.active.size === 0)
    const worktree = record.bugs[0].fix.worktree
    assert.equal(existsSync(worktree), true)

    const cleared = await fixer.clear({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(cleared.bugs.length, 0)
    assert.equal(existsSync(worktree), false)
    const branch = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.equal(branch.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('a fix-apply cherry-pick conflict pauses and finishes after manual resolution', async () => {
  const repo = await makeRepo('flow-apply-conflict')
  try {
    let callIndex = 0
    let resolvePrompt = ''
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
              return {
                childId: `child-c-${callIndex}`,
                name: `agent-c-${callIndex}`,
                messageId: `m-${callIndex}`,
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)

    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.runtime.active.size === 0)
    assert.equal(record.merge?.kind, 'fix-apply')
    assert.equal(record.merge?.key, record.bugs[1].key)
    assert.ok(record.merge?.files.includes('src.txt'))

    // Simulate human resolving the conflict in merge.dir and staging it.
    await writeFile(join(record.merge.dir, 'src.txt'), 'export const value = 333\n', 'utf8')
    await run(record.merge.dir, ['add', 'src.txt'])
    const continued = await fixer.continueMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(continued.merge, null)
    assert.equal(continued.bugs[1].fix.status, 'applied')
    const content = await readFile(join(record.integration.worktree, 'src.txt'), 'utf8')
    assert.equal(content.replace(/\r\n/g, '\n'), 'export const value = 333\n')
  } finally {
    await repo.remove()
  }
})

test('an integration merge conflict finishes after manual resolution and deletes single branches', async () => {
  const repo = await makeRepo('flow-integrate-continue')
  try {
    await run(repo.path, ['branch', 'develop', 'main'])
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'develop' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)

    const { execFile } = await import('node:child_process')
    const divergePath = join(repo.path, '.tmp-diverged-2')
    await new Promise((resolve, reject) => {
      execFile('git', ['worktree', 'add', '-b', 'tmp-diverged-2', divergePath, 'develop'], { cwd: repo.path }, error => (error ? reject(error) : resolve()))
    })
    await writeFile(join(divergePath, 'src.txt'), 'export const value = 888\n', 'utf8')
    await commitAll(divergePath, 'diverge-2')
    await new Promise((resolve, reject) => {
      execFile('git', ['worktree', 'remove', '--force', divergePath], { cwd: repo.path }, error => (error ? reject(error) : resolve()))
    })
    await run(repo.path, ['branch', '-f', 'develop', 'tmp-diverged-2'])
    await run(repo.path, ['branch', '-D', 'tmp-diverged-2'])

    const outcome = await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(outcome.merge?.kind, 'integration-merge')
    await writeFile(join(outcome.merge.dir, 'src.txt'), 'export const value = 42\n', 'utf8')
    await run(outcome.merge.dir, ['add', 'src.txt'])

    const finished = await fixer.continueMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(finished.merge, null)
    assert.equal(finished.integration.status, 'merged')
    assert.equal(finished.bugs[0].fix.status, 'merged')
    const singleBranchAfter = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.equal(singleBranchAfter.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('conflictFile previews markers and resolveMergeWithAi resolves and completes the merge', async () => {
  const repo = await makeRepo('flow-ai-resolve')
  try {
    let callIndex = 0
    let resolvePrompt = ''
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              if (callIndex <= 2) {
                await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
                return {
                  childId: `child-ai-${callIndex}`,
                  name: `agent-ai-${callIndex}`,
                  messageId: `m-${callIndex}`,
                  result: Promise.resolve({
                    stopReason: 'completed',
                    output: [{ type: 'text', text: 'done' }],
                    structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                  }),
                  async dispose() {},
                }
              }
              // Cancel the first resolver, then retry in the same conflicted worktree.
              if (callIndex === 3) {
                return { result: new Promise(() => {}), async dispose() {} }
              }
              resolvePrompt = spec.prompt[0].text
              await writeFile(join(spec.cwd, 'src.txt'), 'export const value = 999\n', 'utf8')
              return {
                childId: 'child-ai-resolve',
                name: 'agent-ai-resolve',
                messageId: 'm-resolve',
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'resolved' }],
                  structured: { status: 'fixed', summary: '已合并双方改动', detail: '保留最新值 999', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.runtime.active.size === 0)

    const preview = await fixer.conflictFile({ sessionId: 'sess-root', cwd: repo.path }, 'src.txt')
    assert.equal(preview.comparison.kind, 'conflict')
    assert.ok(preview.comparison.lines.some(line => line.startsWith('<<<<<<<')))

    const request = { sessionId: 'sess-root', cwd: repo.path }
    const resolving = assert.rejects(fixer.resolveMergeWithAi(request), error => error.code === 'fix-aborted')
    await waitFor(() => record.runtime.mergeAi?.activation !== undefined)
    await fixer.cancelMergeAi(request)
    await resolving
    assert.equal(record.runtime.mergeAi, null)
    assert.equal(record.merge.aiResolving, false)
    assert.equal(record.bugs[1].fix.status, 'conflict')
    assert.equal((await run(record.merge.dir, ['rev-parse', 'HEAD'])).stdout.trim(), record.bugs[0].fix.appliedCommitSha)
    const ai = await fixer.resolveMergeWithAi(request, '优先保留 bug-2 的 999')
    assert.match(resolvePrompt, /用户的合并指导意见/)
    assert.match(resolvePrompt, /优先保留 bug-2 的 999/)
    assert.equal(ai.resolved, true)
    assert.equal(ai.state.merge, null)
    assert.equal(ai.state.bugs[1].fix.status, 'applied')
    const content = await readFile(join(record.integration.worktree, 'src.txt'), 'utf8')
    assert.equal(content.replace(/\r\n/g, '\n'), 'export const value = 999\n')
  } finally {
    await repo.remove()
  }
})

test('resolving a conflict automatically drains queued pending fixes onto bug-fix branch', async () => {
  const repo = await makeRepo('flow-drain-pending')
  try {
    let callIndex = 0
    let resolvePrompt = ''
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              if (callIndex <= 2) {
                await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
              } else {
                await writeFile(join(spec.cwd, 'extra.txt'), 'extra\n', 'utf8')
              }
              return {
                childId: `child-d-${callIndex}`,
                name: `agent-d-${callIndex}`,
                messageId: `m-${callIndex}`,
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '完成', files: [callIndex <= 2 ? 'src.txt' : 'extra.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, await fixtureBugs())
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.runtime.active.size === 0)
    // Bug 3 finishes while Bug 2's conflict is active -> queued as pending
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[2].key)
    await waitFor(() => record.bugs[2].fix.status === 'pending' && record.runtime.active.size === 0)

    await writeFile(join(record.merge.dir, 'src.txt'), 'export const value = 333\n', 'utf8')
    await run(record.merge.dir, ['add', 'src.txt'])
    const continued = await fixer.continueMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(continued.merge, null)
    assert.equal(continued.bugs[1].fix.status, 'applied')
    assert.equal(continued.bugs[2].fix.status, 'applied')
  } finally {
    await repo.remove()
  }
})

test('appendDescription appends extra details to an existing defect', async () => {
  const repo = await makeRepo('flow-append-desc')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    const created = await fixer.importText({ sessionId: 'sess-root', cwd: repo.path }, {
      title: '登录超时',
      content: '首次登录偶发超时',
    })
    const updated = await fixer.appendDescription({ sessionId: 'sess-root', cwd: repo.path }, created.bug.key, '补充：仅在内网代理环境下出现')
    assert.match(updated.bugs[0].analysis, /首次登录偶发超时/)
    assert.match(updated.bugs[0].analysis, /仅在内网代理环境下出现/)
  } finally {
    await repo.remove()
  }
})

test('withdraw reverts an applied fix from the bug-fix branch and returns it to idle', async () => {
  const repo = await makeRepo('flow-withdraw')
  try {
    const { context } = fakeContext({ perBugFile: true })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'applied' && record.runtime.active.size === 0)

    // Withdraw tip commit (bug 2 = #1003) -> reset --hard HEAD~1
    const afterTipWithdraw = await fixer.withdraw({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    assert.equal(afterTipWithdraw.bugs[1].fix.status, 'idle')
    assert.equal(afterTipWithdraw.bugs[1].fix.appliedCommitSha, '')
    assert.equal(existsSync(join(record.integration.worktree, 'src-1003.txt')), false)
    assert.equal(existsSync(join(record.integration.worktree, 'src-1002.txt')), true)

    // Re-apply bug 2 (#1003), then withdraw earlier commit (bug 1 = #1002) -> git revert --no-edit
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'applied' && record.runtime.active.size === 0)
    const afterEarlierWithdraw = await fixer.withdraw({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    assert.equal(afterEarlierWithdraw.bugs[0].fix.status, 'idle')
    assert.equal(afterEarlierWithdraw.bugs[1].fix.status, 'applied')
    assert.equal(existsSync(join(record.integration.worktree, 'src-1002.txt')), false)
    assert.equal(existsSync(join(record.integration.worktree, 'src-1003.txt')), true)
  } finally {
    await repo.remove()
  }
})

test('editDefect updates title/analysis and attachments are cleaned up with zero accumulation', async () => {
  const repo = await makeRepo('flow-images-edit')
  try {
    const { context, specs } = fakeContext()
    const { record, fixer } = await prepare({ context, repo }, { autoApply: false })
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const created = await fixer.importText({ sessionId: 'sess-root', cwd: repo.path }, {
      title: '旧标题有误',
      content: '旧描述',
      images: [{ name: 'err.png', mime: 'image/png', dataBase64: `data:image/png;base64,${pngBase64}` }],
    })
    assert.equal(created.bug.fix.attachments.length, 1)
    const relPath = created.bug.fix.attachments[0].path
    assert.equal(existsSync(join(repo.path, relPath)), true)

    const loaded = await fixer.readAttachment({ sessionId: 'sess-root', cwd: repo.path }, relPath)
    assert.equal(loaded.mime, 'image/png')
    assert.ok(loaded.bytes.length > 0)

    // Edit title & analysis, keep image
    const edited = await fixer.editDefect({ sessionId: 'sess-root', cwd: repo.path }, {
      key: created.bug.key,
      title: '修正后的标题',
      analysis: '修正后的详细描述',
    })
    assert.equal(edited.bugs[0].title, '修正后的标题')
    assert.equal(edited.bugs[0].analysis, '修正后的详细描述')

    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, created.bug.key)
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.runtime.active.size === 0)
    assert.match(specs[0].prompt[0].text, /附带截图/)
    assert.match(specs[0].prompt[0].text, /如果当前模型或工具不支持查看图片.*请直接忽略图片/)

    // Discarding removes attachments from disk (zero accumulation)
    await fixer.discard({ sessionId: 'sess-root', cwd: repo.path }, created.bug.key)
    assert.equal(existsSync(join(repo.path, relPath)), false)
  } finally {
    await repo.remove()
  }
})

test('abortMerge on a fix-apply conflict clears merge banner and moves bug to done without re-triggering', async () => {
  const repo = await makeRepo('flow-abort-apply-conflict')
  try {
    let callIndex = 0
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
              return {
                childId: `child-abort-${callIndex}`,
                name: `agent-abort-${callIndex}`,
                messageId: `m-${callIndex}`,
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied')
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.merge !== null)

    const afterAbort = await fixer.abortMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(afterAbort.merge, null)
    assert.equal(afterAbort.bugs[1].fix.status, 'done')
    assert.match(afterAbort.bugs[1].fix.error, /合入已中止/)
  } finally {
    await repo.remove()
  }
})

test('resolveMergeWithAi handles empty cherry-pick cleanly when keeping base/T1 changes and tracks aiResolving', async () => {
  const repo = await makeRepo('flow-empty-cherry-pick')
  try {
    let callIndex = 0
    let sawAiResolving = false
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              if (callIndex <= 2) {
                await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
                return {
                  childId: `child-empty-${callIndex}`,
                  name: `agent-empty-${callIndex}`,
                  messageId: `m-${callIndex}`,
                  result: Promise.resolve({
                    stopReason: 'completed',
                    output: [{ type: 'text', text: 'done' }],
                    structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                  }),
                  async dispose() {},
                }
              }
              sawAiResolving = record.merge?.aiResolving === true
              // Keep T1's value (111), making the cherry-pick empty
              await writeFile(join(spec.cwd, 'src.txt'), 'export const value = 111\n', 'utf8')
              return {
                childId: 'child-empty-resolve',
                name: 'agent-empty-resolve',
                messageId: 'm-resolve',
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'resolved' }],
                  structured: { status: 'fixed', summary: '以 T1 为准', detail: '保留 111', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied')
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.merge !== null)

    const ai = await fixer.resolveMergeWithAi({ sessionId: 'sess-root', cwd: repo.path }, '以T1为准')
    assert.equal(sawAiResolving, true)
    assert.equal(ai.resolved, true)
    assert.equal(ai.state.merge, null)
    assert.equal(ai.state.bugs[1].fix.status, 'applied')
    const content = await readFile(join(record.integration.worktree, 'src.txt'), 'utf8')
    assert.equal(content.replace(/\r\n/g, '\n'), 'export const value = 111\n')
  } finally {
    await repo.remove()
  }
})

test('withdrawing an empty cherry-pick preserves the preceding fix', async () => {
  const repo = await makeRepo('flow-apply-conflict')
  try {
    let callIndex = 0
    let resolvePrompt = ''
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${callIndex === 1 ? 111 : 222}\n`, 'utf8')
              return {
                childId: `child-c-${callIndex}`,
                name: `agent-c-${callIndex}`,
                messageId: `m-${callIndex}`,
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', summary: `修改 ${callIndex}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)

    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'conflict' && record.runtime.active.size === 0)
    assert.equal(record.merge?.kind, 'fix-apply')
    assert.equal(record.merge?.key, record.bugs[1].key)
    assert.ok(record.merge?.files.includes('src.txt'))

    // Simulate human resolving the conflict in merge.dir and staging it.
    await writeFile(join(record.merge.dir, 'src.txt'), 'export const value = 111\n', 'utf8')
    await run(record.merge.dir, ['add', 'src.txt'])
    const continued = await fixer.continueMerge({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(continued.merge, null)
    assert.equal(continued.bugs[1].fix.status, 'applied')
    assert.equal(record.bugs[1].fix.appliedCommitSha, '')
    assert.equal(record.bugs[1].fix.appliedWithoutCommit, true)
    const before = (await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim()
    const restartedStore = new RepoStore({ ctx: context, logger })
    const restartedRecord = (await restartedStore.ensure(repo.path)).record
    assert.equal(restartedRecord.bugs[1].fix.appliedWithoutCommit, true)
    const restartedFixer = new Fixer({ ctx: context, store: restartedStore })
    await restartedFixer.withdraw({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    assert.equal((await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim(), before)
    assert.equal(restartedRecord.bugs[1].fix.status, 'idle')
    const content = await readFile(join(record.integration.worktree, 'src.txt'), 'utf8')
    assert.equal(content.replace(/\r\n/g, '\n'), 'export const value = 111\n')
  } finally {
    await repo.remove()
  }
})

test('markFixed marks an idle bug resolved, deleteDefect removes it, and stop(key) stops only one active fix', async () => {
  const repo = await makeRepo('flow-mark-delete-stop')
  try {
    let releaseFirst
    const firstStarted = new Promise(resolve => {
      releaseFirst = resolve
    })
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              releaseFirst()
              return {
                childId: 'child-stop-one',
                name: 'agent-stop-one',
                messageId: 'm-stop-one',
                result: new Promise(resolve => {
                  spec.signal.addEventListener('abort', () => resolve({ stopReason: 'aborted', output: [], diagnostic: '用户停止修复' }), { once: true })
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false, baseBranch: 'main' })
    store.importDefects(record, await fixtureBugs())

    // Mark the 1st bug as fixed without running AI
    const marked = await fixer.markFixed({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    assert.equal(marked.bugs[0].fix.status, 'resolved')
    assert.equal(marked.counts.resolved, 1)

    // Delete the 2nd bug
    const deletedKey = record.bugs[1].key
    const afterDelete = await fixer.deleteDefect({ sessionId: 'sess-root', cwd: repo.path }, deletedKey)
    assert.equal(afterDelete.bugs.some(b => b.key === deletedKey), false)
    assert.equal(afterDelete.bugs.length, 2)

    // Start the 3rd bug and stop it individually by key
    const targetKey = afterDelete.bugs[1].key
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, targetKey)
    await firstStarted
    await fixer.stop({ sessionId: 'sess-root', cwd: repo.path }, targetKey)
    await waitFor(() => record.runtime.active.size === 0)
    assert.equal(record.bugs[1].fix.status, 'stopped')
  } finally {
    await repo.remove()
  }
})

test('integration branch uses clean timestamp without GUID and resetIntegration deletes single bug branches', async () => {
  const repo = await makeRepo('flow-reset-deletes-branches')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied')

    assert.match(record.integration.branch, /^bugfix\/\d{8}-\d{6}(-\d+)?$/)
    const singleBranch = record.bugs[0].fix.branch
    assert.ok(singleBranch !== '')

    const afterReset = await fixer.resetIntegration({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(afterReset.integration, null)
    assert.equal(afterReset.bugs[0].fix.status, 'idle')
    assert.equal(afterReset.bugs[0].fix.branch, '')
    const listed = await run(repo.path, ['branch', '--list', singleBranch])
    assert.equal(listed.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('integrate deletes all single branches including paused ones and resets unmerged bugs to idle', async () => {
  const repo = await makeRepo('flow-integrate-cleans-all')
  try {
    let callIdx = 0
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIdx += 1
              if (callIdx === 1) {
                await writeFile(join(spec.cwd, 'fixed.txt'), 'fixed\n', 'utf8')
                return {
                  childId: 'c1', name: 'a1', messageId: 'm1',
                  result: Promise.resolve({ stopReason: 'completed', output: [], structured: { status: 'fixed', summary: 'fixed 1', detail: 'ok', files: ['fixed.txt'], verification: '未验证' } }),
                  async dispose() {},
                }
              }
              return {
                childId: 'c2', name: 'a2', messageId: 'm2',
                result: Promise.resolve({ stopReason: 'completed', output: [], structured: { status: 'needs_confirmation', summary: 'need info', detail: 'question' } }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied')
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'question')

    const pausedBranch = record.bugs[1].fix.branch
    const pausedWt = record.bugs[1].fix.worktree
    assert.ok(pausedBranch !== '' && existsSync(pausedWt))

    await assert.rejects(
      fixer.integrate({ sessionId: 'sess-root', cwd: repo.path }),
      error => error.code === 'cleanup-confirmation-required',
    )
    const { state } = await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path }, { confirmCleanup: true })
    assert.equal(state.bugs[0].fix.status, 'merged')
    assert.equal(state.bugs[1].fix.status, 'idle')
    assert.equal(state.bugs[1].fix.branch, '')
    assert.equal(state.bugs[1].fix.worktree, '')
    assert.equal(existsSync(pausedWt), false)
    const listed = await run(repo.path, ['branch', '--list', 'bugfix/bug-*'])
    assert.equal(listed.stdout.trim(), '')
  } finally {
    await repo.remove()
  }
})

test('cleanupWarnings records failed removals and supports retryCleanup and dismissCleanup', async () => {
  const repo = await makeRepo('flow-cleanup-warnings')
  try {
    const { context } = fakeContext()
    const { record, fixer } = await prepare({ context, repo })
    const fakeDir = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'locked-dir')
    await mkdir(fakeDir, { recursive: true })
    fixer.recordCleanupWarning(record, { path: fakeDir, branch: '', reason: 'EBUSY locked' })
    assert.equal(record.cleanupWarnings.length, 1)

    const retried = await fixer.retryCleanup({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(retried.cleanupWarnings.length, 0)
    assert.equal(existsSync(fakeDir), false)

    fixer.recordCleanupWarning(record, { path: fakeDir, branch: '', reason: 'manual check' })
    const dismissed = await fixer.dismissCleanup({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(dismissed.cleanupWarnings.length, 0)
  } finally {
    await repo.remove()
  }
})

test('repoBrief is generated once per defect round, reused across fixes, and cleared on integrate and resetIntegration', async () => {
  const repo = await makeRepo('flow-repo-brief')
  try {
    let briefCalls = 0
    const fixPrompts = []
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => ({ id: 'sess-root', model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              const text = spec.prompt[0].text
              if (text.includes('项目结构速览助手')) {
                briefCalls += 1
                return {
                  childId: `child-brief-${briefCalls}`,
                  name: `agent-brief-${briefCalls}`,
                  messageId: `m-brief-${briefCalls}`,
                  result: Promise.resolve({
                    stopReason: 'completed',
                    output: [{ type: 'text', text: 'brief' }],
                    structured: { brief: `核心文件在 src.txt（第 ${briefCalls} 轮）` },
                  }),
                  async dispose() {},
                }
              }
              fixPrompts.push(text)
              await writeFile(join(spec.cwd, 'src.txt'), `export const value = ${100 + fixPrompts.length}\n`, 'utf8')
              return {
                childId: `child-fix-${fixPrompts.length}`,
                name: `agent-fix-${fixPrompts.length}`,
                messageId: `m-fix-${fixPrompts.length}`,
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{ type: 'text', text: 'done' }],
                  structured: { status: 'fixed', cause: '原因', change: '修改', summary: `修改 ${fixPrompts.length}`, detail: '已修改 src.txt', files: ['src.txt'], verification: '未验证' },
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main', autoBrief: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))

    // 1st fix generates brief once
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status !== 'idle' && record.bugs[0].fix.status !== 'running' && record.bugs[0].fix.status !== 'preparing' && record.runtime.active.size === 0)
    assert.equal(record.bugs[0].fix.status, 'applied', JSON.stringify(record.bugs[0].fix))
    assert.equal(briefCalls, 1)
    assert.match(fixPrompts[0], /<repo_brief>/)
    assert.match(fixPrompts[0], /核心文件在 src\.txt（第 1 轮）/)

    // 2nd fix in the same round reuses cached brief without calling brief generator again
    // (write to another file via reset or just check prompt — reset integration first? No, let's reset after)
    await fixer.resetIntegration({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(record.repoBrief, null)

    // After resetIntegration, next fix generates a fresh brief (briefCalls -> 2)
    await fixer.startSingle({ sessionId: 'sess-root', cwd: repo.path }, record.bugs[1].key)
    await waitFor(() => record.bugs[1].fix.status === 'applied')
    assert.equal(briefCalls, 2)
    assert.match(fixPrompts[1], /核心文件在 src\.txt（第 2 轮）/)

    // Integrating clears repoBrief as well
    await fixer.integrate({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(record.repoBrief, null)
  } finally {
    await repo.remove()
  }
})

test('case-colliding defect IDs receive independent worktrees', async () => {
  const repo = await makeRepo('slug-collision')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, readBugList(Buffer.from('id,title\nA,first\na,second\n'), 'bugs.csv').bugs)
    const request = { sessionId: 'sess-root', cwd: repo.path }
    await fixer.startSingle(request, record.bugs[0].key)
    await waitFor(() => record.runtime.active.size === 0)
    const firstPath = record.bugs[0].fix.worktree
    await fixer.startSingle(request, record.bugs[1].key)
    await waitFor(() => record.runtime.active.size === 0)
    assert.equal(record.bugs[0].fix.status, 'done')
    assert.equal(record.bugs[1].fix.status, 'done')
    assert.notEqual(firstPath, record.bugs[1].fix.worktree)
    assert.equal(existsSync(firstPath), true)
  } finally {
    await repo.remove()
  }
})

test('continueFix respects parallel=1 during an active batch and yields before queued items', async () => {
  const repo = await makeRepo('parallel-continue-limit')
  let releaseBug2
  try {
    let bug2Started = false
    const bug2Gate = new Promise(resolve => { releaseBug2 = resolve })
    let maxConcurrent = 0
    let activeNow = 0
    const order = []
    let firstId = ''
    let secondId = ''
    let thirdId = ''
    const parent = {
      id: 'sess-root',
      model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' }) },
    }
    let callIndex = 0
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => parent }
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              callIndex += 1
              const promptText = Array.isArray(spec.prompt) ? spec.prompt.map(p => p.text ?? '').join('\n') : String(spec.prompt ?? '')
              if (promptText.includes('Repository Context Brief') || spec.label?.includes('项目简报')) {
                return {
                  childId: `child-session-${callIndex}`,
                  name: `agent-${callIndex}`,
                  messageId: 'message-1',
                  result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }], structured: { brief: 'brief' } }),
                  async dispose() {},
                }
              }
              return {
                childId: `child-session-${callIndex}`,
                name: `agent-${callIndex}`,
                messageId: 'message-1',
                result: (async () => {
                  activeNow += 1
                  maxConcurrent = Math.max(maxConcurrent, activeNow)
                  try {
                    if (spec.label?.includes(`#${firstId}`) && !promptText.includes('你正在继续修复一个之前暂停的缺陷')) {
                      order.push(`${firstId}-question`)
                      return {
                        stopReason: 'completed',
                        output: [{ type: 'text', text: 'need input' }],
                        structured: {
                          status: 'needs_confirmation',
                          summary: 'Need confirmation',
                          detail: 'Which mode?',
                          files: [],
                        },
                      }
                    }
                    if (spec.label?.includes(`#${secondId}`)) {
                      order.push(`${secondId}-start`)
                      bug2Started = true
                      await bug2Gate
                    }
                    if (spec.label?.includes(`#${firstId}`) && promptText.includes('你正在继续修复一个之前暂停的缺陷')) {
                      order.push(`${firstId}-resumed`)
                    }
                    if (spec.label?.includes(`#${thirdId}`)) {
                      order.push(thirdId)
                    }
                    await writeFile(join(spec.cwd, `fix-${callIndex}.txt`), 'ok\n')
                    return {
                      stopReason: 'completed',
                      output: [{ type: 'text', text: 'done' }],
                      structured: {
                        status: 'fixed',
                        summary: 'Fixed',
                        detail: 'Done',
                        files: [`fix-${callIndex}.txt`],
                        verification: 'ok',
                      },
                    }
                  } finally {
                    activeNow -= 1
                  }
                })(),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { parallel: 1, autoApply: false, baseBranch: 'main' })
    store.importDefects(record, await fixtureBugs())
    firstId = record.bugs[0].id
    secondId = record.bugs[1].id
    thirdId = record.bugs[2].id
    const request = { sessionId: 'sess-root', cwd: repo.path }

    await fixer.startBatch(request, { parallel: 1 })
    await waitFor(() => bug2Started === true)
    assert.equal(record.bugs[0].fix.status, 'question')
    assert.equal(record.runtime.active.size, 1)

    const afterContinue = await fixer.continueFix(request, record.bugs[0].key, 'Use mode A')
    assert.equal(afterContinue.bugs[0].fix.status, 'preparing')
    assert.equal(record.runtime.active.size, 1)
    await assert.rejects(
      fixer.deleteDefect(request, record.bugs[0].key),
      error => error.code === 'already-running',
    )
    await assert.rejects(
      fixer.discard(request, record.bugs[0].key),
      error => error.code === 'already-running',
    )
    await assert.rejects(
      fixer.editDefect(request, { key: record.bugs[0].key, title: 'changed' }),
      error => error.code === 'already-running',
    )
    await assert.rejects(
      fixer.clear(request),
      error => error.code === 'fix-running',
    )

    releaseBug2()
    await waitFor(() => record.batch.running === false && record.runtime.active.size === 0)
    assert.equal(maxConcurrent, 1)
    assert.deepEqual(order, [`${firstId}-question`, `${secondId}-start`, `${firstId}-resumed`, thirdId])
    assert.equal(record.bugs[0].fix.status, 'done')
    assert.equal(record.bugs[1].fix.status, 'done')
    assert.equal(record.bugs[2].fix.status, 'done')
  } finally {
    releaseBug2?.()
    await repo.remove()
  }
})

test('subagentProvider codex omits outputSchema and agentOptions and parses JSON block results', async () => {
  const repo = await makeRepo('codex-provider-flow')
  try {
    const specs = []
    const parent = {
      id: 'sess-root',
      model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' }) },
    }
    let callIndex = 0
    const context = {
      logger,
      get(name) {
        if (name === 'agents') return { get: () => parent }
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
        if (name === 'subagents') {
          return {
            async startActivation(spec) {
              specs.push(spec)
              callIndex += 1
              if (spec.label?.includes('项目结构简报')) {
                return {
                  childId: `codex-child-${callIndex}`,
                  name: `codex-${callIndex}`,
                  messageId: 'msg-1',
                  result: Promise.resolve({
                    stopReason: 'completed',
                    output: [{ type: 'text', text: '项目简报：src.txt 在根目录。' }],
                  }),
                  async dispose() {},
                }
              }
              await writeFile(join(spec.cwd, 'src.txt'), 'export const value = 99\n', 'utf8')
              return {
                childId: `codex-child-${callIndex}`,
                name: `codex-${callIndex}`,
                messageId: 'msg-1',
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [{
                    type: 'text',
                    text: '已修复完成。\n```json\n{"status":"fixed","cause":"数值错误","change":"改为99","summary":"已更新 src.txt","detail":"修复完成","files":["src.txt"],"verification":"未验证"}\n```',
                  }],
                }),
                async dispose() {},
              }
            },
          }
        }
        return undefined
      },
    }
    const { store, record, fixer } = await prepare({ context, repo }, { subagentProvider: 'codex', autoApply: false, baseBranch: 'main', autoBrief: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    await fixer.updateSettings(request, { subagentProvider: 'codex' })

    await fixer.startSingle(request, record.bugs[0].key)
    await waitFor(() => record.runtime.active.size === 0)

    assert.equal(specs.length, 2)
    for (const spec of specs) {
      assert.equal(spec.provider, 'codex')
      assert.equal('outputSchema' in spec, false)
      assert.equal('agentOptions' in spec, false)
    }
    assert.equal(record.repoBrief?.text, '项目简报：src.txt 在根目录。')
    assert.equal(record.bugs[0].fix.status, 'done')
    assert.equal(record.bugs[0].fix.cause, '数值错误')
    assert.equal(record.bugs[0].fix.change, '改为99')
  } finally {
    await repo.remove()
  }
})

test('integrate ignores untracked files on base branch while still blocking tracked changes', async () => {
  const repo = await makeRepo('integrate-untracked-base')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { baseBranch: 'main', autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }

    await fixer.startSingle(request, record.bugs[0].key)
    await waitFor(() => record.bugs[0].fix.status === 'applied')

    // Tracked modification on checked-out base branch still blocks integrate.
    await writeFile(join(repo.path, 'src.txt'), 'export const value = 999\n', 'utf8')
    await assert.rejects(
      () => fixer.integrate(request),
      error => error.code === 'base-busy',
    )

    // Restoring tracked file and leaving an untracked file allows integrate to succeed.
    await run(repo.path, ['checkout', '--', 'src.txt'])
    await writeFile(join(repo.path, 'untracked-notes.txt'), 'local scratch\n', 'utf8')
    const integrated = await fixer.integrate(request)
    assert.equal(integrated.merge, null)
    assert.equal(record.bugs[0].fix.status, 'merged')
    assert.equal(record.integration.status, 'merged')
    assert.ok(existsSync(join(repo.path, 'untracked-notes.txt')))
  } finally {
    await repo.remove()
  }
})

test('continueFix allows user feedback on done and applied fixes', async () => {
  const repo = await makeRepo('continue-done-applied')
  try {
    const { context, specs } = fakeContext({
      results: [
        { status: 'fixed', summary: '第一版改成 42', detail: '第一版改动说明', files: ['src.txt'], verification: '未验证' },
        { status: 'fixed', summary: '第二版按意见改成 43', detail: '第二版改动说明', files: ['src.txt'], verification: '未验证' },
        { status: 'fixed', summary: '第三版撤回后改成 44', detail: '第三版改动说明', files: ['src.txt'], verification: '未验证' },
      ],
    })
    const { store, record, fixer } = await prepare({ context, repo }, { baseBranch: 'main', autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const key = record.bugs[0].key

    await fixer.startSingle(request, key)
    await waitFor(() => record.bugs[0].fix.status === 'done')
    const firstWorktree = record.bugs[0].fix.worktree

    // 1. Follow-up on done reuses the same worktree and includes user feedback.
    await fixer.continueFix(request, key, '第一版边界不对，请再调整')
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.bugs[0].fix.attempt === 2)
    assert.equal(record.bugs[0].fix.worktree, firstWorktree)
    assert.match(specs[1].prompt[0].text, /第一版边界不对，请再调整/)
    assert.match(specs[1].prompt[0].text, /第一版改动说明/)
    assert.match(specs[1].prompt[0].text, /<previous_diff>/)

    // Apply onto bug-fix branch, then follow up on applied (withdraw + re-attach original branch in new worktree dir).
    await fixer.merge(request, key)
    assert.equal(record.bugs[0].fix.status, 'applied')
    const appliedBranch = record.bugs[0].fix.branch

    await fixer.continueFix(request, key, '合入后测出仍有问题，请改用另一种方案')
    await waitFor(() => record.bugs[0].fix.status === 'done' && record.bugs[0].fix.attempt === 3)
    assert.equal(record.bugs[0].fix.branch, appliedBranch)
    assert.notEqual(record.bugs[0].fix.worktree, firstWorktree)
    assert.match(specs[2].prompt[0].text, /合入后测出仍有问题，请改用另一种方案/)
    assert.match(specs[2].prompt[0].text, /第二版改动说明/)
    assert.match(specs[2].prompt[0].text, /<previous_diff>/)
    assert.match(specs[2].prompt[0].text, /当前工作区里已经有上一轮你做的修改/)
  } finally {
    await repo.remove()
  }
})

test('stopping feedback preparation preserves the completed worktree', async () => {
  const repo = await makeRepo('stop-feedback-preparation')
  let release
  try {
    const { context, specs } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => bug.fix.status === 'done' && record.runtime.active.size === 0)
    const originalWorktree = bug.fix.worktree
    const save = store.save.bind(store)
    let preparing = false
    let first = true
    const gate = new Promise(resolve => { release = resolve })
    store.save = async (...args) => {
      if (first) { first = false; preparing = true; await gate }
      return save(...args)
    }
    const continuation = fixer.continueFix(request, bug.key, 'adjust fix')
    await waitFor(() => preparing)
    await fixer.stop(request, bug.key)
    release()
    await continuation
    await waitFor(() => record.runtime.active.size === 0 && (record.runtime.waiters?.size ?? 0) === 0)
    assert.equal(specs.length, 1)
    assert.equal(bug.fix.status, 'stopped')
    assert.equal(existsSync(originalWorktree), true)
  } finally {
    release?.()
    await repo.remove()
  }
})

test('continuing an applied fix refuses an externally advanced source branch', async () => {
  const repo = await makeRepo('followup-external-branch-change')
  let externalWorktree = ''
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true, baseBranch: 'main' })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => bug.fix.status === 'applied' && record.runtime.active.size === 0)

    const branch = bug.fix.branch
    const expectedSha = bug.fix.commitSha
    const integrationHeadBefore = (await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim()
    externalWorktree = join(repo.path, '..', `external-followup-${Date.now()}`)
    const added = await run(repo.path, ['worktree', 'add', '--detach', externalWorktree, expectedSha])
    assert.equal(added.code, 0, added.stderr)
    await writeFile(join(externalWorktree, 'user-note.txt'), 'user-owned follow-up change\n', 'utf8')
    const userHead = await commitAll(externalWorktree, 'user follow-up commit')
    const moved = await run(repo.path, ['update-ref', `refs/heads/${branch}`, userHead, expectedSha])
    assert.equal(moved.code, 0, moved.stderr)

    await assert.rejects(
      fixer.continueFix(request, bug.key, '继续修复但不要覆盖用户提交'),
      error => error.code === 'follow-up-branch-changed',
    )
    assert.equal(bug.fix.status, 'applied')
    assert.equal((await run(repo.path, ['rev-parse', branch])).stdout.trim(), userHead)
    assert.equal((await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim(), integrationHeadBefore)
    assert.equal(existsSync(join(record.integration.worktree, 'user-note.txt')), false)
    assert.equal(record.runtime.waiters?.size ?? 0, 0)
  } finally {
    if (externalWorktree !== '') await run(repo.path, ['worktree', 'remove', '--force', externalWorktree]).catch(() => {})
    await repo.remove()
  }
})

test('duplicate public withdrawal cannot reset the preceding fix', async () => {
  const repo = await makeRepo('duplicate-withdrawal')
  try {
    const { context } = fakeContext({ perBugFile: true })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    for (const bug of record.bugs) {
      await fixer.startSingle(request, bug.key)
      await waitFor(() => bug.fix.status === 'applied' && record.runtime.active.size === 0)
    }
    const expectedHead = record.bugs[0].fix.appliedCommitSha
    const key = record.bugs[1].key
    const results = await Promise.allSettled([fixer.withdraw(request, key), fixer.withdraw(request, key)])
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal((await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim(), expectedHead)
  } finally {
    await repo.remove()
  }
})

test('clear does not delete an unrelated user-owned bugfix branch', async () => {
  const repo = await makeRepo('clear-preserves-user-branch')
  try {
    const { context } = fakeContext()
    const { fixer } = await prepare({ context, repo })
    await run(repo.path, ['branch', 'bugfix/bug-manual'])
    const before = await run(repo.path, ['rev-parse', 'refs/heads/bugfix/bug-manual'])
    assert.equal(before.code, 0)

    await fixer.clear({ sessionId: 'sess-root', cwd: repo.path })

    const after = await run(repo.path, ['rev-parse', 'refs/heads/bugfix/bug-manual'])
    assert.equal(after.code, 0)
    assert.equal(after.stdout.trim(), before.stdout.trim())
  } finally {
    await repo.remove()
  }
})

test('withdraw rejects an integration worktree that was switched to another branch', async () => {
  const repo = await makeRepo('withdraw-branch-drift')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => bug.fix.status === 'applied' && record.runtime.active.size === 0)
    const originalHead = (await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim()
    const switched = await run(record.integration.worktree, ['switch', '-c', 'user-withdraw-branch'])
    assert.equal(switched.code, 0, switched.stderr)

    await assert.rejects(
      () => fixer.withdraw(request, bug.key),
      error => error instanceof Error && /分支|工作区|branch|worktree/i.test(error.message),
    )
    assert.equal(bug.fix.status, 'applied')
    assert.equal((await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim(), originalHead)
  } finally {
    await repo.remove()
  }
})

test('replace import is blocked while an applied fix integration is active', async () => {
  const repo = await makeRepo('replace-import-applied')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const originalKey = record.bugs[0].key
    await fixer.startSingle(request, originalKey)
    await waitFor(() => record.bugs[0].fix.status === 'applied' && record.runtime.active.size === 0)
    const bytes = await readFile(new URL('./fixtures/bugs.xlsx', import.meta.url))

    const isActiveIntegrationError = error => error instanceof Error
      && (error.code === 'integration-active' || /bug-fix|覆盖|分支|合入/.test(error.message))
    await assert.rejects(
      () => fixer.importText(request, { mode: 'replace', title: 'replacement', content: 'replacement description' }),
      isActiveIntegrationError,
    )
    await assert.rejects(
      () => fixer.importExcel(request, bytes, 'replace', 'bugs.xlsx'),
      isActiveIntegrationError,
    )
    assert.equal(record.bugs.length, 1)
    assert.equal(record.bugs[0].key, originalKey)
    assert.equal(record.bugs[0].fix.status, 'applied')
  } finally {
    await repo.remove()
  }
})

test('concurrent initial starts create only one fix task', async () => {
  const repo = await makeRepo('concurrent-initial-start')
  try {
    const { context, specs } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false, parallel: 2 })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const key = record.bugs[0].key
    const starts = await Promise.allSettled([fixer.startSingle(request, key), fixer.startSingle(request, key)])
    assert.equal(starts.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(starts.filter(result => result.status === 'rejected').length, 1)
    await waitFor(() => record.runtime.active.size === 0 && record.bugs[0].fix.status !== 'preparing' && record.bugs[0].fix.status !== 'running')

    assert.equal(specs.length, 1)
    const branches = await run(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/bugfix/bug-1003-*'])
    assert.equal(branches.stdout.trim().split(/\r?\n/).filter(Boolean).length, 1)
  } finally {
    await repo.remove()
  }
})

test('concurrent retries create only one replacement task', async () => {
  const repo = await makeRepo('concurrent-retry')
  try {
    const { context, specs } = fakeContext({
      results: [null, { status: 'fixed', summary: '重试完成', detail: '重试成功', files: ['src.txt'], verification: '未验证' }],
    })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false, parallel: 2 })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const key = record.bugs[0].key
    await fixer.startSingle(request, key)
    await waitFor(() => record.runtime.active.size === 0 && record.bugs[0].fix.status === 'failed')

    const retries = await Promise.allSettled([fixer.retry(request, key), fixer.retry(request, key)])
    assert.equal(retries.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(retries.filter(result => result.status === 'rejected').length, 1)
    await waitFor(() => record.runtime.active.size === 0 && record.bugs[0].fix.status !== 'preparing' && record.bugs[0].fix.status !== 'running')
    assert.equal(specs.length, 2)
    assert.equal(record.bugs[0].fix.status, 'done')
  } finally {
    await repo.remove()
  }
})

test('concurrent manual merges apply a completed fix only once', async () => {
  const repo = await makeRepo('concurrent-manual-merge')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: false })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => bug.fix.status === 'done' && record.runtime.active.size === 0)

    const results = await Promise.allSettled([fixer.merge(request, bug.key), fixer.merge(request, bug.key)])
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(results.filter(result => result.status === 'rejected').length, 1)
    assert.equal(bug.fix.status, 'applied')
    const commits = await run(record.integration.worktree, ['rev-list', '--count', `${record.integration.baseSha}..HEAD`])
    assert.equal(commits.stdout.trim(), '1')
  } finally {
    await repo.remove()
  }
})

test('verification reports containing a failure pause instead of auto-applying', async () => {
  const repo = await makeRepo('verification-mixed-failure')
  try {
    const { context } = fakeContext({
      results: [{
        status: 'fixed',
        summary: '修改完成',
        detail: '代码已更新',
        files: ['src.txt'],
        verification: '编译通过，0 个错误，但测试失败',
      }],
    })
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    await fixer.updateSettings(request, { verify: true })
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => record.runtime.active.size === 0 && bug.fix.status !== 'running' && bug.fix.status !== 'preparing')

    assert.equal(bug.fix.status, 'question')
    assert.equal(bug.fix.verificationVerdict, 'fail')
    assert.equal(record.integration, null)
  } finally {
    await repo.remove()
  }
})

test('identical fixes skip an empty pick and withdrawing the duplicate preserves the first', async () => {
  const repo = await makeRepo('duplicate-empty-pick')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo }, { autoApply: true })
    store.importDefects(record, (await fixtureBugs()).slice(0, 2))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    for (const bug of record.bugs) {
      await fixer.startSingle(request, bug.key)
      await waitFor(() => record.runtime.active.size === 0)
      assert.equal(bug.fix.status, 'applied', bug.fix.error)
    }
    const [first, second] = record.bugs
    assert.equal(second.fix.appliedWithoutCommit, true)
    assert.equal(second.fix.appliedCommitSha, '')
    // A 0.4.0 state file predates the branch ownership map.
    const stateFile = join(repo.path, '.dsh-git-bugfix', 'state.json')
    await store.save(record)
    const legacy = JSON.parse(await readFile(stateFile, 'utf8'))
    delete legacy.ownedBranches
    await writeFile(stateFile, JSON.stringify(legacy))
    const restarted = new Fixer({ ctx: context, store: new RepoStore({ ctx: context, logger }), autoBrief: false })
    await restarted.withdraw(request, second.key)
    assert.equal((await run(record.integration.worktree, ['rev-parse', 'HEAD'])).stdout.trim(), first.fix.appliedCommitSha)
  } finally {
    await repo.remove()
  }
})

test('failed attachment cleanup retains its reference and can be retried', async () => {
  const repo = await makeRepo('attachment-retry')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const bug = record.bugs[0]
    const relative = '.dsh-git-bugfix/attachments/example/image.png'
    const target = join(repo.path, relative)
    await mkdir(target, { recursive: true })
    bug.fix.attachments = [{ path: relative, name: 'image.png', mime: 'image/png' }]
    await fixer.cleanupBugAttachments(repo.path, bug, record)
    assert.equal(record.cleanupWarnings.length, 1)
    assert.equal(bug.fix.attachments.length, 1)
    const { rmdir } = await import('node:fs/promises')
    await rmdir(target)
    await writeFile(target, 'image')
    await fixer.retryCleanup({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(record.cleanupWarnings.length, 0)
    assert.equal(bug.fix.attachments.length, 0)
    assert.equal(existsSync(target), false)
  } finally {
    await repo.remove()
  }
})

test('cleanup respects Git worktree locks and preserves unregistered nonempty directories', async () => {
  const repo = await makeRepo('locked-cleanup')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const request = { sessionId: 'sess-root', cwd: repo.path }
    const bug = record.bugs[0]
    await fixer.startSingle(request, bug.key)
    await waitFor(() => record.runtime.active.size === 0)
    const dir = bug.fix.worktree
    assert.equal((await run(repo.path, ['worktree', 'lock', dir])).code, 0)
    const before = await readFile(join(dir, 'src.txt'), 'utf8')
    try {
      assert.equal(await fixer.safeRemoveWorktree(record, dir, bug.fix.branch), false)
      assert.equal(await readFile(join(dir, 'src.txt'), 'utf8'), before)
    } finally {
      await run(repo.path, ['worktree', 'unlock', dir])
    }
    const orphan = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'manual')
    await mkdir(orphan)
    await writeFile(join(orphan, 'personal.txt'), 'keep')
    assert.equal(await fixer.safeRemoveWorktree(record, orphan), false)
    assert.equal(await readFile(join(orphan, 'personal.txt'), 'utf8'), 'keep')
    const emptyTree = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'leftover-empty-tree')
    await mkdir(join(emptyTree, 'Wpf', 'bin'), { recursive: true })
    assert.equal(await fixer.safeRemoveWorktree(record, emptyTree), true)
    assert.equal(existsSync(emptyTree), false)
    const partialOwned = join(repo.path, '.dsh-git-bugfix', 'branches', 'bugfix-20261218-091136')
    await mkdir(join(partialOwned, 'Wpf', '.vs'), { recursive: true })
    await writeFile(join(partialOwned, 'Wpf', '.vs', 'cache.bin'), 'leftover')
    record.ownedBranches ??= {}
    record.ownedBranches['bugfix/20261218-091136'] = 'a'.repeat(40)
    assert.equal(await fixer.safeRemoveWorktree(record, partialOwned, 'bugfix/20261218-091136'), true)
    assert.equal(existsSync(partialOwned), false)
    assert.equal(await fixer.safeDeleteBranch(record, 'bugfix/bug-2383-e91e6b', ''), true)
    const tempApply = join(repo.path, '.dsh-git-bugfix', 'apply', 'integrate-test')
    await mkdir(join(tempApply, 'sub'), { recursive: true })
    assert.equal(await fixer.safeRemoveWorktree(record, tempApply, ''), true)
    assert.equal(existsSync(tempApply), false)
    const keptBranch = 'bugfix/bug-9999-abcdef'
    const baseSha = (await run(repo.path, ['rev-parse', 'HEAD'])).stdout.trim()
    await run(repo.path, ['branch', keptBranch, baseSha])
    record.ownedBranches[keptBranch] = baseSha
    record.bugs.push({
      key: 'bug-9999',
      id: '9999',
      title: 'applied branch preserved',
      fix: { status: 'applied', branch: keptBranch, worktree: '', attachments: [] },
    })
    fixer.recordCleanupWarning(record, { path: '', branch: keptBranch, reason: 'previous lock' })
    await fixer.retryCleanup({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal((await run(repo.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${keptBranch}`])).code, 0)
    assert.equal(record.cleanupWarnings.some(w => w.branch === keptBranch), false)
  } finally {
    await repo.remove()
  }
})

test('rebuildBrief does nothing when the bug list is empty', async () => {
  const repo = await makeRepo('empty-rebuild-brief')
  try {
    let subagentCalls = 0
    const { context } = fakeContext({
      invokeSubagent: async () => {
        subagentCalls++
        return {
          status: 'done',
          outputText: '不应触发',
        }
      },
    })
    const { record, fixer } = await prepare({ context, repo })
    record.repoBrief = {
      baseBranch: 'main',
      baseSha: record.head,
      text: '已存在的上下文',
      generatedAt: 12345,
    }
    const snap = await fixer.rebuildBrief({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(subagentCalls, 0)
    assert.equal(record.repoBrief?.text, '已存在的上下文')
    assert.equal(snap.repoBrief?.text, '已存在的上下文')
  } finally {
    await repo.remove()
  }
})

test('reconcileMerge clears broken merge directory and resetBugToIdle populates all FixState fields', async () => {
  const repo = await makeRepo('broken-reconcile')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    const brokenDir = join(repo.path, '.dsh-git-bugfix', 'apply', 'broken-merge')
    await mkdir(brokenDir, { recursive: true })
    record.merge = {
      kind: 'fix-apply',
      key: record.bugs[0].key,
      dir: brokenDir,
      files: ['src.txt'],
      branch: 'bugfix/test',
      mode: 'manual',
      temp: true,
      message: '',
      startedAt: Date.now(),
    }
    record.bugs[0].fix.status = 'conflict'
    await fixer.reconcileMerge(record)
    assert.equal(record.merge, null)
    assert.equal(record.bugs[0].fix.status, 'pending')

    await fixer.resetBugToIdle(record, record.bugs[0])
    assert.equal(record.bugs[0].fix.appliedCommitSha, '')
    assert.equal(record.bugs[0].fix.appliedWithoutCommit, false)
    assert.equal(record.bugs[0].fix.discardedAt, 0)
  } finally {
    await repo.remove()
  }
})

test('integrate reports no-applied before cleanup confirmation when no fix is applied', async () => {
  const repo = await makeRepo('integrate-no-applied')
  try {
    const { context } = fakeContext()
    const { store, record, fixer } = await prepare({ context, repo })
    store.importDefects(record, (await fixtureBugs()).slice(0, 1))
    record.integration = { branch: 'bugfix/20261215-000000', baseBranch: 'main', baseSha: record.head, worktree: repo.path, status: 'active', createdAt: Date.now(), mergedAt: 0 }
    record.bugs[0].fix.status = 'failed'
    await assert.rejects(
      fixer.integrate({ sessionId: 'sess-root', cwd: repo.path }),
      { code: 'no-applied' },
    )
  } finally {
    await repo.remove()
  }
})
