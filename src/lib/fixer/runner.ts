import { retainBackground } from './operations.js'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { FixerError } from '../errors.js'
import { assertManagedWorktree, branchHead, changedFiles, commitAll, createApplyWorktree, createWorktree, fileDiff, git, worktreeStatus } from '../git.js'
import { checkTip, rememberTip } from '../lifecycle.js'
import { buildFixPrompt } from '../prompts.js'
import { readSkillBody } from '../skills.js'
import { clampParallel, effectiveCommitTemplate, renderCommitMessage, snapshot, STATE_DIR } from '../state.js'
import { verificationVerdict } from '../verification.js'
import { saveBugImages } from './attachments.js'
import { recordCleanupWarning, safeDeleteBranch, safeRemoveWorktree } from './cleanup.js'
import {
  applyToBugfixBranch,
  assertFixTarget,
  type IntegrationContext,
  setApplyDeferred,
} from './integration.js'
import {
  activeAndWaitingCount,
  capturePreviousDiff,
  delay,
  FIX_TIMEOUT_MS,
  type FixerHost,
  isDefectActive,
  MAX_ACTIVE_FIXES,
  OUTPUT_SCHEMA,
  parallelLimit,
  runtimeWaiters,
  slugFor,
  withTimeout,
} from './runtime.js'
import {
  buildActivationSpec,
  ensureRepoBrief,
  interpretResult,
  looksLikePermissionIssue,
  parentModel,
  providerCapabilities,
  resolveParentAgent,
  resolveSubagentModel,
  resolveSubagentProvider,
} from './subagent.js'

export interface RunnerContext extends IntegrationContext {
  host: FixerHost
  withdrawAppliedBug(record: any, bug: any, allowedEntry?: unknown, options?: { preserveBranch?: boolean }): Promise<void>
}

export interface RunFixOptions {
  fresh: boolean
  guidance?: string
  resumeContext?: string
  previousDiff?: string
}

export async function resetAttempt(record: any, bug: any): Promise<void> {
  if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree)) {
    await safeRemoveWorktree(record, bug.fix.worktree, bug.fix.branch)
  }
  if (bug.fix.branch !== '') await safeDeleteBranch(record, bug.fix.branch, bug.fix.worktree)
}

async function assertFollowUpBranch(record: any, branch: string, expectedSha: string): Promise<void> {
  if (branch === record.integration?.branch || !/^bugfix\/[a-z0-9-]+-[a-f0-9]{6}$/.test(branch)
    || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedSha)
    || record.ownedBranches?.[branch] !== expectedSha) {
    throw new FixerError('follow-up-branch-changed', '原修复分支的归属或提交记录已变化，已保留现场，请检查后重新修复')
  }
  const head = await branchHead(record.root, branch)
  if (head === null || head.sha !== expectedSha) {
    throw new FixerError('follow-up-branch-changed', '原修复分支已被外部修改，已保留现场，请检查后重新修复')
  }
}

async function rewindFollowUpBranch(
  record: any,
  worktree: string,
  branch: string,
  expectedSha: string,
  baseSha: string,
): Promise<void> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseSha)) {
    throw new FixerError('follow-up-branch-changed', '原修复基线提交记录无效，已保留现场，请检查后重新修复')
  }
  await assertFollowUpBranch(record, branch, expectedSha)
  await assertManagedWorktree(record.root, worktree, branch, 'worktrees')
  await checkTip(record, branch, worktree)
  // Move the branch with compare-and-swap before exposing its previous commit as
  // staged changes. A plain reset can overwrite a user commit added in between
  // the inspection and the reset.
  const moved = await git({
    cwd: record.root,
    args: ['update-ref', `refs/heads/${branch}`, baseSha, expectedSha],
  })
  if (moved.code !== 0) {
    throw new FixerError('follow-up-branch-changed', '原修复分支在继续修复前发生了变化，已保留现场，请检查后重试')
  }
  // Updating the branch ref moves HEAD while leaving the existing worktree
  // and index at the old commit, which is exactly the staged diff needed for
  // a follow-up. A second reset would reintroduce a race and is unnecessary.
  rememberTip(record, branch, baseSha)
}

async function removePreparedWorktreeSafely(record: any, worktree: string, branch: string, recordBranch = true): Promise<void> {
  try {
    await assertManagedWorktree(record.root, worktree, branch, 'worktrees')
    await checkTip(record, branch, worktree)
    // Never force-remove a preparation directory where another process may have made edits.
    const result = await git({ cwd: record.root, args: ['worktree', 'remove', worktree] })
    if (result.code !== 0) throw new Error(result.stderr.trim() || '准备工作区清理失败，已保留现场')
  } catch (error) {
    recordCleanupWarning(record, { path: worktree, branch: recordBranch ? branch : '', reason: error instanceof Error ? error.message : String(error) })
  }
}

export async function startSingleFix(
  ctx: RunnerContext,
  record: any,
  sessionId: string,
  key: string,
  options: { verify?: unknown; retry?: unknown } = {},
): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (bug.fix.status === 'running' || bug.fix.status === 'preparing') throw new FixerError('already-running', '这个缺陷正在修复中')
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中')
  if (activeAndWaitingCount(record) >= MAX_ACTIVE_FIXES) throw new FixerError('too-many-active', `同时修复的缺陷不能超过 ${MAX_ACTIVE_FIXES} 个`)
  if (bug.fix.status !== 'idle' && bug.fix.status !== 'discarded') {
    throw new FixerError('not-startable', '这个缺陷不是「待修复」状态，请使用「继续修复」或「重新修复」')
  }
  const reservation = { key, controller: new AbortController(), nextGuidance: '', startedAt: Date.now() }
  runtimeWaiters(record).set(key, reservation)
  try {
    await ctx.requireReady(record)
    if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    if (bug.fix.status === 'discarded') await resetAttempt(record, bug)
    if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    void retainBackground(record, runSingle(ctx, record, bug, sessionId, { fresh: true }, reservation)).catch(error => {
      ctx.host.logger?.warn?.(`[dsh-git-bugfix] 修复任务启动失败：${String(error)}`)
    })
  } catch (error) {
    if (runtimeWaiters(record).get(key) === reservation) runtimeWaiters(record).delete(key)
    throw error
  }
  return snapshot(record)
}

export async function continueDefectFix(
  ctx: RunnerContext,
  record: any,
  sessionId: string,
  key: string,
  guidance: unknown,
  images: unknown = [],
): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  const rawGuidance = typeof guidance === 'string' ? guidance : ''
  const hasImages = Array.isArray(images) && images.length > 0
  if (rawGuidance.trim() === '' && !hasImages) throw new FixerError('missing-guidance', '请先填写你的想法或粘贴截图，再继续修复')
  if (rawGuidance.length > 4000) throw new FixerError('guidance-too-long', '补充说明不能超过 4000 个字符')
  const effectiveGuidance = rawGuidance.trim() !== '' ? rawGuidance.trim() : '请查看新补充的参考截图并继续修复'
  await ctx.requireReady(record)
  const activeEntry = record.runtime.active.get(key)
  if (activeEntry !== undefined) {
    if (activeEntry.finalizing === true) {
      throw new FixerError('fix-finalizing', '该缺陷已完成修复并正在合入分支，请稍候完成后再补充意见')
    }
    if (bug.fix.worktree === '' || !existsSync(bug.fix.worktree)) {
      throw new FixerError('worktree-missing', '该缺陷的修复工作区尚未就绪，请稍候再试')
    }
    if (hasImages) await saveBugImages(record.root, bug, images)
    bug.fix.guidance = [...(bug.fix.guidance ?? []), { at: Date.now(), text: effectiveGuidance }].slice(-20)
    activeEntry.nextGuidance = effectiveGuidance
    await ctx.host.store.save(record)
    try {
      activeEntry.controller.abort(new Error('用户中途补充要求'))
    } catch {
      // Ignore already-aborted controller.
    }
    if (activeEntry.activation !== undefined) void activeEntry.activation.dispose().catch(() => {})
    return snapshot(record)
  }
  const waiterEntry = runtimeWaiters(record).get(key)
  if (waiterEntry !== undefined) throw new FixerError('already-running', '这个缺陷正在排队准备继续修复，请稍候或先停止')
  if (activeAndWaitingCount(record) >= MAX_ACTIVE_FIXES) throw new FixerError('too-many-active', `同时修复的缺陷不能超过 ${MAX_ACTIVE_FIXES} 个`)
  const canFollowUp = bug.fix.status === 'applied'
    || bug.fix.status === 'question'
    || bug.fix.status === 'done'
    || bug.fix.status === 'pending'
    || bug.fix.status === 'stopped'
    || bug.fix.status === 'failed'
  if (!canFollowUp) throw new FixerError('not-paused', '这个缺陷当前不能补充意见继续修复，请使用「重新修复」')
  const hasLiveWorktree = bug.fix.worktree !== '' && existsSync(bug.fix.worktree)
  if (bug.fix.status === 'question' && !hasLiveWorktree) {
    throw new FixerError('worktree-missing', '该缺陷的修复工作区已不存在，请使用「重新修复」')
  }
  if (bug.fix.status === 'applied') {
    await assertFollowUpBranch(record, bug.fix.branch, bug.fix.commitSha)
  } else if (hasLiveWorktree) {
    await assertFixTarget(record, bug)
  }

  const reservation = {
    controller: new AbortController(),
    activation: undefined,
    nextGuidance: '',
    key,
    startedAt: Date.now(),
  }
  runtimeWaiters(record).set(key, reservation)
  let handedOff = false
  try {
    const previousContext = bug.fix.detail || bug.fix.summary || bug.fix.change || ''
    if (bug.fix.status === 'applied') {
      const previousDiff = await capturePreviousDiff(record, bug)
      const preservedBranch = bug.fix.branch
      const preservedBaseSha = bug.fix.baseSha
      const preservedCommitSha = bug.fix.commitSha
      // Validate the original fix branch before touching the integration branch.
      // If a user added a commit after the fix was applied, withdrawing and
      // soft-resetting it would otherwise carry that unrelated commit forward.
      await assertFollowUpBranch(record, preservedBranch, preservedCommitSha)

      const candidate = path.join(record.root, STATE_DIR, 'worktrees', `${slugFor(bug)}-${randomUUID().slice(0, 6)}`)
      const attached = await createApplyWorktree({ root: record.root, worktreePath: candidate, branch: preservedBranch })
      if (!attached.ok) {
        throw new FixerError('follow-up-worktree-failed', `无法重新打开原修复工作区：${attached.message}`)
      }
      let withdrawn = false
      try {
        await assertManagedWorktree(record.root, candidate, preservedBranch, 'worktrees')
        await checkTip(record, preservedBranch, candidate)
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(preservedBaseSha) || !(await worktreeStatus(candidate)).clean) {
          throw new FixerError('follow-up-worktree-changed', '原修复基线或工作区已变化，已保留现场')
        }
        if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
        await ctx.withdrawAppliedBug(record, bug, reservation, { preserveBranch: true })
        withdrawn = true
        if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
        const candidateStatus = await worktreeStatus(candidate)
        if (!candidateStatus.clean) {
          throw new FixerError('follow-up-worktree-changed', '原修复工作区出现未提交改动，已保留现场，请检查后重试')
        }
        await rewindFollowUpBranch(record, candidate, preservedBranch, preservedCommitSha, preservedBaseSha)
      } catch (error) {
        if (!withdrawn) {
          // Do not record preservedBranch in the cleanup warning: it still belongs to the applied defect.
          await removePreparedWorktreeSafely(record, candidate, preservedBranch, false)
          await ctx.host.store.save(record).catch(() => {})
          throw error
        }
        // The applied fix has already been withdrawn, so preserve the checked
        // out branch and commitSha so a retry still knows to soft-reset it.
        bug.fix.worktree = candidate
        bug.fix.commitSha = preservedCommitSha
        bug.fix.status = 'failed'
        bug.fix.error = error instanceof Error ? error.message : String(error)
        bug.fix.detail = bug.fix.error
        bug.fix.endedAt = Date.now()
        await ctx.host.store.save(record)
        throw error
      }

      if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
      if (hasImages) await saveBugImages(record.root, bug, images)
      bug.fix.worktree = candidate
      if (bug.fix.detail === '' && previousContext !== '') bug.fix.detail = previousContext
      bug.fix.guidance = [...(bug.fix.guidance ?? []), { at: Date.now(), text: effectiveGuidance }].slice(-20)
      bug.fix.pausedAt = 0
      await ctx.host.store.save(record)
      void retainBackground(record, runSingle(ctx, record, bug, sessionId, { fresh: false, guidance: effectiveGuidance, previousDiff }, reservation)).catch(error => {
        ctx.host.logger?.warn?.(`[dsh-git-bugfix] 原分支继续修复启动失败：${String(error)}`)
      })
      handedOff = true
      return snapshot(record)
    }

    if (hasLiveWorktree) {
      await assertFixTarget(record, bug)
      if (bug.fix.commitSha !== '' && bug.fix.baseSha !== '') {
        await rewindFollowUpBranch(record, bug.fix.worktree, bug.fix.branch, bug.fix.commitSha, bug.fix.baseSha)
        bug.fix.commitSha = ''
      }
      if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
      const previousDiff = await capturePreviousDiff(record, bug)
      if (hasImages) await saveBugImages(record.root, bug, images)
      if (bug.fix.detail === '' && previousContext !== '') bug.fix.detail = previousContext
      bug.fix.guidance = [...(bug.fix.guidance ?? []), { at: Date.now(), text: effectiveGuidance }].slice(-20)
      bug.fix.pausedAt = 0
      await ctx.host.store.save(record)
      void retainBackground(record, runSingle(ctx, record, bug, sessionId, { fresh: false, guidance: effectiveGuidance, previousDiff }, reservation)).catch(error => {
        ctx.host.logger?.warn?.(`[dsh-git-bugfix] 继续修复启动失败：${String(error)}`)
      })
      handedOff = true
      return snapshot(record)
    }

    if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    await resetAttempt(record, bug)
    if (hasImages) await saveBugImages(record.root, bug, images)
    bug.fix.guidance = [...(bug.fix.guidance ?? []), { at: Date.now(), text: effectiveGuidance }].slice(-20)
    bug.fix.pausedAt = 0
    await ctx.host.store.save(record)
    void retainBackground(record, runSingle(ctx, record, bug, sessionId, { fresh: true, guidance: effectiveGuidance, resumeContext: previousContext }, reservation)).catch(error => {
      ctx.host.logger?.warn?.(`[dsh-git-bugfix] 重新按意见修复启动失败：${String(error)}`)
    })
    handedOff = true
    return snapshot(record)
  } catch (error) {
    if (!handedOff && runtimeWaiters(record).get(key) === reservation) runtimeWaiters(record).delete(key)
    throw error
  }
}

export async function retryDefectFix(ctx: RunnerContext, record: any, sessionId: string, key: string): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (record.runtime.active.has(key) || runtimeWaiters(record).has(key)) throw new FixerError('already-running', '这个缺陷正在修复中')
  if (record.merge !== null && record.merge.key === key) throw new FixerError('merge-pending', '这个缺陷正在冲突处理中，请先继续或中止合并')
  if (activeAndWaitingCount(record) >= MAX_ACTIVE_FIXES) throw new FixerError('too-many-active', `同时修复的缺陷不能超过 ${MAX_ACTIVE_FIXES} 个`)
  if ((bug.fix.status === 'applied' || bug.fix.status === 'merged')
    && record.integration !== null && record.integration.status === 'active') {
    throw new FixerError('already-applied', '这个缺陷的修复已经合入当前 bug-fix 分支；请先把 bug-fix 分支合并到基线分支后再重新修复')
  }
  const reservation = { key, controller: new AbortController(), nextGuidance: '', startedAt: Date.now() }
  runtimeWaiters(record).set(key, reservation)
  try {
    await ctx.requireReady(record)
    if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    await resetAttempt(record, bug)
    if (reservation.controller.signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    bug.fix = {
      ...bug.fix,
      status: 'idle',
      summary: '',
      detail: '',
      verification: '',
      verificationVerdict: 'none',
      files: [],
      branch: '',
      worktree: '',
      baseBranch: '',
      baseSha: '',
      commitSha: '',
      childSessionId: '',
      childName: '',
      error: '',
      startedAt: 0,
      endedAt: 0,
      pausedAt: 0,
      appliedAt: 0,
      mergedAt: 0,
      appliedBy: '',
      guidance: [],
    }
    await ctx.host.store.save(record)
    void retainBackground(record, runSingle(ctx, record, bug, sessionId, { fresh: true }, reservation)).catch(error => {
      ctx.host.logger?.warn?.(`[dsh-git-bugfix] 重试启动失败：${String(error)}`)
    })
  } catch (error) {
    if (runtimeWaiters(record).get(key) === reservation) runtimeWaiters(record).delete(key)
    throw error
  }
  return snapshot(record)
}

export async function executeFixLoop(
  ctx: RunnerContext,
  record: any,
  bug: any,
  sessionId: string,
  entry: any,
  initialOptions: RunFixOptions,
): Promise<void> {
  let options = initialOptions
  while (true) {
    try {
      await runFix(ctx, record, bug, sessionId, entry, entry.controller.signal, options)
      if (typeof entry.nextGuidance === 'string' && entry.nextGuidance !== '') {
        const nextGuidance = entry.nextGuidance
        entry.nextGuidance = ''
        entry.controller = new AbortController()
        entry.activation = undefined
        options = { fresh: false, guidance: nextGuidance }
        continue
      }
      return
    } catch (error) {
      if (typeof entry.nextGuidance === 'string' && entry.nextGuidance !== '') {
        const nextGuidance = entry.nextGuidance
        entry.nextGuidance = ''
        entry.controller = new AbortController()
        entry.activation = undefined
        options = { fresh: false, guidance: nextGuidance }
        continue
      }
      const message = error instanceof Error ? error.message : String(error)
      const stopped = entry.controller.signal.aborted || (error instanceof Error && (error as Error & { code?: string }).code === 'fix-aborted')
      bug.fix.status = stopped ? 'stopped' : 'failed'
      bug.fix.error = message
      if (bug.fix.detail === '') bug.fix.detail = message
      bug.fix.endedAt = Date.now()
      if (stopped) {
        if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree)) {
          await safeRemoveWorktree(record, bug.fix.worktree, bug.fix.branch)
        }
        if (bug.fix.branch !== '') await safeDeleteBranch(record, bug.fix.branch, bug.fix.worktree)
        bug.fix.worktree = ''
        bug.fix.branch = ''
        bug.fix.files = []
      }
      ctx.host.logger?.warn?.(`[dsh-git-bugfix] 缺陷 ${bug.key} 修复${stopped ? '已停止' : '失败'}：${message}`)
      return
    }
  }
}

export async function runSingle(
  ctx: RunnerContext,
  record: any,
  bug: any,
  sessionId: string,
  options: RunFixOptions,
  reservedEntry?: any,
): Promise<void> {
  const entry = reservedEntry ?? {
    controller: new AbortController(),
    activation: undefined,
    nextGuidance: '',
    key: bug.key,
    startedAt: Date.now(),
  }
  const controller = entry.controller
  const waiters = runtimeWaiters(record)
  if (record.runtime.active.size >= parallelLimit(record)) {
    waiters.set(bug.key, entry)
    bug.fix.status = 'preparing'
    bug.fix.error = ''
    if (options.fresh === true) bug.fix.detail = ''
    if (bug.fix.startedAt === 0) bug.fix.startedAt = Date.now()
    try {
      await ctx.host.store.save(record)
      while (record.runtime.active.size >= parallelLimit(record) && !controller.signal.aborted) {
        await delay(300)
      }
    } finally {
      if (waiters.get(bug.key) === entry) waiters.delete(bug.key)
    }
  } else if (waiters.get(bug.key) === entry) {
    waiters.delete(bug.key)
  }
  if (controller.signal.aborted) {
    bug.fix.status = 'stopped'
    bug.fix.error = '用户停止修复'
    if (bug.fix.detail === '') bug.fix.detail = bug.fix.error
    bug.fix.endedAt = Date.now()
    await ctx.host.store.save(record)
    return
  }
  // Claim the active slot synchronously before yielding to executeFixLoop.
  record.runtime.active.set(bug.key, entry)
  try {
    await executeFixLoop(ctx, record, bug, sessionId, entry, options)
  } finally {
    if (record.runtime.active.get(bug.key) === entry) record.runtime.active.delete(bug.key)
    if (waiters.get(bug.key) === entry) waiters.delete(bug.key)
    await ctx.host.store.save(record)
  }
}

export async function runFix(
  ctx: RunnerContext,
  record: any,
  bug: any,
  sessionId: string,
  entry: any,
  signal: AbortSignal,
  options: RunFixOptions,
): Promise<void> {
  const resume = options.fresh !== true
  const previousQuestion = resume
    ? bug.fix.detail
    : (typeof options.resumeContext === 'string' ? options.resumeContext : '')
  bug.fix.status = 'preparing'
  bug.fix.attempt += 1
  bug.fix.startedAt = Date.now()
  bug.fix.endedAt = 0
  bug.fix.error = ''
  bug.fix.cause = ''
  bug.fix.change = ''
  bug.fix.summary = ''
  bug.fix.verification = ''
  bug.fix.verificationVerdict = 'none'
  if (!resume) {
    bug.fix.detail = ''
    bug.fix.files = []
    bug.fix.commitSha = ''
    bug.fix.appliedCommitSha = ''
    bug.fix.appliedWithoutCommit = false
    bug.fix.childSessionId = ''
    bug.fix.childName = ''
    bug.fix.appliedAt = 0
    bug.fix.mergedAt = 0
    bug.fix.appliedBy = ''
  }
  await ctx.host.store.save(record)

  const parent = await resolveParentAgent(ctx.host.ctx, sessionId, record)
  const subagents = ctx.host.ctx.get('subagents')
  if (subagents === undefined) throw new FixerError('subagents-unavailable', '当前部署没有提供子代理服务，无法启动修复')
  const provider = resolveSubagentProvider(record, ctx.host.ctx)
  const caps = providerCapabilities(ctx.host.ctx, provider)
  const model = caps.agentOptions ? parentModel(ctx.host.ctx, parent) : undefined
  const slug = slugFor(bug)

  if (!resume) {
    const baseHead = await ctx.requireReady(record)
    const baseBranch = record.settings.baseBranch
    const attemptSlug = `${slug}-${randomUUID().slice(0, 6)}`
    const branch = `bugfix/${attemptSlug}`
    const worktree = path.join(record.root, STATE_DIR, 'worktrees', attemptSlug)
    const created = await createWorktree({
      root: record.root,
      worktreePath: worktree,
      branch,
      baseSha: baseHead.sha,
      signal,
    })
    if (!created.ok) throw new FixerError('worktree-failed', `创建隔离 worktree 失败：${created.message}`)
    rememberTip(record, branch, baseHead.sha)
    bug.fix.branch = branch
    bug.fix.worktree = worktree
    bug.fix.baseBranch = baseBranch
    bug.fix.baseSha = baseHead.sha
  }
  await assertFixTarget(record, bug)
  bug.fix.status = 'running'
  await ctx.host.store.save(record)

  const skill = record.settings.skillPath === ''
    ? null
    : await readSkillBody(record.root, record.settings.skillPath)
  const repoBrief = await ensureRepoBrief(ctx.host, record, {
    sessionId,
    cwd: record.root,
    baseBranch: bug.fix.baseBranch,
    baseSha: bug.fix.baseSha,
    signal,
  })
  let rootAgents = ''
  if (!existsSync(path.join(bug.fix.worktree, 'AGENTS.md')) && existsSync(path.join(record.root, 'AGENTS.md'))) {
    try {
      rootAgents = await readFile(path.join(record.root, 'AGENTS.md'), 'utf8')
    } catch {
      rootAgents = ''
    }
  }
  const prompt = buildFixPrompt({
    bug,
    record,
    worktree: bug.fix.worktree,
    branch: bug.fix.branch,
    baseSha: bug.fix.baseSha,
    baseBranch: bug.fix.baseBranch,
    skill,
    verify: record.settings.verify === true,
    resume,
    previousQuestion,
    guidance: options.guidance ?? '',
    previousDiff: options.previousDiff ?? '',
    repoBrief: repoBrief ?? '',
    rootAgents,
    diagnoseMode: record.settings.diagnoseMode,
    useStructuredTool: caps.outputSchema,
  })
  if (signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
  const label = `缺陷 ${bug.id !== '' ? `#${bug.id}` : bug.key} 修复`
  const activation = await subagents.startActivation(buildActivationSpec({
    provider,
    label,
    cwd: bug.fix.worktree,
    prompt,
    parent,
    signal,
    model,
    cliModel: resolveSubagentModel(record),
    outputSchema: OUTPUT_SCHEMA,
    capabilities: caps,
  }))
  entry.activation = activation
  bug.fix.childSessionId = activation.childId ?? ''
  bug.fix.childName = activation.name ?? ''
  await ctx.host.store.save(record)

  let result: any
  try {
    result = await withTimeout(activation.result, FIX_TIMEOUT_MS, () => { void activation.dispose().catch(() => {}) }, signal)
  } finally {
    try {
      await activation.dispose()
    } catch {
      // Disposal failures are surfaced by the result path.
    }
  }
  const facts = interpretResult(result)
  let files: any[] = []
  try {
    files = await changedFiles(bug.fix.worktree, bug.fix.baseSha)
  } catch (error) {
    ctx.host.logger?.warn?.(`[dsh-git-bugfix] 读取缺陷 ${bug.key} 改动文件失败：${String(error)}`)
  }
  let status = facts.status
  let detail = facts.detail
  const verification = facts.verification
  let verdict: string = verificationVerdict(verification, facts.verificationChecks)
  if (record.settings.verify === true && status === 'done' && verdict !== 'pass') {
    status = 'question'
    if (verdict === 'fail') {
      detail = `${detail === '' ? '' : `${detail}\n\n`}编译验证未通过：${verification}\n请补充处理要求后继续修复，或人工确认。`
    } else if (verdict === 'none') {
      detail = `${detail === '' ? '' : `${detail}\n\n`}已开启编译验证，但 AI 没有报告验证结果，请人工确认。`
      verdict = 'unknown'
    } else {
      detail = `${detail === '' ? '' : `${detail}\n\n`}已开启编译验证，但 AI 返回的结果无法确认是否通过：${verification}\n请人工确认。`
    }
  }
  if (status === 'failed' && looksLikePermissionIssue(`${detail}\n${facts.outputText}`)) {
    status = 'question'
    detail = `${detail === '' ? '' : `${detail}\n\n`}这看起来是权限/沙箱问题。请处理权限后把你的要求写下来继续修复，或人工处理。`
  }
  bug.fix.cause = facts.cause
  bug.fix.change = facts.change
  bug.fix.summary = facts.summary
  bug.fix.detail = detail
  bug.fix.verification = verification
  bug.fix.verificationVerdict = verdict
  bug.fix.files = files
  bug.fix.endedAt = Date.now()

  let finalStatus = status
  if (status === 'done') {
    if (files.length === 0) {
      finalStatus = 'question'
      bug.fix.detail = `${detail === '' ? '' : `${detail}\n\n`}AI 报告已修复，但 worktree 中没有检测到文件改动，请确认。`
    } else {
      const template = effectiveCommitTemplate(record.settings)
      const message = renderCommitMessage(template, bug, facts.summary)
      if (signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
      await assertFixTarget(record, bug)
      signal.throwIfAborted()
      // Once a Git commit starts, shutdown must wait for its result to be
      // persisted instead of removing the worktree underneath it.
      entry.finalizing = true
      const committed = await commitAll(bug.fix.worktree, message === '' ? `fix(${bug.id !== '' ? `bug-${bug.id}` : slug})` : message, signal)
      if (!committed.ok) {
        if (signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
        finalStatus = 'failed'
        bug.fix.error = `自动提交修复失败：${committed.message}`
        bug.fix.detail = `${bug.fix.detail === '' ? '' : `${bug.fix.detail}\n\n`}${bug.fix.error}`
      } else {
        rememberTip(record, bug.fix.branch, committed.sha)
        bug.fix.commitSha = committed.sha
      }
    }
  }
  if (signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
  if (finalStatus === 'question') bug.fix.pausedAt = Date.now()
  bug.fix.status = finalStatus
  await ctx.host.store.save(record)
  if (finalStatus === 'done' && record.settings.autoApply === true) {
    if (signal.aborted) throw new FixerError('fix-aborted', '修复已被停止')
    entry.finalizing = true
    try {
      await applyToBugfixBranch(ctx, record, bug, 'auto')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await setApplyDeferred(ctx.host, record, bug, `自动合入 bug-fix 分支失败：${message}`)
    } finally {
      entry.finalizing = false
    }
  }
}

export async function startBatchFixes(
  ctx: RunnerContext,
  record: any,
  sessionId: string,
  options: { keys?: unknown; parallel?: unknown; verify?: unknown } = {},
): Promise<any> {
  if (record.batch.running) throw new FixerError('batch-running', '批量修复已经在进行中')
  await ctx.requireReady(record)
  if (record.batch.running) throw new FixerError('batch-running', '批量修复已经在进行中')
  if (record.settings.verify !== true && options.verify === true) record.settings.verify = true
  if (record.settings.verify === true && options.verify === false) record.settings.verify = false
  if (options.parallel !== undefined) record.settings.parallel = clampParallel(options.parallel)
  const requested: string[] = Array.isArray(options.keys) && options.keys.length > 0
    ? options.keys.filter((key): key is string => typeof key === 'string')
    : record.bugs.map((bug: any) => String(bug.key))
  const keys = requested.filter((key, index) => requested.indexOf(key) === index)
    .filter(key => {
      const bug = record.bugs.find((candidate: any) => candidate.key === key)
      return bug !== undefined && bug.fix.status === 'idle' && !isDefectActive(record, key)
    })
  if (keys.length === 0) throw new FixerError('nothing-to-fix', '没有可自动修复的缺陷；自动修复只处理「待修复」状态的缺陷')
  record.batch = {
    running: true,
    aborted: false,
    total: keys.length,
    done: 0,
    startedAt: Date.now(),
    finishedAt: 0,
  }
  await ctx.host.store.save(record)
  record.runtime.batchPromise = retainBackground(record, runBatchQueue(ctx, record, keys, sessionId)).catch(error => {
    ctx.host.logger?.warn?.(`[dsh-git-bugfix] 批量修复异常：${String(error)}`)
  })
  return snapshot(record)
}

export async function runBatchQueue(ctx: RunnerContext, record: any, keys: string[], sessionId: string): Promise<void> {
  const queue = [...keys]
  record.runtime.queue = queue
  const parallel = parallelLimit(record)
  const workers = Array.from({ length: parallel }, async () => {
    while (!record.batch.aborted && queue.length > 0) {
      while ((record.runtime.active.size >= parallelLimit(record) || runtimeWaiters(record).size > 0) && !record.batch.aborted) {
        await delay(300)
      }
      if (record.batch.aborted) break
      const key = queue.shift()
      if (key === undefined) break
      const bug = record.bugs.find((candidate: any) => candidate.key === key)
      if (bug === undefined || bug.fix.status !== 'idle' || record.runtime.active.has(key) || runtimeWaiters(record).has(key)) {
        record.batch.done += 1
        continue
      }
      if (record.batch.aborted) break
      const controller = new AbortController()
      const entry = { controller, activation: undefined, nextGuidance: '', key, startedAt: Date.now() }
      record.runtime.active.set(key, entry)
      try {
        await executeFixLoop(ctx, record, bug, sessionId, entry, { fresh: true })
      } finally {
        record.runtime.active.delete(key)
        record.runtime.queue = queue
      }
      record.batch.done += 1
      await ctx.host.store.save(record)
    }
  })
  try {
    await Promise.allSettled(workers)
  } finally {
    record.batch.running = false
    record.batch.finishedAt = Date.now()
    record.runtime.queue = []
    await ctx.host.store.save(record)
  }
}

export function stopFixes(record: any, key = ''): any {
  const targetKey = typeof key === 'string' ? key.trim() : ''
  if (targetKey !== '') {
    const queuedIdx = record.runtime.queue.indexOf(targetKey)
    if (queuedIdx >= 0) record.runtime.queue.splice(queuedIdx, 1)
    const entry = record.runtime.active.get(targetKey) ?? runtimeWaiters(record).get(targetKey)
    if (entry !== undefined) {
      entry.nextGuidance = ''
      try {
        entry.controller.abort(new Error('用户停止修复'))
      } catch {
        // Ignore already-aborted controller.
      }
      if (entry.activation !== undefined) void entry.activation.dispose().catch(() => {})
    }
    return snapshot(record)
  }
  record.batch.aborted = true
  record.runtime.queue.length = 0
  for (const entry of [...record.runtime.active.values(), ...runtimeWaiters(record).values()]) {
    entry.nextGuidance = ''
    try {
      entry.controller.abort(new Error('用户停止修复'))
    } catch {
      // Ignore already-aborted controller.
    }
    if (entry.activation !== undefined) void entry.activation.dispose().catch(() => {})
  }
  return snapshot(record)
}

export async function readDefectActivity(record: any, key: string): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  let files = bug.fix.files
  if ((bug.fix.status === 'preparing' || bug.fix.status === 'running' || bug.fix.status === 'question')
    && bug.fix.worktree !== '' && bug.fix.baseSha !== '' && existsSync(bug.fix.worktree)) {
    try {
      files = await changedFiles(bug.fix.worktree, bug.fix.baseSha)
    } catch {
      files = bug.fix.files
    }
  }
  return {
    ok: true,
    bugKey: key,
    status: bug.fix.status,
    childSessionId: bug.fix.childSessionId,
    childName: bug.fix.childName,
    worktree: bug.fix.worktree,
    branch: bug.fix.branch,
    startedAt: bug.fix.startedAt,
    files,
  }
}

export async function readDefectDiff(record: any, key: string, file: string): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (bug.fix.baseSha === '') throw new FixerError('no-comparison', '这个缺陷还没有可对比的修改')
  const worktreeRoot = path.resolve(bug.fix.worktree === '' ? record.root : bug.fix.worktree)
  const relative = path.relative(worktreeRoot, path.resolve(worktreeRoot, file))
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative === '') throw new FixerError('invalid-path', '文件路径不在修复工作区内')
  let comparison: any
  if (bug.fix.commitSha !== '') {
    comparison = await fileDiff(record.root, bug.fix.baseSha, bug.fix.commitSha, file)
  } else if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree)) {
    comparison = await fileDiff(bug.fix.worktree, bug.fix.baseSha, '', file)
  } else {
    throw new FixerError('no-comparison', '这个缺陷的修改工作区已清理，无法查看差异')
  }
  return {
    ok: true,
    bugKey: key,
    bugId: bug.id,
    bugTitle: bug.title,
    baseSha: bug.fix.baseSha,
    commitSha: bug.fix.commitSha,
    comparison,
  }
}
