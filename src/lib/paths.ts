import { realpath, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'

/** Resolve a plugin-owned path and reject traversal and symlink escapes. */
export async function resolvePluginPath(root: string, target: string, area = ''): Promise<string> {
  const repository = path.resolve(root)
  const base = path.join(repository, '.dsh-git-bugfix', area)
  const resolved = path.resolve(repository, target)
  const relative = path.relative(base, resolved)
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('路径不在插件管理目录内')
  }
  const canonicalRoot = await realpath(repository)
  let existing = resolved
  while (true) {
    try {
      const canonical = await realpath(existing)
      const expected = path.resolve(canonicalRoot, path.relative(repository, existing))
      if (path.relative(expected, canonical) !== '') throw new Error('插件路径包含符号链接重定向')
      return resolved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      existing = path.dirname(existing)
    }
  }
}

export async function removeAttachment(root: string, file: string): Promise<void> {
  const target = await resolvePluginPath(root, file, 'attachments')
  await rm(target, { force: true })
  const directory = path.dirname(target)
  if (directory !== path.resolve(root, '.dsh-git-bugfix', 'attachments')) {
    await rmdir(directory).catch(error => {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error
    })
  }
}
