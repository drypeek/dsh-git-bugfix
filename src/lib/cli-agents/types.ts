export type CliEngineId = 'opencode' | 'codex' | 'agy' | 'claude'

export interface CliEngineInfo {
  id: CliEngineId
  label: string
  command: string
  available: boolean
  version: string
}

export interface CliModelOption {
  id: string
  label: string
}

export interface CliModelsResult {
  engine: CliEngineId
  source: 'cli' | 'alias' | 'manual'
  defaultModel: string
  models: CliModelOption[]
  error?: string
}

export interface CliInvocation {
  command: string
  args: string[]
  stdinText: string
}

export interface CliRunOptions {
  cwd: string
  prompt: string
  model?: string
  /**
   * Opt in to provider-specific automatic approval modes. Standalone Web
   * defaults to the provider's workspace-scoped, non-interactive mode.
   */
  allowAutoApprove?: boolean
  signal?: AbortSignal
  timeoutMs?: number
}

export interface CliRunResult {
  text: string
  stopReason: 'completed' | 'aborted' | 'error'
  error?: string
}
