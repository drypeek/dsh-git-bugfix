import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(root, 'src', 'web', 'index.ts')
const outFile = join(root, 'dist', 'web.js')

const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  write: false,
  logLevel: 'silent',
})

await mkdir(dirname(outFile), { recursive: true })
await writeFile(outFile, result.outputFiles[0].text, 'utf8')
