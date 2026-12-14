import { FixerError } from '../errors.js'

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
