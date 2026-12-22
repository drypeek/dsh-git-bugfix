import { repositoryBusy, withOperation, withRepositoryLease } from './fixer/operations.js'
import { FixerError } from './errors.js'
import { branchHead } from './git.js'
import { buildFixPrompt } from './prompts.js'
import { type RepoStore, settingsReadiness, snapshot } from './state.js'
import type { CordisContext, CordisLogger, RequestFacts, RepoRecord, DefectRecord, RepoSnapshot, ActiveRunEntry, MergeState, IntegrationState } from './types.js'
import { verificationVerdict } from './verification.js'
import { cleanupBugAttachments, readAttachmentFile, saveBugImages } from './fixer/attachments.js'
import {
  cleanupDefectArtifacts,
  clearCleanupWarning,
  openCleanupDirectory,
  recordCleanupWarning,
  resetBugToIdle,
  runRetryCleanup,
  safeDeleteBranch,
  safeRemoveWorktree,
} from './fixer/cleanup.js'
import {
  appendDefectDescription,
  clearDefects,
  deleteDefectRecord,
  discardDefect,
  editDefectRecord,
  importExcelDefects,
  importTextDefect,
  markDefectFixed,
  updateRepoSettings,
} from './fixer/defects.js'
import {
  abortMergeRecord,
  applyToBugfixBranch,
  cancelMergeAiOperation,
  continueMergeRecord,
  drainPendingApplies,
  dropIntegration,
  ensureIntegration,
  integrateBranch,
  readConflictFile,
  reconcileMerge,
  resetIntegrationRecord,
  runResolveMergeWithAi,
  withdrawAppliedBug,
} from './fixer/integration.js'
import {
  continueDefectFix,
  executeFixLoop,
  readDefectActivity,
  readDefectDiff,
  resetAttempt,
  retryDefectFix,
  runBatchQueue,
  runFix,
  runSingle,
  startBatchFixes,
  startSingleFix,
  stopFixes,
  type RunFixOptions,
  type RunnerContext,
} from './fixer/runner.js'
import { type FixerHost, hasActiveFixes, SETTING_LABELS } from './fixer/runtime.js'
import { ensureRepoBrief, interpretResult, looksLikePermissionIssue, modelInfo } from './fixer/subagent.js'

export { buildFixPrompt, FixerError, interpretResult, looksLikePermissionIssue, verificationVerdict }

function assertCanStart(record: { merge: { kind: string } | null }): void {
  if (record.merge?.kind === 'integration-merge') {
    throw new FixerError('merge-pending', '请先完成或中止基线合并，再启动新的修复')
  }
}

export class Fixer implements FixerHost {
  readonly ctx: CordisContext
  readonly store: RepoStore
  readonly logger?: CordisLogger
  readonly autoBrief: boolean
  private readonly runnerCtx: RunnerContext

  constructor({ ctx, store, autoBrief = true }: { ctx: CordisContext; store: RepoStore; autoBrief?: boolean }) {
    this.ctx = ctx
    this.store = store
    this.logger = ctx.logger
    this.autoBrief = autoBrief !== false
    this.runnerCtx = {
      host: this,
      requireReady: record => this.requireReady(record),
      resetAttempt: (record, bug) => this.resetAttempt(record, bug),
      withdrawAppliedBug: (record, bug, allowedEntry, options) => this.withdrawAppliedBug(record, bug, allowedEntry, options),
    }
  }

  ensureRepoBrief(record: RepoRecord, options: {
    sessionId: string
    cwd: string
    baseBranch?: string
    baseSha?: string
    signal?: AbortSignal
    force?: boolean
  }): Promise<string | null> {
    return ensureRepoBrief(this, record, options)
  }

  async rebuildBrief(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    if (record.bugs.length === 0) return snapshot(record)
    return this.operate(record, null, async () => {
      if (record.bugs.length === 0) return snapshot(record)
      if (record.batch.running || hasActiveFixes(record)) {
        throw new FixerError('fix-running', '还有缺陷正在修复中，请等待完成或停止后再刷新项目简报')
      }
      record.repoBrief = null
      await this.store.save(record)
      await this.ensureRepoBrief(record, {
        sessionId: request.sessionId,
        cwd: record.root,
        baseBranch: record.settings.baseBranch,
        baseSha: record.head,
        force: true,
      })
      return snapshot(record)
    })
  }

  async recordFor(request: RequestFacts): Promise<RepoRecord> {
    if (typeof request.sessionId !== 'string' || request.sessionId === '') throw new FixerError('missing-session', '缺少会话标识')
    if (typeof request.cwd !== 'string' || request.cwd === '') throw new FixerError('missing-cwd', '当前会话还没有工作目录')
    const resolved = await this.store.ensure(request.cwd)
    if (!('record' in resolved)) {
      throw new FixerError('not-git-repository', '当前工作目录不是 Git 仓库，无法使用缺陷自动修复。请先在一个 Git 仓库的会话中打开这个页签。')
    }
    const isKnownChild = resolved.record.bugs.some(bug => bug.fix.childSessionId === request.sessionId)
    if (!isKnownChild) {
      if (resolved.record.runtime) resolved.record.runtime.rootSessionId ??= request.sessionId
      if (!resolved.record.rootSessionId) resolved.record.rootSessionId = request.sessionId
    }
    return resolved.record
  }

  private operate<T>(record: RepoRecord, key: string | null, run: () => Promise<T>): Promise<T> {
    return withOperation(record, key, () => withRepositoryLease(this.store, record, run))
  }

  async getState(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return withRepositoryLease(this.store, record, async () => {
      await this.store.refreshBranches(record)
      await this.reconcileMerge(record)
      record.model = await this.modelInfo(request.sessionId)
      return snapshot(record)
    }, true)
  }

  reconcileMerge(record: RepoRecord): Promise<void> {
    if (!record.merge || repositoryBusy(record)) return Promise.resolve()
    return reconcileMerge(this, record)
  }

  modelInfo(sessionId: string): Promise<{ provider: string; model: string; reasoningEffort: string | null; live: boolean } | null> {
    return modelInfo(this.ctx, sessionId)
  }

  async requireReady(record: RepoRecord): Promise<{ sha: string; short: string }> {
    await this.store.refreshBranches(record)
    const names = record.branches.map(branch => branch.name)
    const readiness = settingsReadiness(record.settings, names)
    if (!readiness.complete) {
      const labels = readiness.missing.map(item => SETTING_LABELS[item] ?? item).join('、')
      throw new FixerError('settings-incomplete', `请先完成修复设置：${labels}`)
    }
    const head = await branchHead(record.root, record.settings.baseBranch)
    if (head === null) throw new FixerError('settings-incomplete', `本地的基线分支 ${record.settings.baseBranch} 不存在，请重新选择`)
    return head
  }

  ensureIntegration(record: RepoRecord, signal?: AbortSignal): Promise<IntegrationState> {
    return ensureIntegration(this.runnerCtx, record, signal)
  }

  dropIntegration(record: RepoRecord): Promise<void> {
    return dropIntegration(this, record)
  }

  recordCleanupWarning(record: RepoRecord, item: { path?: string; branch?: string; reason?: string }): void {
    recordCleanupWarning(record, item)
  }

  clearCleanupWarning(record: RepoRecord, item: { path?: string; branch?: string }): void {
    clearCleanupWarning(record, item)
  }

  safeRemoveWorktree(record: RepoRecord, worktreePath: string, branch = ''): Promise<boolean> {
    return safeRemoveWorktree(record, worktreePath, branch)
  }

  safeDeleteBranch(record: RepoRecord, branch: string, worktreePath = ''): Promise<boolean> {
    return safeDeleteBranch(record, branch, worktreePath)
  }

  resetBugToIdle(record: RepoRecord, bug: DefectRecord): Promise<void> {
    return resetBugToIdle(record, bug)
  }

  async retryCleanup(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      if (record.batch.running || hasActiveFixes(record)) throw new FixerError('fix-running', '请先停止修复再重试清理')
      await runRetryCleanup(record)
      await this.store.refreshBranches(record).catch(() => {})
      await this.store.save(record)
      return snapshot(record)
    })
  }

  async openCleanupPath(request: RequestFacts, targetPath: string): Promise<{ ok: true; opened: string }> {
    const record = await this.recordFor(request)
    return openCleanupDirectory(record.root, targetPath)
  }

  async dismissCleanup(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      record.cleanupWarnings = []
      await this.store.save(record)
      return snapshot(record)
    })
  }

  async importExcel(request: RequestFacts, bytes: Buffer | Uint8Array, mode: 'replace' | 'append' = 'replace', filename = ''): Promise<{ state: RepoSnapshot; counts: ReturnType<RepoStore['importDefects']> }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => importExcelDefects(this, record, bytes, mode, filename))
  }

  async appendDescription(request: RequestFacts, key: string, text: unknown): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, () => appendDefectDescription(this, record, key, text))
  }

  async importText(request: RequestFacts, input: { title?: unknown; content?: unknown; mode?: unknown; images?: unknown } = {}): Promise<{ state: RepoSnapshot; bug: DefectRecord }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => importTextDefect(this, record, input))
  }

  saveBugImages(root: string, bug: DefectRecord, rawImages: unknown): Promise<void> {
    return saveBugImages(root, bug, rawImages)
  }

  cleanupBugAttachments(root: string, bug: DefectRecord, record?: RepoRecord): Promise<void> {
    return cleanupBugAttachments(root, bug, record)
  }

  async editDefect(request: RequestFacts, input: { key?: unknown; title?: unknown; analysis?: unknown; addImages?: unknown; removeImages?: unknown } = {}): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, typeof input.key === 'string' ? input.key : null, () => editDefectRecord(this, record, input))
  }

  async readAttachment(request: RequestFacts, relPath: string): Promise<{ bytes: Buffer; mime: string }> {
    const record = await this.recordFor(request)
    return readAttachmentFile(record.root, relPath)
  }

  async updateSettings(request: RequestFacts, change: Record<string, unknown>): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => updateRepoSettings(this, record, change))
  }

  async rescan(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return withRepositoryLease(this.store, record, async () => {
      await this.store.refresh(record)
      await this.reconcileMerge(record)
      record.model = await this.modelInfo(request.sessionId)
      return snapshot(record)
    }, true)
  }

  async startSingle(request: RequestFacts, key: string, options: { verify?: unknown; retry?: unknown } = {}): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, async () => {
      assertCanStart(record)
      return startSingleFix(this.runnerCtx, record, request.sessionId, key, options)
    })
  }

  async continueFix(request: RequestFacts, key: string, guidance: unknown, images: unknown = []): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, async () => {
      assertCanStart(record)
      return continueDefectFix(this.runnerCtx, record, request.sessionId, key, guidance, images)
    })
  }

  async retry(request: RequestFacts, key: string): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, async () => {
      assertCanStart(record)
      return retryDefectFix(this.runnerCtx, record, request.sessionId, key)
    })
  }

  resetAttempt(record: RepoRecord, bug: DefectRecord): Promise<void> {
    return resetAttempt(record, bug)
  }

  executeFixLoop(record: RepoRecord, bug: DefectRecord, sessionId: string, entry: ActiveRunEntry, initialOptions: RunFixOptions): Promise<void> {
    return executeFixLoop(this.runnerCtx, record, bug, sessionId, entry, initialOptions)
  }

  runSingle(record: RepoRecord, bug: DefectRecord, sessionId: string, options: RunFixOptions, reservedEntry?: ActiveRunEntry): Promise<void> {
    return runSingle(this.runnerCtx, record, bug, sessionId, options, reservedEntry)
  }

  runFix(record: RepoRecord, bug: DefectRecord, sessionId: string, entry: ActiveRunEntry, signal: AbortSignal, options: RunFixOptions): Promise<void> {
    return runFix(this.runnerCtx, record, bug, sessionId, entry, signal, options)
  }

  applyToBugfixBranch(record: RepoRecord, bug: DefectRecord, mode: 'auto' | 'manual'): Promise<{ status: string; merge: MergeState | null }> {
    return applyToBugfixBranch(this.runnerCtx, record, bug, mode)
  }

  async startBatch(request: RequestFacts, options: { keys?: unknown; parallel?: unknown; verify?: unknown } = {}): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      assertCanStart(record)
      return startBatchFixes(this.runnerCtx, record, request.sessionId, options)
    })
  }

  runBatch(record: RepoRecord, keys: string[], sessionId: string): Promise<void> {
    return runBatchQueue(this.runnerCtx, record, keys, sessionId)
  }

  async stop(request: RequestFacts, key = ''): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return stopFixes(record, key)
  }

  async merge(request: RequestFacts, key: string): Promise<{ state: RepoSnapshot; merge: MergeState | null }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      const bug = record.bugs.find(candidate => candidate.key === key)
      if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
      if (record.runtime.active.has(key) || (record.runtime.waiters instanceof Map && record.runtime.waiters.has(key))) {
        throw new FixerError('already-running', '这个缺陷正在修复中，不能合入')
      }
      if (record.merge !== null) throw new FixerError('merge-pending', '已有冲突正在处理，请先继续解决或中止当前合并')
      if (bug.fix.status === 'applied' || bug.fix.status === 'merged') throw new FixerError('already-applied', '这个缺陷的修复已经合入')
      if (bug.fix.commitSha === '') throw new FixerError('no-fix-commit', '这个缺陷还没有可合入的修复提交（修复未完成）')
      await this.requireReady(record)
      const outcome = await this.applyToBugfixBranch(record, bug, 'manual')
      return { state: snapshot(record), merge: outcome.merge }
    })
  }

  async integrate(request: RequestFacts, options: { confirmCleanup?: boolean } = {}): Promise<{ state: RepoSnapshot; merge: MergeState | null }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      if (!record.merge && record.integration?.status === 'active' && !hasActiveFixes(record) && !record.batch.running) {
        if (!record.bugs.some(bug => bug.fix.status === 'applied')) {
          throw new FixerError('no-applied', '没有本轮已合入的修复')
        }
        const discarded = record.bugs.filter(bug =>
          !['idle', 'merged', 'resolved', 'applied'].includes(bug.fix.status))
        if (discarded.length && options.confirmCleanup !== true) {
          throw new FixerError('cleanup-confirmation-required', '合并将清理 ' + discarded.length + ' 条未合入的修复，请确认后重试')
        }
      }
      return integrateBranch(this.runnerCtx, record)
    })
  }

  async continueMerge(request: RequestFacts, internalAiOperation?: unknown): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    if (internalAiOperation === undefined && record.merge?.aiResolving === true) {
      throw new FixerError('ai-resolving', 'AI 正在解决冲突，请稍候')
    }
    return this.operate(record, null, () => continueMergeRecord(this.runnerCtx, record, internalAiOperation))
  }

  async abortMerge(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    if (record.merge?.aiResolving === true) {
      throw new FixerError('ai-resolving', 'AI 正在解决冲突，请稍候')
    }
    return this.operate(record, null, () => abortMergeRecord(this.runnerCtx, record))
  }

  drainPendingApplies(record: RepoRecord): Promise<void> {
    return drainPendingApplies(this.runnerCtx, record)
  }

  async applyPending(request: RequestFacts): Promise<{ state: RepoSnapshot; merge: MergeState | null }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      if (record.batch.running || hasActiveFixes(record)) {
        throw new FixerError('fix-running', '还有缺陷正在修复中，请等待完成或停止后再合入')
      }
      if (record.merge !== null) {
        throw new FixerError('merge-pending', '已有冲突正在处理，请先解决或中止当前合并')
      }
      await this.requireReady(record)
      const candidates = record.bugs.filter(
        bug => (bug.fix.status === 'done' || bug.fix.status === 'pending') && bug.fix.commitSha !== '',
      )
      if (candidates.length === 0) {
        throw new FixerError('no-fix-commit', '没有待合入的已完成修复')
      }
      for (const bug of candidates) {
        if (record.merge !== null) break
        await this.applyToBugfixBranch(record, bug, 'manual')
      }
      return { state: snapshot(record), merge: record.merge }
    })
  }

  async conflictFile(request: RequestFacts, file: string): Promise<any> {
    const record = await this.recordFor(request)
    return readConflictFile(record, file)
  }

  async resolveMergeWithAi(request: RequestFacts, guidance = ''): Promise<{ state: RepoSnapshot; resolved: boolean; message: string }> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => runResolveMergeWithAi(this.runnerCtx, record, request, guidance))
  }

  async cancelMergeAi(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return cancelMergeAiOperation(this, record)
  }

  cleanupDefectArtifacts(record: RepoRecord, bug: DefectRecord): Promise<void> {
    return cleanupDefectArtifacts(record, bug)
  }

  async discard(request: RequestFacts, key: string): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, () => discardDefect(this, record, key))
  }

  async markFixed(request: RequestFacts, key: string): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, () => markDefectFixed(this, record, key))
  }

  async deleteDefect(request: RequestFacts, key: string): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, key, () => deleteDefectRecord(this, record, key))
  }

  withdrawAppliedBug(record: RepoRecord, bug: DefectRecord, allowedEntry?: unknown, options: { preserveBranch?: boolean } = {}): Promise<void> {
    return withdrawAppliedBug(this.runnerCtx, record, bug, allowedEntry, options)
  }

  async withdraw(request: RequestFacts, key: string): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, async () => {
      const bug = record.bugs.find(candidate => candidate.key === key)
      if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
      await this.withdrawAppliedBug(record, bug)
      await this.store.save(record)
      return snapshot(record)
    })
  }

  async resetIntegration(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => resetIntegrationRecord(this.runnerCtx, record))
  }

  async clear(request: RequestFacts): Promise<RepoSnapshot> {
    const record = await this.recordFor(request)
    return this.operate(record, null, () => clearDefects(this, record))
  }

  async activity(request: RequestFacts, key: string): Promise<any> {
    const record = await this.recordFor(request)
    return readDefectActivity(record, key)
  }

  async diff(request: RequestFacts, key: string, file: string): Promise<any> {
    const record = await this.recordFor(request)
    return readDefectDiff(record, key, file)
  }
}
