import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FixerError } from './errors.js'

export interface ShortcutTarget {
  targetPath: string
  arguments: string
  iconLocation: string
}

export interface ShortcutTargetOptions {
  execPath?: string
  isElectron?: boolean
  findNodeExe?: () => Promise<string | null>
  comSpec?: string
  systemRoot?: string
}

async function findWindowsNodeExe(): Promise<string | null> {
  return await new Promise<string | null>(resolve => {
    let stdout = ''
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn('where.exe', ['node'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, 5_000)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { stdout += chunk })
    child.once('error', () => finish(null))
    child.once('exit', code => {
      if (code !== 0) {
        finish(null)
        return
      }
      const match = stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => /\.exe$/i.test(line) && existsSync(line))
      finish(match ?? null)
    })
  })
}

export async function resolveShortcutTarget(
  resolvedEntry: string,
  options: ShortcutTargetOptions = {},
): Promise<ShortcutTarget> {
  const execPath = options.execPath ?? process.execPath
  const isElectron = options.isElectron ?? (
    Boolean((process.versions as Record<string, string | undefined>).electron)
    || !/^node(\.exe)?$/i.test(path.win32.basename(execPath))
  )
  const systemRoot = options.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows'
  const iconLocation = `${path.win32.join(systemRoot, 'System32', 'shell32.dll')},13`

  if (!isElectron) {
    return {
      targetPath: execPath,
      arguments: `"${resolvedEntry}"`,
      iconLocation,
    }
  }

  const nodeExe = await (options.findNodeExe ?? findWindowsNodeExe)()
  if (nodeExe) {
    return {
      targetPath: nodeExe,
      arguments: `"${resolvedEntry}"`,
      iconLocation,
    }
  }

  const comSpec = options.comSpec ?? process.env.ComSpec ?? path.win32.join(systemRoot, 'System32', 'cmd.exe')
  return {
    targetPath: comSpec,
    arguments: `/c set "ELECTRON_RUN_AS_NODE=1" && "${execPath}" "${resolvedEntry}"`,
    iconLocation,
  }
}

export async function createDesktopShortcut(cliEntryPath?: string): Promise<{ path: string }> {
  if (process.platform !== 'win32') {
    throw new FixerError('unsupported-platform', '桌面快捷方式目前仅支持 Windows，请直接运行 git-bugfix')
  }
  const resolvedEntry = cliEntryPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js')
  const target = await resolveShortcutTarget(resolvedEntry)
  const esc = (value: string) => value.replace(/'/g, "''")
  const psScript = [
    "$ErrorActionPreference = 'Stop';",
    '$ws = New-Object -ComObject WScript.Shell;',
    "$desktop = $ws.SpecialFolders.Item('Desktop');",
    "$lnk = Join-Path $desktop 'AI 缺陷自动修复台.lnk';",
    '$s = $ws.CreateShortcut($lnk);',
    `$s.TargetPath = '${esc(target.targetPath)}';`,
    `$s.Arguments = '${esc(target.arguments)}';`,
    `$s.IconLocation = '${esc(target.iconLocation)}';`,
    `$s.WorkingDirectory = '${esc(os.homedir())}';`,
    '$s.WindowStyle = 7;',
    "$s.Description = 'AI 缺陷自动修复台 (Git Bugfix Workbench)';",
    '$s.Save();',
    'Write-Output $lnk;',
  ].join(' ')
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64')
  const result = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { stdout += chunk })
    child.stderr?.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('exit', code => resolve({ code: code ?? 1, stdout, stderr }))
  })
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `powershell exited with ${result.code}`
    throw new FixerError('shortcut-failed', `创建桌面快捷方式失败：${detail}`)
  }
  const shortcutPath = result.stdout.trim() || path.join(os.homedir(), 'Desktop', 'AI 缺陷自动修复台.lnk')
  return { path: shortcutPath }
}
