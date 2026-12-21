import { existsSync } from 'node:fs'
import { lstat, open, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { resolvePluginPath } from '../paths.js'
import { git } from './exec.js'

export interface WorktreeEntry {
  path: string
  branch: string
  head: string
  prunable: boolean
}

export type WorktreeArea = '' | 'worktrees' | 'branches' | 'apply'

export interface ChangedFileStat {
  path: string
  display: string
  added: number
  deleted: number
  binary: boolean
  untracked: boolean
}

export interface ParsedDiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type FileDiffResult =
  | { kind: 'text'; path: string; added: number; deleted: number; hunks: ParsedDiffHunk[] }
  | { kind: 'binary'; path: string }
  | { kind: 'missing'; path: string }

// Diff previews are UI diagnostics. Keep them bounded even when a repository
// contains a generated or otherwise unexpectedly large untracked file.
const MAX_INSPECT_FILE_BYTES = 8 * 1024 * 1024

export async function listWorktrees(root: string, signal?: AbortSignal): Promise<WorktreeEntry[]> {
  const result = await git({ cwd: root, args: ['worktree', 'list', '--porcelain'], signal, timeoutMs: 30000 })
  if (result.code !== 0) throw new Error(result.stderr || '无法确认工作区列表')
  const entries: WorktreeEntry[] = []
  let current: WorktreeEntry | undefined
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

// Guard persisted paths against stale state or symlink redirection before mutating Git state.
export async function assertManagedWorktree(
  root: string,
  directory: string,
  branch: string,
  area: WorktreeArea = '',
  signal?: AbortSignal,
): Promise<WorktreeEntry> {
  if (typeof root !== 'string' || root.trim() === '') throw new Error('缺少 Git 仓库根目录')
  if (typeof directory !== 'string' || directory.trim() === '') throw new Error('缺少 Git 工作区路径')
  if (typeof branch !== 'string' || branch.trim() === '') throw new Error('缺少预期分支')
  if (!['', 'worktrees', 'branches', 'apply'].includes(area)) throw new Error('无效的 Git 工作区范围')

  const repository = path.resolve(root)
  const target = path.resolve(directory)
  if (area !== '') await resolvePluginPath(repository, target, area)

  let canonicalTarget: string
  try {
    canonicalTarget = await realpath(target)
  } catch {
    throw new Error('Git 工作区不存在')
  }
  const entries = await listWorktrees(repository, signal)
  let match: WorktreeEntry | undefined
  for (const entry of entries) {
    try {
      if ((await realpath(entry.path)) === canonicalTarget) {
        match = entry
        break
      }
    } catch {
      // Ignore pruned/stale entries while searching for a live match.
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

export async function createWorktree({ root, worktreePath, branch, baseSha, signal }: {
  root: string
  worktreePath: string
  branch: string
  baseSha: string
  signal?: AbortSignal
}): Promise<{ ok: boolean; message: string }> {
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

export async function createApplyWorktree({ root, worktreePath, branch, signal }: {
  root: string
  worktreePath: string
  branch: string
  signal?: AbortSignal
}): Promise<{ ok: boolean; message: string }> {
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

export async function removeWorktree(root: string, worktreePath: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const target = await resolvePluginPath(root, worktreePath)
  const canonicalTarget = await realpath(target).catch(() => target)
  const registered = await listWorktrees(root, signal)
  const isRegistered = await Promise.all(registered.map(async entry => {
    const canonicalEntry = await realpath(entry.path).catch(() => entry.path)
    return path.relative(canonicalEntry, canonicalTarget) === ''
  }))
  if (!isRegistered.some(Boolean)) throw new Error('工作区未在当前仓库注册')
  const result = await git({ cwd: root, args: ['worktree', 'remove', '--force', target], signal, timeoutMs: 120000 })
  // Never bypass Git's refusal (e.g. locked worktree) with recursive rm or global prune.
  if (result.code === 0 && !existsSync(target)) return { ok: true, message: '' }
  if (existsSync(target) && !existsSync(path.join(target, '.git'))) {
    const postRegistered = await listWorktrees(root, signal)
    const stillRegistered = (await Promise.all(postRegistered.map(async entry => {
      const canonicalEntry = await realpath(entry.path).catch(() => entry.path)
      return path.relative(canonicalEntry, canonicalTarget) === ''
    }))).some(Boolean)
    if (!stillRegistered) {
      try {
        await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
        if (!existsSync(target)) return { ok: true, message: '' }
      } catch {
        // Fall through to return Git/filesystem failure below.
      }
    }
  }
  return { ok: false, message: result.stderr.trim() || result.stdout.trim() || '工作区仍被占用，无法自动删除' }
}

export async function deleteBranch(root: string, branch: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const result = await git({ cwd: root, args: ['branch', '-D', branch], signal, timeoutMs: 30000 })
  if (result.code === 0 || /not found/i.test(result.stderr)) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || result.stdout.trim() || `无法删除分支 ${branch}` }
}

export async function worktreeStatus(cwd: string, signal?: AbortSignal): Promise<{ clean: boolean; entries: Array<{ status: string; path: string }> }> {
  const result = await git({ cwd, args: ['status', '--porcelain=v1', '-z', '--untracked-files=all'], signal, timeoutMs: 60000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 工作区状态')
  const entries: Array<{ status: string; path: string }> = []
  const parts = result.stdout.split('\u0000')
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (part.length < 4) continue
    const status = part.slice(0, 2)
    const file = part.slice(3)
    entries.push({ status, path: file })
    if (status.includes('R') || status.includes('C')) index += 1
  }
  return { clean: entries.length === 0, entries }
}

async function readSafeWorktreeFile(cwd: string, file: string): Promise<Buffer | null> {
  const root = await realpath(cwd).catch(() => '')
  const target = path.resolve(cwd, file)
  if (root === '') return null
  const relative = path.relative(path.resolve(cwd), target)
  if (relative === '' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  try {
    const metadata = await lstat(target)
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_INSPECT_FILE_BYTES) return null
    const canonical = await realpath(target)
    const canonicalRelative = path.relative(root, canonical)
    if (canonicalRelative === '' || canonicalRelative.startsWith('..' + path.sep) || path.isAbsolute(canonicalRelative)) return null
    const handle = await open(target, 'r')
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino ||
          opened.size > MAX_INSPECT_FILE_BYTES) return null
      const bytes = Buffer.alloc(opened.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      return bytes.subarray(0, offset)
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function countLines(cwd: string, file: string): Promise<number> {
  try {
    const bytes = await readSafeWorktreeFile(cwd, file)
    if (bytes === null || bytes.includes(0)) return 0
    const text = bytes.toString('utf8')
    if (text === '') return 0
    return text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return 0
  }
}

export async function changedFiles(cwd: string, baseSha: string, signal?: AbortSignal): Promise<ChangedFileStat[]> {
  const tracked = await git({ cwd, args: ['diff', '--numstat', '-z', '--no-renames', baseSha, '--'], signal, timeoutMs: 120000 })
  const files = new Map<string, ChangedFileStat>()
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
    const lines = await countLines(cwd, entry.path)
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

function parseHunks(patch: string): ParsedDiffHunk[] {
  const hunks: ParsedDiffHunk[] = []
  let current: ParsedDiffHunk | undefined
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

export async function fileDiff(cwd: string, baseSha: string, head: string, file: string, signal?: AbortSignal): Promise<FileDiffResult> {
  const range = head !== '' ? [baseSha, head] : [baseSha]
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
    if (head === '') {
      const untracked = await git({
        cwd,
        args: ['ls-files', '--others', '--exclude-standard', '-z', '--', file],
        signal,
        timeoutMs: 20000,
      })
      if (untracked.code === 0 && untracked.stdout.split('\u0000').includes(file)) {
        try {
          const bytes = await readSafeWorktreeFile(cwd, file)
          if (bytes === null) return { kind: 'missing', path: file }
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

export async function branchState(root: string, signal?: AbortSignal): Promise<{ branch: string; detached: boolean; clean: boolean }> {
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
