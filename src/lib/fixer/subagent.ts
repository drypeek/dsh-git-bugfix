import { FixerError } from '../errors.js'
import { normalizeSubagentModel, normalizeSubagentProvider } from '../state.js'
import type { CordisContext, SubagentProvider } from '../types.js'
import { BRIEF_SCHEMA, type FixerHost, withTimeout } from './runtime.js'

export const SUBAGENT_PROVIDER: SubagentProvider = 'spawn'

// The desktop host uses its own provider even when the same repository
// was last opened by a standalone CLI. Keep Web preferences on disk.
const desktopContexts = new WeakSet<CordisContext>()
export function useDesktopProvider(ctx: CordisContext): void {
  desktopContexts.add(ctx)
}

export function resolveSubagentProvider(record: any, ctx?: CordisContext): SubagentProvider {
  if (ctx && desktopContexts.has(ctx)) return SUBAGENT_PROVIDER
  return normalizeSubagentProvider(record?.settings?.subagentProvider)
}

export function resolveSubagentModel(record: any): string {
  return normalizeSubagentModel(record?.settings?.subagentModel)
}

export function looksLikePermissionIssue(text: unknown): boolean {
  return /权限|批准|审批|拒绝访问|访问被拒|沙箱|sandbox|permission|denied|EPERM|EACCES|access is denied|not permitted/i.test(String(text ?? ''))
}

async function resolveRootSessionId(ctx: CordisContext, sessionId: string, record?: any): Promise<string> {
  const query = ctx.get('sessionQuery') as { traceSession?: (id: string) => Promise<any> } | undefined
  if (query !== undefined && typeof query.traceSession === 'function') {
    try {
      const trace = await query.traceSession(sessionId)
      const rootId = trace?.root?.header?.id ?? trace?.root?.id
      if (trace?.complete === true && typeof rootId === 'string' && rootId !== '' && rootId !== sessionId) {
        return rootId
      }
      if (Array.isArray(trace?.ancestors) && trace.ancestors.length > 0) {
        const top = trace.ancestors[trace.ancestors.length - 1]
        const topId = top?.header?.id ?? top?.id
        if (typeof topId === 'string' && topId !== '' && topId !== sessionId) return topId
      }
      if (typeof trace?.unresolvedParentId === 'string' && trace.unresolvedParentId !== '' && trace.unresolvedParentId !== sessionId) {
        return trace.unresolvedParentId
      }
    } catch {
      // Fall back to persisted rootSessionId.
    }
  }
  const persisted = typeof record?.rootSessionId === 'string' ? record.rootSessionId : ''
  if (persisted !== '' && persisted !== sessionId) return persisted
  const cached = typeof record?.runtime?.rootSessionId === 'string' ? record.runtime.rootSessionId : ''
  if (cached !== '' && cached !== sessionId) return cached
  return ''
}

export async function resolveParentAgent(
  ctx: CordisContext,
  sessionId: string,
  record?: any,
  visited = new Set<string>(),
): Promise<any> {
  if (visited.has(sessionId) || visited.size >= 8) {
    throw new FixerError('session-not-active', '当前处于子代理会话视图且未能定位主对话，请点击左上角面包屑返回主对话后再启动或继续修复')
  }
  visited.add(sessionId)
  const agents = ctx.get('agents')
  if (agents === undefined) throw new FixerError('agents-unavailable', '当前部署没有提供 Agent 服务，无法启动修复')
  const subagents = ctx.get('subagents') as { rootOf?: (agent: unknown) => any } | undefined
  const live = await agents.get(sessionId)
  if (live !== undefined) {
    try {
      const root = typeof subagents?.rootOf === 'function' ? subagents.rootOf(live) : undefined
      if (root !== undefined && root !== null) {
        if (typeof root.id === 'string' && root.id !== '') {
          if (record) record.rootSessionId = root.id
          if (record?.runtime) record.runtime.rootSessionId = root.id
        }
        return root
      }
    } catch {
      // Fall back to live agent.
    }
    if (record && !record.bugs?.some?.((b: any) => b?.fix?.childSessionId === sessionId)) {
      record.rootSessionId = sessionId
    }
    return live
  }
  const controller = ctx.get('sessionController') as { resolveAgent?: (id: string) => Promise<any> } | undefined
  if (controller !== undefined && typeof controller.resolveAgent === 'function') {
    let result: any
    let thrownReason = ''
    try {
      result = await controller.resolveAgent(sessionId)
    } catch (error) {
      thrownReason = error instanceof Error ? error.message : String(error)
    }
    if (result !== undefined && result !== null && 'agent' in result && result.agent !== undefined) {
      let resolved = result.agent
      try {
        const root = typeof subagents?.rootOf === 'function' ? subagents.rootOf(result.agent) : undefined
        if (root !== undefined && root !== null) resolved = root
      } catch {
        // Fall back to resolved agent.
      }
      const resolvedId = typeof resolved.id === 'string' && resolved.id !== '' ? resolved.id : sessionId
      if (record) record.rootSessionId = resolvedId
      if (record?.runtime) record.runtime.rootSessionId = resolvedId
      return resolved
    }
    const reason = thrownReason !== ''
      ? thrownReason
      : (result !== undefined && result !== null && result.error !== undefined
          ? String(result.error.message ?? result.error)
          : '未知原因')
    const isSubagentOwned = /owned by subagent routing/i.test(reason)
      || (Array.isArray(record?.bugs) && record.bugs.some((b: any) => b?.fix?.childSessionId === sessionId))
    if (isSubagentOwned) {
      if (record?.rootSessionId === sessionId) record.rootSessionId = ''
      if (record?.runtime?.rootSessionId === sessionId) record.runtime.rootSessionId = ''
      const fallbackId = await resolveRootSessionId(ctx, sessionId, record)
      if (fallbackId !== '' && fallbackId !== sessionId) {
        return resolveParentAgent(ctx, fallbackId, record, visited)
      }
      throw new FixerError('session-not-active', '当前处于子代理会话视图且未能定位主对话，请点击左上角面包屑返回主对话后再启动或继续修复')
    }
    throw new FixerError('session-not-active', `无法激活当前会话：${reason}`)
  }
  throw new FixerError('session-not-active', '当前会话尚未激活，请先在该会话中发送一条消息后再试')
}

export function parentModel(ctx: CordisContext, agent: any): { provider: string; model: string; reasoningEffort?: string } | undefined {
  try {
    const selection = agent.model?.current?.()
    if (selection !== undefined && selection !== null && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return selection
    }
  } catch {
    // Fall through to deployment default.
  }
  try {
    const defaults = ctx.get('agentDefaultModel')
    const selection = defaults?.currentSelection?.()
    if (selection !== undefined && selection !== null && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return {
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
      }
    }
  } catch {
    // No default model available.
  }
  return undefined
}

export async function modelInfo(
  ctx: CordisContext,
  sessionId: string,
): Promise<{ provider: string; model: string; reasoningEffort: string | null; live: boolean } | null> {
  try {
    const agents = ctx.get('agents')
    const agent = await agents?.get(sessionId)
    if (agent !== undefined) {
      const selection = parentModel(ctx, agent)
      if (selection !== undefined) {
        return {
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: selection.reasoningEffort ?? null,
          live: true,
        }
      }
    }
    const defaults = ctx.get('agentDefaultModel')
    const selection = defaults?.currentSelection?.()
    if (selection !== undefined && selection !== null && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return {
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort ?? null,
        live: false,
      }
    }
  } catch {
    // Reported as unknown model.
  }
  return null
}

export function providerCapabilities(ctx: CordisContext | undefined, provider: SubagentProvider): { outputSchema: boolean; agentOptions: boolean } {
  const subagents = ctx?.get?.('subagents') as { getProvider?: (name: string) => { capabilities?: { outputSchema?: boolean; agentOptions?: boolean } } | undefined } | undefined
  const registered = typeof subagents?.getProvider === 'function' ? subagents.getProvider(provider) : undefined
  if (registered?.capabilities !== undefined) {
    return {
      outputSchema: registered.capabilities.outputSchema === true,
      agentOptions: registered.capabilities.agentOptions === true,
    }
  }
  const isSpawn = provider === SUBAGENT_PROVIDER
  return { outputSchema: isSpawn, agentOptions: isSpawn }
}

export function buildActivationSpec({ provider, label, cwd, prompt, parent, signal, model, cliModel, outputSchema, capabilities }: {
  provider: SubagentProvider
  label: string
  cwd: string
  prompt: string
  parent: unknown
  signal: AbortSignal
  model?: { provider: string; model: string; reasoningEffort?: string | null }
  cliModel?: string
  outputSchema?: unknown
  capabilities?: { outputSchema: boolean; agentOptions: boolean }
}): Record<string, unknown> {
  const caps = capabilities ?? { outputSchema: provider === SUBAGENT_PROVIDER, agentOptions: provider === SUBAGENT_PROVIDER }
  return {
    provider,
    label,
    delivery: 'caller',
    cwd,
    prompt: [{ type: 'text', text: prompt }],
    parent,
    signal,
    ...(provider !== SUBAGENT_PROVIDER && cliModel ? { cliModel } : {}),
    ...(caps.outputSchema && outputSchema !== undefined ? { outputSchema } : {}),
    ...(caps.agentOptions && model !== undefined
      ? {
          agentOptions: {
            provider: model.provider,
            model: model.model,
            ...(model.reasoningEffort === undefined || model.reasoningEffort === null
              ? {}
              : { reasoningEffort: model.reasoningEffort }),
          },
        }
      : {}),
  }
}

export function extractStructuredFromText(outputText: string): Record<string, unknown> | undefined {
  if (typeof outputText !== 'string' || outputText.trim() === '') return undefined
  const candidates: string[] = []
  const fencedPattern = /```(?:json)?\s*([\s\S]*?)```/gi
  for (const match of outputText.matchAll(fencedPattern)) {
    if (match[1]) candidates.push(match[1].trim())
  }
  const lastBrace = outputText.lastIndexOf('}')
  if (lastBrace >= 0) {
    let depth = 0
    for (let i = lastBrace; i >= 0; i -= 1) {
      if (outputText[i] === '}') depth += 1
      else if (outputText[i] === '{') {
        depth -= 1
        if (depth === 0) {
          candidates.push(outputText.slice(i, lastBrace + 1).trim())
          break
        }
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(candidates[i]) as Record<string, unknown>
      if (isRecord(parsed) && isFixResultStatus(parsed.status)) {
        return parsed
      }
    } catch {
      // Keep trying remaining candidates.
    }
  }
  return undefined
}

export interface InterpretedResult {
  status: string
  cause: string
  change: string
  summary: string
  detail: string
  verification: string
  verificationChecks?: unknown
  declaredFiles: string[]
  outputText: string
}

const FIX_RESULT_STATUS = {
  fixed: 'done',
  needs_confirmation: 'question',
  failed: 'failed',
} as const

type FixResultStatus = keyof typeof FIX_RESULT_STATUS

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFixResultStatus(value: unknown): value is FixResultStatus {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FIX_RESULT_STATUS, value)
}

function failedResult(outputText: string, detail: string): InterpretedResult {
  return {
    status: 'failed',
    cause: '',
    change: '',
    summary: '',
    detail,
    verification: '',
    declaredFiles: [],
    outputText,
  }
}

export function interpretResult(result: any): InterpretedResult {
  if (result === undefined || result === null || typeof result !== 'object') {
    return { status: 'failed', cause: '', change: '', summary: '', detail: '子代理没有返回结果', verification: '', declaredFiles: [], outputText: '' }
  }
  const outputText = Array.isArray(result.output)
    ? result.output.filter((block: any) => block !== null && typeof block === 'object' && block.type === 'text').map((block: any) => String(block.text ?? '')).join('\n').trim()
    : ''
  // A structured result from an aborted/timed-out activation is stale data. It
  // must never turn an unsuccessful activation into a successful fix.
  if (result.stopReason !== 'completed') {
    const reasonLabels: Record<string, string> = {
      aborted: '已中止 (aborted)',
      error: '执行出错 (error)',
      'max-tokens': '达到输出长度上限 (max-tokens)',
      refusal: '模型拒绝执行 (refusal)',
    }
    const reasonText = reasonLabels[String(result.stopReason ?? '')] ?? String(result.stopReason ?? 'unknown')
    const diagnostic = typeof result.diagnostic === 'string' && result.diagnostic !== '' ? `：${result.diagnostic}` : ''
    const trailing = outputText !== '' ? `\n\n${outputText.slice(0, 4000)}` : ''
    return failedResult(outputText, `修复未正常结束（${reasonText}）${diagnostic}${trailing}`)
  }

  const hasStructured = result.structured !== undefined && result.structured !== null
  if (hasStructured && !isRecord(result.structured)) {
    return failedResult(outputText, 'AI 上报的修复结果格式无效，未生成修复提交，请重新修复或人工确认')
  }
  const structured = hasStructured
    ? result.structured
    : extractStructuredFromText(outputText)
  if (structured !== undefined) {
    if (!isFixResultStatus(structured.status)) {
      return failedResult(outputText, 'AI 上报的修复状态无效，未生成修复提交，请重新修复或人工确认')
    }
    const status = structured.status === 'fixed'
      ? 'done'
      : (structured.status === 'needs_confirmation' ? 'question' : 'failed')
    return {
      status,
      cause: String(structured.cause ?? '').trim(),
      change: String(structured.change ?? '').trim(),
      summary: String(structured.summary ?? '').trim(),
      detail: String(structured.detail ?? '').trim(),
      verification: typeof structured.verification === 'string' ? structured.verification.trim() : '',
      verificationChecks: structured.verificationChecks,
      declaredFiles: Array.isArray(structured.files) ? structured.files.filter((item: unknown): item is string => typeof item === 'string') : [],
      outputText,
    }
  }
  return failedResult(outputText, `AI 没有按约定调用 structured_output 上报结果。最后输出：\n${outputText.slice(0, 4000) || '（无输出）'}`)
}

export async function ensureRepoBrief(
  host: FixerHost,
  record: any,
  { sessionId, cwd, baseBranch = '', baseSha = '', signal, force = false }: {
    sessionId: string
    cwd: string
    baseBranch?: string
    baseSha?: string
    signal?: AbortSignal
    force?: boolean
  },
): Promise<string | null> {
  if (!force && host.autoBrief === false) return record.repoBrief?.text || null
  if (!force && record.repoBrief !== null && typeof record.repoBrief.text === 'string' && record.repoBrief.text !== '') {
    return record.repoBrief.text
  }
  if (record.runtime.briefPromise !== null) {
    if (signal === undefined) return record.runtime.briefPromise
    if (signal.aborted) return null
    return await new Promise<string | null>(resolve => {
      const onAbort = () => resolve(null)
      signal.addEventListener('abort', onAbort, { once: true })
      record.runtime.briefPromise.then(
        (value: string | null) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve(null)
        },
      )
    })
  }

  const task = (async () => {
    const subagents = host.ctx.get('subagents')
    if (subagents === undefined) return null
    let parent: any
    try {
      parent = await resolveParentAgent(host.ctx, sessionId, record)
    } catch {
      return null
    }
    const provider = resolveSubagentProvider(record, host.ctx)
    const caps = providerCapabilities(host.ctx, provider)
    const model = caps.agentOptions ? parentModel(host.ctx, parent) : undefined
    const briefPrompt = [
      '你是项目结构速览助手。请用尽量少的步骤（建议 ≤ 6 步，优先用 glob/read，不要修改任何文件、不要执行写命令），为后续修 Bug 的子代理整理一份精简、高密度的项目速览（总字数 ≤ 1500 字）：',
      `1. 工作目录：${cwd}`,
      '2. 输出内容必须包含：',
      '   - 核心目录与模块职责（前端界面、后端业务、配置定义、数据模型各自在哪）',
      '   - 关键开发规范与边界约定（例如从 AGENTS.md / .agents / 规则文档提炼的核心红线，跳过流程性描述）',
      '   - 业务文档/知识库索引（如有 `docs/`、`knowledge/` 目录，列出关键文档的文件名与路径，方便修具体模块时按需精准查阅）',
      '   - 常用构建或验证命令（如有）',
      caps.outputSchema
        ? '3. 完成后调用 `structured_output`，返回 `{ "brief": "..." }`。'
        : '3. 完成后直接输出上述速览正文（纯文本或 Markdown 即可）。',
    ].join('\n')
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal?.reason)
    if (signal !== undefined) {
      if (signal.aborted) return null
      signal.addEventListener('abort', onAbort, { once: true })
    }
    let activation: any
    try {
      activation = await subagents.startActivation(buildActivationSpec({
        provider,
        label: '生成项目结构简报',
        cwd,
        prompt: briefPrompt,
        parent,
        signal: controller.signal,
        model,
        cliModel: resolveSubagentModel(record),
        outputSchema: BRIEF_SCHEMA,
        capabilities: caps,
      }))
      const result: any = await withTimeout(activation.result, 5 * 60 * 1000, () => { void activation.dispose().catch(() => {}) }, controller.signal)
      if (result?.stopReason !== 'completed') return null
      const plainBrief = Array.isArray(result?.output)
        ? result.output.filter((b: any) => b !== null && typeof b === 'object' && b.type === 'text').map((b: any) => String(b.text ?? '')).join('\n').trim()
        : ''
      const text = typeof result?.structured?.brief === 'string' && result.structured.brief.trim() !== ''
        ? result.structured.brief.trim().slice(0, 3500)
        : plainBrief.slice(0, 3500)
      if (text === '') return null
      record.repoBrief = {
        text,
        generatedAt: Date.now(),
        baseBranch: baseBranch || record.settings.baseBranch || record.branch,
        baseSha: baseSha || record.head || '',
      }
      await host.store.save(record)
      return text
    } catch (error) {
      host.logger?.warn?.(`[dsh-git-bugfix] 生成项目简报失败（已跳过）：${String(error)}`)
      return null
    } finally {
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      if (activation !== undefined) {
        try {
          await activation.dispose()
        } catch {
          // Ignore disposal failure.
        }
      }
    }
  })()

  record.runtime.briefPromise = task
  try {
    return await task
  } finally {
    if (record.runtime.briefPromise === task) record.runtime.briefPromise = null
  }
}
