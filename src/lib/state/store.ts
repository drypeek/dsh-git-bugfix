import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ensureLocalExclude, listLocalBranches, listWorktrees, resolveRepo, type RepoInfo } from '../git.js'
import { FixerError } from '../errors.js'
import { withFileLock } from '../file-lock.js'
import { resolvePluginPath } from '../paths.js'
import { scanRepoSkills } from '../skills.js'
import type {
  CordisContext,
  CordisLogger,
  DefectInput,
  DefectRecord,
  IntegrationState,
  MergeState,
  RepoRecord,
} from '../types.js'
import {
  clampParallel,
  compareDefectOrder,
  DEFAULT_SETTINGS,
  initialFix,
  MAX_STATE_BYTES,
  normalizeBug,
  normalizeDiagnoseMode,
  normalizeOwnedBranches,
  normalizeSubagentModel,
  normalizeSubagentModels,
  normalizeSubagentProvider,
  STATE_DIR,
  STATE_VERSION,
} from './normalize.js'

function stateFailure(code: string, message: string, cause?: unknown): Error & { code: string } {
  const error = new Error(message, cause === undefined ? undefined : { cause }) as Error & { code: string }
  error.code = code
  return error
}

async function resolveStateFile(root: string, suffix = 'state.json'): Promise<string> {
  const target = path.join(root, STATE_DIR, suffix)
  try {
    return await resolvePluginPath(root, target)
  } catch (error) {
    throw stateFailure('state-path-invalid', '插件状态路径不在仓库管理目录内，已停止读取或写入', error)
  }
}

export class RepoStore {
  readonly records = new Map<string, RepoRecord>()
  readonly loading = new Map<string, Promise<RepoRecord>>()
  readonly ctx: CordisContext
  readonly logger?: CordisLogger
  private readonly revisions = new WeakMap<RepoRecord, number>()

  constructor({ ctx, logger }: { ctx: CordisContext; logger?: CordisLogger }) {
    this.ctx = ctx
    this.logger = logger
  }

  async ensure(cwd: string, signal?: AbortSignal): Promise<{ record: RepoRecord } | { error: string; cwd: string }> {
    const repo = await resolveRepo(cwd, signal)
    if (repo === null) return { error: 'not-git-repository', cwd: path.resolve(cwd) }
    const cached = this.records.get(repo.root)
    if (cached !== undefined) {
      cached.branch = repo.branch
      cached.detached = repo.detached
      cached.head = repo.head
      cached.headShort = repo.headShort
      return { record: cached }
    }
    const pending = this.loading.get(repo.root)
    if (pending !== undefined) return { record: await pending }
    const loading = (async () => {
      await ensureLocalExclude(repo)
      const record = await this.load(repo)
      this.records.set(repo.root, record)
      return record
    })()
    this.loading.set(repo.root, loading)
    try {
      return { record: await loading }
    } finally {
      if (this.loading.get(repo.root) === loading) this.loading.delete(repo.root)
    }
  }

  async load(repo: RepoInfo): Promise<RepoRecord> {
    const statePath = await resolveStateFile(repo.root)
    let stored: any
    try {
      const info = await stat(statePath)
      if (!info.isFile()) throw stateFailure('state-invalid', '插件状态文件不是普通文件，已停止读取')
      if (info.size > MAX_STATE_BYTES) throw stateFailure('state-too-large', '插件状态文件过大，已停止读取')
      const text = await readFile(statePath, 'utf8')
      try {
        stored = JSON.parse(text)
      } catch (error) {
        throw stateFailure('state-corrupt', '插件状态文件格式损坏，已停止读取；原文件未被覆盖', error)
      }
      if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) {
        throw stateFailure('state-corrupt', '插件状态文件内容无效，已停止读取；原文件未被覆盖')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        stored = undefined
      } else {
        throw error
      }
    }
    const settings = {
      parallel: clampParallel(stored?.settings?.parallel ?? DEFAULT_SETTINGS.parallel),
      verify: stored?.settings?.verify === true,
      skillPath: typeof stored?.settings?.skillPath === 'string' ? stored.settings.skillPath : '',
      baseBranch: typeof stored?.settings?.baseBranch === 'string' ? stored.settings.baseBranch : DEFAULT_SETTINGS.baseBranch,
      commitTemplate: typeof stored?.settings?.commitTemplate === 'string' ? stored.settings.commitTemplate : '',
      autoApply: stored?.settings?.autoApply !== false,
      diagnoseMode: normalizeDiagnoseMode(stored?.settings?.diagnoseMode),
      subagentProvider: normalizeSubagentProvider(stored?.settings?.subagentProvider),
      subagentModel: normalizeSubagentModel(stored?.settings?.subagentModel),
      subagentModels: normalizeSubagentModels(stored?.settings?.subagentModels),
    }
    if (settings.subagentProvider !== 'spawn' && settings.subagentModel !== '' && settings.subagentModels[settings.subagentProvider] === undefined) {
      settings.subagentModels[settings.subagentProvider] = settings.subagentModel
    }
    const bugs = Array.isArray(stored?.bugs)
      ? stored.bugs.filter((bug: any) => bug !== null && typeof bug === 'object' && typeof bug.key === 'string').map(normalizeBug)
      : []
    for (const bug of bugs) {
      if (bug.fix.status === 'running' || bug.fix.status === 'preparing') {
        bug.fix.status = 'failed'
        bug.fix.error = '进程中断（DSH 已重启或页面重新打开），可重新修复'
        bug.fix.endedAt = bug.fix.endedAt || Date.now()
      }
    }
    const skills = await scanRepoSkills(repo.root)
    const skillExists = skills.some(skill => skill.path === settings.skillPath)
    if (!skillExists) {
      const preferred = skills.find(skill => skill.score > 0) ?? skills[0]
      settings.skillPath = preferred?.path ?? ''
    }
    const storedMerge: MergeState | null = stored?.merge !== null && typeof stored?.merge === 'object'
      && typeof stored.merge?.key === 'string'
      && typeof stored.merge?.dir === 'string'
      ? {
          kind: stored.merge.kind === 'integration-merge' ? 'integration-merge' : 'fix-apply',
          key: stored.merge.key,
          dir: stored.merge.dir,
          files: Array.isArray(stored.merge.files) ? stored.merge.files.filter((file: unknown) => typeof file === 'string') : [],
          branch: typeof stored.merge.branch === 'string' ? stored.merge.branch : '',
          mode: stored.merge.mode === 'auto' ? 'auto' : 'manual',
          temp: stored.merge.temp === true,
          indexGuard: typeof stored.merge.indexGuard === 'string' ? stored.merge.indexGuard : undefined,
          originalConflicts: Array.isArray(stored.merge.originalConflicts)
            ? stored.merge.originalConflicts.filter((file: unknown) => typeof file === 'string')
            : undefined,
          message: typeof stored.merge.message === 'string' ? stored.merge.message : '',
          startedAt: Number(stored.merge.startedAt) || 0,
        }
      : null
    const storedIntegration: IntegrationState | null = stored?.integration !== null && typeof stored?.integration === 'object'
      && typeof stored.integration?.branch === 'string'
      && typeof stored.integration?.baseBranch === 'string'
      ? {
          branch: stored.integration.branch,
          baseBranch: stored.integration.baseBranch,
          baseSha: typeof stored.integration.baseSha === 'string' ? stored.integration.baseSha : '',
          worktree: typeof stored.integration.worktree === 'string' ? stored.integration.worktree : '',
          createdAt: Number(stored.integration.createdAt) || 0,
          mergedAt: Number(stored.integration.mergedAt) || 0,
          status: stored.integration.status === 'merged' ? 'merged' : 'active',
        }
      : null
    const ownedBranches = normalizeOwnedBranches(stored?.ownedBranches, bugs)
    const storedBrief = stored?.repoBrief !== null && typeof stored?.repoBrief === 'object'
      && typeof stored.repoBrief?.text === 'string' && stored.repoBrief.text.trim() !== ''
      ? {
          text: stored.repoBrief.text.trim(),
          generatedAt: Number(stored.repoBrief.generatedAt) || 0,
          baseBranch: String(stored.repoBrief.baseBranch ?? ''),
          baseSha: String(stored.repoBrief.baseSha ?? ''),
        }
      : null
    const record: RepoRecord = {
      version: STATE_VERSION,
      rootSessionId: typeof stored?.rootSessionId === 'string' ? stored.rootSessionId : '',
      root: repo.root,
      gitDir: repo.gitDir,
      branch: repo.branch,
      detached: repo.detached,
      head: repo.head,
      headShort: repo.headShort,
      settings,
      skills,
      branches: [],
      allBranchNames: [],
      bugs,
      ownedBranches,
      model: null,
      batch: { running: false, aborted: false, total: 0, done: 0, startedAt: 0, finishedAt: 0 },
      merge: storedMerge,
      integration: storedIntegration,
      cleanupWarnings: Array.isArray(stored?.cleanupWarnings)
        ? stored.cleanupWarnings
          .filter((item: any) => item !== null && typeof item === 'object' && (typeof item.path === 'string' || typeof item.branch === 'string'))
          .map((item: any) => ({
            path: typeof item.path === 'string' ? item.path : '',
            branch: typeof item.branch === 'string' ? item.branch : '',
            reason: typeof item.reason === 'string' ? item.reason : '',
            at: typeof item.at === 'number' ? item.at : 0,
          }))
        : [],
      repoBrief: storedBrief,
      runtime: {
        active: new Map(),
        waiters: new Map(),
        queue: [],
        batchPromise: null,
        applyChain: Promise.resolve(),
        briefPromise: null,
        mergeAi: null,
      },
      saveChain: Promise.resolve(),
      updatedAt: Date.now(),
    }
    await this.refreshBranches(record)
    this.revisions.set(record, Number.isFinite(Number(stored?.updatedAt)) ? Number(stored.updatedAt) : 0)
    return record
  }

  async operationLockPath(root: string): Promise<string> {
    // Resolve the managed path before the lock helper creates its parent. This
    // prevents a swapped .dsh-git-bugfix junction from redirecting the lock.
    return resolveStateFile(root, 'repo.lock')
  }

  async diskRevision(root: string): Promise<number> {
    const target = await resolveStateFile(root)
    try {
      const info = await stat(target)
      if (!info.isFile() || info.size > MAX_STATE_BYTES) throw stateFailure('state-invalid', '插件状态文件无效或过大')
      const current = JSON.parse(await readFile(target, 'utf8'))
      if (!current || typeof current !== 'object' || Array.isArray(current)) throw stateFailure('state-corrupt', '插件状态文件格式损坏')
      return Number.isFinite(Number(current.updatedAt)) ? Number(current.updatedAt) : 0
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw error
    }
  }

  async reload(record: RepoRecord, rejectStale = false): Promise<RepoRecord> {
    if (await this.diskRevision(record.root) === (this.revisions.get(record) ?? 0)) return record
    if (rejectStale || record.runtime.active.size || record.runtime.waiters.size || record.batch.running) {
      throw new FixerError('state-stale', '仓库状态已被另一个实例更新，请刷新后重试')
    }
    const repo = await resolveRepo(record.root)
    if (!repo) throw stateFailure('not-git-repository', '当前工作目录不是 Git 仓库')
    const fresh = await this.load(repo)
    Object.assign(record, fresh, { runtime: record.runtime, saveChain: record.saveChain })
    this.revisions.set(record, this.revisions.get(fresh) ?? 0)
    return record
  }

  async save(record: RepoRecord): Promise<void> {
    const saving = record.saveChain.then(async () => {
      const lockPath = await this.operationLockPath(record.root)
      await withFileLock(lockPath, async () => {
        const target = await resolveStateFile(record.root)
        const expectedRevision = this.revisions.get(record) ?? 0
        const currentRevision = await this.diskRevision(record.root)
        if (currentRevision !== expectedRevision) {
          throw new FixerError('state-stale', '仓库状态已被另一个 DSH/Web 实例更新，请刷新后重试')
        }
        const revision = Math.max(Date.now(), expectedRevision + 1, currentRevision + 1)
        record.updatedAt = revision
        const temporary = await resolveStateFile(record.root, `state.json.${process.pid}.${randomUUID()}.tmp`)
        const directory = path.dirname(target)
        const payload = {
          version: STATE_VERSION,
          updatedAt: record.updatedAt,
          settings: record.settings,
          bugs: record.bugs,
          ownedBranches: record.ownedBranches && typeof record.ownedBranches === 'object'
            ? record.ownedBranches
            : {},
          merge: record.merge,
          integration: record.integration,
          cleanupWarnings: Array.isArray(record.cleanupWarnings) ? record.cleanupWarnings : [],
          repoBrief: record.repoBrief ?? null,
          rootSessionId: typeof record.rootSessionId === 'string' ? record.rootSessionId : '',
        }
        const serialized = JSON.stringify(payload)
        if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
          throw stateFailure('state-too-large', '插件状态内容过大，已停止写入；原文件未被覆盖')
        }
        try {
          await mkdir(directory, { recursive: true })
          // Re-check after mkdir so a swapped state directory cannot follow a symlink/junction.
          await resolveStateFile(record.root)
          await resolveStateFile(record.root, path.basename(temporary))
          await writeFile(temporary, serialized, { encoding: 'utf8', flag: 'wx' })
          const delays = [50, 100, 200]
          for (let attempt = 0; ; attempt += 1) {
            try {
              await rename(temporary, target)
              break
            } catch (renameError) {
              const code = (renameError as NodeJS.ErrnoException)?.code
              if (attempt < delays.length && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
                await new Promise(resolve => setTimeout(resolve, delays[attempt]))
                continue
              }
              throw renameError
            }
          }
          this.revisions.set(record, revision)
        } catch (error) {
          await rm(temporary, { force: true }).catch(() => {})
          this.logger?.warn?.(`[dsh-git-bugfix] 状态保存失败：${String(error)}`)
          throw error
        }
      })
    })
    record.saveChain = saving.catch(() => {})
    return saving
  }

  importDefects(
    record: RepoRecord,
    defects: DefectInput[],
    mode: 'replace' | 'append' = 'replace',
  ): { imported: number; added: number; updated: number; removed: number } {
    const previous = new Map<string, DefectRecord>(record.bugs.map(bug => [bug.key, bug]))
    const sorted = [...defects].sort(compareDefectOrder)
    const incoming: DefectRecord[] = []
    const seenKeys = new Set<string>()
    let added = 0
    let updated = 0
    for (const defect of sorted) {
      let key = defect.key
      if (seenKeys.has(key)) key = `${key}-r${defect.row}`
      seenKeys.add(key)
      const normalized = key === defect.key ? defect : { ...defect, key }
      const old = previous.get(normalized.key)
      if (old === undefined) {
        incoming.push(initialFix(normalized))
        added += 1
      } else {
        incoming.push({ ...initialFix(normalized), fix: old.fix })
        updated += 1
      }
    }
    if (mode === 'append') {
      const incomingByKey = new Map(incoming.map(bug => [bug.key, bug]))
      const merged = record.bugs.map(bug => incomingByKey.get(bug.key) ?? bug)
      for (const bug of incoming) {
        if (!previous.has(bug.key)) merged.push(bug)
      }
      record.bugs = merged
      return { imported: defects.length, added, updated, removed: 0 }
    }
    const keptKeys = new Set(incoming.map(bug => bug.key))
    const removedBugs = record.bugs.filter(bug => !keptKeys.has(bug.key))
    record.bugs = incoming
    return { imported: defects.length, added, updated, removed: removedBugs.length }
  }

  appendTextDefect(
    record: RepoRecord,
    { title = '', content = '' }: { title?: string; content?: string },
    mode: 'append' | 'replace' = 'append',
  ): DefectRecord {
    const cleanTitle = String(title ?? '').trim()
    const cleanContent = String(content ?? '').trim()
    const firstLine = cleanContent.split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''
    const resolvedTitle = (cleanTitle !== '' ? cleanTitle : firstLine).slice(0, 200)
    const analysis = cleanContent === resolvedTitle ? '' : cleanContent
    let maxTextNumber = 0
    let maxRow = 0
    const existingKeys = new Set<string>()
    if (mode !== 'replace') {
      for (const bug of record.bugs) {
        existingKeys.add(bug.key)
        if (Number(bug.row) > maxRow) maxRow = Number(bug.row)
        const match = /^T(\d+)$/.exec(String(bug.id ?? '').trim())
        if (match !== null) {
          const number = Number(match[1])
          if (number > maxTextNumber) maxTextNumber = number
        }
      }
    }
    const id = `T${maxTextNumber + 1}`
    const stamp = Date.now()
    let seq = 1
    let key = `text-${stamp}-${seq}`
    while (existingKeys.has(key)) {
      seq += 1
      key = `text-${stamp}-${seq}`
    }
    const now = new Date()
    const pad = (value: number): string => String(value).padStart(2, '0')
    const registeredAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
    const bug = initialFix({
      key,
      row: maxRow + 1,
      id,
      title: resolvedTitle,
      analysis,
      tags: '文字导入',
      note: '',
      url: '',
      attachmentDir: '',
      registeredAt,
    })
    record.bugs = mode === 'replace' ? [bug] : [...record.bugs, bug]
    return bug
  }

  async refreshBranches(record: RepoRecord, signal?: AbortSignal): Promise<void> {
    const [local, worktrees] = await Promise.all([
      listLocalBranches(record.root, signal),
      listWorktrees(record.root, signal),
    ])
    const checkedOut = new Map<string, '' | 'current' | 'elsewhere'>()
    for (const worktree of worktrees) {
      if (worktree.branch === '') continue
      checkedOut.set(worktree.branch, path.resolve(worktree.path) === path.resolve(record.root) ? 'current' : 'elsewhere')
    }
    record.allBranchNames = local.map(branch => branch.name)
    record.branches = local
      .filter(branch => !branch.name.startsWith('bugfix/'))
      .map(branch => ({
        name: branch.name,
        headShort: branch.headShort,
        committedAt: branch.committedAt,
        current: branch.name === record.branch,
        checkedOut: checkedOut.get(branch.name) ?? '',
      }))
  }

  async refresh(record: RepoRecord, signal?: AbortSignal): Promise<void> {
    const repo = await resolveRepo(record.root, signal)
    if (repo !== null) {
      record.branch = repo.branch
      record.detached = repo.detached
      record.head = repo.head
      record.headShort = repo.headShort
    }
    record.skills = await scanRepoSkills(record.root)
    if (!record.skills.some((skill: any) => skill.path === record.settings.skillPath)) {
      const preferred = record.skills.find((skill: any) => skill.score > 0) ?? record.skills[0]
      record.settings.skillPath = preferred?.path ?? ''
    }
    await this.refreshBranches(record, signal)
    await this.save(record)
  }

  forget(root: string): void {
    this.records.delete(root)
  }
}
