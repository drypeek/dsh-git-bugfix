import { FixerError } from '../errors.js'
import { normalizeSubagentProvider } from '../state.js'
import type { CordisContext, SubagentProvider } from '../types.js'
import { BRIEF_SCHEMA, type FixerHost, withTimeout } from './runtime.js'

export const SUBAGENT_PROVIDER: SubagentProvider = 'spawn'

export function resolveSubagentProvider(record: any): SubagentProvider {
  return normalizeSubagentProvider(record?.settings?.subagentProvider)
}

export function looksLikePermissionIssue(text: unknown): boolean {
  return /权限|批准|审批|拒绝访问|访问被拒|沙箱|sandbox|permission|denied|EPERM|EACCES|access is denied|not permitted/i.test(String(text ?? ''))
}

export async function resolveParentAgent(ctx: CordisContext, sessionId: string): Promise<any> {
  const agents = ctx.get('agents')
  if (agents === undefined) throw new FixerError('agents-unavailable', '当前部署没有提供 Agent 服务，无法启动修复')
  const live = agents.get(sessionId)
  if (live !== undefined) return live
  const controller = ctx.get('sessionController') as { resolveAgent?: (id: string) => Promise<any> } | undefined
  if (controller !== undefined && typeof controller.resolveAgent === 'function') {
    const result = await controller.resolveAgent(sessionId)
    if (result !== undefined && result !== null && 'agent' in result && result.agent !== undefined) return result.agent
    const reason = result !== undefined && result !== null && result.error !== undefined
      ? String(result.error.message ?? result.error)
      : '未知原因'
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
    const agent = agents?.get(sessionId)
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

export function buildActivationSpec({ provider, label, cwd, prompt, parent, signal, model, outputSchema }: {
  provider: SubagentProvider
  label: string
  cwd: string
  prompt: string
  parent: unknown
  signal: AbortSignal
  model?: { provider: string; model: string; reasoningEffort?: string | null }
  outputSchema?: unknown
}): Record<string, unknown> {
  const isSpawn = provider === SUBAGENT_PROVIDER
  return {
    provider,
    label,
    delivery: 'caller',
    cwd,
    prompt: [{ type: 'text', text: prompt }],
    parent,
    signal,
    ...(isSpawn && outputSchema !== undefined ? { outputSchema } : {}),
    ...(isSpawn && model !== undefined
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
  const validStatuses = new Set(['fixed', 'needs_confirmation', 'failed'])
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
      if (parsed !== null && typeof parsed === 'object' && validStatuses.has(String(parsed.status))) {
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
  declaredFiles: string[]
  outputText: string
}

export function interpretResult(result: any): InterpretedResult {
  if (result === undefined || result === null || typeof result !== 'object') {
    return { status: 'failed', cause: '', change: '', summary: '', detail: '子代理没有返回结果', verification: '', declaredFiles: [], outputText: '' }
  }
  const outputText = Array.isArray(result.output)
    ? result.output.filter((block: any) => block !== null && typeof block === 'object' && block.type === 'text').map((block: any) => String(block.text ?? '')).join('\n').trim()
    : ''
  const structured = (result.structured !== undefined && result.structured !== null && typeof result.structured === 'object')
    ? result.structured
    : (result.stopReason === 'completed' ? extractStructuredFromText(outputText) : undefined)
  if (structured !== undefined && structured !== null && typeof structured === 'object') {
    const statusMap: Record<string, string> = { fixed: 'done', needs_confirmation: 'question', failed: 'failed' }
    const status = statusMap[String(structured.status)] ?? 'failed'
    return {
      status,
      cause: String(structured.cause ?? '').trim(),
      change: String(structured.change ?? '').trim(),
      summary: String(structured.summary ?? '').trim(),
      detail: String(structured.detail ?? '').trim(),
      verification: String(structured.verification ?? '').trim(),
      declaredFiles: Array.isArray(structured.files) ? structured.files.filter((item: unknown): item is string => typeof item === 'string') : [],
      outputText,
    }
  }
  if (result.stopReason !== 'completed') {
    const diagnostic = typeof result.diagnostic === 'string' && result.diagnostic !== '' ? `：${result.diagnostic}` : ''
    const trailing = outputText !== '' ? `\n\n${outputText.slice(0, 4000)}` : ''
    return {
      status: 'failed',
      cause: '',
      change: '',
      summary: '',
      detail: `修复未正常结束（${String(result.stopReason ?? 'unknown')}）${diagnostic}${trailing}`,
      verification: '',
      declaredFiles: [],
      outputText,
    }
  }
  return {
    status: 'failed',
    cause: '',
    change: '',
    summary: '',
    detail: `AI 没有按约定调用 structured_output 上报结果。最后输出：\n${outputText.slice(0, 4000) || '（无输出）'}`,
    verification: '',
    declaredFiles: [],
    outputText,
  }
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
  if (!force && host.autoBrief === false) return null
  if (!force && record.repoBrief !== null && typeof record.repoBrief.text === 'string' && record.repoBrief.text !== '') {
    return record.repoBrief.text
  }
  if (record.runtime.briefPromise !== null) return record.runtime.briefPromise

  const task = (async () => {
    const subagents = host.ctx.get('subagents')
    if (subagents === undefined) return null
    let parent: any
    try {
      parent = await resolveParentAgent(host.ctx, sessionId)
    } catch {
      return null
    }
    const provider = resolveSubagentProvider(record)
    const isSpawn = provider === SUBAGENT_PROVIDER
    const model = isSpawn ? parentModel(host.ctx, parent) : undefined
    const briefPrompt = [
      '你是项目结构速览助手。请用尽量少的步骤（建议 ≤ 6 步，优先用 glob/read，不要修改任何文件、不要执行写命令），为后续修 Bug 的子代理整理一份精简、高密度的项目速览（总字数 ≤ 1500 字）：',
      `1. 工作目录：${cwd}`,
      '2. 输出内容必须包含：',
      '   - 核心目录与模块职责（前端界面、后端业务、配置定义、数据模型各自在哪）',
      '   - 关键开发规范与边界约定（例如从 AGENTS.md / .agents / 规则文档提炼的核心红线，跳过流程性描述）',
      '   - 业务文档/知识库索引（如有 `docs/`、`knowledge/` 目录，列出关键文档的文件名与路径，方便修具体模块时按需精准查阅）',
      '   - 常用构建或验证命令（如有）',
      isSpawn
        ? '3. 完成后调用 `structured_output`，返回 `{ "brief": "..." }`。'
        : '3. 完成后直接输出上述速览正文（纯文本或 Markdown 即可）。',
    ].join('\n')
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal?.reason)
    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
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
        outputSchema: BRIEF_SCHEMA,
      }))
      const result: any = await withTimeout(activation.result, 5 * 60 * 1000, () => { void activation.dispose() }, controller.signal)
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
