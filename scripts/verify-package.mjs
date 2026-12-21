import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const temp = await mkdtemp(join(root, '.tmp-package-'))

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell: false, ...options })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)))
  })
}

try {
  // npm.cmd is not reliably spawnable with shell:false on Windows. When this
  // script is run from an npm lifecycle, invoke npm's CLI through Node itself.
  const bundledNpm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const npmExecPath = process.env.npm_execpath || (process.platform === 'win32' && existsSync(bundledNpm) ? bundledNpm : '')
  const npm = npmExecPath === undefined || npmExecPath === ''
    ? (process.platform === 'win32' ? 'npm.cmd' : 'npm')
    : process.execPath
  const npmArgs = npmExecPath === undefined || npmExecPath === ''
    ? ['pack', '--json', '--pack-destination', temp]
    : [npmExecPath, 'pack', '--json', '--pack-destination', temp]
  await run(npm, npmArgs)
  const archives = (await readdir(temp)).filter(name => name.endsWith('.tgz'))
  if (archives.length !== 1) throw new Error(`expected one npm archive, found ${archives.length}`)
  const archive = join(temp, archives[0])
  await run('tar', ['-xf', archive, '-C', temp])
  const server = await import(pathToFileURL(join(temp, 'package', 'dist', 'index.js')).href)
  if (typeof server.apply !== 'function') throw new Error('packed server entry does not export apply')
  let loaded
  globalThis.window = { __ModuleLoader__: { load: value => { loaded = value } } }
  await import(pathToFileURL(join(temp, 'package', 'dist', 'client.js')).href)
  if (loaded === undefined || typeof loaded.factory !== 'function') throw new Error('packed client entry is not a DSH loader bundle')
  const react = {
    createElement: () => ({}),
    useCallback: callback => callback,
    useEffect: () => {},
    useMemo: factory => factory(),
    useRef: value => ({ current: value }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
  }
  const client = loaded.factory(name => {
    if (name !== 'react') throw new Error(`unexpected browser dependency ${name}`)
    return react
  })
  if (typeof client?.apply !== 'function') throw new Error('packed client factory did not return a plugin')
  for (const rel of ['dist/cli.js', 'dist/web.js']) {
    if (!existsSync(join(temp, 'package', rel))) throw new Error(`packed package missing ${rel}`)
  }
  console.log('packed package contains loadable server, browser, cli, and web entries')
} finally {
  await rm(temp, { recursive: true, force: true })
}
