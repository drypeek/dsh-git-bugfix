export type FixStatus =
  | 'idle'
  | 'preparing'
  | 'running'
  | 'question'
  | 'done'
  | 'pending'
  | 'applied'
  | 'merged'
  | 'conflict'
  | 'failed'
  | 'stopped'
  | 'discarded'
  | 'resolved'

export type VerificationVerdict = 'pass' | 'fail' | 'none' | 'unknown'
export type DiagnoseMode = 'ask_first' | 'thorough'
export type SubagentProvider = 'spawn' | 'codex'
export type MergeKind = 'fix-apply' | 'integrate'

export interface BugAttachment {
  name: string
  path: string
}

export interface GuidanceEntry {
  at: number
  text: string
}

export interface FixState {
  status: FixStatus
  attempt: number
  cause: string
  change: string
  summary: string
  detail: string
  verification: string
  verificationVerdict: VerificationVerdict
  files: string[]
  branch: string
  worktree: string
  baseBranch: string
  baseSha: string
  commitSha: string
  appliedCommitSha: string
  appliedWithoutCommit: boolean
  childSessionId: string
  childName: string
  error: string
  startedAt: number
  endedAt: number
  pausedAt: number
  appliedAt: number
  mergedAt: number
  discardedAt: number
  appliedBy: string
  guidance: GuidanceEntry[]
  attachments: BugAttachment[]
}

export interface DefectRecord {
  key: string
  id: string
  title: string
  analysis: string
  tags: string
  note: string
  registeredAt: string
  url: string
  attachmentDir: string
  fix: FixState
}

export interface RepoSettings {
  parallel: number
  verify: boolean
  diagnoseMode: DiagnoseMode
  subagentProvider: SubagentProvider
  skillPath: string
  baseBranch: string
  commitTemplate: string
  autoApply: boolean
}

export interface BranchInfo {
  name: string
  current: boolean
  worktree: string
  sha: string
}

export interface IntegrationState {
  branch: string
  worktree: string
  baseBranch: string
  baseSha: string
  status: 'active' | 'merged'
  createdAt: number
  mergedAt: number
}

export interface MergeState {
  kind: MergeKind
  key: string
  sourceBranch: string
  targetBranch: string
  dir: string
  temp: boolean
  files: string[]
  startedAt: number
  aiResolving: boolean
  aiMessage: string
  aiChildSessionId: string
}

export interface CleanupWarning {
  path: string
  branch: string
  reason: string
  at: number
}

export interface RepoBrief {
  baseBranch: string
  baseSha: string
  generatedAt: number
  text: string
}

export interface BatchState {
  running: boolean
  aborted: boolean
  total: number
  done: number
  startedAt: number
  finishedAt: number
}

export interface ActiveRunEntry {
  controller: AbortController
  activation?: SubagentActivation
  nextGuidance: string
  key: string
  startedAt: number
  kind?: 'run' | 'reserve' | 'withdraw'
}

export interface RepoRuntime {
  active: Map<string, ActiveRunEntry>
  waiters: Map<string, ActiveRunEntry>
  queue: string[]
  batchPromise: Promise<void> | null
  mergeLock: Promise<void>
  mergeAiAbort: AbortController | null
  mergeAiActivation: SubagentActivation | null
}

export interface RepoSkillInfo {
  name: string
  description: string
  whenToUse: string
  path: string
  source: string
  score: number
}

export interface ModelSummary {
  provider: string
  model: string
  reasoningEffort: string
  label: string
  supportsVision: boolean
}

export interface RepoRecord {
  version: number
  root: string
  branch: string
  head: string
  isRepo: boolean
  settings: RepoSettings
  branches: BranchInfo[]
  skills: RepoSkillInfo[]
  integration: IntegrationState | null
  merge: MergeState | null
  cleanupWarnings: CleanupWarning[]
  ownedBranches: Record<string, string>
  repoBrief: RepoBrief | null
  bugs: DefectRecord[]
  batch: BatchState
  model: ModelSummary | null
  runtime: RepoRuntime
  lastSavedAt: number
}

export interface RepoSnapshot {
  root: string
  branch: string
  head: string
  isRepo: boolean
  settings: RepoSettings
  branches: BranchInfo[]
  skills: RepoSkillInfo[]
  integration: IntegrationState | null
  merge: Omit<MergeState, 'dir' | 'temp'> | null
  cleanupWarnings: CleanupWarning[]
  repoBrief: { baseBranch: string; baseSha: string; generatedAt: number } | null
  bugs: DefectRecord[]
  batch: BatchState
  model: ModelSummary | null
}

export interface RequestFacts {
  sessionId: string
  cwd: string
}

export interface SubagentResult {
  stopReason?: string
  diagnostic?: string
  output?: Array<{ type?: string; text?: string }>
  structured?: Record<string, unknown>
}

export interface SubagentActivation {
  childId?: string
  name?: string
  messageId?: string
  result: Promise<SubagentResult>
  dispose(): Promise<void>
}

export interface SubagentService {
  startActivation(spec: Record<string, unknown>): Promise<SubagentActivation>
}

export interface ParentAgent {
  id: string
  model?: {
    current?: () => {
      provider?: string
      model?: string
      reasoningEffort?: string
    } | undefined
  }
}

export interface CordisLogger {
  info?(message: string): void
  warn?(message: string): void
  error?(message: string): void
}

export interface CordisContext {
  logger?: CordisLogger
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: string
        fetch(request: Request): Promise<Response>
      }): () => void
    }
  }
  effect(callback: () => void | (() => void), label?: string): void
  get(name: 'connection'): {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: string
        fetch(request: Request): Promise<Response>
      }): () => void
    }
  }
  get(name: 'agents'): { get(sessionId: string): ParentAgent | Promise<ParentAgent | undefined> | undefined } | undefined
  get(name: 'agentDefaultModel'): { currentSelection?(): { provider?: string; model?: string; reasoningEffort?: string } | undefined } | undefined
  get(name: 'models'): { list?(): Array<{ id?: string; name?: string; provider?: string; label?: string; title?: string; supportsVision?: boolean; capabilities?: { vision?: boolean }; modalities?: { input?: string[] } }> } | undefined
  get(name: 'subagents'): SubagentService | undefined
  get(name: string): unknown
}

export interface DiffHunk {
  header: string
  lines: Array<{ type: 'context' | 'add' | 'del'; text: string; oldLine: number | null; newLine: number | null }>
}

export interface ActivitySnapshot {
  key: string
  status: FixStatus
  branch: string
  files: Array<{ status: string; path: string }>
  clean: boolean
  error: string
}
