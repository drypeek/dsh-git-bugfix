import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { Fixer } from '../lib/fixer.js'
import { RepoStore } from '../lib/state.js'
import { readBugList } from '../lib/xlsx.js'
import { commitAll, makeRepo, run } from './helpers.mjs'

const logger = { warn() {} }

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
  return { store, record, fixer: new Fixer({ ctx: context, store }) }
}

test('fixing is blocked until the required settings are saved', async () => {
  const repo = await makeRepo('settings-gate')
  try {
    const { context } = fakeContext()
    const store = new RepoStore({ ctx: context, logger })
    const record = (await store.ensure(repo.path)).record
    const bugs = await fixtureBugs()
    store.importDefects(record, bugs.slice(0, 1))
    const fixer = new Fixer({ ctx: context, store })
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
    assert.match(bug.fix.branch, /^bugfix\/bug-1003-[0-9a-f-]{36}$/)
    assert.equal(bug.fix.files.length, 1)
    assert.equal(bug.fix.files[0].path, 'src.txt')
    assert.equal(specs.length, 1)
    assert.equal(specs[0].provider, 'spawn')
    assert.equal(specs[0].delivery, 'caller')
    assert.deepEqual(specs[0].agentOptions, { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' })
    assert.match(specs[0].cwd, /\.dsh-git-bugfix[\\/]worktrees[\\/]bug-1003-[0-9a-f-]{36}$/)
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
    assert.match(record.integration.branch, /^bugfix\/\d{8}-\d{6}-[0-9a-f-]{36}$/)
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
    assert.equal(discarded.bugs[0].fix.status, 'discarded')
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
              // 3rd call: AI conflict resolver running in record.merge.dir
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

    const ai = await fixer.resolveMergeWithAi({ sessionId: 'sess-root', cwd: repo.path }, '优先保留 bug-2 的 999')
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
