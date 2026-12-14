import { createHash } from 'node:crypto'
import { git } from './exec.js'

export interface CherryPickResult {
  ok: boolean
  skipped?: boolean
  conflict: string[]
  message: string
}

export interface WorkspaceSnapshot {
  staged: Set<string>
  unstaged: Set<string>
  untracked: Set<string>
  conflicted: Set<string>
  paths: Set<string>
  /** Index mode/object/stage tuples keyed by path, including unmerged stages. */
  index: Map<string, string>
}

async function changedPathSet(cwd: string, args: string[], signal?: AbortSignal): Promise<Set<string>> {
  const result = await git({ cwd, args, signal, timeoutMs: 60000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 工作区变更')
  return new Set(result.stdout.split('\u0000').filter(item => item !== ''))
}

export async function indexSnapshot(cwd: string, signal?: AbortSignal): Promise<Map<string, string>> {
  const result = await git({ cwd, args: ['ls-files', '-s', '-z'], signal, timeoutMs: 60000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 索引')
  const entries = new Map<string, string[]>()
  for (const record of result.stdout.split('\u0000')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const metadata = record.slice(0, tab)
    const file = record.slice(tab + 1)
    const values = entries.get(file) ?? []
    values.push(metadata)
    entries.set(file, values)
  }
  return new Map([...entries.entries()].map(([file, values]) => [file, values.sort().join('\u0000')]))
}

// Git emits ls-files in index order. Retain only a digest in state, never the full index.
export function indexGuard(index: Map<string, string>, conflicts: string[]): string {
  const excluded = new Set(conflicts)
  const digest = createHash('sha256')
  for (const [file, value] of index) {
    if (!excluded.has(file)) digest.update(JSON.stringify([file, value]))
  }
  return digest.digest('hex')
}

/** Capture index, worktree, untracked, and unmerged path sets before a merge commit. */
export async function workspaceSnapshot(cwd: string, signal?: AbortSignal): Promise<WorkspaceSnapshot> {
  const [staged, unstaged, untracked, conflicted, index] = await Promise.all([
    changedPathSet(cwd, ['diff', '--name-only', '--cached', '-z'], signal),
    changedPathSet(cwd, ['diff', '--name-only', '-z'], signal),
    changedPathSet(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], signal),
    changedPathSet(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'], signal),
    indexSnapshot(cwd, signal),
  ])
  const paths = new Set<string>([...staged, ...unstaged, ...untracked, ...conflicted])
  return { staged, unstaged, untracked, conflicted, paths, index }
}

export async function conflictedFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const result = await git({ cwd: root, args: ['diff', '--name-only', '--diff-filter=U', '-z'], signal, timeoutMs: 60000 })
  if (result.code !== 0) return []
  return result.stdout.split('\u0000').filter(item => item !== '')
}

export async function cherryPick(cwd: string, sha: string, signal?: AbortSignal): Promise<CherryPickResult> {
  const result = await git({ cwd, args: ['cherry-pick', '--no-edit', sha], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const combined = `${result.stderr}\n${result.stdout}`
  // Only skip when Git explicitly reports an empty cherry-pick and no unmerged paths remain.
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

export async function continueCherryPickIn(cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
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

export async function abortCherryPickIn(cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const result = await git({ cwd, args: ['cherry-pick', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

export async function mergeBranch(cwd: string, branch: string, signal?: AbortSignal): Promise<{ ok: boolean; conflict: string[]; message: string }> {
  const result = await git({ cwd, args: ['merge', '--no-ff', '--no-edit', branch], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const message = (result.stderr.trim() || result.stdout.trim() || 'git merge 失败')
    .split(/\r?\n/).slice(0, 12).join('\n')
  return { ok: false, conflict, message }
}

export async function continueMergeIn(cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=DSH Git Bugfix', '-c', 'user.email=dsh-git-bugfix@localhost', 'commit', '--no-edit'],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
}

export async function abortMergeIn(cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const result = await git({ cwd, args: ['merge', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

export async function commitAll(cwd: string, message: string, signal?: AbortSignal): Promise<{ ok: boolean; sha: string; message: string }> {
  const add = await git({ cwd, args: ['add', '-A', '--', '.'], signal, timeoutMs: 120000 })
  if (add.code !== 0) return { ok: false, sha: '', message: add.stderr.trim() || 'git add 失败' }
  const commit = await git({ cwd, args: ['commit', '-m', message], signal, timeoutMs: 120000 })
  if (commit.code === 0) {
    const head = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
    return { ok: true, sha: head.stdout.trim(), message: '' }
  }
  // Fresh clones may lack user.name/user.email; pass local flags instead of mutating repo config.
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

export async function stageFiles(cwd: string, files: string[], signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  if (!Array.isArray(files) || files.length === 0) return { ok: true, message: '' }
  const result = await git({ cwd, args: ['--literal-pathspecs', 'add', '--', ...files], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git add 失败' }
}

export async function resetBackOne(cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const result = await git({ cwd, args: ['reset', '--hard', 'HEAD~1'], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git reset 失败' }
}

export async function revertCommit(cwd: string, sha: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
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

export function applyFixCommit(root: string, sha: string, signal?: AbortSignal): Promise<CherryPickResult> {
  return cherryPick(root, sha, signal)
}

export function continueCherryPick(root: string, signal?: AbortSignal): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
  return continueCherryPickIn(root, signal)
}

export function abortCherryPick(root: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  return abortCherryPickIn(root, signal)
}
