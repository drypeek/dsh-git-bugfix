import path from 'node:path'
import type { DefectInput, DefectRecord, FixStatus, RepoRecord, RepoSnapshot } from '../types.js'

export const STATE_VERSION = 1
export const MAX_STATE_BYTES = 32 * 1024 * 1024
export const STATE_DIR = '.dsh-git-bugfix'
export const DEFAULT_COMMIT_TEMPLATE = 'fix(bug-{id}): {title}'
export const DEFAULT_COMMIT_MESSAGE_TEMPLATE = DEFAULT_COMMIT_TEMPLATE
export const COMMIT_TEMPLATE_PLACEHOLDERS = ['id', 'title', 'summary', 'link', 'date'] as const

export const DEFAULT_SETTINGS = {
  parallel: 1,
  verify: false,
  skillPath: '',
  baseBranch: '',
  commitTemplate: '',
  autoApply: true,
  diagnoseMode: 'ask_first' as const,
  subagentProvider: 'spawn' as const,
  subagentModel: '',
  subagentModels: {} as Record<string, string>,
}

export const FIX_STATUSES = new Set([
  'idle', 'preparing', 'running', 'question', 'done', 'applied', 'merged',
  'resolved', 'conflict', 'pending', 'failed', 'stopped', 'discarded',
])

export function normalizeDiagnoseMode(value: unknown): 'ask_first' | 'thorough' {
  return value === 'thorough' ? 'thorough' : 'ask_first'
}

export function normalizeSubagentProvider(value: unknown): 'spawn' | 'opencode' | 'codex' | 'agy' | 'claude' {
  if (value === 'opencode' || value === 'codex' || value === 'agy' || value === 'claude') return value
  return 'spawn'
}

export function normalizeSubagentModel(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n]+/g, '').trim().slice(0, 200)
}

const CLI_MODEL_KEYS = ['opencode', 'codex', 'agy', 'claude'] as const

export function normalizeSubagentModels(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return result
  const source = value as Record<string, unknown>
  for (const key of CLI_MODEL_KEYS) {
    if (typeof source[key] === 'string') {
      result[key] = normalizeSubagentModel(source[key])
    }
  }
  return result
}

export function clampParallel(value: unknown): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return 1
  return Math.min(8, Math.max(1, Math.floor(number)))
}

export function renderCommitMessage(
  template: string,
  bug: { key: string; id: string; title: string; url?: string },
  summary = '',
): string {
  const today = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const values: Record<string, string> = {
    id: bug.id !== '' ? bug.id : bug.key,
    title: bug.title,
    summary: summary === '' ? (bug.title === '' ? bug.key : bug.title) : summary,
    link: bug.url ?? '',
    date: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
  }
  let message = template
  for (const [name, value] of Object.entries(values)) {
    message = message.split(`{${name}}`).join(String(value ?? ''))
  }
  return message
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000)
}

export function effectiveCommitTemplate(settings: { commitTemplate?: unknown } | undefined): string {
  const configured = typeof settings?.commitTemplate === 'string' ? settings.commitTemplate.trim() : ''
  return configured === '' ? DEFAULT_COMMIT_TEMPLATE : configured
}

export function settingsReadiness(
  settings: { baseBranch?: unknown } | undefined,
  branchNames: string[],
): { complete: boolean; missing: string[] } {
  const missing: string[] = []
  const baseBranch = typeof settings?.baseBranch === 'string' ? settings.baseBranch : ''
  if (baseBranch === '' || !branchNames.includes(baseBranch)) missing.push('baseBranch')
  return { complete: missing.length === 0, missing }
}

function defectNumericId(bug: { id?: unknown } | undefined): number | null {
  const id = String(bug?.id ?? '').trim()
  return /^\d+$/.test(id) ? Number(id) : null
}

export function compareDefectOrder(
  left: { id?: unknown; row?: number },
  right: { id?: unknown; row?: number },
): number {
  const leftId = defectNumericId(left)
  const rightId = defectNumericId(right)
  if (leftId !== null && rightId !== null) return leftId - rightId || (left.row ?? 0) - (right.row ?? 0)
  if (leftId !== null) return -1
  if (rightId !== null) return 1
  return (left.row ?? 0) - (right.row ?? 0)
}

export function initialFix(defect: DefectInput): DefectRecord {
  return {
    ...defect,
    fix: {
      status: 'idle',
      cause: '',
      change: '',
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
      appliedCommitSha: '',
      appliedWithoutCommit: false,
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
      attempt: 0,
      guidance: [],
      attachments: [],
    },
  }
}

export function normalizeBug(stored: Record<string, any>): DefectRecord {
  const base = initialFix({
    key: String(stored?.key ?? ''),
    row: Number(stored?.row) || 0,
    id: String(stored?.id ?? ''),
    title: String(stored?.title ?? ''),
    analysis: String(stored?.analysis ?? ''),
    tags: String(stored?.tags ?? ''),
    note: String(stored?.note ?? ''),
    url: String(stored?.url ?? ''),
    attachmentDir: String(stored?.attachmentDir ?? ''),
    registeredAt: String(stored?.registeredAt ?? ''),
  })
  const fix = stored?.fix ?? {}
  const status = FIX_STATUSES.has(fix.status) ? fix.status : 'idle'
  return {
    ...base,
    fix: {
      ...base.fix,
      status,
      summary: String(fix.summary ?? ''),
      cause: String(fix.cause ?? ''),
      change: String(fix.change ?? ''),
      detail: String(fix.detail ?? ''),
      verification: String(fix.verification ?? ''),
      verificationVerdict: fix.verificationVerdict === 'pass' || fix.verificationVerdict === 'fail' || fix.verificationVerdict === 'unknown'
        ? fix.verificationVerdict
        : 'none',
      files: Array.isArray(fix.files)
        ? fix.files
          .filter((file: any) => file !== null && typeof file === 'object' && typeof file.path === 'string')
          .map((file: any) => ({
            path: file.path,
            display: String(file.display ?? file.path),
            added: Number(file.added) || 0,
            deleted: Number(file.deleted) || 0,
            binary: file.binary === true,
            untracked: file.untracked === true,
          }))
        : [],
      branch: String(fix.branch ?? ''),
      worktree: String(fix.worktree ?? ''),
      baseBranch: String(fix.baseBranch ?? ''),
      baseSha: String(fix.baseSha ?? ''),
      commitSha: String(fix.commitSha ?? ''),
      appliedCommitSha: String(fix.appliedCommitSha ?? ''),
      appliedWithoutCommit: fix.appliedWithoutCommit === true,
      childSessionId: String(fix.childSessionId ?? ''),
      childName: String(fix.childName ?? ''),
      error: String(fix.error ?? ''),
      startedAt: Number(fix.startedAt) || 0,
      endedAt: Number(fix.endedAt) || 0,
      pausedAt: Number(fix.pausedAt) || 0,
      appliedAt: Number(fix.appliedAt) || 0,
      mergedAt: Number(fix.mergedAt) || 0,
      discardedAt: Number(fix.discardedAt) || 0,
      appliedBy: fix.appliedBy === 'auto' ? 'auto' : (fix.appliedBy === 'manual' ? 'manual' : ''),
      attempt: Number(fix.attempt) || 0,
      guidance: Array.isArray(fix.guidance)
        ? fix.guidance
          .filter((item: any) => item !== null && typeof item === 'object' && typeof item.text === 'string')
          .map((item: any) => ({ at: Number(item.at) || 0, text: String(item.text).slice(0, 4000) }))
          .slice(-20)
        : [],
      attachments: Array.isArray(fix.attachments)
        ? fix.attachments
          .filter((item: any) => item !== null && typeof item === 'object' && typeof item.path === 'string')
          .map((item: any) => ({
            name: String(item.name ?? 'image'),
            path: item.path,
            mime: String(item.mime ?? 'image/png'),
          }))
          .slice(0, 4)
        : [],
    },
  }
}

export function normalizeOwnedBranches(stored: unknown, bugs: Array<{ fix: { branch: string; commitSha: string; baseSha: string } }>): Record<string, string> {
  const owned: Record<string, string> = {}
  if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [branch, sha] of Object.entries(stored)) {
      if (typeof branch === 'string' && branch !== '' && branch !== '__proto__' && branch !== 'constructor' && branch !== 'prototype' && typeof sha === 'string' && sha !== '') {
        owned[branch] = sha
      }
    }
  }
  // Recover per-defect branch ownership for pre-0.4.1 state files using recorded SHAs.
  for (const bug of bugs) {
    const branch = bug.fix.branch
    const sha = bug.fix.commitSha || bug.fix.baseSha
    if (
      typeof branch === 'string'
      && /^bugfix\/[a-z0-9-]+-[a-f0-9]{6}$/i.test(branch)
      && typeof sha === 'string'
      && sha !== ''
      && owned[branch] === undefined
    ) {
      owned[branch] = sha
    }
  }
  return owned
}

export function snapshot(record: RepoRecord): RepoSnapshot {
  const counts: Record<FixStatus, number> = {
    idle: 0, preparing: 0, running: 0, question: 0, done: 0, applied: 0, merged: 0,
    resolved: 0, conflict: 0, pending: 0, failed: 0, stopped: 0, discarded: 0,
  }
  for (const bug of record.bugs) counts[bug.fix.status] = (counts[bug.fix.status] ?? 0) + 1
  const appliedCount = record.bugs.filter(bug => bug.fix.status === (record.integration?.status === 'merged' ? 'merged' : 'applied')).length
  const branchNames = (record.branches ?? []).map(branch => branch.name)
  const allBranchNames = Array.isArray(record.allBranchNames) ? record.allBranchNames : branchNames
  const readiness = settingsReadiness(record.settings, branchNames)
  const template = effectiveCommitTemplate(record.settings)
  const sample = record.bugs.find(bug => bug.fix.status === 'idle') ?? record.bugs[0]
  const commitPreview = sample === undefined
    ? renderCommitMessage(template, { key: 'bug-123', id: '123', title: '修改某某问题', url: '' }, '')
    : renderCommitMessage(template, sample, sample.fix.summary)
  return {
    ok: true,
    repo: {
      isGit: true,
      root: record.root,
      branch: record.branch,
      detached: record.detached,
      headShort: record.headShort,
      stateDir: path.join(record.root, STATE_DIR),
    },
    settings: {
      parallel: record.settings.parallel,
      verify: record.settings.verify,
      skillPath: record.settings.skillPath,
      baseBranch: record.settings.baseBranch,
      commitTemplate: record.settings.commitTemplate,
      autoApply: record.settings.autoApply,
      diagnoseMode: normalizeDiagnoseMode(record.settings.diagnoseMode),
      subagentProvider: normalizeSubagentProvider(record.settings.subagentProvider),
      subagentModel: normalizeSubagentModel(record.settings.subagentModel),
      subagentModels: normalizeSubagentModels(record.settings.subagentModels),
    },
    settingsComplete: readiness.complete,
    settingsMissing: readiness.missing,
    commitPreview,
    defaultCommitTemplate: DEFAULT_COMMIT_TEMPLATE,
    branches: record.branches ?? [],
    skills: record.skills.map(skill => ({
      name: skill.name,
      description: skill.description,
      path: skill.path,
      source: skill.source,
      score: skill.score,
      selected: skill.path === record.settings.skillPath,
    })),
    integration: record.integration === null || record.integration === undefined
      ? null
      : {
          ...record.integration,
          appliedCount,
          activeBranchExists: allBranchNames.includes(record.integration.branch),
        },
    cleanupWarnings: Array.isArray(record.cleanupWarnings) ? record.cleanupWarnings : [],
    batch: {
      running: record.batch.running === true,
      aborted: record.batch.aborted === true,
      activeKeys: [...record.runtime.active.keys()],
      total: record.batch.total ?? 0,
      done: record.batch.done ?? 0,
      startedAt: record.batch.startedAt ?? 0,
      finishedAt: record.batch.finishedAt ?? 0,
    },
    merge: record.merge ?? null,
    repoBrief: record.repoBrief === null || record.repoBrief === undefined
      ? null
      : {
          text: record.repoBrief.text,
          generatedAt: record.repoBrief.generatedAt,
          baseBranch: record.repoBrief.baseBranch,
          baseSha: record.repoBrief.baseSha,
        },
    model: record.model ?? null,
    counts,
    bugs: record.bugs,
    updatedAt: record.updatedAt ?? 0,
  }
}
