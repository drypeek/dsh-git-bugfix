import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(root, 'test')
const files = (await readdir(testDir, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
  .map(entry => join(testDir, entry.name))
  .sort()

if (files.length === 0) throw new Error('no test files found')

await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit', shell: false })
  child.once('error', reject)
  child.once('exit', code => {
    if (code === 0) resolve()
    else reject(new Error(`node test runner exited with ${code}`))
  })
})
