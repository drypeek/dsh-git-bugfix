import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(root, 'src', 'client', 'index.ts')
const outFile = join(root, 'dist', 'client.js')

const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react'],
  write: false,
  logLevel: 'silent',
})

const bundled = result.outputFiles[0].text
const requires = [...bundled.matchAll(/\brequire\((['"])([^'"]+)\1\)/g)].map(m => m[2])
const unexpected = requires.filter(id => id !== 'react')
if (unexpected.length > 0) {
  throw new Error(`Unexpected external require in client bundle: ${unexpected.join(', ')}`)
}

// DSH loads browser plugins via window.__ModuleLoader__ with a factory(require) envelope.
const envelope = [
  'window.__ModuleLoader__.load({',
  "  id: 'dsh-git-bugfix',",
  '  factory(require) {',
  "    'use strict';",
  '    const module = { exports: {} };',
  '    const exports = module.exports;',
  bundled.trimEnd(),
  '    return module.exports.default ?? module.exports;',
  '  },',
  '});',
  '',
].join('\n')

await mkdir(dirname(outFile), { recursive: true })
await writeFile(outFile, envelope, 'utf8')
