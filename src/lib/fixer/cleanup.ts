import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { readdir, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { FixerError } from '../errors.js'
import { assertManagedWorktree, listWorktrees, removeWorktree } from '../git.js'
import { checkTip, deleteOwnedBranch } from '../lifecycle.js'
import { removeAttachment, resolvePluginPath } from '../paths.js'
import { STATE_DIR } from '../state.js'
import { cleanupBugAttachments } from './attachments.js'

export function recordCleanupWarning(record: any, { path: dirPath = '', branch = '', reason = '' }: {
  path?: string
  branch?: string
  reason?: string
}): void {
  if (!Array.isArray(record.cleanupWarnings)) record.cleanupWarnings = []
  const normPath = typeof dirPath === 'string' ? dirPath : ''
  const normBranch = typeof branch === 'string' ? branch : ''
  if (normPath === '' && normBranch === '') return
  const next = { path: normPath, branch: normBranch, reason: reason || '清理失败，请检查文件是否被占用', at: Date.now() }
  const idx = record.cleanupWarnings.findIndex((w: any) =>
    (normPath !== '' && w.path === normPath) || (normBranch !== '' && w.branch === normBranch),
  )
  if (idx >= 0) record.cleanupWarnings[idx] = next
  else record.cleanupWarnings.push(next)
}

export function clearCleanupWarning(record: any, { path: dirPath = '', branch = '' }: { path?: string; branch?: string }): void {
  if (!Array.isArray(record.cleanupWarnings) || record.cleanupWarnings.length === 0) return
  record.cleanupWarnings = record.cleanupWarnings.filter((w: any) =>
    !(dirPath !== '' && w.path === dirPath) && !(branch !== '' && w.branch === branch),
  )
}

async function removeEmptyDirTree(dirPath: string): Promise<void> {
  const entries = await readdir(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      const err = new Error(`ENOTEMPTY: directory not empty, rmdir '${dirPath}'`) as NodeJS.ErrnoException
      err.code = 'ENOTEMPTY'
      throw err
    }
    await removeEmptyDirTree(path.join(dirPath, entry.name))
  }
  await rmdir(dirPath)
}

export async function safeRemoveWorktree(record: any, worktreePath: string, branch = ''): Promise<boolean> {
  if (!worktreePath) return true
  const applyTarget = await resolvePluginPath(record.root, worktreePath, 'apply').catch(() => '')
  const canonicalTarget = await import('node:fs/promises').then(fs => fs.realpath(worktreePath)).catch(() => path.resolve(worktreePath))
  const registered = await listWorktrees(record.root)
  const isRegistered = registered.some(entry => {
    try {
      return path.relative(realpathSync(entry.path), canonicalTarget) === ''
    } catch {
      return path.relative(entry.path, path.resolve(worktreePath)) === ''
    }
  })
  if (isRegistered) {
    const area = /^bugfix\/\d{8}-\d{6}(?:-\d+)?$/.test(branch) ? 'branches' : 'worktrees'
    const res = await (applyTarget !== ''
      ? removeWorktree(record.root, worktreePath)
      : assertManagedWorktree(record.root, worktreePath, branch, area)
          .then(() => checkTip(record, branch, worktreePath))
          .then(() => removeWorktree(record.root, worktreePath)))
      .catch(err => ({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      }))
    if (res && res.ok === false) {
      recordCleanupWarning(record, { path: worktreePath, branch, reason: res.message })
      return false
    }
    clearCleanupWarning(record, { path: worktreePath })
    return true
  }
  let verified = ''
  for (const scope of ['worktrees', 'branches', 'apply'] as const) {
    try {
      verified = await resolvePluginPath(record.root, worktreePath, scope)
      break
    } catch {
      // Try next allowed scope.
    }
  }
  if (verified === '') {
    recordCleanupWarning(record, { path: worktreePath, branch, reason: '路径不在插件受管目录内，已跳过删除' })
    return false
  }
  const canCleanPartiallyRemoved = (applyTarget !== '' || Boolean(branch && record.ownedBranches?.[branch])) && !existsSync(path.join(verified, '.git'))
  let lastError = ''
  for (const waitMs of [0, 150, 300]) {
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs))
    try {
      if (canCleanPartiallyRemoved) {
        await rm(verified, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
      } else {
        // Without a Git registration or prior owned-branch removal, only an empty directory tree is safe to remove.
        await removeEmptyDirTree(verified)
      }
      lastError = ''
      break
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  if (existsSync(verified)) {
    recordCleanupWarning(record, { path: worktreePath, branch, reason: lastError || '目录被其他程序占用，无法自动删除' })
    return false
  }
  clearCleanupWarning(record, { path: worktreePath })
  return true
}

export async function safeDeleteBranch(record: any, branch: string, worktreePath = ''): Promise<boolean> {
  if (!branch) return true
  if (worktreePath && existsSync(worktreePath)) return false
  const res = await deleteOwnedBranch(record, branch)
    .then(() => ({ ok: true, message: '' }))
    .catch(err => ({
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    }))
  if (!res.ok) {
    recordCleanupWarning(record, { path: worktreePath, branch, reason: res.message })
    return false
  }
  clearCleanupWarning(record, { branch })
  return true
}

export async function resetBugToIdle(record: any, bug: any): Promise<void> {
  await cleanupBugAttachments(record.root, bug, record)
  bug.fix = {
    status: 'idle',
    attempt: bug.fix?.attempt ?? 0,
    branch: '',
    worktree: '',
    baseBranch: '',
    baseSha: '',
    commitSha: '',
    appliedCommitSha: '',
    appliedWithoutCommit: false,
    cause: '',
    change: '',
    summary: '',
    detail: '',
    files: [],
    verification: '',
    verificationVerdict: 'none',
    attachments: bug.fix.attachments,
    guidance: [],
    childSessionId: '',
    childName: '',
    error: '',
    startedAt: 0,
    endedAt: 0,
    pausedAt: 0,
    appliedAt: 0,
    mergedAt: 0,
    discardedAt: 0,
    appliedBy: '',
  }
}

export async function cleanupDefectArtifacts(record: any, bug: any): Promise<void> {
  if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree)) {
    await safeRemoveWorktree(record, bug.fix.worktree, bug.fix.branch)
  }
  if (bug.fix.branch !== '') await safeDeleteBranch(record, bug.fix.branch, bug.fix.worktree)
  await cleanupBugAttachments(record.root, bug, record)
}

export async function runRetryCleanup(record: any): Promise<void> {
  const warnings = Array.isArray(record.cleanupWarnings) ? [...record.cleanupWarnings] : []
  const attachmentsRoot = path.join(record.root, STATE_DIR, 'attachments')
  for (const item of warnings) {
    const resolvedItem = item.path ? path.resolve(record.root, item.path) : ''
    const attRel = resolvedItem ? path.relative(attachmentsRoot, resolvedItem) : ''
    if (attRel !== '' && attRel !== '..' && !attRel.startsWith('..' + path.sep) && !path.isAbsolute(attRel)) {
      try {
        await removeAttachment(record.root, item.path)
        for (const bug of record.bugs) {
          bug.fix.attachments = (bug.fix.attachments ?? []).filter((att: any) => path.resolve(record.root, att.path) !== resolvedItem)
        }
        clearCleanupWarning(record, { path: item.path })
      } catch (error) {
        recordCleanupWarning(record, { path: item.path, reason: error instanceof Error ? error.message : String(error) })
      }
      continue
    }
    if (item.path !== '' && existsSync(item.path)) {
      await safeRemoveWorktree(record, item.path, item.branch)
    } else if (item.path !== '') {
      clearCleanupWarning(record, { path: item.path })
    }
    const branchStillUsed = item.branch !== '' && (
      item.branch === record.integration?.branch
      || record.bugs.some((bug: any) => bug.fix?.branch === item.branch)
      || (/^bugfix\/\d{8}-\d{6}(?:-\d+)?$/.test(item.branch) && record.integration?.status !== 'active')
    )
    if (item.branch !== '' && (item.path === '' || !existsSync(item.path))) {
      if (branchStillUsed) {
        clearCleanupWarning(record, { branch: item.branch })
      } else {
        await safeDeleteBranch(record, item.branch, item.path)
      }
    }
  }
}

export function openCleanupDirectory(root: string, targetPath: string): { ok: true; opened: string } {
  const stateRoot = path.resolve(root, STATE_DIR)
  const requested = typeof targetPath === 'string' && targetPath.trim() !== '' ? path.resolve(root, targetPath) : stateRoot
  const rel = path.relative(stateRoot, requested)
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new FixerError('invalid-path', '只能打开当前仓库 .dsh-git-bugfix 内的目录')
  }
  let dirToOpen = requested.startsWith(path.join(stateRoot, 'attachments') + path.sep) ? path.dirname(requested) : requested
  while (!existsSync(dirToOpen) && dirToOpen !== stateRoot) {
    const parent = path.dirname(dirToOpen)
    if (parent === dirToOpen) break
    dirToOpen = parent
  }
  if (!existsSync(dirToOpen)) {
    dirToOpen = root
  } else {
    try {
      if (existsSync(stateRoot)) {
        const canonicalRoot = realpathSync(root)
        const canonicalStateRoot = realpathSync(stateRoot)
        const stateRel = path.relative(canonicalRoot, canonicalStateRoot)
        if (stateRel === '..' || stateRel.startsWith('..' + path.sep) || path.isAbsolute(stateRel)) {
          throw new FixerError('invalid-path', '只能打开当前仓库 .dsh-git-bugfix 内的目录')
        }
        const canonicalDir = realpathSync(dirToOpen)
        const canonicalRel = path.relative(canonicalStateRoot, canonicalDir)
        if (canonicalRel === '..' || canonicalRel.startsWith('..' + path.sep) || path.isAbsolute(canonicalRel)) {
          throw new FixerError('invalid-path', '只能打开当前仓库 .dsh-git-bugfix 内的目录')
        }
      }
      if (!statSync(dirToOpen).isDirectory()) {
        dirToOpen = path.dirname(dirToOpen)
      }
    } catch (error) {
      if (error instanceof FixerError) throw error
      throw new FixerError('invalid-path', '只能打开当前仓库 .dsh-git-bugfix 内的目录')
    }
  }
  const cmd = process.platform === 'win32' ? 'explorer.exe' : (process.platform === 'darwin' ? 'open' : 'xdg-open')
  const child = spawn(cmd, [dirToOpen], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
  return { ok: true, opened: dirToOpen }
}
