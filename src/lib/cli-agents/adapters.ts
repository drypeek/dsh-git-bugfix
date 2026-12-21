import { probeCommand, runCliProcess } from './process.js'
import type { CliEngineId, CliEngineInfo, CliInvocation, CliRunOptions, CliRunResult } from './types.js'

export const CLI_ENGINES: ReadonlyArray<{ id: CliEngineId; label: string; command: string }> = [
  { id: 'opencode', label: 'OpenCode CLI', command: 'opencode' },
  { id: 'codex', label: 'Codex CLI', command: 'codex' },
  { id: 'agy', label: 'Antigravity CLI', command: 'agy' },
  { id: 'claude', label: 'Claude Code CLI', command: 'claude' },
]

export function isCliEngineId(value: unknown): value is CliEngineId {
  return value === 'opencode' || value === 'codex' || value === 'agy' || value === 'claude'
}

export async function detectCliEngines(): Promise<CliEngineInfo[]> {
  return Promise.all(CLI_ENGINES.map(async engine => {
    const probed = await probeCommand(engine.command)
    return {
      id: engine.id,
      label: engine.label,
      command: engine.command,
      available: probed.available,
      version: probed.version,
    }
  }))
}

export function buildCliInvocation(engine: CliEngineId, { prompt }: { cwd?: string; prompt: string }): CliInvocation {
  if (engine === 'opencode') {
    return {
      command: 'opencode',
      args: ['run', '--format', 'json', '--auto'],
      stdinText: prompt,
    }
  }
  if (engine === 'claude') {
    return {
      command: 'claude',
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'],
      stdinText: prompt,
    }
  }
  if (engine === 'codex') {
    return {
      command: 'codex',
      args: ['exec', '--json', '--full-auto', '-'],
      stdinText: prompt,
    }
  }
  return {
    command: 'agy',
    args: ['-p', '--output-format', 'stream-json', '--mode', 'auto'],
    stdinText: prompt,
  }
}

function collectTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item)
    } else if (item && typeof item === 'object' && typeof (item as any).text === 'string') {
      parts.push((item as any).text)
    }
  }
  return parts.join('\n')
}

export function parseCliOutput(engine: CliEngineId, stdout: string): string {
  const trimmed = stdout.trim()
  if (trimmed === '') return ''
  const lines = trimmed.split(/\r?\n/)
  const jsonLines: any[] = []
  for (const line of lines) {
    const s = line.trim()
    if (!s.startsWith('{') || !s.endsWith('}')) continue
    try {
      jsonLines.push(JSON.parse(s))
    } catch {
      // Ignore non-JSON log lines.
    }
  }
  if (jsonLines.length === 0) return trimmed

  if (engine === 'opencode') {
    const parts: string[] = []
    for (const ev of jsonLines) {
      if (ev?.type === 'text') {
        const chunk = typeof ev.part?.text === 'string'
          ? ev.part.text
          : (typeof ev.text === 'string' ? ev.text : collectTextFromContent(ev.content))
        if (chunk !== '') parts.push(chunk)
      } else if (ev?.type === 'message') {
        const chunk = collectTextFromContent(ev.part?.text ?? ev.text ?? ev.content)
        if (chunk !== '') parts.push(chunk)
      }
    }
    if (parts.length > 0) return parts.join('').trim()
    return trimmed
  }

  if (engine === 'claude') {
    for (let i = jsonLines.length - 1; i >= 0; i -= 1) {
      const ev = jsonLines[i]
      if (ev?.type === 'result' && typeof ev.result === 'string' && ev.result.trim() !== '') {
        return ev.result.trim()
      }
    }
    for (let i = jsonLines.length - 1; i >= 0; i -= 1) {
      const ev = jsonLines[i]
      if (ev?.type === 'assistant') {
        const text = collectTextFromContent(ev.message?.content ?? ev.content)
        if (text.trim() !== '') return text.trim()
      }
    }
    return trimmed
  }

  if (engine === 'codex') {
    for (let i = jsonLines.length - 1; i >= 0; i -= 1) {
      const ev = jsonLines[i]
      const item = ev?.item
      if (item && (item.type === 'agent_message' || item.type === 'message')) {
        const text = collectTextFromContent(item.text ?? item.content)
        if (text.trim() !== '') return text.trim()
      }
      if (ev?.type === 'agent_message' || ev?.type === 'message') {
        const text = collectTextFromContent(ev.text ?? ev.content ?? ev.message)
        if (text.trim() !== '') return text.trim()
      }
    }
    return trimmed
  }

  // Antigravity CLI (agy) stream-json
  for (let i = jsonLines.length - 1; i >= 0; i -= 1) {
    const ev = jsonLines[i]
    if (typeof ev?.result === 'string' && ev.result.trim() !== '') return ev.result.trim()
    if (typeof ev?.response === 'string' && ev.response.trim() !== '') return ev.response.trim()
    if (typeof ev?.text === 'string' && (ev.type === 'message' || ev.type === 'result' || ev.role === 'assistant')) {
      if (ev.text.trim() !== '') return ev.text.trim()
    }
    if (ev?.role === 'assistant' || ev?.type === 'message') {
      const text = collectTextFromContent(ev.content ?? ev.parts)
      if (text.trim() !== '') return text.trim()
    }
  }
  const streamedParts: string[] = []
  for (const ev of jsonLines) {
    if (ev?.type === 'message' && ev.role === 'assistant' && typeof ev.content === 'string') {
      streamedParts.push(ev.content)
    } else if (ev?.type === 'content' && typeof ev.delta === 'string') {
      streamedParts.push(ev.delta)
    }
  }
  if (streamedParts.length > 0) return streamedParts.join('').trim()
  return trimmed
}

export async function runCliAgent(engine: CliEngineId, options: CliRunOptions): Promise<CliRunResult> {
  const invocation = buildCliInvocation(engine, options)
  const proc = await runCliProcess({
    command: invocation.command,
    args: invocation.args,
    cwd: options.cwd,
    stdinText: invocation.stdinText,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  })
  if (proc.aborted) {
    return { text: '', stopReason: 'aborted', error: '用户已停止执行' }
  }
  if (proc.spawnError) {
    return { text: '', stopReason: 'error', error: `无法启动 ${engine} CLI：${proc.spawnError}` }
  }
  if (proc.timedOut) {
    return { text: '', stopReason: 'error', error: `${engine} CLI 执行超时` }
  }
  const text = parseCliOutput(engine, proc.stdout)
  if (proc.code !== 0) {
    const errText = proc.stderr.trim() || text || `${engine} CLI exited with code ${proc.code}`
    return { text, stopReason: 'error', error: errText.slice(0, 1000) }
  }
  return { text, stopReason: 'completed' }
}
