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
  const shortcutPath = path.join(os.homedir(), 'Desktop', 'AI 缺陷自动修复台.lnk')
  const esc = (value: string) => value.replace(/'/g, "''")
  const psScript = [
    '$ws = New-Object -ComObject WScript.Shell;',
    `$s = $ws.CreateShortcut('${esc(shortcutPath)}');`,
    `$s.TargetPath = '${esc(process.execPath)}';`,
    `$s.Arguments = '"${esc(resolvedEntry)}" --app';`,
    `$s.WorkingDirectory = '${esc(os.homedir())}';`,
    '$s.WindowStyle = 7;',
    "$s.Description = 'AI 缺陷自动修复台 (Git Bugfix Workbench)';",
    '$s.Save();',
  ].join(' ')
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', code => (code === 0 ? resolve() : reject(new Error(`powershell exited with ${code}`))))
  })
  return { path: shortcutPath }
}
