import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const BASE_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C.UTF-8',
  LANG: 'C.UTF-8',
}

// Remote operations are blocked globally; all fixes and merges stay local.
const FORBIDDEN_GIT_SUBCOMMANDS = new Set(['push', 'fetch', 'pull'])

export interface GitOptions {
  cwd: string
  args: string[]
  signal?: AbortSignal
  timeoutMs?: number
  maxBuffer?: number
}

export interface GitResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface RepoInfo {
  root: string
  gitDir: string
  branch: string
  detached: boolean
  head: string
  headShort: string
}

export interface LocalBranchInfo {
  name: string
  headShort: string
  committedAt: number
}

export type PendingGitOp = '' | 'cherry-pick' | 'merge' | 'revert' | 'rebase'

function gitSubcommand(args: string[]): string {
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

export function git({ cwd, args, signal, timeoutMs = 120000, maxBuffer = 32 * 1024 * 1024 }: GitOptions): Promise<GitResult> {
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

export async function resolveRepo(cwd: string, signal?: AbortSignal): Promise<RepoInfo | null> {
  const resolved = path.resolve(cwd)
  const top = await git({ cwd: resolved, args: ['rev-parse', '--show-toplevel'], signal, timeoutMs: 20000 })
  if (top.code !== 0) return null
  const root = path.resolve(top.stdout.trim())
  // Resolve the common Git directory before inspecting HEAD. A newly
  // initialised repository has no HEAD yet, but its metadata still belongs in
  // `.git`, never in the project working tree.
  const common = await git({ cwd: root, args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal, timeoutMs: 20000 })
  if (common.code !== 0 || !path.isAbsolute(common.stdout.trim())) {
    throw new Error('无法确认 Git 公共目录，已停止修改本地排除规则')
  }
  const gitDir = path.resolve(common.stdout.trim())
  const [head, branch] = await Promise.all([
    git({ cwd: root, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 }),
    git({ cwd: root, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 }),
  ])
  if (head.code !== 0) {
    return { root, gitDir, branch: '', detached: true, head: '', headShort: '' }
  }
  const sha = head.stdout.trim()
  const branchName = branch.code === 0 ? branch.stdout.trim() : ''
  return {
    root,
    gitDir,
    branch: branchName,
    detached: branchName === '',
    head: sha,
    headShort: sha.slice(0, 8),
  }
}

// Hide plugin worktrees via .git/info/exclude so tracked .gitignore stays untouched.
export async function ensureLocalExclude(repo: Pick<RepoInfo, 'root' | 'gitDir'>): Promise<void> {
  const excludePath = path.join(repo.gitDir, 'info', 'exclude')
  const marker = '/.dsh-git-bugfix/'
  let current = ''
  try {
    current = await readFile(excludePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (current.split(/\r?\n/).some(line => line.trim() === marker)) return
  await mkdir(path.dirname(excludePath), { recursive: true })
  const separator = current === '' || current.endsWith('\n') ? '' : '\n'
  await writeFile(excludePath, `${current}${separator}# dsh-git-bugfix isolated worktrees\n${marker}\n`, 'utf8')
}

export async function listLocalBranches(root: string, signal?: AbortSignal): Promise<LocalBranchInfo[]> {
  const result = await git({
    cwd: root,
    args: ['for-each-ref', '--format=%(refname:short)%00%(objectname:short)%00%(committerdate:unix)', 'refs/heads'],
    signal,
    timeoutMs: 30000,
  })
  if (result.code !== 0) return []
  const branches: LocalBranchInfo[] = []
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

export async function branchHead(root: string, branch: string, signal?: AbortSignal): Promise<{ sha: string; short: string } | null> {
  const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], signal, timeoutMs: 20000 })
  if (result.code !== 0) return null
  const sha = result.stdout.trim()
  if (sha === '') return null
  return { sha, short: sha.slice(0, 8) }
}

export async function headSha(cwd: string, signal?: AbortSignal): Promise<string> {
  const result = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
  return result.code === 0 ? result.stdout.trim() : ''
}

export async function pendingOperation(root: string, signal?: AbortSignal): Promise<PendingGitOp> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const location = await git({ cwd: root, args: ['rev-parse', '--git-path', name], signal, timeoutMs: 20000 })
    if (location.code !== 0 || !location.stdout.trim()) throw new Error('无法确认 Git rebase 状态')
    try {
      if ((await stat(path.resolve(root, location.stdout.trim()))).isDirectory()) return 'rebase'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const checks = [
    ['cherry-pick', 'CHERRY_PICK_HEAD'],
    ['merge', 'MERGE_HEAD'],
    ['revert', 'REVERT_HEAD'],
  ] as const
  for (const [kind, ref] of checks) {
    const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', ref], signal, timeoutMs: 20000 })
    if (result.code === 0) return kind
    if (result.code !== 1) throw new Error(result.stderr.trim() || '无法确认 Git 操作状态')
  }
  return ''
}
