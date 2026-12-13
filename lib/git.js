/**
 * Git plumbing for the defect fixer.
 *
 * Every command is local-only: this module never fetches, pulls, pushes, or
 * contacts a remote, and it never rewrites the repository's configuration.
 * Fixes live on local `bugfix/*` branches in dedicated worktrees; applying one
 * to the user's branch is a local `git cherry-pick` that stops on conflicts so
 * the human can resolve them.
 */

import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { resolvePluginPath } from './paths.js'

/** Environment every git command starts from: no prompts, no ambient locks. */
const BASE_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C.UTF-8',
  LANG: 'C.UTF-8',
}

/** Git subcommands that touch remotes and are globally forbidden. */
const FORBIDDEN_GIT_SUBCOMMANDS = new Set(['push', 'fetch', 'pull'])

/**
 * Extract the git subcommand from an argument list (skipping leading `-c k=v` or `-C dir` flags).
 * @param {string[]} args - git arguments.
 * @returns {string} the subcommand, or empty string.
 */
function gitSubcommand(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '-c' || arg === '-C' || arg === '--git-dir' || arg === '--work-tree') {
      index += 1
      continue
    }
    if (arg.startsWith('-')) continue
    return arg
  }
  return ''
}

/**
 * Run one git command without a shell.
 * @param {object} options - invocation facts.
 * @param {string} options.cwd - directory to run in.
 * @param {string[]} options.args - git arguments.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {number} [options.timeoutMs] - hard deadline.
 * @param {number} [options.maxBuffer] - stdout/stderr retention cap.
 * @returns {Promise<{ code: number, stdout: string, stderr: string, timedOut: boolean }>}
 *   the command result; non-zero exits resolve instead of throwing.
 */
export function git({ cwd, args, signal, timeoutMs = 120000, maxBuffer = 32 * 1024 * 1024 }) {
  const subcommand = gitSubcommand(args)
  if (FORBIDDEN_GIT_SUBCOMMANDS.has(subcommand)) {
    return Promise.reject(new Error(`全局禁止执行 git ${subcommand}，仅允许本地提交`))
  }
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      env: { ...process.env, ...BASE_ENV },
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      signal,
    }, (error, stdout, stderr) => {
      if (error !== null && error !== undefined && typeof error.code !== 'number') {
        // Spawn failures (git missing, cwd gone) are infrastructure faults.
        if (error.killed === true && error.signal !== undefined && error.signal !== null) {
          resolve({ code: 124, stdout: stdout ?? '', stderr: stderr ?? '', timedOut: true })
          return
        }
        reject(error)
        return
      }
      resolve({
        code: typeof error?.code === 'number' ? error.code : 0,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        timedOut: error?.killed === true,
      })
    })
  })
}

/**
 * Locate the Git repository that owns a directory.
 * @param {string} cwd - a directory, usually the Session working directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<null | { root: string, gitDir: string, branch: string, detached: boolean, head: string, headShort: string }>}
 *   repository facts, or null when the directory is not inside a work tree.
 */
export async function resolveRepo(cwd, signal) {
  const resolved = path.resolve(cwd)
  const top = await git({ cwd: resolved, args: ['rev-parse', '--show-toplevel'], signal, timeoutMs: 20000 })
  if (top.code !== 0) return null
  const root = path.resolve(top.stdout.trim())
  const [head, branch] = await Promise.all([
    git({ cwd: root, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 }),
    git({ cwd: root, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 }),
  ])
  if (head.code !== 0) {
    return { root, gitDir: root, branch: '', detached: true, head: '', headShort: '' }
  }
  const sha = head.stdout.trim()
  const branchName = branch.code === 0 ? branch.stdout.trim() : ''
  const common = await git({ cwd: root, args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal, timeoutMs: 20000 })
  return {
    root,
    gitDir: common.code === 0 ? path.resolve(common.stdout.trim()) : root,
    branch: branchName,
    detached: branchName === '',
    head: sha,
    headShort: sha.slice(0, 8),
  }
}

/**
 * Make sure the repository's local exclude file hides the plugin's working
 * directory, so the user's `git status` stays clean without touching a tracked
 * `.gitignore` (which would affect the remote).
 * @param {{ root: string, gitDir: string }} repo - repository facts.
 * @returns {Promise<void>} after the exclude entry exists.
 */
export async function ensureLocalExclude(repo) {
  const excludePath = path.join(repo.gitDir, 'info', 'exclude')
  const marker = '/.dsh-git-bugfix/'
  let current = ''
  try {
    current = await readFile(excludePath, 'utf8')
  } catch {
    current = ''
  }
  if (current.split(/\r?\n/).some(line => line.trim() === marker)) return
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(path.dirname(excludePath), { recursive: true })
  const separator = current === '' || current.endsWith('\n') ? '' : '\n'
  await writeFile(excludePath, `${current}${separator}# dsh-git-bugfix isolated worktrees\n${marker}\n`, 'utf8')
}

/**
 * Read the worktree list of a repository.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ path: string, branch: string, head: string, prunable: boolean }>>} worktrees.
 */
export async function listWorktrees(root, signal) {
  const result = await git({ cwd: root, args: ['worktree', 'list', '--porcelain'], signal, timeoutMs: 30000 })
  if (result.code !== 0) throw new Error(result.stderr || '无法确认工作区列表')
  const entries = []
  let current = undefined
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) current = { path: path.resolve(line.slice('worktree '.length)), branch: '', head: '', prunable: false }
    else if (current === undefined) continue
    else if (line.startsWith('HEAD ')) current.head = line.slice(5).trim()
    else if (line.startsWith('branch ')) current.branch = line.slice(7).replace(/^refs\/heads\//, '').trim()
    else if (line.startsWith('prunable')) current.prunable = true
    else if (line === '') {
      entries.push(current)
      current = undefined
    }
  }
  if (current !== undefined) entries.push(current)
  return entries
}

/**
 * Verify that a path is the registered worktree for the expected branch.
 *
 * Git worktree paths are persisted in plugin state and can become stale or
 * point at a user-controlled directory after a restart.  Callers that are
 * about to mutate a worktree should use this guard immediately beforehand.
 * `area` scopes plugin-owned worktrees to one of the plugin directories.  An
 * empty area is reserved for a legitimate base-branch worktree outside the
 * plugin directory, but it is still required to be registered by Git.
 *
 * @param {string} root - repository root.
 * @param {string} directory - candidate worktree path.
 * @param {string} branch - branch that must currently be checked out.
 * @param {'' | 'worktrees' | 'branches' | 'apply'} [area] - ownership scope.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ path: string, branch: string, head: string, prunable: boolean }>}
 *   the registered worktree entry.
 * @throws {Error} when the path, repository, or current branch is unexpected.
 */
export async function assertManagedWorktree(root, directory, branch, area = '', signal) {
  if (typeof root !== 'string' || root.trim() === '') throw new Error('缺少 Git 仓库根目录')
  if (typeof directory !== 'string' || directory.trim() === '') throw new Error('缺少 Git 工作区路径')
  if (typeof branch !== 'string' || branch.trim() === '') throw new Error('缺少预期分支')
  if (!['', 'worktrees', 'branches', 'apply'].includes(area)) throw new Error('无效的 Git 工作区范围')

  const repository = path.resolve(root)
  const target = path.resolve(directory)
  if (area !== '') await resolvePluginPath(repository, target, area)

  let canonicalTarget
  try {
    canonicalTarget = await realpath(target)
  } catch {
    throw new Error('Git 工作区不存在')
  }
  const entries = await listWorktrees(repository, signal)
  let match
  for (const entry of entries) {
    try {
      if ((await realpath(entry.path)) === canonicalTarget) {
        match = entry
        break
      }
    } catch {
      // Ignore pruned/stale entries and continue looking for a live match.
    }
  }
  if (match === undefined) throw new Error('Git 工作区未在当前仓库注册')
  if (match.branch !== branch) throw new Error(`Git 工作区当前分支不是预期分支：${match.branch || '（分离 HEAD）'}`)

  const current = await git({ cwd: target, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 })
  const currentBranch = current.code === 0 ? current.stdout.trim() : ''
  if (currentBranch !== branch) throw new Error(`Git 工作区当前分支不是预期分支：${currentBranch || '（分离 HEAD）'}`)
  const actual = await git({ cwd: target, args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal })
  const expected = await git({ cwd: repository, args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal })
  if (actual.code !== 0 || expected.code !== 0 || await realpath(actual.stdout.trim()) !== await realpath(expected.stdout.trim())) {
    throw new Error('工作区不属于当前仓库')
  }
  return match
}

/**
 * Create a worktree on a new local branch, preserving existing branches.
 * @param {object} options - creation facts.
 * @param {string} options.root - repository root.
 * @param {string} options.worktreePath - absolute path for the checkout.
 * @param {string} options.branch - new local branch to create.
 * @param {string} options.baseSha - commit the branch starts from.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} the outcome.
 */
export async function createWorktree({ root, worktreePath, branch, baseSha, signal }) {
  await resolvePluginPath(root, worktreePath)
  const existing = await listWorktrees(root, signal)
  const sameBranch = existing.find(entry => entry.branch === branch && entry.path !== path.resolve(root))
  if (sameBranch !== undefined) return { ok: false, message: `分支 ${branch} 已在工作区中使用` }
  const branchCheck = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], signal, timeoutMs: 20000 })
  if (branchCheck.code === 0) {
    return { ok: false, message: `分支 ${branch} 已存在` }
  }
  const result = await git({
    cwd: root,
    args: ['worktree', 'add', '-b', branch, worktreePath, baseSha],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code !== 0) return { ok: false, message: result.stderr.trim() || result.stdout.trim() || '创建 worktree 失败' }
  return { ok: true, message: '' }
}

/**
 * Remove a registered plugin-owned worktree checkout.
 * @param {string} root - repository root.
 * @param {string} worktreePath - absolute worktree path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function removeWorktree(root, worktreePath, signal) {
  const target = await resolvePluginPath(root, worktreePath)
  const registered = await listWorktrees(root, signal)
  if (!registered.some(entry => path.relative(entry.path, target) === '')) throw new Error('工作区未在当前仓库注册')
  const result = await git({ cwd: root, args: ['worktree', 'remove', '--force', target], signal, timeoutMs: 120000 })
  const { existsSync } = await import('node:fs')
  // Git may reject removal because the worktree was explicitly locked.
  // Never bypass that refusal with a recursive filesystem deletion or global prune.
  if (result.code === 0 && !existsSync(target)) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || result.stdout.trim() || '工作区仍被占用，无法自动删除' }
}

/**
 * Delete a local branch, ignoring a missing branch.
 * @param {string} root - repository root.
 * @param {string} branch - branch name.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function deleteBranch(root, branch, signal) {
  const result = await git({ cwd: root, args: ['branch', '-D', branch], signal, timeoutMs: 30000 })
  if (result.code === 0 || /not found/i.test(result.stderr)) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || result.stdout.trim() || `无法删除分支 ${branch}` }
}

/**
 * List the repository's local branches.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ name: string, headShort: string, committedAt: number }>>} local branches.
 */
export async function listLocalBranches(root, signal) {
  const result = await git({
    cwd: root,
    args: ['for-each-ref', '--format=%(refname:short)%00%(objectname:short)%00%(committerdate:unix)', 'refs/heads'],
    signal,
    timeoutMs: 30000,
  })
  if (result.code !== 0) return []
  const branches = []
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line === '') continue
    const [name, headShort, seconds] = line.split('\u0000')
    if (name === undefined || name === '') continue
    branches.push({
      name,
      headShort: headShort ?? '',
      committedAt: Number(seconds) > 0 ? Number(seconds) * 1000 : 0,
    })
  }
  return branches.sort((left, right) => right.committedAt - left.committedAt || left.name.localeCompare(right.name, 'en'))
}

/**
 * Resolve one local branch's current commit.
 * @param {string} root - repository root.
 * @param {string} branch - branch name.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ sha: string, short: string } | null>} the head commit, or null when the branch is missing.
 */
export async function branchHead(root, branch, signal) {
  const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], signal, timeoutMs: 20000 })
  if (result.code !== 0) return null
  const sha = result.stdout.trim()
  if (sha === '') return null
  return { sha, short: sha.slice(0, 8) }
}

/**
 * Check out an existing local branch in a new worktree (only when no other
 * worktree currently holds it).
 * @param {object} options - creation facts.
 * @param {string} options.root - repository root.
 * @param {string} options.worktreePath - absolute checkout path.
 * @param {string} options.branch - existing local branch to check out.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function createApplyWorktree({ root, worktreePath, branch, signal }) {
  await resolvePluginPath(root, worktreePath)
  const result = await git({
    cwd: root,
    args: ['worktree', 'add', worktreePath, branch],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code !== 0) return { ok: false, message: result.stderr.trim() || result.stdout.trim() || '创建应用 worktree 失败' }
  return { ok: true, message: '' }
}

/**
 * Apply one fix commit onto the current local branch of a worktree with
 * `git cherry-pick`, stopping on conflicts.
 * @param {string} cwd - the worktree whose branch receives the fix.
 * @param {string} sha - fix commit.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export async function cherryPick(cwd, sha, signal) {
  const result = await git({ cwd, args: ['cherry-pick', '--no-edit', sha], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const combined = `${result.stderr}\n${result.stdout}`
  // A commit can be empty when the same change is already present in the
  // target branch.  Only skip when Git explicitly reports that state and no
  // unmerged paths exist.  Other failures must remain visible to the caller.
  if (conflict.length === 0 && /previous cherry-pick is now empty|nothing to commit, working tree clean/i.test(combined)) {
    const pending = await git({ cwd, args: ['rev-parse', '--verify', 'CHERRY_PICK_HEAD'], signal })
    const empty = await git({ cwd, args: ['diff', '--quiet', 'HEAD', '--'], signal })
    if (pending.code !== 0 || pending.stdout.trim() !== sha || empty.code !== 0) {
      return { ok: false, conflict, message: '无法确认空 cherry-pick 状态，请检查工作区' }
    }
    const skipped = await git({ cwd, args: ['cherry-pick', '--skip'], signal, timeoutMs: 120000 })
    if (skipped.code === 0) return { ok: true, skipped: true, conflict: [], message: '' }
    return {
      ok: false,
      conflict: [],
      message: (skipped.stderr.trim() || skipped.stdout.trim() || '跳过空 cherry-pick 失败').split(/\r?\n/).slice(0, 12).join('\n'),
    }
  }
  const message = (result.stderr.trim() || result.stdout.trim() || 'git cherry-pick 失败')
    .split(/\r?\n/).slice(0, 12).join('\n')
  return { ok: false, conflict, message }
}

/**
 * Continue an in-progress cherry-pick in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, skipped?: boolean, message: string }>} outcome.
 */
export async function continueCherryPickIn(cwd, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=DSH Git Bugfix', '-c', 'user.email=dsh-git-bugfix@localhost', 'commit', '--no-edit'],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  const combined = `${result.stderr}\n${result.stdout}`
  if (/previous cherry-pick is now empty|nothing to commit, working tree clean/i.test(combined)) {
    const skipped = await git({ cwd, args: ['cherry-pick', '--skip'], signal, timeoutMs: 120000 })
    if (skipped.code === 0) return { ok: true, skipped: true, message: '' }
    return { ok: false, message: (skipped.stderr.trim() || skipped.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
  }
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
}

/**
 * Abort an in-progress cherry-pick in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function abortCherryPickIn(cwd, signal) {
  const result = await git({ cwd, args: ['cherry-pick', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

/**
 * Merge one local branch into the current branch of a worktree with
 * `git merge --no-ff`, keeping the branch's commits and creating one merge
 * commit. Stops on conflicts in the standard merge state.
 * @param {string} cwd - worktree whose branch receives the merge.
 * @param {string} branch - branch to merge in.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export async function mergeBranch(cwd, branch, signal) {
  const result = await git({ cwd, args: ['merge', '--no-ff', '--no-edit', branch], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const message = (result.stderr.trim() || result.stdout.trim() || 'git merge 失败')
    .split(/\r?\n/).slice(0, 12).join('\n')
  return { ok: false, conflict, message }
}

/**
 * Continue an in-progress merge in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function continueMergeIn(cwd, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=DSH Git Bugfix', '-c', 'user.email=dsh-git-bugfix@localhost', 'commit', '--no-edit'],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
}

/**
 * Abort an in-progress merge in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function abortMergeIn(cwd, signal) {
  const result = await git({ cwd, args: ['merge', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

/**
 * Read working-tree status of a worktree.
 * @param {string} cwd - worktree path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ clean: boolean, entries: Array<{ status: string, path: string }> }>} status facts.
 */
export async function worktreeStatus(cwd, signal) {
  const result = await git({ cwd, args: ['status', '--porcelain=v1', '-z', '--untracked-files=all'], signal, timeoutMs: 60000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 工作区状态')
  const entries = []
  const parts = result.stdout.split('\u0000')
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (part.length < 4) continue
    const status = part.slice(0, 2)
    const file = part.slice(3)
    entries.push({ status, path: file })
    // A rename entry is followed by its source path.
    if (status.includes('R') || status.includes('C')) index += 1
  }
  return { clean: entries.length === 0, entries }
}

/**
 * Count lines of a file for untracked-file statistics.
 * @param {string} file - absolute file path.
 * @returns {Promise<number>} line count, or 0 for unreadable files.
 */
async function countLines(file) {
  try {
    const text = await readFile(file, 'utf8')
    if (text === '') return 0
    return text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return 0
  }
}

/**
 * Summarize a fix's changed files with line counts.
 * @param {string} cwd - worktree path.
 * @param {string} baseSha - commit the worktree started from.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ path: string, display: string, added: number, deleted: number, binary: boolean, untracked: boolean }>>}
 *   changed files; `path` is relative to the worktree.
 */
export async function changedFiles(cwd, baseSha, signal) {
  const tracked = await git({ cwd, args: ['diff', '--numstat', '-z', '--no-renames', baseSha, '--'], signal, timeoutMs: 120000 })
  const files = new Map()
  if (tracked.code === 0) {
    for (const line of tracked.stdout.split('\u0000')) {
      if (line === '') continue
      const [addedText, deletedText, ...rest] = line.split('\t')
      const display = rest.join('\t')
      if (display === '') continue
      const binary = addedText === '-' || deletedText === '-'
      files.set(display, {
        path: display,
        display,
        added: binary ? 0 : Number(addedText) || 0,
        deleted: binary ? 0 : Number(deletedText) || 0,
        binary,
        untracked: false,
      })
    }
  }
  const status = await worktreeStatus(cwd, signal)
  for (const entry of status.entries) {
    if (files.has(entry.path)) continue
    if (!entry.status.includes('?') && !entry.status.includes('A')) continue
    const lines = await countLines(path.join(cwd, entry.path))
    files.set(entry.path, {
      path: entry.path,
      display: entry.path,
      added: lines,
      deleted: 0,
      binary: false,
      untracked: true,
    })
  }
  return [...files.values()].sort((left, right) => left.display.localeCompare(right.display))
}

/**
 * Parse a unified diff into hunks for browser rendering.
 * @param {string} patch - unified diff text for one file.
 * @returns {Array<{ oldStart: number, oldLines: number, newStart: number, newLines: number, lines: string[] }>} hunks.
 */
function parseHunks(patch) {
  const hunks = []
  let current = undefined
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header !== null) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      }
      hunks.push(current)
      continue
    }
    if (current !== undefined && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) {
      current.lines.push(line)
    }
  }
  return hunks
}

/**
 * Read one file's comparison between the worktree base and its fix commit.
 * @param {string} cwd - worktree path.
 * @param {string} baseSha - base commit.
 * @param {string} headSha - fix commit (or worktree HEAD).
 * @param {string} file - worktree-relative path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ kind: 'text', path: string, added: number, deleted: number, hunks: Array<object> } | { kind: 'binary', path: string } | { kind: 'missing', path: string }>}
 *   the comparison.
 */
export async function fileDiff(cwd, baseSha, headSha, file, signal) {
  const range = headSha !== '' ? [baseSha, headSha] : [baseSha]
  const stat = await git({
    cwd,
    args: ['diff', '--numstat', '--no-renames', ...range, '--', file],
    signal,
    timeoutMs: 60000,
  })
  const statLine = stat.stdout.split(/\r?\n/).find(line => line !== '') ?? ''
  const [addedText, deletedText] = statLine.split('\t')
  if (addedText === '-' || deletedText === '-') return { kind: 'binary', path: file }
  const patch = await git({
    cwd,
    args: ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', ...range, '--', file],
    signal,
    timeoutMs: 120000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (patch.code !== 0) return { kind: 'missing', path: file }
  const hunks = parseHunks(patch.stdout)
  if (hunks.length === 0 && patch.stdout.trim() === '') {
    if (headSha === '') {
      const untracked = await git({
        cwd,
        args: ['ls-files', '--others', '--exclude-standard', '-z', '--', file],
        signal,
        timeoutMs: 20000,
      })
      if (untracked.code === 0 && untracked.stdout.split('\u0000').includes(file)) {
        try {
          const bytes = await readFile(path.join(cwd, file))
          if (bytes.includes(0)) return { kind: 'binary', path: file }
          const text = bytes.toString('utf8')
          const rawLines = text === '' ? [] : text.split(/\r?\n/)
          if (text.endsWith('\n') && rawLines[rawLines.length - 1] === '') rawLines.pop()
          return {
            kind: 'text',
            path: file,
            added: rawLines.length,
            deleted: 0,
            hunks: rawLines.length === 0
              ? []
              : [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: rawLines.length, lines: rawLines.map(line => `+${line}`) }],
          }
        } catch {
          return { kind: 'missing', path: file }
        }
      }
    }
    return { kind: 'missing', path: file }
  }
  return {
    kind: 'text',
    path: file,
    added: Number(addedText) || 0,
    deleted: Number(deletedText) || 0,
    hunks,
  }
}

/**
 * Commit everything a fix agent changed inside its worktree.
 * @param {string} cwd - worktree path.
 * @param {string} message - commit message.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, sha: string, message: string }>} outcome.
 */
export async function commitAll(cwd, message, signal) {
  const add = await git({ cwd, args: ['add', '-A', '--', '.'], signal, timeoutMs: 120000 })
  if (add.code !== 0) return { ok: false, sha: '', message: add.stderr.trim() || 'git add 失败' }
  const commit = await git({ cwd, args: ['commit', '-m', message], signal, timeoutMs: 120000 })
  if (commit.code === 0) {
    const head = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
    return { ok: true, sha: head.stdout.trim(), message: '' }
  }
  // A fresh clone may carry no committer identity; use a local fallback that
  // never touches the repository configuration.
  const fallback = await git({
    cwd,
    args: ['-c', 'user.name=DSH Git Bugfix', '-c', 'user.email=dsh-git-bugfix@localhost', 'commit', '-m', message],
    signal,
    timeoutMs: 120000,
  })
  if (fallback.code !== 0) return { ok: false, sha: '', message: commit.stderr.trim() || fallback.stderr.trim() || 'git commit 失败' }
  const head = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
  return { ok: true, sha: head.stdout.trim(), message: '' }
}

/**
 * Read an in-progress operation that a merge (cherry-pick) would collide with.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<'' | 'cherry-pick' | 'merge' | 'revert' | 'rebase'>} the pending operation.
 */
export async function pendingOperation(root, signal) {
  for (const [kind, ref] of [['cherry-pick', 'CHERRY_PICK_HEAD'], ['merge', 'MERGE_HEAD'], ['revert', 'REVERT_HEAD'], ['rebase', 'rebase-merge']]) {
    const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', ref], signal, timeoutMs: 20000 })
    if (result.code === 0) return kind
  }
  return ''
}

/**
 * Stage specific resolved files in a worktree.
 * @param {string} cwd - worktree directory.
 * @param {string[]} files - worktree-relative paths.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function stageFiles(cwd, files, signal) {
  if (!Array.isArray(files) || files.length === 0) return { ok: true, message: '' }
  const result = await git({ cwd, args: ['add', '--', ...files], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git add 失败' }
}

/**
 * Read the current HEAD commit SHA of a worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<string>} full 40-char SHA, or empty string.
 */
export async function headSha(cwd, signal) {
  const result = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
  return result.code === 0 ? result.stdout.trim() : ''
}

/**
 * Reset a clean worktree back by one commit (used when withdrawing the tip commit).
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function resetBackOne(cwd, signal) {
  const result = await git({ cwd, args: ['reset', '--hard', 'HEAD~1'], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git reset 失败' }
}

/**
 * Revert one commit in a clean worktree; aborts automatically on conflicts so
 * the branch stays clean.
 * @param {string} cwd - worktree directory.
 * @param {string} sha - commit SHA to revert.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function revertCommit(cwd, sha, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=DSH Git Bugfix', '-c', 'user.email=dsh-git-bugfix@localhost', 'revert', '--no-edit', sha],
    signal,
    timeoutMs: 120000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  await git({ cwd, args: ['revert', '--abort'], signal, timeoutMs: 30000 }).catch(() => {})
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || 'git revert 失败').split(/\r?\n/).slice(0, 8).join('\n') }
}

/**
 * List unmerged paths in the repository.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<string[]>} conflicted paths.
 */
export async function conflictedFiles(root, signal) {
  const result = await git({ cwd: root, args: ['diff', '--name-only', '--diff-filter=U', '-z'], signal, timeoutMs: 60000 })
  if (result.code !== 0) return []
  return result.stdout.split('\u0000').filter(item => item !== '')
}

/**
 * Apply one fix commit onto the current local branch with `git cherry-pick`.
 * The command is local-only and stops on conflicts, leaving the repository in
 * the standard cherry-pick state for the human to resolve.
 * @param {string} root - repository root.
 * @param {string} sha - fix commit.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export function applyFixCommit(root, sha, signal) {
  return cherryPick(root, sha, signal)
}

/**
 * Continue an in-progress cherry-pick after the human resolved conflicts.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export function continueCherryPick(root, signal) {
  return continueCherryPickIn(root, signal)
}

/**
 * Abort an in-progress cherry-pick.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export function abortCherryPick(root, signal) {
  return abortCherryPickIn(root, signal)
}

/**
 * Read the current branch and whether the working tree is clean.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ branch: string, detached: boolean, clean: boolean }>} branch facts.
 */
export async function branchState(root, signal) {
  const [branch, status] = await Promise.all([
    git({ cwd: root, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 }),
    worktreeStatus(root, signal),
  ])
  return {
    branch: branch.code === 0 ? branch.stdout.trim() : '',
    detached: branch.code !== 0,
    clean: status.clean,
  }
}
