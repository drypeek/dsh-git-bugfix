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
export type SubagentProvider = 'spawn' | 'opencode' | 'codex' | 'agy' | 'claude'
export type MergeKind = 'fix-apply' | 'integration-merge'
export type ApplyMode = 'auto' | 'manual'

export interface BugAttachment {
  name: string
  path: string
  mime?: string
}

export interface GuidanceEntry {
  at: number
  text: string
}

/** A file returned by git diff --numstat. */
export interface FileChange {
  path: string
  display: string
  added: number
  deleted: number
  binary: boolean
  untracked: boolean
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
  files: FileChange[]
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
  appliedBy: '' | ApplyMode
  guidance: GuidanceEntry[]
  attachments: BugAttachment[]
}

export interface DefectRecord extends DefectInput {
  fix: FixState
}

export interface DefectInput {
  key: string
  row: number
  id: string
  title: string
  analysis: string
  tags: string
  note: string
  registeredAt: string
  url: string
  attachmentDir: string
}

export interface RepoSettings {
  parallel: number
  verify: boolean
  diagnoseMode: DiagnoseMode
  subagentProvider: SubagentProvider
  subagentModel?: string
  subagentModels?: Record<string, string>
  skillPath: string
  baseBranch: string
  commitTemplate: string
  autoApply: boolean
}

export interface BranchInfo {
  name: string
  headShort: string
  committedAt: number
  current: boolean
  checkedOut: '' | 'current' | 'elsewhere'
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

/** Persisted merge state. The target branch is stored as `branch`. */
export interface MergeState {
  kind: MergeKind
  key: string
  dir: string
  files: string[]
  branch: string
  mode: ApplyMode
  temp: boolean
  message: string
  startedAt: number
  indexGuard?: string
  originalConflicts?: string[]
  aiResolving?: boolean
  aiCancelling?: boolean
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
  finalizing?: boolean
  nextGuidance: string
  key: string
  startedAt: number
  kind?: 'run' | 'reserve' | 'withdraw'
}

export interface MergeAiOperation {
  controller: AbortController
  activation?: SubagentActivation
  cancelled: boolean
  committing: boolean
}

export interface RepoRuntime {
  active: Map<string, ActiveRunEntry>
  waiters: Map<string, ActiveRunEntry>
  queue: string[]
  batchPromise: Promise<void> | null
  applyChain: Promise<void>
  briefPromise: Promise<string | null> | null
  mergeAi: MergeAiOperation | null
  rootSessionId?: string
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
  reasoningEffort: string | null
  live: boolean
  label?: string
  supportsVision?: boolean
}

export interface RepoRecord {
  version: number
  rootSessionId?: string
  root: string
  gitDir: string
  branch: string
  detached: boolean
  head: string
  headShort: string
  settings: RepoSettings
  branches: BranchInfo[]
  allBranchNames: string[]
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
  saveChain: Promise<void>
  updatedAt: number
}

export interface SnapshotRepo {
  isGit: true
  root: string
  branch: string
  detached: boolean
  headShort: string
  stateDir: string
}

export interface SnapshotIntegration extends IntegrationState {
  appliedCount: number
  activeBranchExists: boolean
}

export interface SnapshotSkill {
  name: string
  description: string
  path: string
  source: string
  score: number
  selected: boolean
}

export interface SnapshotBatch extends BatchState {
  activeKeys: string[]
}

export interface RepoSnapshot {
  ok: true
  repo: SnapshotRepo
  settings: RepoSettings
  settingsComplete: boolean
  settingsMissing: string[]
  commitPreview: string
  defaultCommitTemplate: string
  branches: BranchInfo[]
  skills: SnapshotSkill[]
  integration: SnapshotIntegration | null
  merge: MergeState | null
  cleanupWarnings: CleanupWarning[]
  batch: SnapshotBatch
  repoBrief: RepoBrief | null
  model: ModelSummary | null
  counts: Record<FixStatus, number>
  bugs: DefectRecord[]
  updatedAt: number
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
