#!/usr/bin/env node
import { spawn } from 'node:child_process'
import path from 'node:path'
import { detectCliEngines } from './lib/cli-agents/adapters.js'
import { createStandaloneServer } from './server/index.js'

function parseArgs(argv: string[]) {
  let port = 0
  let noOpen = false
  let cwd = process.cwd()
  let help = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--no-open') noOpen = true
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]) || 0
    else if (arg === '--cwd' && argv[i + 1]) cwd = path.resolve(argv[++i])
  }
  return { port, noOpen, cwd, help }
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'win32' ? 'cmd' : (process.platform === 'darwin' ? 'open' : 'xdg-open')
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => {})
  child.unref()
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log([
      'Usage: git-bugfix [options]',
      '',
      'Options:',
      '  --port <N>    Port to bind on 127.0.0.1 (default: random)',
      '  --cwd <dir>   Initial Git repository directory to add/select',
      '  --no-open     Do not open the browser automatically',
      '  -h, --help    Show this help message',
    ].join('\n'))
    return
  }

  const handle = await createStandaloneServer({ port: opts.port, initialCwd: opts.cwd })
  const engines = await detectCliEngines()
  console.log('')
  console.log('  Git Bugfix Workbench is running locally:')
  console.log(`  ${handle.url}`)
  console.log('')
  console.log('  Detected AI CLI engines:')
  for (const engine of engines) {
    console.log(`    - ${engine.label}: ${engine.available ? `ready${engine.version ? ` (${engine.version})` : ''}` : 'not found in PATH'}`)
  }
  console.log('')
  console.log('  Press Ctrl+C to stop.')
  if (!opts.noOpen) openBrowser(handle.url)

  const shutdown = async () => {
    await handle.close().catch(() => {})
    process.exit(0)
  }
  process.once('SIGINT', () => { void shutdown() })
  process.once('SIGTERM', () => { void shutdown() })
}

void main().catch(error => {
  console.error(`[git-bugfix] failed to start: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
