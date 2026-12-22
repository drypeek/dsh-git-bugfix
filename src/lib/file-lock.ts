import { mkdir, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { FixerError } from './errors.js'

// The unique owner filename lets two crash-recovery contenders remove only
// the dead owner's entry. Never recursively remove a lock or a successor.
async function reclaim(file: string): Promise<void> {
  try {
    const entries = await readdir(file)
    if (entries.length === 0) {
      if (Date.now() - (await stat(file)).mtimeMs < 30_000) return
    } else {
      const owner = /^(\d+)-[a-f0-9-]{36}$/.exec(entries[0])
      if (entries.length !== 1 || !owner) return
      try {
        process.kill(Number(owner[1]), 0)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return
      }
      await rm(path.join(file, entries[0]))
    }
    await rmdir(file)
  } catch { /* Another owner may have released or replaced the lock. */ }
}

export async function acquireFileLock(file: string, timeoutMs = 5000): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true })
  const owner = path.join(file, process.pid + '-' + randomUUID())
  const deadline = Date.now() + timeoutMs
  let wait = 10
  for (;;) {
    try {
      await mkdir(file)
      try {
        await writeFile(owner, '', { flag: 'wx' })
      } catch (error) {
        await rmdir(file).catch(() => {})
        throw error
      }
      return async () => {
        await rm(owner)
        await rmdir(file).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (Date.now() >= deadline) throw new FixerError('repository-busy', '其他实例正在操作该仓库或工作区，请稍后刷新重试')
      await reclaim(file)
      await new Promise(resolve => setTimeout(resolve, wait))
      wait = Math.min(wait * 2, 120)
    }
  }
}

export async function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireFileLock(file)
  try {
    return await fn()
  } finally {
    await release()
  }
}
