import { existsSync } from 'node:fs'
import { FixerError } from '../errors.js'
import { git } from '../git.js'
import { clampParallel } from '../state.js'
import type { CordisContext, CordisLogger } from '../types.js'
import type { RepoStore } from '../state.js'

export const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['fixed', 'needs_confirmation', 'failed'] },
    cause: { type: 'string' },
    change: { type: 'string' },
    summary: { type: 'string' },
    detail: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    verification: { type: 'string' },
    verificationChecks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          exitCode: { type: 'integer' },
          passed: { type: 'integer', minimum: 0 },
          failed: { type: 'integer', minimum: 0 },
          skipped: { type: 'integer', minimum: 0 },
        },
        required: ['command', 'exitCode'],
        additionalProperties: false,
      },
    },
  },
  required: ['status', 'summary', 'detail'],
  additionalProperties: false,
} as const

export const BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    brief: { type: 'string' },
  },
  required: ['brief'],
  additionalProperties: false,
} as const

export const FIX_TIMEOUT_MS = 45 * 60 * 1000
export const MAX_ACTIVE_FIXES = 8

export const SETTING_LABELS: Record<string, string> = {
  baseBranch: '「修改所基于的本地分支」（设置 → 基线分支）',
}

export interface FixerHost {
  readonly ctx: CordisContext
  readonly store: RepoStore
  readonly logger?: CordisLogger
  readonly autoBrief: boolean
  cleanupDefectArtifacts(record: any, bug: any): Promise<void>
}

export function parallelLimit(record: any): number {
  return Math.min(clampParallel(record.settings.parallel), MAX_ACTIVE_FIXES)
}

export function runtimeWaiters(record: any): Map<string, any> {
  if (!(record.runtime.waiters instanceof Map)) record.runtime.waiters = new Map()
  return record.runtime.waiters
}

export function isDefectActive(record: any, key: string): boolean {
  return record.runtime.active.has(key) || runtimeWaiters(record).has(key)
}

export function hasActiveFixes(record: any): boolean {
  return record.runtime.active.size > 0 || runtimeWaiters(record).size > 0
}

export function activeAndWaitingCount(record: any): number {
  return record.runtime.active.size + runtimeWaiters(record).size
}

export function hasOtherActiveFixes(record: any, key: string, allowedEntry: unknown): boolean {
  if (record.runtime.active.size > 0) return true
  for (const [waiterKey, waiterEntry] of runtimeWaiters(record)) {
    if (waiterKey !== key || waiterEntry !== allowedEntry) return true
  }
  return false
}

export function slugFor(bug: { id: string; key: string; row: number }): string {
  const raw = bug.id !== '' ? `bug-${bug.id}` : bug.key
  const slug = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50)
  return slug === '' ? `bug-${bug.row}` : slug
}

export function slugForBranch(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => { signal.removeEventListener('abort', abort) }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      try {
        onTimeout()
      } catch {
        // Best-effort cancellation.
      }
      reject(new FixerError('fix-timeout', `单个缺陷修复超过 ${Math.round(timeoutMs / 60000)} 分钟，已停止`))
    }, timeoutMs)
    const abort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      try {
        onTimeout()
      } catch {
        // Best-effort cancellation.
      }
      reject(new FixerError('fix-aborted', '修复已被停止'))
    }
    if (signal.aborted) {
      promise.catch(() => {})
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      resolve(value)
    }, error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      reject(error)
    })
  })
}

export async function capturePreviousDiff(record: any, bug: any): Promise<string> {
  try {
    if (bug.fix.worktree !== '' && existsSync(bug.fix.worktree) && bug.fix.baseSha !== '') {
      const res = await git({ cwd: bug.fix.worktree, args: ['diff', '--no-color', '-U3', bug.fix.baseSha, '--'], timeoutMs: 15000 })
      if (res.code === 0 && res.stdout.trim() !== '') return res.stdout.trim()
    }
    const integrationWt = record.integration?.worktree ?? ''
    if (bug.fix.appliedCommitSha !== '' && integrationWt !== '' && existsSync(integrationWt)) {
      const res = await git({ cwd: integrationWt, args: ['show', '--no-color', '--format=', '-U3', bug.fix.appliedCommitSha, '--'], timeoutMs: 15000 })
      if (res.code === 0 && res.stdout.trim() !== '') return res.stdout.trim()
    }
  } catch {
    // Best-effort context for follow-up runs.
  }
  return ''
}
