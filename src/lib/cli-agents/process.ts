import { spawn, type ChildProcess } from 'node:child_process'

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.on('error', () => {})
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try { child.kill('SIGTERM') } catch { /* ignore */ }
  }
  const forceTimer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
  }, 1500)
  forceTimer.unref?.()
}

function quoteCmdArg(value: string): string {
  if (value === '') return '""'
  if (/^[\w.\-/:=@]+$/.test(value)) return value
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

async function resolveWindowsSpawn(command: string, args: string[]): Promise<{ file: string; args: string[]; windowsVerbatimArguments?: boolean } | null> {
  const located = await runRaw('where.exe', [command], 3000)
  if (located.code !== 0) return null
  const lines = located.stdout
    .split(/\r?\n/)
    .map(item => item.trim())
    .filter(Boolean)
  if (lines.length === 0) return null
  const exe = lines.find(item => item.toLowerCase().endsWith('.exe'))
  if (exe) return { file: exe, args }
  const shim = lines.find(item => /\.(cmd|bat)$/i.test(item)) ?? lines[0]
  if (/\.(cmd|bat)$/i.test(shim)) {
    const comspec = process.env.ComSpec || 'cmd.exe'
    const cmdLine = [quoteCmdArg(shim), ...args.map(quoteCmdArg)].join(' ')
    return {
      file: comspec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      windowsVerbatimArguments: true,
    }
  }
  return { file: shim, args }
}

function runRaw(
  file: string,
  args: string[],
  timeoutMs: number,
  windowsVerbatimArguments = false,
  maxBytes = 4096,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      resolve({ code, stdout, stderr })
    }
    const child = spawn(file, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments,
      detached: process.platform !== 'win32',
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const timer = setTimeout(() => {
      killProcessTree(child)
      killTimer = setTimeout(() => finish(124), 1500)
      killTimer.unref?.()
    }, timeoutMs)
    child.stdout?.on('data', chunk => {
      if (stdout.length < maxBytes) stdout += chunk
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < maxBytes) stderr += chunk
    })
    child.on('error', () => finish(1))
    child.on('close', code => finish(code ?? 1))
  })
}

export async function probeCommand(command: string, timeoutMs = 3000): Promise<{ available: boolean; version: string }> {
  if (process.platform === 'win32') {
    const resolved = await resolveWindowsSpawn(command, ['--version'])
    if (!resolved) return { available: false, version: '' }
    const versionRun = await runRaw(resolved.file, resolved.args, timeoutMs, resolved.windowsVerbatimArguments === true)
    const line = `${versionRun.stdout}\n${versionRun.stderr}`
      .split(/\r?\n/)
      .map(item => item.trim())
      .find(Boolean) ?? ''
    return { available: true, version: line.slice(0, 80) }
  }
  const found = await runRaw('which', [command], timeoutMs)
  if (found.code !== 0 || found.stdout.trim() === '') {
    return { available: false, version: '' }
  }
  const versionRun = await runRaw(command, ['--version'], timeoutMs)
  const line = `${versionRun.stdout}\n${versionRun.stderr}`
    .split(/\r?\n/)
    .map(item => item.trim())
    .find(Boolean) ?? ''
  return { available: true, version: line.slice(0, 80) }
}

export async function runCliCapture(
  command: string,
  args: string[],
  timeoutMs = 10_000,
): Promise<{ code: number; stdout: string; stderr: string; notFound?: boolean }> {
  const maxBytes = 256 * 1024
  if (process.platform === 'win32') {
    const resolved = await resolveWindowsSpawn(command, args)
    if (!resolved) return { code: 127, stdout: '', stderr: '', notFound: true }
    return runRaw(resolved.file, resolved.args, timeoutMs, resolved.windowsVerbatimArguments === true, maxBytes)
  }
  const found = await runRaw('which', [command], 3000)
  if (found.code !== 0 || found.stdout.trim() === '') {
    return { code: 127, stdout: '', stderr: '', notFound: true }
  }
  return runRaw(command, args, timeoutMs, false, maxBytes)
}

export async function runCliProcess({
  command,
  args,
  cwd,
  stdinText,
  signal,
  timeoutMs = 20 * 60 * 1000,
}: {
  command: string
  args: string[]
  cwd: string
  stdinText: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<{ code: number; stdout: string; stderr: string; aborted: boolean; timedOut: boolean; spawnError?: string }> {
  if (signal?.aborted) {
    return { code: 130, stdout: '', stderr: '', aborted: true, timedOut: false }
  }
  let file = command
  let finalArgs = args
  let windowsVerbatimArguments = false
  if (process.platform === 'win32') {
    const resolved = await resolveWindowsSpawn(command, args)
    if (!resolved) {
      return { code: 1, stdout: '', stderr: '', aborted: false, timedOut: false, spawnError: `command not found in PATH: ${command}` }
    }
    file = resolved.file
    finalArgs = resolved.args
    windowsVerbatimArguments = resolved.windowsVerbatimArguments === true
  }

  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let aborted = false
    let timedOut = false
    let settled = false
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const child = spawn(file, finalArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments,
      detached: process.platform !== 'win32',
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const cleanup = () => {
      clearTimeout(timer)
      if (settleTimer !== undefined) clearTimeout(settleTimer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finish = (code: number, spawnError?: string) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ code, stdout, stderr, aborted, timedOut, spawnError })
    }
    const forceStop = (exitCode: number) => {
      killProcessTree(child)
      if (settleTimer === undefined) {
        settleTimer = setTimeout(() => finish(exitCode), 3000)
        settleTimer.unref?.()
      }
    }
    const onAbort = () => {
      aborted = true
      forceStop(130)
    }
    const timer = setTimeout(() => {
      timedOut = true
      forceStop(124)
    }, timeoutMs)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', chunk => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk
    })
    child.stdin?.on('error', () => {})
    child.on('error', error => finish(1, error.message))
    child.on('close', code => finish(code ?? 1))

    if (stdinText !== '' && child.stdin) {
      child.stdin.write(stdinText, 'utf8')
    }
    child.stdin?.end()
  })
}
