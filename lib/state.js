/**
 * Per-repository defect-fix state for the bug fixer.
 *
 * The state lives in `<repo>/.dsh-git-bugfix/state.json`, hidden from `git status`
 * through the repository's local exclude file, so an imported defect list and
 * every fix result survive a page reload and a DSH restart without touching a
 * tracked file or a remote. Worktrees stay under `<repo>/.dsh-git-bugfix/worktrees/`.
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { resolvePluginPath } from './paths.js'

import { ensureLocalExclude, listLocalBranches, listWorktrees, resolveRepo } from './git.js'
import { scanRepoSkills } from './skills.js'

/** Current persisted schema version. */
const STATE_VERSION = 1
const MAX_STATE_BYTES = 32 * 1024 * 1024

/** Directory the plugin owns inside a repository. */
export const STATE_DIR = '.dsh-git-bugfix'

function stateFailure(code, message, cause = undefined) {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.code = code
  return error
}

async function resolveStateFile(root, suffix = 'state.json') {
  const target = path.join(root, STATE_DIR, suffix)
  try {
    return await resolvePluginPath(root, target)
  } catch (error) {
    throw stateFailure('state-path-invalid', '插件状态路径不在仓库管理目录内，已停止读取或写入', error)
  }
}

/** Default per-repository settings. */
const DEFAULT_COMMIT_TEMPLATE = 'fix(bug-{id}): {title}'
const DEFAULT_SETTINGS = {
  parallel: 1,
  verify: false,
  skillPath: '',
  baseBranch: '',
  commitTemplate: '',
  autoApply: true,
  diagnoseMode: 'ask_first',
  subagentProvider: 'spawn',
}

/**
 * Normalize the diagnose strategy setting.
 * @param {unknown} value - user or stored value.
 * @returns {'ask_first' | 'thorough'} normalized mode.
 */
export function normalizeDiagnoseMode(value) {
  return value === 'thorough' ? 'thorough' : 'ask_first'
}

/**
 * Normalize the subagent execution provider setting.
 * @param {unknown} value - user or stored value.
 * @returns {'spawn' | 'codex'} normalized provider.
 */
export function normalizeSubagentProvider(value) {
  return value === 'codex' ? 'codex' : 'spawn'
}

/** Placeholders a commit-message template may use. */
export const COMMIT_TEMPLATE_PLACEHOLDERS = ['id', 'title', 'summary', 'link', 'date']

/** The built-in commit template used when the user leaves the field empty. */
export const DEFAULT_COMMIT_MESSAGE_TEMPLATE = DEFAULT_COMMIT_TEMPLATE

/** Defect fix lifecycle: what the UI draws for one defect block. */
export const FIX_STATUSES = new Set([
  'idle', 'preparing', 'running', 'question', 'done', 'applied', 'merged',
  'resolved', 'conflict', 'pending', 'failed', 'stopped', 'discarded',
])

/**
 * Clamp the requested parallel fix count.
 * @param {unknown} value - user-supplied number.
 * @returns {number} an integer between 1 and 8.
 */
export function clampParallel(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 1
  return Math.min(8, Math.max(1, Math.floor(number)))
}

/**
 * Render a commit message template for one defect.
 * @param {string} template - user template with `{placeholder}` tokens.
 * @param {object} bug - the defect.
 * @param {string} [summary] - AI fix summary.
 * @returns {string} the rendered message.
 */
export function renderCommitMessage(template, bug, summary = '') {
  const today = new Date()
  const pad = value => String(value).padStart(2, '0')
  const values = {
    id: bug.id !== '' ? bug.id : bug.key,
    title: bug.title,
    summary: summary === '' ? (bug.title === '' ? bug.key : bug.title) : summary,
    link: bug.url,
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

/**
 * Read the template actually used for commits: the configured one, or the
 * built-in git-flow default when the field is empty.
 * @param {Record<string, unknown>} settings - repository settings.
 * @returns {string} the effective template.
 */
export function effectiveCommitTemplate(settings) {
  const configured = typeof settings?.commitTemplate === 'string' ? settings.commitTemplate.trim() : ''
  return configured === '' ? DEFAULT_COMMIT_TEMPLATE : configured
}

/**
 * Read the settings that must be present before a fix may start.
 * @param {Record<string, unknown>} settings - repository settings.
 * @param {string[]} branchNames - currently existing local branch names.
 * @returns {{ complete: boolean, missing: string[] }} readiness facts.
 */
export function settingsReadiness(settings, branchNames) {
  const missing = []
  const baseBranch = typeof settings?.baseBranch === 'string' ? settings.baseBranch : ''
  if (baseBranch === '' || !branchNames.includes(baseBranch)) missing.push('baseBranch')
  return { complete: missing.length === 0, missing }
}

/**
 * Read a defect's numeric sequence when the export has one.
 * @param {object} bug - defect fields.
 * @returns {number | null} the numeric sequence, or null.
 */
function defectNumericId(bug) {
  const id = String(bug?.id ?? '').trim()
  return /^\d+$/.test(id) ? Number(id) : null
}

/**
 * Order imported defects: numeric sequences ascending first, then source rows.
 * @param {object} left - first defect.
 * @param {object} right - second defect.
 * @returns {number} sort order.
 */
export function compareDefectOrder(left, right) {
  const leftId = defectNumericId(left)
  const rightId = defectNumericId(right)
  if (leftId !== null && rightId !== null) return leftId - rightId || (left.row ?? 0) - (right.row ?? 0)
  if (leftId !== null) return -1
  if (rightId !== null) return 1
  return (left.row ?? 0) - (right.row ?? 0)
}

/**
 * Create a fresh fix record for one imported defect.
 * @param {object} defect - parsed defect fields from `lib/xlsx.js`.
 * @returns {object} the defect plus its initial fix facts.
 */
function initialFix(defect) {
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

/**
 * Rebuild a bug's fix record from persisted JSON, tolerating older or partial data.
 * @param {object} stored - persisted bug entry.
 * @returns {object} normalized bug entry.
 */
function normalizeBug(stored) {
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
      verificationVerdict: fix.verificationVerdict === 'pass' || fix.verificationVerdict === 'fail'
        ? fix.verificationVerdict
        : 'none',
      files: Array.isArray(fix.files)
        ? fix.files
          .filter(file => file !== null && typeof file === 'object' && typeof file.path === 'string')
          .map(file => ({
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
          .filter(item => item !== null && typeof item === 'object' && typeof item.text === 'string')
          .map(item => ({ at: Number(item.at) || 0, text: String(item.text).slice(0, 4000) }))
          .slice(-20)
        : [],
      attachments: Array.isArray(fix.attachments)
        ? fix.attachments
          .filter(item => item !== null && typeof item === 'object' && typeof item.path === 'string')
          .map(item => ({
            name: String(item.name ?? 'image'),
            path: item.path,
            mime: String(item.mime ?? 'image/png'),
          }))
          .slice(0, 4)
        : [],
    },
  }
}

function normalizeOwnedBranches(stored, bugs) {
  const owned = {}
  if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [branch, sha] of Object.entries(stored)) {
      if (typeof branch === 'string' && branch !== '' && branch !== '__proto__' && branch !== 'constructor' && branch !== 'prototype' && typeof sha === 'string' && sha !== '') {
        owned[branch] = sha
      }
    }
  }
  // Older state files did not persist branch ownership. Recover only the
  // uniquely-shaped per-defect branches that this plugin created, and use the
  // recorded fix/base SHA as the ownership witness.
  for (const bug of bugs) {
    const branch = bug.fix.branch
    const sha = bug.fix.commitSha || bug.fix.baseSha
    if (
      typeof branch === 'string'
      && /^bugfix\/bug-.+-[a-f0-9]{6}$/i.test(branch)
      && typeof sha === 'string'
      && sha !== ''
      && owned[branch] === undefined
    ) {
      owned[branch] = sha
    }
  }
  return owned
}

/**
 * Build the client-facing snapshot of one repository record.
 * @param {object} record - the in-memory record.
 * @returns {object} JSON-safe snapshot.
 */
export function snapshot(record) {
  const counts = {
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
    ? renderCommitMessage(template, { key: 'bug-123', id: '123', title: '修改某某问题', severity: '', state: '', url: '' }, '')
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

/**
 * The in-process store of repository records plus their durable state file.
 */
export class RepoStore {

  /**
   * @param {object} options - dependencies.
   * @param {object} options.ctx - Host Cordis context.
   * @param {object} [options.logger] - optional logger (ctx.logger).
   */
  constructor({ ctx, logger }) {
    /** @type {Map<string, object>} root to record. */
    this.records = new Map()
    /** @type {Map<string, Promise<object>>} root to an in-flight load. */
    this.loading = new Map()
    this.ctx = ctx
    this.logger = logger
  }

  /**
   * Resolve the repository record for a session directory, loading it once.
   * @param {string} cwd - directory to resolve from (Session working directory).
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<{ record: object } | { error: string, cwd: string }>} the record or a failure.
   */
  async ensure(cwd, signal) {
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

  /**
   * Load (or initialize) one repository record and reconcile it with git.
   * @param {{ root: string, gitDir: string, branch: string, detached: boolean, head: string, headShort: string }} repo - repository facts.
   * @returns {Promise<object>} the record.
   */
  async load(repo) {
    const statePath = await resolveStateFile(repo.root)
    let stored = undefined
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
      if (error?.code === 'ENOENT') {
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
    }
    const bugs = Array.isArray(stored?.bugs)
      ? stored.bugs.filter(bug => bug !== null && typeof bug === 'object' && typeof bug.key === 'string').map(normalizeBug)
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
    const storedMerge = stored?.merge !== null && typeof stored?.merge === 'object'
      && typeof stored.merge?.key === 'string'
      && typeof stored.merge?.dir === 'string'
      ? {
          kind: stored.merge.kind === 'integration-merge' ? 'integration-merge' : 'fix-apply',
          key: stored.merge.key,
          dir: stored.merge.dir,
          files: Array.isArray(stored.merge.files) ? stored.merge.files.filter(file => typeof file === 'string') : [],
          branch: typeof stored.merge.branch === 'string' ? stored.merge.branch : '',
          mode: stored.merge.mode === 'auto' ? 'auto' : 'manual',
          temp: stored.merge.temp === true,
          message: typeof stored.merge.message === 'string' ? stored.merge.message : '',
          startedAt: Number(stored.merge.startedAt) || 0,
        }
      : null
    const storedIntegration = stored?.integration !== null && typeof stored?.integration === 'object'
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
    const record = {
      version: STATE_VERSION,
      root: repo.root,
      gitDir: repo.gitDir,
      branch: repo.branch,
      detached: repo.detached,
      head: repo.head,
      headShort: repo.headShort,
      settings,
      skills,
      branches: [],
      bugs,
      ownedBranches,
      model: null,
      batch: { running: false, aborted: false, total: 0, done: 0, startedAt: 0, finishedAt: 0 },
      merge: storedMerge,
      integration: storedIntegration,
      cleanupWarnings: Array.isArray(stored?.cleanupWarnings)
        ? stored.cleanupWarnings
          .filter(item => item !== null && typeof item === 'object' && (typeof item.path === 'string' || typeof item.branch === 'string'))
          .map(item => ({
            path: typeof item.path === 'string' ? item.path : '',
            branch: typeof item.branch === 'string' ? item.branch : '',
            reason: typeof item.reason === 'string' ? item.reason : '',
            at: typeof item.at === 'number' ? item.at : 0,
          }))
        : [],
      repoBrief: storedBrief,
      runtime: {
        active: new Map(),
        queue: [],
        abort: null,
        batchPromise: null,
        applyChain: Promise.resolve(),
        briefPromise: null,
      },
      saveChain: Promise.resolve(),
      updatedAt: Date.now(),
    }
    await this.refreshBranches(record)
    return record
  }

  /**
   * Persist one record to its repository state file.
   * @param {object} record - the record.
   * @returns {Promise<void>} after persistence succeeds; rejects on failure.
   */
  async save(record) {
    record.updatedAt = Date.now()
    const saving = record.saveChain.then(async () => {
      const target = await resolveStateFile(record.root)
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
      }
      const serialized = JSON.stringify(payload)
      if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
        throw stateFailure('state-too-large', '插件状态内容过大，已停止写入；原文件未被覆盖')
      }
      try {
        await mkdir(directory, { recursive: true })
        // Re-check after mkdir so a replaced state directory cannot be followed
        // into a symlink/junction between the initial validation and write.
        await resolveStateFile(record.root)
        await resolveStateFile(record.root, path.basename(temporary))
        await writeFile(temporary, serialized, { encoding: 'utf8', flag: 'wx' })
        await rename(temporary, target)
      } catch (error) {
        this.logger?.warn?.(`[dsh-git-bugfix] 状态保存失败：${String(error)}`)
        throw error
      }
    })
    record.saveChain = saving.catch(() => {})
    return saving
  }

  /**
   * Import parsed defects into a record, either replacing the list or appending
   * to existing defects, while keeping the fix history of matching keys.
   * @param {object} record - the repository record.
   * @param {object[]} defects - freshly parsed defects.
   * @param {'replace' | 'append'} [mode] - import mode.
   * @returns {{ imported: number, added: number, updated: number, removed: number }} import counts.
   */
  importDefects(record, defects, mode = 'replace') {
    const previous = new Map(record.bugs.map(bug => [bug.key, bug]))
    const sorted = [...defects].sort(compareDefectOrder)
    const incoming = []
    const seenKeys = new Set()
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

  /**
   * Add one ad-hoc defect created from pasted/typed text.
   * @param {object} record - the repository record.
   * @param {{ title?: string, content?: string }} input - user-provided text.
   * @param {'append' | 'replace'} [mode] - import mode.
   * @returns {object} the newly created defect record.
   */
  appendTextDefect(record, { title = '', content = '' }, mode = 'append') {
    const cleanTitle = String(title ?? '').trim()
    const cleanContent = String(content ?? '').trim()
    const firstLine = cleanContent.split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''
    const resolvedTitle = (cleanTitle !== '' ? cleanTitle : firstLine).slice(0, 200)
    const analysis = cleanContent === resolvedTitle ? '' : cleanContent
    let maxTextNumber = 0
    let maxRow = 0
    const existingKeys = new Set()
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
    const pad = value => String(value).padStart(2, '0')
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

  /**
   * Refresh the local branch list used by the settings surface.
   * @param {object} record - the repository record.
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<void>} after the branch cache update.
   */
  async refreshBranches(record, signal) {
    const [local, worktrees] = await Promise.all([
      listLocalBranches(record.root, signal),
      listWorktrees(record.root, signal),
    ])
    const checkedOut = new Map()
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

  /**
   * Re-read repository facts and the skill catalog.
   * @param {object} record - the repository record.
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<void>} after the refresh.
   */
  async refresh(record, signal) {
    const repo = await resolveRepo(record.root, signal)
    if (repo !== null) {
      record.branch = repo.branch
      record.detached = repo.detached
      record.head = repo.head
      record.headShort = repo.headShort
    }
    record.skills = await scanRepoSkills(record.root)
    if (!record.skills.some(skill => skill.path === record.settings.skillPath)) {
      const preferred = record.skills.find(skill => skill.score > 0) ?? record.skills[0]
      record.settings.skillPath = preferred?.path ?? ''
    }
    await this.refreshBranches(record, signal)
    await this.save(record)
  }

  /**
   * Drop a record (used when the repository disappears).
   * @param {string} root - repository root.
   */
  forget(root) {
    this.records.delete(root)
  }
}
