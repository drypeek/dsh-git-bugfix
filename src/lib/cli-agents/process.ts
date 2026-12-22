import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

type RawResult = {
  code: number
  stdout: string
  stderr: string
  spawnError?: string
  outputTruncated?: boolean
}

function hasNul(value: string): boolean {
  return value.includes('\0')
}

function hasUnsafeWindowsShimValue(value: string): boolean {
  return /[\0\r\n&|<>^%!"]/.test(value)
}

function appendLimited(target: Buffer[], current: number, chunk: unknown, maxBytes: number): { bytes: number; truncated: boolean } {
  if (current >= maxBytes) return { bytes: current, truncated: true }
  const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
  const remaining = maxBytes - current
  const picked = value.length > remaining ? value.subarray(0, remaining) : value
  if (picked.length > 0) target.push(picked)
  return { bytes: current + picked.length, truncated: value.length > remaining }
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    // taskkill handles descendants. Keep a direct-process fallback for hosts
    // where taskkill is unavailable or takes too long to return.
    const fallback = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
    }, 500)
    fallback.unref?.()
    const finishDirect = () => {
      clearTimeout(fallback)
      try { child.kill() } catch { /* ignore */ }
    }
    killer.once('error', finishDirect)
    killer.once('close', finishDirect)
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
  if (hasNul(command) || args.some(hasNul)) throw new Error('命令参数包含 NUL 字符')
  // `where.exe` also searches the current directory and treats an absolute
  // path as a path/pattern expression. Resolve only explicit absolute paths or
  // entries from PATH so a repository cannot shadow a configured CLI.
  if (path.isAbsolute(command) && existsSync(command)) {
    return makeWindowsSpawn(command, args)
  }
  const pathEntries = (process.env.PATH ?? process.env.Path ?? '')
    .split(';')
    .map(item => item.trim().replace(/^"|"$/g, ''))
    .filter(item => path.isAbsolute(item))
  const commandExt = path.extname(command)
  const extensions = commandExt !== ''
    ? ['']
    : (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  let located = ''
  for (const directory of pathEntries) {
    for (const extension of extensions) {
      const candidate = path.join(directory, command + extension)
      if (existsSync(candidate)) {
        located = candidate
        break
      }
    }
    if (located !== '') break
  }
  if (located === '') return null
  return makeWindowsSpawn(located, args)
}

function makeWindowsSpawn(command: string, args: string[]): { file: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (!/\.(cmd|bat)$/i.test(command)) return { file: command, args }
  if (hasUnsafeWindowsShimValue(command) || args.some(hasUnsafeWindowsShimValue)) {
    throw new Error('Windows CLI 参数包含不安全的命令控制字符')
  }
  const cmdLine = [quoteCmdArg(command), ...args.map(quoteCmdArg)].join(' ')
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/v:off', '/s', '/c', `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  }
}

function runRaw(
  file: string,
  args: string[],
  timeoutMs: number,
  windowsVerbatimArguments = false,
  maxBytes = 4096,
  signal?: AbortSignal,
): Promise<RawResult> {
  return new Promise(resolve => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let outputTruncated = false
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let child: ChildProcess | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (code: number, spawnError?: string) => {
      if (settled) return
      settled = true
      cleanup()
      const error = spawnError ?? (outputTruncated ? `CLI 输出超过 ${maxBytes} 字节上限` : undefined)
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        ...(error ? { spawnError: error } : {}),
        ...(outputTruncated ? { outputTruncated: true } : {}),
      })
    }
    const stop = (code: number) => {
      if (child === undefined) {
        finish(code)
        return
      }
      killProcessTree(child)
      killTimer = setTimeout(() => finish(code), 1500)
      killTimer.unref?.()
    }
    const onAbort = () => stop(130)
    if (signal?.aborted) {
      finish(130)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      child = spawn(file, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      finish(1, error instanceof Error ? error.message : String(error))
      return
    }
    if (signal?.aborted) {
      stop(130)
      return
    }
    timer = setTimeout(() => stop(124), timeoutMs)
    child.stdout?.on('data', chunk => {
      const result = appendLimited(stdoutChunks, stdoutBytes, chunk, maxBytes)
      stdoutBytes = result.bytes
      outputTruncated ||= result.truncated
    })
    child.stderr?.on('data', chunk => {
      const result = appendLimited(stderrChunks, stderrBytes, chunk, maxBytes)
      stderrBytes = result.bytes
      outputTruncated ||= result.truncated
    })
    child.on('error', error => finish(1, error.message))
    child.on('close', code => finish(code ?? 1))
  })
}

export async function probeCommand(command: string, timeoutMs = 3000): Promise<{ available: boolean; version: string }> {
  if (hasNul(command)) return { available: false, version: '' }
  if (process.platform === 'win32') {
    const resolved = await resolveWindowsSpawn(command, ['--version']).catch(() => null)
    if (!resolved) return { available: false, version: '' }
    const versionRun = await runRaw(resolved.file, resolved.args, timeoutMs, resolved.windowsVerbatimArguments === true)
    if (versionRun.code !== 0 || versionRun.spawnError) return { available: false, version: '' }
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
  if (versionRun.code !== 0 || versionRun.spawnError) return { available: false, version: '' }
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
): Promise<{ code: number; stdout: string; stderr: string; notFound?: boolean; spawnError?: string }> {
  const maxBytes = 256 * 1024
  if (hasNul(command) || args.some(hasNul)) {
    return { code: 1, stdout: '', stderr: '', spawnError: '命令参数包含 NUL 字符' }
  }
  if (process.platform === 'win32') {
    const resolved = await resolveWindowsSpawn(command, args).catch(() => null)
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
  if (hasNul(command) || hasNul(cwd) || args.some(hasNul)) {
    return {
      code: 1,
      stdout: '',
      stderr: '',
      aborted: false,
      timedOut: false,
      spawnError: '命令参数包含 NUL 字符',
    }
  }
  let file = command
  let finalArgs = args
  let windowsVerbatimArguments = false
  if (process.platform === 'win32') {
    let resolved: Awaited<ReturnType<typeof resolveWindowsSpawn>>
    try {
      resolved = await resolveWindowsSpawn(command, args)
    } catch (error) {
      if (signal?.aborted) return { code: 130, stdout: '', stderr: '', aborted: true, timedOut: false }
      return {
        code: 1,
        stdout: '',
        stderr: '',
        aborted: false,
        timedOut: false,
        spawnError: error instanceof Error ? error.message : String(error),
      }
    }
    if (!resolved) {
      if (signal?.aborted) return { code: 130, stdout: '', stderr: '', aborted: true, timedOut: false }
      return { code: 1, stdout: '', stderr: '', aborted: false, timedOut: false, spawnError: `command not found in PATH: ${command}` }
    }
    file = resolved.file
    finalArgs = resolved.args
    windowsVerbatimArguments = resolved.windowsVerbatimArguments === true
  }
  if (signal?.aborted) {
    return { code: 130, stdout: '', stderr: '', aborted: true, timedOut: false }
  }

  return new Promise(resolve => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let aborted = false
    let timedOut = false
    let outputTruncated = false
    let settled = false
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    let child: ChildProcess | undefined
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (settleTimer !== undefined) clearTimeout(settleTimer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finish = (code: number, spawnError?: string) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        aborted,
        timedOut,
        spawnError: spawnError ?? (outputTruncated ? `CLI 输出超过 ${MAX_OUTPUT_BYTES} 字节上限` : undefined),
      })
    }
    const forceStop = (exitCode: number) => {
      if (child === undefined) {
        finish(exitCode)
        return
      }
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
    let timer: ReturnType<typeof setTimeout> | undefined
    if (signal?.aborted) {
      aborted = true
      finish(130)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      child = spawn(file, finalArgs, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      finish(1, error instanceof Error ? error.message : String(error))
      return
    }
    if (signal?.aborted) {
      aborted = true
      forceStop(130)
      return
    }
    timer = setTimeout(() => {
      timedOut = true
      forceStop(124)
    }, timeoutMs)

    child.stdout?.on('data', chunk => {
      const result = appendLimited(stdoutChunks, stdoutBytes, chunk, MAX_OUTPUT_BYTES)
      stdoutBytes = result.bytes
      outputTruncated ||= result.truncated
    })
    child.stderr?.on('data', chunk => {
      const result = appendLimited(stderrChunks, stderrBytes, chunk, MAX_OUTPUT_BYTES)
      stderrBytes = result.bytes
      outputTruncated ||= result.truncated
    })
    child.stdin?.on('error', () => {})
    child.on('error', error => finish(aborted ? 130 : (timedOut ? 124 : 1), error.message))
    child.on('close', code => finish(aborted ? 130 : (timedOut ? 124 : (code ?? 1))))

    try {
      if (stdinText !== '' && child.stdin) child.stdin.write(stdinText, 'utf8')
      child.stdin?.end()
    } catch (error) {
      finish(1, error instanceof Error ? error.message : String(error))
    }
  })
}
