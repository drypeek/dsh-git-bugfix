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
import { createDesktopShortcut } from './lib/shortcut.js'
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
  lang: string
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
  let lang = ''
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
    else if (arg === '--lang' && argv[i + 1]) lang = argv[++i]
  }
  return { port, noOpen, appMode, foreground, serve, shortcut, readyFile, cwd, lang, help }
}

function isChineseLocale(explicitLang: string): boolean {
  const candidate = (
    explicitLang
    || process.env.LC_ALL
    || process.env.LANG
    || Intl.DateTimeFormat().resolvedOptions().locale
    || ''
  ).toLowerCase()
  if (candidate.startsWith('en')) return false
  return candidate.startsWith('zh')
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

function printSummary(url: string, pid: number, engines: CliEngineInfo[], foreground: boolean, zh: boolean): void {
  console.log('')
  if (zh) {
    console.log(`  AI 缺陷自动修复台已启动（PID ${pid}）：`)
    console.log(`  ${url}`)
    console.log('')
    console.log('  本机 AI CLI 检测结果：')
    for (const engine of engines) {
      console.log(`    - ${engine.label}: ${engine.available ? `可用${engine.version ? ` (${engine.version})` : ''}` : '未在 PATH 中检测到'}`)
    }
    console.log('')
    if (foreground) {
      console.log('  当前为前台模式，按 Ctrl+C 停止服务。')
    } else {
      console.log('  现在可以直接关闭这个终端窗口。')
      console.log('  关闭全部工作台页面 15 秒后服务会自动退出，也可以在左侧栏底部点击「退出服务」。')
    }
  } else {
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
  }
  console.log('')
}

function printHelp(zh: boolean): void {
  if (zh) {
    console.log([
      '用法: git-bugfix [选项]',
      '      git-bugfix shortcut',
      '',
      '选项:',
      '  --port <N>         绑定 127.0.0.1 端口（默认 3890，占用时自动顺延）',
      '  --cwd <目录>       启动时自动添加/选中的 Git 仓库目录',
      '  --app              使用 Edge/Chrome 独立应用窗口打开（Windows）',
      '  --no-open          启动后不自动打开浏览器',
      '  --lang <zh|en>     指定终端提示语言（默认跟随系统）',
      '  -f, --foreground   保持前台运行（关闭无连接自动退出）',
      '  shortcut           在桌面创建 --app 模式启动快捷方式（Windows）',
      '  -h, --help         显示帮助信息',
    ].join('\n'))
    return
  }
  console.log([
    'Usage: git-bugfix [options]',
    '       git-bugfix shortcut',
    '',
    'Options:',
    '  --port <N>         Port to bind on 127.0.0.1 (default: 3890, falls back if busy)',
    '  --cwd <dir>        Initial Git repository directory to add/select',
    '  --app              Open in a standalone Edge/Chrome app window (Windows)',
    '  --no-open          Do not open the browser automatically',
    '  --lang <zh|en>     Terminal output language (default: follow system locale)',
    '  -f, --foreground   Keep server attached to this terminal (disable auto-shutdown)',
    '  shortcut           Create a Windows Desktop shortcut launching --app mode',
    '  -h, --help         Show this help message',
  ].join('\n'))
}

async function waitForReadyFile(
  readyFile: string,
  childExit: Promise<string | null>,
  timeoutMs = 12_000,
  zh = true,
): Promise<{ url: string; port: number; pid: number; engines: CliEngineInfo[] }> {
  const deadline = Date.now() + timeoutMs
  let exitedReason: string | null = null
  let childExited = false
  void childExit.then(reason => {
    childExited = true
    exitedReason = reason
  })
  while (Date.now() < deadline) {
    if (existsSync(readyFile)) {
      try {
        const raw = await readFile(readyFile, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed.error === 'string' && parsed.error !== '') {
          throw new Error(parsed.error)
        }
        if (parsed && typeof parsed.url === 'string') return parsed
      } catch (err) {
        if (err instanceof Error && !(err instanceof SyntaxError)) throw err
      }
    }
    if (childExited) {
      throw new Error(exitedReason || (zh ? '后台服务进程提前退出' : 'Workbench server exited unexpectedly'))
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(zh ? '等待独立 Web 工作台服务启动超时' : 'Timed out waiting for standalone Web workbench server to start')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const zh = isChineseLocale(opts.lang)
  if (opts.help) {
    printHelp(zh)
    return
  }

  if (opts.shortcut) {
    const created = await createDesktopShortcut(fileURLToPath(import.meta.url))
    console.log(zh ? `已创建桌面快捷方式：${created.path}` : `Desktop shortcut created: ${created.path}`)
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
    const childExit = new Promise<string | null>(resolve => {
      child.once('error', err => resolve(err.message))
      child.once('exit', code => resolve(code === 0 ? null : `exit code ${code ?? 'unknown'}`))
    })
    child.unref()

    try {
      const info = await waitForReadyFile(readyFile, childExit, 12_000, zh)
      printSummary(info.url, info.pid, info.engines ?? [], false, zh)
      if (!opts.noOpen) openBrowser(info.url, opts.appMode)
    } finally {
      await rm(readyFile, { force: true }).catch(() => {})
    }
    return
  }

  try {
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
      printSummary(handle.url, process.pid, engines, true, zh)
      if (!opts.noOpen) openBrowser(handle.url, opts.appMode)
    }

    const shutdown = async () => {
      await handle.close().catch(() => {})
      process.exit(0)
    }
    process.once('SIGINT', () => { void shutdown() })
    process.once('SIGTERM', () => { void shutdown() })
  } catch (error) {
    if (opts.readyFile) {
      await writeFile(opts.readyFile, JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }), 'utf8').catch(() => {})
    }
    throw error
  }
}

void main().catch(error => {
  console.error(`[git-bugfix] failed to start: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
