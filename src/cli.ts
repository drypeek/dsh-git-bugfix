#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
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
  host: string
  serverMode: boolean
  authToken: string
  publicOrigins: string[]
  allowedRoots: string[]
  noOpen: boolean
  appMode: boolean
  foreground: boolean
  serve: boolean
  shortcut: boolean
  allowAutoApprove: boolean
  cwd: string
  lang: string
  help: boolean
}

function splitCsv(value: string): string[] {
  return value.split(',').map(item => item.trim()).filter(Boolean)
}

function parseArgs(argv: string[]): CliOptions {
  let port = 0
  let host = '127.0.0.1'
  let serverMode = false
  let authToken = process.env.BUGFIX_AUTH_TOKEN?.trim() ?? ''
  const publicOrigins: string[] = process.env.BUGFIX_PUBLIC_ORIGIN ? splitCsv(process.env.BUGFIX_PUBLIC_ORIGIN) : []
  const allowedRoots: string[] = process.env.BUGFIX_ALLOWED_ROOTS ? splitCsv(process.env.BUGFIX_ALLOWED_ROOTS) : []
  let noOpen = false
  let appMode = false
  let foreground = false
  let serve = false
  let shortcut = false
  let allowAutoApprove = false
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
    else if (arg === '--server') {
      serverMode = true
      foreground = true
      noOpen = true
    }
    else if (arg === '--allow-auto-approve') allowAutoApprove = true
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]) || 0
    else if (arg === '--host' && argv[i + 1]) host = argv[++i].trim()
    else if (arg === '--auth-token' && argv[i + 1]) authToken = argv[++i].trim()
    else if (arg === '--public-origin' && argv[i + 1]) publicOrigins.push(...splitCsv(argv[++i]))
    else if (arg === '--allowed-roots' && argv[i + 1]) allowedRoots.push(...splitCsv(argv[++i]))
    else if (arg === '--cwd' && argv[i + 1]) cwd = path.resolve(argv[++i])
    else if (arg === '--lang' && argv[i + 1]) lang = argv[++i]
  }
  if (serverMode && allowedRoots.length === 0) allowedRoots.push(cwd)
  return {
    port,
    host,
    serverMode,
    authToken,
    publicOrigins,
    allowedRoots,
    noOpen,
    appMode,
    foreground,
    serve,
    shortcut,
    allowAutoApprove,
    cwd,
    lang,
    help,
  }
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

function printSummary(
  url: string,
  pid: number,
  engines: CliEngineInfo[],
  foreground: boolean,
  zh: boolean,
  serverInfo?: { host: string; port: number; allowedRoots: string[]; hasExplicitToken: boolean },
): void {
  console.log('')
  if (zh) {
    console.log(`  AI 缺陷自动修复台已启动（PID ${pid}）：`)
    console.log(`  ${url}`)
    if (serverInfo) {
      console.log(`  监听地址：${serverInfo.host}:${serverInfo.port}（服务器常驻模式）`)
      console.log(`  允许目录：${serverInfo.allowedRoots.join(', ')}`)
      console.log(`  访问鉴权：${serverInfo.hasExplicitToken ? '已使用固定访问密钥（登录页输入）' : '已生成临时随机密钥'}`)
    }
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
    if (serverInfo) {
      console.log(`  Listening: ${serverInfo.host}:${serverInfo.port} (server mode)`)
      console.log(`  Allowed roots: ${serverInfo.allowedRoots.join(', ')}`)
      console.log(`  Auth: ${serverInfo.hasExplicitToken ? 'fixed token configured (login form)' : 'ephemeral random token'}`)
    }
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
      '  --port <N>             绑定端口（默认 3890，本机占用时改用随机端口）',
      '  --cwd <目录>           启动时自动添加/选中的 Git 仓库目录',
      '  --app                  使用 Edge/Chrome 独立应用窗口打开（Windows）',
      '  --no-open              启动后不自动打开浏览器',
      '  --allow-auto-approve   仅用于可信项目，允许 CLI 自动批准工具操作',
      '  --lang <zh|en>         指定终端提示语言（默认跟随系统）',
      '  -f, --foreground       保持前台运行（关闭无连接自动退出）',
      '  --server               启用团队服务器常驻模式（登录页鉴权 + 禁用退出服务）',
      '  --host <地址>          绑定地址（默认 127.0.0.1；非本机地址须配访问密钥）',
      '  --auth-token <密钥>    固定访问密钥（也可通过 BUGFIX_AUTH_TOKEN 设置）',
      '  --public-origin <URL>  反向代理外部地址，逗号分隔（也可配 BUGFIX_PUBLIC_ORIGIN）',
      '  --allowed-roots <目录> 允许浏览/添加仓库的白名单根目录，逗号分隔（也可配 BUGFIX_ALLOWED_ROOTS）',
      '  shortcut               在桌面创建启动快捷方式（Windows，默认浏览器打开）',
      '  -h, --help             显示帮助信息',
    ].join('\n'))
    return
  }
  console.log([
    'Usage: git-bugfix [options]',
    '       git-bugfix shortcut',
    '',
    'Options:',
    '  --port <N>             Port to bind (default: 3890, falls back if busy locally)',
    '  --cwd <dir>            Initial Git repository directory to add/select',
    '  --app                  Open in a standalone Edge/Chrome app window (Windows)',
    '  --no-open              Do not open the browser automatically',
    '  --allow-auto-approve   Allow CLI auto-approval for trusted projects only',
    '  --lang <zh|en>         Terminal output language (default: follow system locale)',
    '  -f, --foreground       Keep server attached to this terminal (disable auto-shutdown)',
    '  --server               Enable persistent team server mode (login form + disable Quit Server)',
    '  --host <addr>          Host to bind (default: 127.0.0.1; non-loopback requires auth token)',
    '  --auth-token <token>   Fixed access token (or set BUGFIX_AUTH_TOKEN)',
    '  --public-origin <url>  Allowed reverse-proxy origin(s), comma-separated (or BUGFIX_PUBLIC_ORIGIN)',
    '  --allowed-roots <dirs> Allowed root dir(s) for repos, comma-separated (or BUGFIX_ALLOWED_ROOTS)',
    '  shortcut               Create a Windows Desktop shortcut (opens in default browser)',
    '  -h, --help             Show this help message',
  ].join('\n'))
}

interface ReadyMessage {
  url: string
  pid: number
  engines: CliEngineInfo[]
}

async function launch(args: string[], zh: boolean): Promise<ReadyMessage> {
  // Keep the bearer URL on a private IPC channel. No token files or polling.
  const child = spawn(process.execPath, args, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  try {
    return await new Promise<ReadyMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(zh ? '后台服务启动超时' : 'Workbench startup timed out'))
      }, 30_000)
      const done = () => clearTimeout(timer)
      child.once('error', error => { done(); reject(error) })
      child.once('exit', code => {
        done()
        reject(new Error(zh ? `后台服务提前退出 (${code})` : `Server exited early (${code})`))
      })
      child.once('message', (message: ReadyMessage & { error?: string }) => {
        done()
        if (message.error || !message.url) reject(new Error(message.error || 'Invalid startup response'))
        else resolve(message)
      })
    })
  } catch (error) {
    child.kill()
    throw error
  } finally {
    if (child.connected) child.disconnect()
    child.unref()
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const zh = isChineseLocale(opts.lang)
  if (opts.help) {
    printHelp(zh)
    return
  }

  if (opts.allowAutoApprove && !opts.serve) {
    console.warn(zh ? '注意：已启用 CLI 自动批准，仅在可信仓库使用。' : 'CLI auto-approval enabled. Use trusted repositories only.')
  }
  if (opts.shortcut) {
    const created = await createDesktopShortcut(fileURLToPath(import.meta.url))
    console.log(zh ? `已创建桌面快捷方式：${created.path}` : `Desktop shortcut created: ${created.path}`)
    return
  }

  if (!opts.foreground && !opts.serve) {
    const childArgs = [fileURLToPath(import.meta.url), '--serve', '--cwd', opts.cwd]
    if (opts.port > 0) childArgs.push('--port', String(opts.port))
    if (opts.allowAutoApprove) childArgs.push('--allow-auto-approve')
    const info = await launch(childArgs, zh)
    printSummary(info.url, info.pid, info.engines, false, zh)
    if (!opts.noOpen) openBrowser(info.url, opts.appMode)
    return
  }

  try {
    const handle = await createStandaloneServer({
      port: opts.port > 0 ? opts.port : DEFAULT_PORT,
      host: opts.host,
      serverMode: opts.serverMode,
      authToken: opts.authToken || undefined,
      publicOrigins: opts.publicOrigins,
      allowedRoots: opts.allowedRoots,
      fallbackToRandomPort: !opts.serverMode && opts.port === 0,
      initialCwd: opts.cwd,
      allowAutoApprove: opts.allowAutoApprove,
      autoShutdownMs: opts.foreground || opts.serverMode ? 0 : AUTO_SHUTDOWN_MS,
      onShutdown: () => process.exit(0),
    })
    const engines = await detectCliEngines()

    if (process.connected) process.send?.({ url: handle.url, pid: process.pid, engines })

    if (opts.foreground) {
      printSummary(
        handle.url,
        process.pid,
        engines,
        true,
        zh,
        opts.serverMode
          ? {
              host: handle.host,
              port: handle.port,
              allowedRoots: opts.allowedRoots,
              hasExplicitToken: opts.authToken !== '',
            }
          : undefined,
      )
      if (!opts.noOpen) openBrowser(handle.url, opts.appMode)
    }

    const shutdown = async () => {
      await handle.close().catch(() => {})
      process.exit(0)
    }
    process.once('SIGINT', () => { void shutdown() })
    process.once('SIGTERM', () => { void shutdown() })
  } catch (error) {
    if (process.connected) {
      await new Promise<void>(resolve => process.send?.({
        error: error instanceof Error ? error.message : String(error),
      }, () => resolve()))
    }
    throw error
  }
}

void main().catch(error => {
  console.error(`[git-bugfix] failed to start: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
