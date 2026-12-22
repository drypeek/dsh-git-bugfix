import { randomUUID } from 'node:crypto'
import type { CordisContext, CordisLogger } from '../types.js'
import { detectCliEngines, isCliEngineId, runCliAgent } from './adapters.js'
import type { CliEngineId } from './types.js'

function extractPromptText(prompt: unknown): string {
  if (typeof prompt === 'string') return prompt
  if (!Array.isArray(prompt)) return ''
  return prompt
    .map(part => (part && typeof part === 'object' && typeof (part as any).text === 'string' ? (part as any).text : ''))
    .filter(Boolean)
    .join('\n\n')
}

async function chooseEngine(requested: unknown): Promise<CliEngineId> {
  if (isCliEngineId(requested)) return requested
  const detected = await detectCliEngines()
  const first = detected.find(item => item.available)
  if (!first) {
    throw new Error('未检测到可用的 AI CLI（opencode / codex / agy / claude），请先安装至少一个并确保在 PATH 中可用')
  }
  return first.id
}

export function createStandaloneContext({ logger, allowAutoApprove = false }: {
  logger?: CordisLogger
  allowAutoApprove?: boolean
} = {}): CordisContext & { stopCli: () => Promise<void> } {
  let closing = false
  const pending = new Map<AbortController, Promise<unknown>>()
  const agents = {
    async get(sessionId: string) {
      return {
        id: sessionId,
        model: {
          current: () => undefined,
        },
      }
    },
  }

  const subagents = {
    getProvider() {
      return {
        capabilities: {
          outputSchema: false,
          agentOptions: false,
        },
      }
    },
    async startActivation(spec: {
      provider?: string
      cliModel?: string
      cwd: string
      prompt: unknown
      signal?: AbortSignal
    }) {
      const engine = await chooseEngine(spec.provider)
      if (closing) throw new Error('服务正在关闭')
      spec.signal?.throwIfAborted()
      const promptText = extractPromptText(spec.prompt)
      const controller = new AbortController()
      const onOuterAbort = () => controller.abort()
      if (spec.signal) {
        if (spec.signal.aborted) controller.abort()
        else spec.signal.addEventListener('abort', onOuterAbort, { once: true })
      }
      const id = `cli-${engine}-${randomUUID().slice(0, 8)}`
      const result = runCliAgent(engine, {
        cwd: spec.cwd,
        prompt: promptText,
        model: spec.cliModel,
        allowAutoApprove,
        signal: controller.signal,
      }).then(res => {
        if (res.stopReason === 'aborted') {
          return {
            stopReason: 'aborted',
            output: [],
            diagnostic: res.error ?? '已停止',
            error: { code: 'ABORTED', message: res.error ?? '已停止' },
          }
        }
        if (res.stopReason === 'error') {
          const message = res.error ?? `${engine} 执行失败`
          return {
            stopReason: 'error',
            output: res.text ? [{ type: 'text', text: res.text }] : [],
            diagnostic: message,
            error: { code: 'CLI_ERROR', message },
          }
        }
        return {
          stopReason: 'completed',
          output: res.text ? [{ type: 'text', text: res.text }] : [],
        }
      }).catch(error => ({
        stopReason: 'error',
        diagnostic: error instanceof Error ? error.message : String(error),
        output: [],
      })).finally(() => {
        spec.signal?.removeEventListener('abort', onOuterAbort)
        pending.delete(controller)
      })
      pending.set(controller, result)
      return {
        id,
        childSessionId: '',
        result,
        async dispose() {
          controller.abort()
          await result
        },
      }
    },
  }

  return {
    logger,
    async stopCli() {
      closing = true
      for (const controller of pending.keys()) controller.abort()
      await Promise.allSettled([...pending.values()])
    },
    connection: { fetch: { register: () => () => {} } },
    effect: fn => { fn() },
    get: ((name: string) => {
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'agents') return agents
      if (name === 'subagents') return subagents
      return undefined
    }) as CordisContext['get'],
  }
}
