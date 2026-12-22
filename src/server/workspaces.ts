import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FixerError } from '../lib/errors.js'
import { withFileLock } from '../lib/file-lock.js'
import { resolveRepo } from '../lib/git.js'

export interface WorkspaceEntry {
  root: string
  name: string
  branch: string
  addedAt: number
}

export interface DirectoryEntry {
  name: string
  path: string
  isGit: boolean
}

function defaultRegistryPath(): string {
  return path.join(os.homedir(), '.dsh-git-bugfix', 'workspaces.json')
}

async function readEntries(registryPath: string): Promise<WorkspaceEntry[]> {
  try {
    const raw = await readFile(registryPath, 'utf8')
    let parsed: any
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new FixerError('workspace-registry-corrupt', `工作区注册表 JSON 格式损坏：${registryPath}`)
    }
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.workspaces)) {
      throw new FixerError('workspace-registry-corrupt', `工作区注册表格式无效：${registryPath}`)
    }
    const entries: WorkspaceEntry[] = []
    for (const item of parsed.workspaces) {
      if (item === null || typeof item !== 'object' || typeof item.root !== 'string' || item.root.trim() === '') {
        throw new FixerError('workspace-registry-corrupt', `工作区注册表包含无效条目：${registryPath}`)
      }
      entries.push({
        root: item.root,
        name: typeof item.name === 'string' && item.name !== '' ? item.name : path.basename(item.root),
        branch: typeof item.branch === 'string' ? item.branch : '',
        addedAt: Number.isFinite(item.addedAt) ? Number(item.addedAt) : 0,
      })
    }
    return entries
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    if (error instanceof FixerError) throw error
    throw new FixerError('workspace-registry-read-failed', `无法读取工作区注册表：${registryPath}`)
  }
}

async function writeEntries(registryPath: string, entries: WorkspaceEntry[]): Promise<void> {
  const dir = path.dirname(registryPath)
  await mkdir(dir, { recursive: true })
  const tmp = `${registryPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, JSON.stringify({ version: 1, workspaces: entries }, null, 2), 'utf8')
    await rename(tmp, registryPath)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

function registryLockPath(registryPath: string): string {
  return `${registryPath}.lock`
}

function workspaceKey(inputPath: string): string {
  const resolved = path.resolve(inputPath)
  // Windows paths are case-insensitive. POSIX paths are case-sensitive, so do
  // not fold their case and accidentally merge two distinct repositories.
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function realOrResolved(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function normalizeAllowedRoots(roots?: string[]): string[] {
  if (!Array.isArray(roots) || roots.length === 0) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of roots) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed === '') continue
    const normalized = realOrResolved(trimmed)
    const key = workspaceKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

export function isPathWithinRoots(targetPath: string, roots: string[]): boolean {
  if (roots.length === 0) return true
  const resolved = realOrResolved(targetPath)
  const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  for (const root of roots) {
    const normRoot = process.platform === 'win32' ? root.toLowerCase() : root
    const rel = path.relative(normRoot, normTarget)
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      return true
    }
  }
  return false
}

async function hydrateEntries(entries: WorkspaceEntry[]): Promise<WorkspaceEntry[]> {
  return Promise.all(entries.map(async entry => {
    if (!existsSync(entry.root)) {
      return { ...entry, branch: '' }
    }
    try {
      const info = await resolveRepo(entry.root)
      if (!info) return { ...entry, branch: '' }
      return { ...entry, root: info.root, name: path.basename(info.root), branch: info.branch }
    } catch {
      return { ...entry, branch: '' }
    }
  }))
}

export function createWorkspaceStore(registryPath = defaultRegistryPath(), options: { allowedRoots?: string[] } = {}) {
  const allowedRoots = normalizeAllowedRoots(options.allowedRoots)
  let writeChain: Promise<unknown> = Promise.resolve()
  const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(fn, fn)
    writeChain = next.catch(() => {})
    return next
  }

  const list = async (): Promise<WorkspaceEntry[]> => {
    const entries = await readEntries(registryPath)
    const hydrated = await hydrateEntries(entries)
    if (allowedRoots.length === 0) return hydrated
    return hydrated.filter(entry => isPathWithinRoots(entry.root, allowedRoots))
  }

  const browse = async (inputPath = ''): Promise<{ current: string; parent: string; canGoUp: boolean; entries: DirectoryEntry[] }> => {
    let trimmed = inputPath.trim()
    if (trimmed === '') {
      if (allowedRoots.length > 0) {
        const roots = allowedRoots
          .filter(root => existsSync(root))
          .map(root => ({ name: path.basename(root) || root, path: root, isGit: existsSync(path.join(root, '.git')) }))
        return { current: '', parent: '', canGoUp: false, entries: roots }
      }
      if (process.platform === 'win32') {
        const drives: DirectoryEntry[] = []
        for (let code = 65; code <= 90; code += 1) {
          const drive = `${String.fromCharCode(code)}:\\`
          if (existsSync(drive)) {
            drives.push({ name: drive, path: drive, isGit: existsSync(path.join(drive, '.git')) })
          }
        }
        return { current: '', parent: '', canGoUp: false, entries: drives }
      }
      return browse('/')
    }
    if (process.platform === 'win32' && /^[a-zA-Z]:$/.test(trimmed)) {
      trimmed = `${trimmed}\\`
    }
    const target = path.resolve(trimmed)
    if (!isPathWithinRoots(target, allowedRoots)) {
      throw new FixerError('forbidden-path', '不允许访问白名单目录之外的路径')
    }
    if (!existsSync(target)) throw new FixerError('not-found', `目录不存在：${target}`)
    let dirents
    try {
      dirents = await readdir(target, { withFileTypes: true })
    } catch (error) {
      throw new FixerError('read-failed', `无法读取目录：${error instanceof Error ? error.message : String(error)}`)
    }
    const entries: DirectoryEntry[] = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue
      if (dirent.name.startsWith('.') && dirent.name !== '.dsh-git-bugfix') continue
      const full = path.join(target, dirent.name)
      if (!isPathWithinRoots(full, allowedRoots)) continue
      entries.push({
        name: dirent.name,
        path: full,
        isGit: existsSync(path.join(full, '.git')),
      })
    }
    entries.sort((a, b) => Number(b.isGit) - Number(a.isGit) || a.name.localeCompare(b.name))
    const parent = path.dirname(target)
    const isDriveRoot = parent === target
    const isAllowedRoot = allowedRoots.length > 0 && allowedRoots.some(root => workspaceKey(root) === workspaceKey(realOrResolved(target)))
    return {
      current: target,
      parent: (isDriveRoot || isAllowedRoot) ? '' : parent,
      canGoUp: isAllowedRoot ? allowedRoots.length > 1 : (process.platform === 'win32' ? true : !isDriveRoot),
      entries: entries.slice(0, 200),
    }
  }

  return {
    list,

    add(inputPath: string): Promise<{ workspace: WorkspaceEntry; workspaces: WorkspaceEntry[] }> {
      return runSerialized(async () => {
        const trimmed = typeof inputPath === 'string' ? inputPath.trim() : ''
        if (trimmed === '') throw new FixerError('invalid-path', '请输入有效的 Git 仓库路径')
        const resolved = path.resolve(trimmed)
        if (!isPathWithinRoots(resolved, allowedRoots)) {
          throw new FixerError('forbidden-path', '不允许添加白名单目录之外的 Git 仓库')
        }
        if (!existsSync(resolved)) throw new FixerError('not-found', `目录不存在：${resolved}`)
        let info
        try {
          info = await resolveRepo(resolved)
        } catch {
          throw new FixerError('not-git-repo', `不是有效的 Git 仓库：${resolved}`)
        }
        if (!info) throw new FixerError('not-git-repo', `不是有效的 Git 仓库：${resolved}`)
        if (!isPathWithinRoots(info.root, allowedRoots)) {
          throw new FixerError('forbidden-path', '不允许添加白名单目录之外的 Git 仓库')
        }
        const lockPath = registryLockPath(registryPath)
        await mkdir(path.dirname(lockPath), { recursive: true })
        return withFileLock(lockPath, async () => {
          const entries = await readEntries(registryPath)
          const norm = workspaceKey(info.root)
          const existing = entries.find(item => workspaceKey(item.root) === norm)
          const workspace: WorkspaceEntry = {
            root: info.root,
            name: path.basename(info.root),
            branch: info.branch,
            addedAt: existing?.addedAt ?? Date.now(),
          }
          const next = existing
            ? entries.map(item => (workspaceKey(item.root) === norm ? workspace : item))
            : [...entries, workspace]
          await writeEntries(registryPath, next)
          return { workspace, workspaces: await hydrateEntries(next) }
        })
      })
    },

    remove(root: string): Promise<WorkspaceEntry[]> {
      return runSerialized(async () => {
        const trimmed = typeof root === 'string' ? root.trim() : ''
        if (trimmed === '') return list()
        const lockPath = registryLockPath(registryPath)
        await mkdir(path.dirname(lockPath), { recursive: true })
        return withFileLock(lockPath, async () => {
          const norm = workspaceKey(trimmed)
          const entries = await readEntries(registryPath)
          const next = entries.filter(item => workspaceKey(item.root) !== norm)
          await writeEntries(registryPath, next)
          return hydrateEntries(next)
        })
      })
    },

    browse,
  }
}
