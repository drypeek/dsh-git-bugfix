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

export function buildCliInvocation(engine: CliEngineId, { prompt, model }: { cwd?: string; prompt: string; model?: string }): CliInvocation {
  const m = normalizeCliModel(model)
  if (engine === 'opencode') {
    return {
      command: 'opencode',
      args: ['run', '--format', 'json', '--auto', ...(m ? ['-m', m] : [])],
      stdinText: prompt,
    }
  }
  if (engine === 'claude') {
    return {
      command: 'claude',
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions', ...(m ? ['--model', m] : [])],
      stdinText: prompt,
    }
  }
  if (engine === 'codex') {
    return {
      command: 'codex',
      args: ['exec', '--json', '--approve-for-me', ...(m ? ['-m', m] : []), '-'],
      stdinText: prompt,
    }
  }
  return {
    command: 'agy',
    args: ['-p', '--output-format', 'stream-json', '--mode', 'auto', ...(m ? ['--model', m] : [])],
    stdinText: prompt,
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
    if (line === '' || !line.includes('\t')) continue
    const tabIdx = line.indexOf('\t')
    const id = line.slice(0, tabIdx).trim()
    const label = line.slice(tabIdx + 1).trim()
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
    if (name === '' && message === '') continue
    const head = name !== '' && message !== '' ? `${name}: ${message}` : (message || name)
    return ref !== '' ? `${head} (ref: ${ref})` : head
  }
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
    const models = parseOpenCodeModels(proc.stdout)
    const error = proc.notFound
      ? '未在 PATH 中检测到 opencode CLI'
      : (proc.code !== 0 && models.length === 0 ? (proc.stderr.trim() || `opencode models exited with code ${proc.code}`).slice(0, 240) : undefined)
    result = { engine, source: 'cli', defaultModel, models, ...(error ? { error } : {}) }
  } else if (engine === 'agy') {
    const proc = await runCliCapture('agy', ['models'], 12_000)
    const models = parseAgyModels(proc.stdout)
    const error = proc.notFound
      ? '未在 PATH 中检测到 agy CLI'
      : (proc.code !== 0 && models.length === 0 ? (proc.stderr.trim() || `agy models exited with code ${proc.code}`).slice(0, 240) : undefined)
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
    if (ev?.type === 'result' && typeof ev.text === 'string' && ev.text.trim() !== '') return ev.text.trim()
  }
  const streamedParts: string[] = []
  for (const ev of jsonLines) {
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
  const openCodeErr = engine === 'opencode' ? extractOpenCodeError(proc.stdout) : ''
  if (proc.code !== 0) {
    const errText = openCodeErr || proc.stderr.trim() || text || `${engine} CLI exited with code ${proc.code}`
    return { text: openCodeErr && text === proc.stdout.trim() ? '' : text, stopReason: 'error', error: errText.slice(0, 1000) }
  }
  if (engine === 'opencode' && openCodeErr !== '' && (text === '' || text === proc.stdout.trim())) {
    return { text: '', stopReason: 'error', error: openCodeErr.slice(0, 1000) }
  }
  return { text, stopReason: 'completed' }
}
