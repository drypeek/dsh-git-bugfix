import path from 'node:path'
import type { RepoRecord } from '../types.js'
import type { RepoStore } from '../state.js'
import { acquireFileLock } from '../file-lock.js'
import { resolvePluginPath } from '../paths.js'
import { FixerError } from '../errors.js'

// Every operation on one in-memory record shares the same cross-process
// lease. A background runner retains it after its HTTP request returns.
interface Lease {
  refs: number
  ready: Promise<() => Promise<void>>
}
const leases = new WeakMap<RepoRecord, Lease>()

async function releaseLease(record: RepoRecord, lease: Lease): Promise<void> {
  if (--lease.refs !== 0) return
  leases.delete(record)
  const release = await lease.ready.catch(() => null)
  if (release) await release()
}

export function retainBackground<T>(record: RepoRecord, task: Promise<T>): Promise<T> {
  const lease = leases.get(record)
  if (!lease) return task
  lease.refs++
  return task.finally(() => releaseLease(record, lease))
}

export async function withRepositoryLease<T>(
  store: RepoStore, record: RepoRecord, run: () => Promise<T>, refresh = false,
): Promise<T> {
  if (typeof store.reload !== 'function') return run()
  let lease = leases.get(record)
  if (!lease) {
    const ready = (async () => {
      const target = await resolvePluginPath(record.root, path.join(record.root, '.dsh-git-bugfix', 'session.lock'))
      const release = await acquireFileLock(target, 1200)
      try {
        await store.reload(record, !refresh)
        return release
      } catch (error) {
        await release()
        throw error
      }
    })()
    lease = { refs: 0, ready }
    leases.set(record, lease)
  }
  lease.refs++
  try {
    await lease.ready
    return await run()
  } finally {
    await releaseLease(record, lease)
  }
}

// A short admission guard covers the awaits before a runner claims its slot.
// Running tasks are tracked separately by runtime.active/waiters and batch.running.
// Independent defect actions may overlap, repository-wide changes may not.
const reservations = new WeakMap<object, Set<string>>()

export function repositoryBusy(record: object): boolean {
  return reservations.has(record)
}

export async function withOperation<T>(
  record: object,
  key: string | null,
  run: () => Promise<T>,
): Promise<T> {
  const pending = reservations.get(record) ?? new Set<string>()
  const token = key === null ? '*' : 'bug:' + key
  if (pending.has('*') || (key === null && pending.size > 0)) {
    throw new FixerError('repository-busy', '仓库操作正在进行，请稍后重试')
  }
  if (pending.has(token)) throw new FixerError('already-running', '这个缺陷正在处理中，请稍后重试')
  pending.add(token)
  reservations.set(record, pending)
  try {
    return await run()
  } finally {
    pending.delete(token)
    if (!pending.size) reservations.delete(record)
  }
}
