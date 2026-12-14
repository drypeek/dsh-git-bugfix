import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')

// The compiler does not remove deleted modules from outDir. Clear the generated
// tree first so a package can never retain stale JavaScript or declarations.
await rm(dist, { recursive: true, force: true })
