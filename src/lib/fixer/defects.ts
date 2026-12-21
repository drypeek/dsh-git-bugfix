import { existsSync } from 'node:fs'
import path from 'node:path'
import { FixerError } from '../errors.js'
import { removeAttachment } from '../paths.js'
import { clampParallel, normalizeDiagnoseMode, normalizeSubagentModel, normalizeSubagentModels, normalizeSubagentProvider, snapshot } from '../state.js'
import { readBugList } from '../xlsx.js'
import { cleanupBugAttachments, saveBugImages } from './attachments.js'
import { cleanupDefectArtifacts, recordCleanupWarning, safeDeleteBranch, safeRemoveWorktree } from './cleanup.js'
import { dropIntegration } from './integration.js'
import { type FixerHost, hasActiveFixes, isDefectActive } from './runtime.js'

export async function importExcelDefects(
  host: FixerHost,
  record: any,
  bytes: Buffer | Uint8Array,
  mode: 'replace' | 'append' = 'replace',
  filename = '',
): Promise<{ state: any; counts: any }> {
  const normalizedMode = mode === 'append' ? 'append' : 'replace'
  if (normalizedMode === 'replace') {
    if (record.integration?.status === 'active' || record.merge) throw new FixerError('integration-active', '请先合并或放弃当前 bug-fix 分支后再覆盖导入')
    if (record.batch.running) throw new FixerError('batch-running', '批量修复正在进行，请先停止后再覆盖导入新的缺陷列表')
    if (hasActiveFixes(record)) throw new FixerError('fix-running', '还有缺陷正在修复，请等待完成或先停止后再覆盖导入')
  }
  let parsed: ReturnType<typeof readBugList>
  try {
    parsed = readBugList(bytes, filename)
  } catch (error) {
    throw new FixerError('invalid-excel', error instanceof Error ? error.message : String(error))
  }
  const previous = normalizedMode === 'replace' ? [...record.bugs] : []
  const counts = host.store.importDefects(record, parsed.bugs, normalizedMode)
  const retained = new Set(record.bugs.map((b: any) => b.fix))
  for (const old of previous) {
    if (!retained.has(old.fix)) await cleanupDefectArtifacts(record, old)
  }
  if (parsed.rowImagesByRow instanceof Map && parsed.rowImagesByRow.size > 0) {
    const importedKeys = new Set<string>()
    for (const item of parsed.bugs) {
      importedKeys.add(item.key)
      importedKeys.add(`${item.key}-r${item.row}`)
    }
    for (const bug of record.bugs) {
      if (!importedKeys.has(bug.key)) continue
      const rowImages = parsed.rowImagesByRow.get(bug.row)
      if (!Array.isArray(rowImages) || rowImages.length === 0) continue
      const existingNames = new Set((bug.fix?.attachments ?? []).map((att: any) => att?.name).filter(Boolean))
      const freshImages = rowImages.filter(img => !existingNames.has(img.name))
      if (freshImages.length > 0) {
        await saveBugImages(record.root, bug, freshImages)
      }
    }
  }
  await host.store.save(record)
  return { state: snapshot(record), counts }
}

export async function appendDefectDescription(host: FixerHost, record: any, key: string, text: unknown): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中，请用「实时进度」里的中途补充功能')
  const addition = typeof text === 'string' ? text.trim() : ''
  if (addition === '') throw new FixerError('empty-text', '请输入要补充的描述内容')
  if (addition.length > 16 * 1024) throw new FixerError('text-too-long', '补充描述不能超过 16KB')
  bug.analysis = bug.analysis === '' ? addition : `${bug.analysis}\n\n${addition}`
  await host.store.save(record)
  return snapshot(record)
}

export async function importTextDefect(
  host: FixerHost,
  record: any,
  input: { title?: unknown; content?: unknown; mode?: unknown; images?: unknown } = {},
): Promise<{ state: any; bug: any }> {
  const mode = input.mode === 'replace' ? 'replace' : 'append'
  if (mode === 'replace') {
    if (record.integration?.status === 'active' || record.merge) throw new FixerError('integration-active', '请先合并或放弃当前 bug-fix 分支后再覆盖导入')
    if (record.batch.running) throw new FixerError('batch-running', '批量修复正在进行，请先停止后再覆盖导入')
    if (hasActiveFixes(record)) throw new FixerError('fix-running', '还有缺陷正在修复，请等待完成或先停止后再覆盖导入')
  }
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  if (title === '' && content === '') {
    throw new FixerError('empty-text', '请输入问题描述或标题后再导入')
  }
  if (title.length > 500) throw new FixerError('text-too-long', '标题不能超过 500 个字符')
  if (content.length > 64 * 1024) throw new FixerError('text-too-long', '问题描述不能超过 64KB')
  const previous = mode === 'replace' ? [...record.bugs] : []
  const bug = host.store.appendTextDefect(record, { title, content }, mode)
  for (const old of previous) await cleanupDefectArtifacts(record, old)
  await saveBugImages(record.root, bug, input.images)
  await host.store.save(record)
  return { state: snapshot(record), bug }
}

export async function editDefectRecord(
  host: FixerHost,
  record: any,
  input: { key?: unknown; title?: unknown; analysis?: unknown; addImages?: unknown; removeImages?: unknown } = {},
): Promise<any> {
  const key = typeof input.key === 'string' ? input.key : ''
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中，请用「实时进度」里的中途补充功能')
  let nextTitle: string | undefined
  if (input.title !== undefined) {
    nextTitle = typeof input.title === 'string' ? input.title.trim() : ''
    if (nextTitle === '') throw new FixerError('empty-title', '缺陷概述不能为空')
    if (nextTitle.length > 500) throw new FixerError('text-too-long', '缺陷概述不能超过 500 个字符')
  }
  let nextAnalysis: string | undefined
  if (input.analysis !== undefined) {
    nextAnalysis = typeof input.analysis === 'string' ? input.analysis.trim() : ''
    if (nextAnalysis.length > 64 * 1024) throw new FixerError('text-too-long', '详细描述不能超过 64KB')
  }
  if (nextTitle !== undefined) bug.title = nextTitle
  if (nextAnalysis !== undefined) bug.analysis = nextAnalysis
  if (Array.isArray(input.removeImages) && input.removeImages.length > 0) {
    const removeSet = new Set(input.removeImages.filter((item): item is string => typeof item === 'string'))
    const kept: any[] = []
    for (const att of bug.fix.attachments ?? []) {
      if (removeSet.has(att.path)) {
        try {
          await removeAttachment(record.root, att.path)
        } catch (error) {
          kept.push(att)
          recordCleanupWarning(record, {
            path: path.resolve(record.root, att.path),
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      } else {
        kept.push(att)
      }
    }
    bug.fix.attachments = kept
  }
  await saveBugImages(record.root, bug, input.addImages)
  await host.store.save(record)
  return snapshot(record)
}

export async function updateRepoSettings(host: FixerHost, record: any, change: Record<string, unknown>): Promise<any> {
  if (record.batch.running || hasActiveFixes(record)) {
    throw new FixerError('fix-running', '修复任务进行中，暂时不能修改设置；请等待完成或先停止')
  }
  if (record.merge !== null) {
    throw new FixerError('merge-pending', '当前有合并冲突待处理，请先继续或中止后再修改设置')
  }
  await host.store.refreshBranches(record)
  if (change.baseBranch !== undefined) {
    const requested = typeof change.baseBranch === 'string' ? change.baseBranch : ''
    const known = record.branches.some((branch: any) => branch.name === requested)
    if (requested !== '' && !known) throw new FixerError('invalid-branch', `本地分支 ${requested} 不存在`)
    if (record.integration !== null && record.integration.status === 'active' && requested !== record.settings.baseBranch) {
      const applied = record.bugs.some((bug: any) => bug.fix.status === 'applied')
      if (applied) {
        throw new FixerError('integration-base-changed', `当前 bug-fix 分支 ${record.integration.branch} 基于 ${record.integration.baseBranch}；请先合并或放弃该分支后再切换基线分支`)
      }
      await dropIntegration(host, record)
    }
    if (requested !== record.settings.baseBranch) record.repoBrief = null
    record.settings.baseBranch = requested
  }
  if (change.commitTemplate !== undefined) {
    const template = typeof change.commitTemplate === 'string' ? change.commitTemplate : ''
    if (template.length > 2000) throw new FixerError('invalid-template', '提交注释模板不能超过 2000 个字符')
    record.settings.commitTemplate = template
  }
  if (change.parallel !== undefined) record.settings.parallel = clampParallel(change.parallel)
  if (change.verify !== undefined) record.settings.verify = change.verify === true
  if (change.autoApply !== undefined) record.settings.autoApply = change.autoApply === true
  if (change.diagnoseMode !== undefined) record.settings.diagnoseMode = normalizeDiagnoseMode(change.diagnoseMode)
  const modelsMap = normalizeSubagentModels(record.settings.subagentModels)
  if (change.subagentProvider !== undefined) {
    const prevProvider = record.settings.subagentProvider
    const nextProvider = normalizeSubagentProvider(change.subagentProvider)
    record.settings.subagentProvider = nextProvider
    if (nextProvider !== prevProvider && change.subagentModel === undefined) {
      record.settings.subagentModel = nextProvider === 'spawn' ? '' : (modelsMap[nextProvider] ?? '')
    }
  }
  if (change.subagentModel !== undefined) {
    const nextModel = normalizeSubagentModel(change.subagentModel)
    record.settings.subagentModel = nextModel
    if (record.settings.subagentProvider !== 'spawn') {
      modelsMap[record.settings.subagentProvider] = nextModel
    }
  }
  record.settings.subagentModels = modelsMap
  if (change.skillPath !== undefined) {
    const requested = typeof change.skillPath === 'string' ? change.skillPath : ''
    record.settings.skillPath = record.skills.some((skill: any) => skill.path === requested) ? requested : ''
  }
  await host.store.refreshBranches(record)
  await host.store.save(record)
  return snapshot(record)
}

export async function discardDefect(host: FixerHost, record: any, key: string): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (bug.fix.status === 'applied' || bug.fix.status === 'merged') {
    throw new FixerError('already-applied', '这个缺陷的修复已经合入 bug-fix 分支，不能直接丢弃；请先合并或放弃 bug-fix 分支')
  }
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中，请先停止')
  if (record.merge !== null && record.merge.key === key) throw new FixerError('merge-pending', '这个缺陷正在冲突处理中，请先继续或中止合并')
  await host.cleanupDefectArtifacts(record, bug)
  bug.fix.status = 'idle'
  bug.fix.discardedAt = Date.now()
  bug.fix.branch = ''
  bug.fix.worktree = ''
  bug.fix.baseBranch = ''
  bug.fix.baseSha = ''
  bug.fix.files = []
  bug.fix.commitSha = ''
  bug.fix.appliedCommitSha = ''
  bug.fix.appliedWithoutCommit = false
  bug.fix.cause = ''
  bug.fix.change = ''
  bug.fix.summary = ''
  bug.fix.detail = ''
  bug.fix.verification = ''
  bug.fix.verificationVerdict = 'none'
  bug.fix.guidance = []
  bug.fix.childSessionId = ''
  bug.fix.childName = ''
  bug.fix.error = ''
  bug.fix.startedAt = 0
  bug.fix.endedAt = 0
  bug.fix.pausedAt = 0
  await host.store.save(record)
  return snapshot(record)
}

export async function markDefectFixed(host: FixerHost, record: any, key: string): Promise<any> {
  const bug = record.bugs.find((candidate: any) => candidate.key === key)
  if (bug === undefined) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中，请先停止')
  if (record.merge !== null && record.merge.key === key) throw new FixerError('merge-pending', '这个缺陷正在冲突处理中，请先继续或中止合并')
  if (bug.fix.status === 'applied' || bug.fix.status === 'merged') {
    throw new FixerError('already-applied', '这个缺陷已经合入或合并，无需再标记')
  }
  await host.cleanupDefectArtifacts(record, bug)
  bug.fix.status = 'resolved'
  bug.fix.branch = ''
  bug.fix.worktree = ''
  bug.fix.commitSha = ''
  bug.fix.error = ''
  if (bug.fix.summary === '') bug.fix.summary = '人工标记为已修复'
  bug.fix.endedAt = Date.now()
  await host.store.save(record)
  return snapshot(record)
}

export async function deleteDefectRecord(host: FixerHost, record: any, key: string): Promise<any> {
  const index = record.bugs.findIndex((candidate: any) => candidate.key === key)
  if (index < 0) throw new FixerError('unknown-bug', '没有找到这个缺陷')
  const bug = record.bugs[index]
  if (isDefectActive(record, key)) throw new FixerError('already-running', '这个缺陷正在修复中，请先停止')
  if (record.merge !== null && record.merge.key === key) throw new FixerError('merge-pending', '这个缺陷正在冲突处理中，请先继续或中止合并')
  if (bug.fix.status === 'applied') {
    throw new FixerError('already-applied', '这个缺陷已合入 bug-fix 分支，请先撤回后再删除')
  }
  await host.cleanupDefectArtifacts(record, bug)
  const currentIndex = record.bugs.indexOf(bug)
  if (currentIndex >= 0) record.bugs.splice(currentIndex, 1)
  await host.store.save(record)
  return snapshot(record)
}

export async function clearDefects(host: FixerHost, record: any): Promise<any> {
  if (record.batch.running || hasActiveFixes(record)) {
    throw new FixerError('fix-running', '还有缺陷正在修复中，请先停止后再清空列表')
  }
  if (record.merge !== null) {
    throw new FixerError('merge-pending', '当前有合并冲突待处理，请先继续或中止后再清空列表')
  }
  const integrationBranch = record.integration?.branch ?? ''
  for (const bug of record.bugs) {
    await cleanupBugAttachments(record.root, bug, record)
    if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree)) {
      await safeRemoveWorktree(record, bug.fix.worktree, bug.fix.branch)
    }
    if (bug.fix.branch !== '' && bug.fix.branch !== integrationBranch) {
      await safeDeleteBranch(record, bug.fix.branch, bug.fix.worktree)
    }
  }
  if (record.integration !== null && record.integration !== undefined) {
    if (record.integration.status === 'active') {
      await dropIntegration(host, record)
    } else {
      if (record.integration.worktree !== '' && existsSync(record.integration.worktree)) {
        await safeRemoveWorktree(record, record.integration.worktree, record.integration.branch)
      }
      if (record.integration.branch && !existsSync(record.integration.worktree) && record.ownedBranches) {
        delete record.ownedBranches[record.integration.branch]
      }
      record.integration = null
    }
  }
  record.bugs = []
  record.repoBrief = null
  record.batch = { running: false, aborted: false, total: 0, done: 0, startedAt: 0, finishedAt: 0 }
  await host.store.refreshBranches(record).catch(() => {})
  await host.store.save(record)
  return snapshot(record)
}
