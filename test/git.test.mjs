import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  abortCherryPick,
  applyFixCommit,
  assertManagedWorktree,
  branchState,
  changedFiles,
  commitAll as commitWorktree,
  conflictedFiles,
  createWorktree,
  deleteBranch,
  ensureLocalExclude,
  fileDiff,
  git,
  listWorktrees,
  pendingOperation,
  removeWorktree,
  resolveRepo,
  worktreeStatus,
} from '../dist/lib/git.js'
import { commitAll, makeRepo, run, workRoot } from './helpers.mjs'

test('an empty repository keeps Git metadata out of the project tree', async () => {
  await mkdir(workRoot, { recursive: true })
  const empty = await mkdtemp(join(workRoot, 'empty-repo-'))
  try {
    const initialized = await git({ cwd: empty, args: ['init', '-q', '-b', 'main'] })
    assert.equal(initialized.code, 0, initialized.stderr)
    const info = await resolveRepo(empty)
    assert.ok(info)
    assert.equal(info.gitDir, join(empty, '.git'))
    await ensureLocalExclude(info)
    assert.equal(existsSync(join(empty, '.git', 'info', 'exclude')), true)
    assert.equal(existsSync(join(empty, 'info', 'exclude')), false)
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test('pendingOperation detects both Git rebase state layouts', async () => {
  const repo = await makeRepo('rebase-state')
  try {
    await run(repo.path, ['switch', '-c', 'topic'])
    await writeFile(join(repo.path, 'README.md'), '# topic\n', 'utf8')
    await commitAll(repo.path, 'topic change')
    await run(repo.path, ['switch', 'main'])
    await writeFile(join(repo.path, 'README.md'), '# main\n', 'utf8')
    await commitAll(repo.path, 'main change')
    await run(repo.path, ['switch', 'topic'])
    for (const backend of ['--merge', '--apply']) {
      const rebasing = await run(repo.path, ['rebase', backend, 'main'])
      assert.notEqual(rebasing.code, 0)
      assert.equal(await pendingOperation(repo.path), 'rebase')
      const aborted = await run(repo.path, ['rebase', '--abort'])
      assert.equal(aborted.code, 0, aborted.stderr)
      assert.equal(await pendingOperation(repo.path), '')
    }
  } finally {
    await repo.remove()
  }
})

test('creating an existing fix branch preserves its worktree changes', async () => {
  const repo = await makeRepo('existing-worktree')
  try {
    const info = await resolveRepo(repo.path)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'existing')
    const options = { root: repo.path, worktreePath, branch: 'bugfix/existing', baseSha: info.head }
    assert.equal((await createWorktree(options)).ok, true)
    await writeFile(join(worktreePath, 'src.txt'), 'keep this unfinished fix\n')
    assert.equal((await createWorktree(options)).ok, false)
    assert.equal(await readFile(join(worktreePath, 'src.txt'), 'utf8'), 'keep this unfinished fix\n')
  } finally {
    await repo.remove()
  }
})

test('a failed status query rejects instead of reporting a clean worktree', async () => {
  const repo = await makeRepo('status-error')
  try {
    await assert.rejects(worktreeStatus(join(repo.path, '.git')))
  } finally {
    await repo.remove()
  }
})

test('resolveRepo finds the repository root and branch', async () => {
  const repo = await makeRepo('resolve')
  try {
    const info = await resolveRepo(join(repo.path))
    assert.equal(info.root, repo.path)
    assert.equal(info.branch, 'main')
    assert.match(info.head, /^[0-9a-f]{40}$/)
  } finally {
    await repo.remove()
  }
})

test('a fix worktree stays invisible to the main git status', async () => {
  const repo = await makeRepo('worktree')
  try {
    const info = await resolveRepo(repo.path)
    await ensureLocalExclude(info)
    const excluded = await readFile(join(repo.path, '.git', 'info', 'exclude'), 'utf8')
    assert.match(excluded, /\.dsh-git-bugfix\//)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'bug-1')
    const created = await createWorktree({
      root: repo.path,
      worktreePath,
      branch: 'bugfix/bug-1',
      baseSha: info.head,
    })
    assert.equal(created.ok, true, created.message)
    const status = await run(repo.path, ['status', '--porcelain'])
    assert.equal(status.stdout.trim(), '')
    const listed = await listWorktrees(repo.path)
    assert.ok(listed.some(entry => entry.branch === 'bugfix/bug-1'))

    await writeFile(join(worktreePath, 'src.txt'), 'export const value = 2\nexport const extra = 3\n', 'utf8')
    await writeFile(join(worktreePath, 'new file.txt'), 'hello\nworld\n', 'utf8')
    const changed = await changedFiles(worktreePath, info.head)
    const byPath = new Map(changed.map(file => [file.path, file]))
    assert.equal(byPath.get('src.txt')?.added, 2)
    assert.equal(byPath.get('src.txt')?.deleted, 1)
    assert.equal(byPath.get('new file.txt')?.untracked, true)

    const committed = await commitWorktree(worktreePath, 'fix(bug-1): test fix')
    assert.equal(committed.ok, true, committed.message)
    assert.match(committed.sha, /^[0-9a-f]{40}$/)

    const diff = await fileDiff(repo.path, info.head, committed.sha, 'src.txt')
    assert.equal(diff.kind, 'text')
    assert.equal(diff.added, 2)
    assert.equal(diff.deleted, 1)
    assert.ok(diff.hunks.length >= 1)
    assert.ok(diff.hunks[0].lines.some(line => line.startsWith('+export const value = 2')))

    await removeWorktree(repo.path, worktreePath)
    await deleteBranch(repo.path, 'bugfix/bug-1')
    const after = await listWorktrees(repo.path)
    assert.ok(!after.some(entry => entry.branch === 'bugfix/bug-1'))
  } finally {
    await repo.remove()
  }
})

test('assertManagedWorktree only accepts the registered worktree and expected branch', async () => {
  const repo = await makeRepo('managed-worktree-guard')
  try {
    const info = await resolveRepo(repo.path)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'bug-guard')
    const created = await createWorktree({
      root: repo.path,
      worktreePath,
      branch: 'bugfix/bug-guard',
      baseSha: info.head,
    })
    assert.equal(created.ok, true, created.message)
    const managed = await assertManagedWorktree(repo.path, worktreePath, 'bugfix/bug-guard', 'worktrees')
    assert.equal(managed.branch, 'bugfix/bug-guard')
    await assert.rejects(
      assertManagedWorktree(repo.path, worktreePath, 'bugfix/other', 'worktrees'),
      /当前分支不是预期分支/,
    )
    await assert.rejects(
      assertManagedWorktree(repo.path, join(repo.path, 'unmanaged'), 'main', ''),
      /不存在|未在当前仓库注册/,
    )
    // The repository root is a registered, legitimate external base worktree.
    const base = await assertManagedWorktree(repo.path, repo.path, 'main', '')
    assert.equal(base.branch, 'main')
  } finally {
    await repo.remove()
  }
})

test('applying a fix commit cherry-picks it onto the current branch locally', async () => {
  const repo = await makeRepo('merge')
  try {
    const info = await resolveRepo(repo.path)
    await ensureLocalExclude(info)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'bug-2')
    const created = await createWorktree({ root: repo.path, worktreePath, branch: 'bugfix/bug-2', baseSha: info.head })
    assert.equal(created.ok, true, created.message)
    await writeFile(join(worktreePath, 'src.txt'), 'export const value = 10\n', 'utf8')
    const fix = await commitWorktree(worktreePath, 'fix(bug-2): value')
    assert.equal(fix.ok, true, fix.message)
    await removeWorktree(repo.path, worktreePath)

    // A later main-branch commit must not block the cherry-pick.
    await writeFile(join(repo.path, 'README.md'), '# fixture\n\nline one\nline two\nline three\nline four\n', 'utf8')
    await commitAll(repo.path, 'chore: unrelated main change')

    const applied = await applyFixCommit(repo.path, fix.sha)
    assert.equal(applied.ok, true, applied.message)
    const merged = await readFile(join(repo.path, 'src.txt'), 'utf8')
    assert.equal(merged.replace(/\r\n/g, '\n'), 'export const value = 10\n')
    const state = await branchState(repo.path)
    assert.equal(state.branch, 'main')
    assert.equal(state.clean, true)
    await deleteBranch(repo.path, 'bugfix/bug-2')
  } finally {
    await repo.remove()
  }
})

test('an already-applied commit is safely skipped as an empty cherry-pick', async () => {
  const repo = await makeRepo('empty-cherry-pick')
  try {
    const info = await resolveRepo(repo.path)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'bug-empty')
    const created = await createWorktree({ root: repo.path, worktreePath, branch: 'bugfix/bug-empty', baseSha: info.head })
    assert.equal(created.ok, true, created.message)
    await writeFile(join(worktreePath, 'src.txt'), 'export const value = 10\n', 'utf8')
    const fix = await commitWorktree(worktreePath, 'fix(bug-empty): value')
    assert.equal(fix.ok, true, fix.message)
    const first = await applyFixCommit(repo.path, fix.sha)
    assert.equal(first.ok, true, first.message)
    const second = await applyFixCommit(repo.path, fix.sha)
    assert.equal(second.ok, true, second.message)
    assert.equal(second.skipped, true)
    assert.equal(await pendingOperation(repo.path), '')
    await removeWorktree(repo.path, worktreePath)
    await deleteBranch(repo.path, 'bugfix/bug-empty')
  } finally {
    await repo.remove()
  }
})

test('a conflicting cherry-pick stops for the human and can be aborted', async () => {
  const repo = await makeRepo('conflict')
  try {
    const info = await resolveRepo(repo.path)
    await ensureLocalExclude(info)
    const worktreePath = join(repo.path, '.dsh-git-bugfix', 'worktrees', 'bug-3')
    const created = await createWorktree({ root: repo.path, worktreePath, branch: 'bugfix/bug-3', baseSha: info.head })
    assert.equal(created.ok, true, created.message)
    await writeFile(join(worktreePath, 'README.md'), '# fixture\n\nline one\nline two CHANGED BY FIX\nline three\n', 'utf8')
    const fix = await commitWorktree(worktreePath, 'fix(bug-3): readme')
    assert.equal(fix.ok, true, fix.message)
    await removeWorktree(repo.path, worktreePath)

    await writeFile(join(repo.path, 'README.md'), '# fixture\n\nline one\nline two CHANGED ON MAIN\nline three\n', 'utf8')
    await commitAll(repo.path, 'chore: conflicting change')

    const applied = await applyFixCommit(repo.path, fix.sha)
    assert.equal(applied.ok, false)
    assert.ok(applied.conflict.includes('README.md'), JSON.stringify(applied.conflict))
    assert.equal(await pendingOperation(repo.path), 'cherry-pick')
    const conflicted = await conflictedFiles(repo.path)
    assert.deepEqual(conflicted, ['README.md'])

    const aborted = await abortCherryPick(repo.path)
    assert.equal(aborted.ok, true, aborted.message)
    const state = await branchState(repo.path)
    assert.equal(state.clean, true)
    assert.equal(await pendingOperation(repo.path), '')
    await deleteBranch(repo.path, 'bugfix/bug-3')
  } finally {
    await repo.remove()
  }
})

test('worktreeStatus reports staged, unstaged, and untracked entries', async () => {
  const repo = await makeRepo('status')
  try {
    await writeFile(join(repo.path, 'src.txt'), 'export const value = 5\n', 'utf8')
    await writeFile(join(repo.path, 'draft.md'), 'draft\n', 'utf8')
    const status = await worktreeStatus(repo.path)
    assert.equal(status.clean, false)
    const paths = status.entries.map(entry => entry.path).sort()
    assert.deepEqual(paths, ['draft.md', 'src.txt'])
  } finally {
    await repo.remove()
  }
})

test('git rejects push, fetch, and pull subcommands', async () => {
  const repo = await makeRepo('no-push')
  try {
    for (const subcommand of ['push', 'fetch', 'pull']) {
      await assert.rejects(
        () => git({ cwd: repo.path, args: [subcommand] }),
        error => /全局禁止/.test(error.message),
      )
    }
    await assert.rejects(
      () => git({ cwd: repo.path, args: ['-c', 'user.name=Test', 'push', 'origin', 'main'] }),
      error => /全局禁止/.test(error.message),
    )
  } finally {
    await repo.remove()
  }
})

test('fileDiff reads untracked files and changedFiles keeps non-ASCII paths unquoted', async () => {
  const repo = await makeRepo('untracked-diff')
  try {
    const info = await resolveRepo(repo.path)
    const chineseName = '测试文件.txt'
    await writeFile(join(repo.path, chineseName), '第一行\n第二行\n', 'utf8')
    const diffBeforeCommit = await fileDiff(repo.path, info.head, '', chineseName)
    assert.equal(diffBeforeCommit.kind, 'text')
    assert.equal(diffBeforeCommit.added, 2)
    assert.equal(diffBeforeCommit.deleted, 0)
    assert.deepEqual(diffBeforeCommit.hunks[0].lines, ['+第一行', '+第二行'])

    const committed = await commitWorktree(repo.path, 'feat: chinese file')
    assert.equal(committed.ok, true, committed.message)
    await writeFile(join(repo.path, chineseName), '第一行\n第二行修改\n', 'utf8')
    const changed = await changedFiles(repo.path, info.head)
    assert.ok(changed.some(entry => entry.path === chineseName && entry.display === chineseName), JSON.stringify(changed))
  } finally {
    await repo.remove()
  }
})

test('untracked diff inspection rejects symlink escapes and oversized files', async t => {
  const repo = await makeRepo('untracked-boundaries')
  const outside = await mkdtemp(join(workRoot, 'outside-'))
  try {
    const info = await resolveRepo(repo.path)
    await writeFile(join(outside, 'secret.txt'), 'outside secret\n', 'utf8')
    try {
      await symlink(join(outside, 'secret.txt'), join(repo.path, 'linked.txt'), 'file')
    } catch (error) {
      t.skip(`symlink unavailable: ${String(error)}`)
      return
    }
    const linked = await fileDiff(repo.path, info.head, '', 'linked.txt')
    assert.equal(linked.kind, 'missing')
    const listed = await changedFiles(repo.path, info.head)
    assert.equal(listed.find(entry => entry.path === 'linked.txt')?.added, 0)

    await writeFile(join(repo.path, 'large.txt'), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
    const large = await fileDiff(repo.path, info.head, '', 'large.txt')
    assert.equal(large.kind, 'missing')
    const largeEntry = (await changedFiles(repo.path, info.head)).find(entry => entry.path === 'large.txt')
    assert.equal(largeEntry?.added, 0)
  } finally {
    await repo.remove()
    await rm(outside, { recursive: true, force: true })
  }
})
