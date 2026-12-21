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
    child.kill('SIGTERM')
  } catch {
    // Ignore already exited process.
  }
  const forceTimer = setTimeout(() => {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore already exited process.
    }
  }, 1500)
  forceTimer.unref?.()
}

export async function probeCommand(command: string, timeoutMs = 3000): Promise<{ available: boolean; version: string }> {
  const locator = process.platform === 'win32' ? 'where' : 'which'
  const found = await runSimple(locator, [command], timeoutMs)
  if (found.code !== 0 || found.stdout.trim() === '') {
    return { available: false, version: '' }
  }
  const versionRun = await runSimple(command, ['--version'], timeoutMs, process.platform === 'win32')
  const line = `${versionRun.stdout}\n${versionRun.stderr}`
    .split(/\r?\n/)
    .map(item => item.trim())
    .find(Boolean) ?? ''
  return { available: true, version: line.slice(0, 80) }
}

function runSimple(
  command: string,
  args: string[],
  timeoutMs: number,
  useShell = false,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: useShell,
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(124)
    }, timeoutMs)
    child.stdout?.on('data', chunk => {
      if (stdout.length < 4096) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8')
    })
    child.on('error', () => finish(1))
    child.on('close', code => finish(code ?? 1))
  })
}

export function runCliProcess({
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
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve({ code: 130, stdout: '', stderr: '', aborted: true, timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let aborted = false
    let timedOut = false
    let settled = false
    const child = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      windowsHide: true,
    })
    const cleanup = () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finish = (code: number, spawnError?: string) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ code, stdout, stderr, aborted, timedOut, spawnError })
    }
    const onAbort = () => {
      aborted = true
      killProcessTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
    }, timeoutMs)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', chunk => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8')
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
