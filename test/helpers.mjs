import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { git } from '../dist/lib/git.js'

const here = dirname(fileURLToPath(import.meta.url))
export const workRoot = join(here, '..', '.tmp-tests')

/**
 * Create an isolated throwaway repository for one test file.
 * @param {string} name - scenario name used in the directory.
 * @returns {Promise<{ path: string, remove: () => Promise<void> }>} the repository.
 */
export async function makeRepo(name) {
  await mkdir(workRoot, { recursive: true })
  const directory = await mkdtemp(join(workRoot, `${name}-`))
  const run = args => git({ cwd: directory, args })
  const init = await run(['init', '-q', '-b', 'main'])
  assert.equal(init.code, 0, init.stderr)
  const setName = await run(['config', 'user.name', 'Test'])
  assert.equal(setName.code, 0, setName.stderr)
  const setEmail = await run(['config', 'user.email', 'test@example.com'])
  assert.equal(setEmail.code, 0, setEmail.stderr)
  await writeFile(join(directory, 'README.md'), '# fixture\n\nline one\nline two\nline three\n', 'utf8')
  await writeFile(join(directory, 'src.txt'), 'export const value = 1\n', 'utf8')
  const add = await run(['add', '-A'])
  assert.equal(add.code, 0, add.stderr)
  const commit = await run([
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    'commit', '-q', '-m', 'initial',
  ])
  assert.equal(commit.code, 0, commit.stderr)
  return {
    path: directory,
    remove: async () => {
      // Release any linked worktrees first: Windows keeps their directories busy
      // until git removes the administrative links.
      const listed = await git({ cwd: directory, args: ['worktree', 'list', '--porcelain'] })
      for (const line of listed.stdout.split(/\r?\n/)) {
        if (!line.startsWith('worktree ')) continue
        const worktreePath = line.slice('worktree '.length).trim()
        if (worktreePath === directory) continue
        await git({ cwd: directory, args: ['worktree', 'remove', '--force', worktreePath] })
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 })
    },
  }
}

/**
 * Run one git command in a repository, asserting success.
 * @param {string} cwd - repository path.
 * @param {string[]} args - arguments.
 * @param {object} [options] - extra git() options.
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>} result.
 */
export async function run(cwd, args, options = {}) {
  const result = await git({ cwd, args, ...options })
  return result
}

/**
 * Commit everything in a repository with a fixed test identity.
 * @param {string} cwd - repository path.
 * @param {string} message - commit message.
 * @returns {Promise<string>} the new commit sha.
 */
export async function commitAll(cwd, message) {
  await run(cwd, ['add', '-A'])
  const committed = await run(cwd, [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    'commit', '-q', '-m', message,
  ])
  assert.equal(committed.code, 0, committed.stderr)
  const head = await run(cwd, ['rev-parse', 'HEAD'])
  return head.stdout.trim()
}

/**
 * Read a file's text.
 * @param {string} file - absolute path.
 * @returns {Promise<string>} content.
 */
export async function readText(file) {
  return readFile(file, 'utf8')
}
