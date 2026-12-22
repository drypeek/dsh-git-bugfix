import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FixerError } from './errors.js'

export async function createDesktopShortcut(cliEntryPath?: string): Promise<{ path: string }> {
  if (process.platform !== 'win32') {
    throw new FixerError('unsupported-platform', '桌面快捷方式目前仅支持 Windows，请直接运行 git-bugfix --app')
  }
  const resolvedEntry = cliEntryPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js')
  const esc = (value: string) => value.replace(/'/g, "''")
  const psScript = [
    "$ErrorActionPreference = 'Stop';",
    '$ws = New-Object -ComObject WScript.Shell;',
    "$desktop = $ws.SpecialFolders.Item('Desktop');",
    "$lnk = Join-Path $desktop 'AI 缺陷自动修复台.lnk';",
    '$s = $ws.CreateShortcut($lnk);',
    `$s.TargetPath = '${esc(process.execPath)}';`,
    `$s.Arguments = '"${esc(resolvedEntry)}" --app';`,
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
