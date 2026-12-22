import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { probeCommand, runCliCapture, runCliProcess } from './process.js'
import type { CliEngineId, CliEngineInfo, CliInvocation, CliModelOption, CliModelsResult, CliRunOptions, CliRunResult } from './types.js'

const MODEL_CACHE_TTL_MS = 60_000
const modelCache = new Map<CliEngineId, { at: number; value: CliModelsResult }>()

const CLAUDE_ALIASES: CliModelOption[] = [
  { id: 'sonnet', label: 'sonnet (Claude Sonnet)' },
  { id: 'opus', label: 'opus (Claude Opus)' },
  { id: 'haiku', label: 'haiku (Claude Haiku)' },
]

export function normalizeCliModel(model: unknown): string {
  if (typeof model !== 'string') return ''
  return model.replace(/[\r\n]+/g, '').trim().slice(0, 200)
}

/**
 * Validate a model id before it is passed to child_process.spawn().
 *
 * Saved settings are normalized for display and migration, but a value that
 * reaches a process argument must be rejected when it contains control bytes
 * or exceeds the provider-independent limit. In particular, Node throws
 * synchronously for NUL bytes instead of emitting a child `error` event.
 */
export function checkedCliModel(model: unknown): string {
  if (model === undefined || model === null) return ''
  if (typeof model !== 'string') throw new Error('模型标识必须是字符串')
  if (/[\u0000-\u001f\u007f]/.test(model)) throw new Error('模型标识包含非法控制字符')
  const value = model.trim()
  if (value === '') return ''
  if (value.length > 200) throw new Error('模型标识过长（最多 200 个字符）')
  if (/^-|[&|<>^%!"`]/.test(value)) throw new Error('模型标识包含不支持的字符')
  return value
}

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

export function buildCliInvocation(engine: CliEngineId, {
  prompt,
  model,
  allowAutoApprove = false,
}: { cwd?: string; prompt: string; model?: string; allowAutoApprove?: boolean }): CliInvocation {
  const m = checkedCliModel(model)
  if (engine === 'opencode') {
    return {
      command: 'opencode',
      args: ['run', '--format', 'json', ...(allowAutoApprove ? ['--auto'] : []), ...(m ? ['-m', m] : [])],
      stdinText: prompt,
    }
  }
  if (engine === 'claude') {
    return {
      command: 'claude',
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        allowAutoApprove ? 'bypassPermissions' : 'acceptEdits',
        ...(m ? ['--model', m] : []),
      ],
      stdinText: prompt,
    }
  }
  if (engine === 'codex') {
    const modeArgs = allowAutoApprove
      ? (process.platform === 'win32'
          ? ['--sandbox', 'danger-full-access', '-c', 'approval_policy="never"']
          : ['--approve-for-me'])
      : ['--sandbox', 'workspace-write', '-c', 'approval_policy="never"']
    return {
      command: 'codex',
      args: [
        ...modeArgs,
        'exec',
        '--json',
        ...(m ? ['-m', m] : []),
        '-',
      ],
      stdinText: prompt,
    }
  }

  // Agy's stdin protocol is NDJSON. `-p` expects an argv prompt and is not a
  // stdin mode, so passing raw text while retaining `-p` silently drops the
  // prompt on current Antigravity releases.
  const agyInput = `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`
  return {
    command: 'agy',
    args: [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--mode',
      allowAutoApprove ? 'auto' : 'accept-edits',
      ...(m ? ['--model', m] : []),
    ],
    stdinText: agyInput,
  }
}

export function parseOpenCodeModels(stdout: string): CliModelOption[] {
  const seen = new Set<string>()
  const result: CliModelOption[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!/^[^\s/]+\/[^\s]+$/.test(line) || seen.has(line)) continue
    seen.add(line)
    result.push({ id: line, label: line })
  }
  return result
}

export function parseAgyModels(stdout: string): CliModelOption[] {
  const seen = new Set<string>()
  const result: CliModelOption[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const tabIdx = line.indexOf('\t')
    const tabParts = tabIdx >= 0
      ? [line.slice(0, tabIdx).trim(), line.slice(tabIdx + 1).trim()]
      : (() => {
          // Current `agy models` prints columns separated by padding spaces.
          // Keep tab support for older builds and test fixtures.
          const match = line.match(/^(\S+)\s{2,}(.+?)\s*$/)
          return match ? [match[1].trim(), match[2].trim()] : ['', '']
        })()
    const id = tabParts[0]
    const label = tabParts[1]
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    result.push({ id, label: label || id })
  }
  return result
}

export function extractOpenCodeError(stdout: string): string {
  const trimmed = stdout.trim()
  if (trimmed === '') return ''
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const s = rawLine.trim()
    if (!s.startsWith('{') || !s.endsWith('}')) continue
    let ev: any
    try {
      ev = JSON.parse(s)
    } catch {
      continue
    }
    if (ev?.type !== 'error') continue
    const name = typeof ev.error?.name === 'string' ? ev.error.name.trim() : ''
    const message = typeof ev.error?.data?.message === 'string'
      ? ev.error.data.message.trim()
      : (typeof ev.error?.message === 'string'
          ? ev.error.message.trim()
          : (typeof ev.message === 'string' ? ev.message.trim() : ''))
    const ref = typeof ev.error?.data?.ref === 'string' ? ev.error.data.ref.trim() : ''
    if (name === '' && message === '') return 'OpenCode CLI reported an error'
    const head = name !== '' && message !== '' ? `${name}: ${message}` : (message || name)
    return ref !== '' ? `${head} (ref: ${ref})` : head
  }
  return ''
}

function parseJsonLines(stdout: string): any[] {
  const result: any[] = []
  for (const rawLine of stdout.trim().split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    try {
      result.push(JSON.parse(line))
    } catch {
      // Ignore non-JSON log lines.
    }
  }
  return result
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Return a terminal Agy failure, including failures reported in a 0 exit. */
export function extractAgyError(stdout: string): string {
  const events = parseJsonLines(stdout)
  let sawAgyEvent = false
  let sawResult = false
  for (const event of events) {
    if (typeof event?.event === 'string') sawAgyEvent = true
    if (event?.event !== 'result') continue
    sawResult = true
    const result = isRecord(event.result) ? event.result : event
    const status = typeof result.status === 'string' ? result.status.trim().toUpperCase() : ''
    if (status === '' || status === 'SUCCESS') continue
    const error = typeof result.error === 'string' ? result.error.trim() : ''
    const response = typeof result.response === 'string' ? result.response.trim() : ''
    return (error || response || `agy CLI ended with status ${status}`).slice(0, 1000)
  }
  if (sawAgyEvent && !sawResult) return 'agy CLI 输出缺少终态 result 事件'
  return ''
}

function eventErrorText(event: any): string {
  const candidates = [
    event?.error?.message,
    event?.error,
    event?.message,
    ...(Array.isArray(event?.errors) ? event.errors : []),
  ]
  return candidates.find((value: unknown): value is string => typeof value === 'string' && value.trim() !== '')?.trim() ?? ''
}

/** Return a terminal Codex failure, including `turn.failed` with exit code 0. */
export function extractCodexError(stdout: string): string {
  const events = parseJsonLines(stdout)
  if (events.length === 0) return stdout.trim() === '' ? '' : 'codex CLI 输出不是有效 JSONL'
  let sawTurn = false
  let sawTerminal = false
  for (const event of events) {
    const type = typeof event?.type === 'string' ? event.type : ''
    if (type === 'turn.started') { sawTurn = true; sawTerminal = false }
    if (type === 'turn.completed') sawTerminal = true
    if (type === 'turn.failed' || type === 'error') {
      sawTerminal = true
      return (eventErrorText(event) || `codex CLI emitted ${type}`).slice(0, 1000)
    }
  }
  if (sawTurn && !sawTerminal) return 'codex CLI 输出缺少终态 turn.completed/turn.failed 事件'
  return ''
}

/** Return a terminal Claude failure or a truncated stream diagnostic. */
export function extractClaudeError(stdout: string): string {
  const events = parseJsonLines(stdout)
  if (events.length === 0) return stdout.trim() === '' ? '' : 'claude CLI 输出不是有效 JSONL'
  let sawRunEvent = false
  let sawResult = false
  for (const event of events) {
    if (event?.type === 'system' || event?.type === 'assistant' || event?.type === 'stream_event') sawRunEvent = true
    if (event?.type !== 'result') continue
    sawResult = true
    const isError = event?.is_error === true || (typeof event?.subtype === 'string' && event.subtype !== '' && event.subtype !== 'success')
    if (isError) {
      const resultText = typeof event.result === 'string' ? event.result.trim() : ''
      const errors = Array.isArray(event.errors) ? event.errors.filter((item: unknown): item is string => typeof item === 'string' && item.trim() !== '').join('; ') : ''
      return (eventErrorText(event) || errors || resultText || `claude CLI ended with ${String(event.subtype ?? 'error')}`).slice(0, 1000)
    }
  }
  if (sawRunEvent && !sawResult) return 'claude CLI 输出缺少终态 result 事件'
  return ''
}

async function readJsonDefaultModel(filePath: string): Promise<string> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed?.model === 'string' ? normalizeCliModel(parsed.model) : ''
  } catch {
    return ''
  }
}

export function parseCodexModelsJson(raw: string): CliModelOption[] {
  let parsed: any
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed?.models)) return []
  const seen = new Set<string>()
  const result: CliModelOption[] = []
  for (const item of parsed.models) {
    if (!item || typeof item !== 'object') continue
    if (item.visibility === 'hide') continue
    const slug = typeof item.slug === 'string'
      ? normalizeCliModel(item.slug)
      : (typeof item.id === 'string' ? normalizeCliModel(item.id) : '')
    if (slug === '' || seen.has(slug)) continue
    seen.add(slug)
    const displayName = typeof item.display_name === 'string' ? item.display_name.trim() : ''
    const label = displayName !== '' && displayName !== slug ? `${displayName} (${slug})` : slug
    result.push({ id: slug, label })
  }
  return result
}

async function readCodexConfig(): Promise<{ defaultModel: string; catalogPath: string }> {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
  try {
    const raw = await readFile(path.join(codexHome, 'config.toml'), 'utf8')
    const modelMatch = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m)
    const catalogMatch = raw.match(/^\s*model_catalog_json\s*=\s*["']([^"']+)["']/m)
    return {
      defaultModel: modelMatch?.[1] ? normalizeCliModel(modelMatch[1]) : '',
      catalogPath: catalogMatch?.[1] ? catalogMatch[1].trim() : '',
    }
  } catch {
    return { defaultModel: '', catalogPath: '' }
  }
}

async function readCodexModels(catalogPath: string): Promise<CliModelOption[]> {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
  const candidates: string[] = []
  if (catalogPath !== '') {
    candidates.push(path.isAbsolute(catalogPath) ? catalogPath : path.resolve(codexHome, catalogPath))
  }
  candidates.push(path.join(codexHome, 'models_cache.json'))
  candidates.push(path.join(codexHome, 'models.json'))
  for (const filePath of candidates) {
    try {
      const raw = await readFile(filePath, 'utf8')
      const models = parseCodexModelsJson(raw)
      if (models.length > 0) return models
    } catch {
      // Try next candidate.
    }
  }
  return []
}

export async function listCliModels(engine: CliEngineId, options: { refresh?: boolean } = {}): Promise<CliModelsResult> {
  const now = Date.now()
  const cached = modelCache.get(engine)
  if (!options.refresh && cached && now - cached.at < MODEL_CACHE_TTL_MS) {
    return cached.value
  }
  let result: CliModelsResult
  if (engine === 'opencode') {
    const defaultModel = await readJsonDefaultModel(path.join(os.homedir(), '.config', 'opencode', 'opencode.json'))
    const proc = await runCliCapture('opencode', ['models'], 8_000)
    const models = proc.spawnError ? [] : parseOpenCodeModels(proc.stdout)
    const error = proc.notFound
      ? '未在 PATH 中检测到 opencode CLI'
      : proc.spawnError ?? (proc.code !== 0 && models.length === 0 ? (proc.stderr.trim() || `opencode models exited with code ${proc.code}`).slice(0, 240) : undefined)
    result = { engine, source: 'cli', defaultModel, models, ...(error ? { error } : {}) }
  } else if (engine === 'agy') {
    const proc = await runCliCapture('agy', ['models'], 12_000)
    const models = proc.spawnError ? [] : parseAgyModels(proc.stdout)
    const error = proc.notFound
      ? '未在 PATH 中检测到 agy CLI'
      : proc.spawnError ?? (proc.code !== 0 && models.length === 0 ? (proc.stderr.trim() || `agy models exited with code ${proc.code}`).slice(0, 240) : undefined)
    result = { engine, source: 'cli', defaultModel: '', models, ...(error ? { error } : {}) }
  } else if (engine === 'claude') {
    const defaultModel = await readJsonDefaultModel(path.join(os.homedir(), '.claude', 'settings.json'))
    result = { engine, source: 'alias', defaultModel, models: CLAUDE_ALIASES }
  } else {
    const { defaultModel, catalogPath } = await readCodexConfig()
    const models = await readCodexModels(catalogPath)
    result = { engine, source: models.length > 0 ? 'cli' : 'manual', defaultModel, models }
  }
  modelCache.set(engine, { at: now, value: result })
  return result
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
  const jsonLines = parseJsonLines(trimmed)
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
    if (ev?.event === 'result' && isRecord(ev.result)) {
      if (typeof ev.result.response === 'string' && ev.result.response.trim() !== '') return ev.result.response.trim()
    }
    if (typeof ev?.result === 'string' && ev.result.trim() !== '') return ev.result.trim()
    if (typeof ev?.response === 'string' && ev.response.trim() !== '') return ev.response.trim()
    if ((ev?.event === 'result' || ev?.type === 'result') && typeof ev.text === 'string' && ev.text.trim() !== '') return ev.text.trim()
  }
  const streamedParts: string[] = []
  for (const ev of jsonLines) {
    if (ev?.event === 'step_update' && isRecord(ev.step_update)) {
      const step = ev.step_update
      if (step.step_type === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta !== '') {
        streamedParts.push(step.text_delta)
      }
      continue
    }
    if (ev?.role === 'assistant' || (ev?.type === 'message' && ev?.role === 'assistant')) {
      const chunk = typeof ev.text === 'string' ? ev.text : collectTextFromContent(ev.content ?? ev.parts)
      if (chunk !== '') streamedParts.push(chunk)
    } else if (ev?.type === 'content' && typeof ev.delta === 'string' && ev.delta !== '') {
      streamedParts.push(ev.delta)
    }
  }
  if (streamedParts.length > 0) return streamedParts.join('').trim()
  return trimmed
}

export async function runCliAgent(engine: CliEngineId, options: CliRunOptions): Promise<CliRunResult> {
  let invocation: CliInvocation
  try {
    invocation = buildCliInvocation(engine, options)
  } catch (error) {
    return {
      text: '',
      stopReason: 'error',
      error: error instanceof Error ? error.message : String(error),
    }
  }
  let proc: Awaited<ReturnType<typeof runCliProcess>>
  try {
    proc = await runCliProcess({
      command: invocation.command,
      args: invocation.args,
      cwd: options.cwd,
      stdinText: invocation.stdinText,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    })
  } catch (error) {
    return {
      text: '',
      stopReason: 'error',
      error: error instanceof Error ? error.message : String(error),
    }
  }
  if (proc.aborted) {
    return { text: '', stopReason: 'aborted', error: '用户已停止执行' }
  }
  if (proc.spawnError) {
    return { text: '', stopReason: 'error', error: `无法启动 ${engine} CLI：${proc.spawnError}` }
  }
  if (proc.timedOut) {
    return { text: '', stopReason: 'error', error: `${engine} CLI 执行超时` }
  }
  if (!proc.stdout.trim() && proc.code === 0) {
    return { text: '', stopReason: 'error', error: `${engine} CLI 未返回结果` }
  }
  const text = parseCliOutput(engine, proc.stdout)
  const openCodeErr = engine === 'opencode' ? extractOpenCodeError(proc.stdout) : ''
  const agyErr = engine === 'agy' ? extractAgyError(proc.stdout) : ''
  const codexErr = engine === 'codex' ? extractCodexError(proc.stdout) : ''
  const claudeErr = engine === 'claude' ? extractClaudeError(proc.stdout) : ''
  const codexSandboxHint = engine === 'codex'
    && !options.allowAutoApprove
    && /orchestrator_helper_exit_nonzero/i.test(`${proc.stdout}\n${proc.stderr}`)
    ? '（Codex 在 Windows workspace-write 沙箱下初始化失败，请使用 git-bugfix --allow-auto-approve 启动或在左侧切换其他 CLI）'
    : ''
  if (proc.code !== 0) {
    const streamErr = openCodeErr || agyErr || codexErr || claudeErr
    const errText = `${streamErr || proc.stderr.trim() || text || `${engine} CLI exited with code ${proc.code}`}${codexSandboxHint}`
    return { text: streamErr ? '' : text, stopReason: 'error', error: errText.slice(0, 1000) }
  }
  // A fatal provider event invalidates all earlier text, even if the CLI
  // exits zero. Never let a prior structured `fixed` payload reach auto-merge
  // after a terminal provider error.
  const streamErr = openCodeErr || agyErr || codexErr || claudeErr
  if (streamErr !== '') {
    return { text: '', stopReason: 'error', error: `${streamErr}${codexSandboxHint}`.slice(0, 1000) }
  }
  const events = parseJsonLines(proc.stdout)
  const terminal = events.at(-1)
  const eventType = terminal?.type
  const complete = engine === 'codex' ? eventType === 'turn.completed'
    : engine === 'claude' ? eventType === 'result' && typeof terminal.result === 'string' && terminal.result.trim() !== ''
    : engine === 'agy' ? terminal?.event === 'result' && terminal.result?.status === 'SUCCESS' && !!terminal.result?.response
    : eventType === 'step_finish' && (!terminal.part?.reason || terminal.part.reason === 'stop')
  if (!complete || !text || text === proc.stdout.trim() || !proc.stdout.trimEnd().endsWith('}')) {
    return { text: '', stopReason: 'error', error: `${engine} CLI 输出不完整，未确认最终结果` }
  }
  return { text, stopReason: 'completed' }
}
