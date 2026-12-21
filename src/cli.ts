#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectCliEngines } from './lib/cli-agents/adapters.js'
import type { CliEngineInfo } from './lib/cli-agents/types.js'
import { createStandaloneServer } from './server/index.js'

const DEFAULT_PORT = 3890
const AUTO_SHUTDOWN_MS = 15_000

interface CliOptions {
  port: number
  noOpen: boolean
  appMode: boolean
  foreground: boolean
  serve: boolean
  shortcut: boolean
  readyFile: string
  cwd: string
  help: boolean
}

function parseArgs(argv: string[]): CliOptions {
  let port = 0
  let noOpen = false
  let appMode = false
  let foreground = false
  let serve = false
  let shortcut = false
  let readyFile = ''
  let cwd = process.cwd()
  let help = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === 'shortcut' || arg === '--shortcut') shortcut = true
    else if (arg === '--no-open') noOpen = true
    else if (arg === '--app') appMode = true
    else if (arg === '--foreground' || arg === '-f') foreground = true
    else if (arg === '--serve') serve = true
    else if (arg === '--ready-file' && argv[i + 1]) readyFile = path.resolve(argv[++i])
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]) || 0
    else if (arg === '--cwd' && argv[i + 1]) cwd = path.resolve(argv[++i])
  }
  return { port, noOpen, appMode, foreground, serve, shortcut, readyFile, cwd, help }
}

async function createDesktopShortcut(): Promise<void> {
  if (process.platform !== 'win32') {
    console.log('Desktop shortcut creation is currently supported on Windows only. Run `git-bugfix --app` directly.')
    return
  }
  const selfPath = fileURLToPath(import.meta.url)
  const shortcutPath = path.join(os.homedir(), 'Desktop', 'AI 缺陷自动修复台.lnk')
  const esc = (value: string) => value.replace(/'/g, "''")
  const psScript = [
    "$ws = New-Object -ComObject WScript.Shell;",
    `$s = $ws.CreateShortcut('${esc(shortcutPath)}');`,
    `$s.TargetPath = '${esc(process.execPath)}';`,
    `$s.Arguments = '"${esc(selfPath)}" --app';`,
    `$s.WorkingDirectory = '${esc(os.homedir())}';`,
    '$s.WindowStyle = 7;',
    "$s.Description = 'AI 缺陷自动修复台 (Git Bugfix Workbench)';",
    '$s.Save();',
  ].join(' ')
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
      stdio: 'inherit',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', code => (code === 0 ? resolve() : reject(new Error(`powershell exited with ${code}`))))
  })
  console.log(`Desktop shortcut created: ${shortcutPath}`)
}

function openBrowser(url: string, appMode: boolean): void {
  if (appMode && process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ]
    const browser = candidates.find(candidate => existsSync(candidate))
    if (browser) {
      const child = spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: false })
      child.on('error', () => {})
      child.unref()
      return
    }
  }
  const cmd = process.platform === 'win32' ? 'cmd' : (process.platform === 'darwin' ? 'open' : 'xdg-open')
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => {})
  child.unref()
}

function printSummary(url: string, pid: number, engines: CliEngineInfo[], foreground: boolean): void {
  console.log('')
  console.log(`  AI Bug Fix Workbench is running (PID ${pid}):`)
  console.log(`  ${url}`)
  console.log('')
  console.log('  Detected AI CLI engines:')
  for (const engine of engines) {
    console.log(`    - ${engine.label}: ${engine.available ? `ready${engine.version ? ` (${engine.version})` : ''}` : 'not found in PATH'}`)
  }
  console.log('')
  if (foreground) {
    console.log('  Running in foreground. Press Ctrl+C to stop.')
  } else {
    console.log('  You can close this terminal now.')
    console.log('  The server stops automatically 15s after all workbench pages are closed, or click "Quit Server" in the sidebar.')
  }
  console.log('')
}

async function waitForReadyFile(readyFile: string, timeoutMs = 12_000): Promise<{ url: string; port: number; pid: number; engines: CliEngineInfo[] }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(readyFile)) {
      try {
        const raw = await readFile(readyFile, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed.url === 'string') return parsed
      } catch {
        // File may still be flushing.
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for standalone Web workbench server to start')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log([
      'Usage: git-bugfix [options]',
      '       git-bugfix shortcut',
      '',
      'Options:',
      '  --port <N>         Port to bind on 127.0.0.1 (default: 3890, falls back if busy)',
      '  --cwd <dir>        Initial Git repository directory to add/select',
      '  --app              Open in a standalone Edge/Chrome app window (Windows)',
      '  --no-open          Do not open the browser automatically',
      '  -f, --foreground   Keep server attached to this terminal (disable auto-shutdown)',
      '  shortcut           Create a Windows Desktop shortcut launching --app mode',
      '  -h, --help         Show this help message',
    ].join('\n'))
    return
  }

  if (opts.shortcut) {
    await createDesktopShortcut()
    return
  }

  if (!opts.foreground && !opts.serve) {
    const readyFile = path.join(os.tmpdir(), `git-bugfix-ready-${randomUUID()}.json`)
    const selfPath = fileURLToPath(import.meta.url)
    const childArgs = [selfPath, '--serve', '--ready-file', readyFile]
    if (opts.port > 0) childArgs.push('--port', String(opts.port))
    if (opts.cwd) childArgs.push('--cwd', opts.cwd)

    const child = spawn(process.execPath, childArgs, {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    })
    child.unref()

    try {
      const info = await waitForReadyFile(readyFile)
      printSummary(info.url, info.pid, info.engines ?? [], false)
      if (!opts.noOpen) openBrowser(info.url, opts.appMode)
    } finally {
      await rm(readyFile, { force: true }).catch(() => {})
    }
    return
  }

  const handle = await createStandaloneServer({
    port: opts.port > 0 ? opts.port : DEFAULT_PORT,
    fallbackToRandomPort: opts.port === 0,
    initialCwd: opts.cwd,
    autoShutdownMs: opts.foreground ? 0 : AUTO_SHUTDOWN_MS,
    onShutdown: () => process.exit(0),
  })
  const engines = await detectCliEngines()

  if (opts.readyFile) {
    await writeFile(opts.readyFile, JSON.stringify({
      url: handle.url,
      port: handle.port,
      pid: process.pid,
      engines,
    }), 'utf8')
  }

  if (opts.foreground) {
    printSummary(handle.url, process.pid, engines, true)
    if (!opts.noOpen) openBrowser(handle.url, opts.appMode)
  }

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
