export type TranslateFn = (key: string) => string

export interface ClipboardImage {
  name: string
  mime: string
  dataBase64: string
  previewUrl: string
}

export interface ClientPluginContext {
  /** True when the view is running in the standalone local Web workbench. */
  standalone?: boolean
  locale: {
    bind(ns: string): TranslateFn
    register(ns: string, entries: Record<string, Record<string, string>>): () => void
  }
  effect(callback: () => void | (() => void), label?: string): void
  slots: {
    inject(name: string, setup: () => () => void): () => void
    register(options: { name: string; id?: string; key?: string; order?: number; label?: () => string; locale?: string }, component: unknown): () => void
  }
  sidebarRightTabs: {
    register(definition: { id: string; kind: string; priority: string; multiple: boolean; title: () => string }): () => void
  }
  sidebarRight?: {
    openTab?(kind: string, options: { params: Record<string, string> }): void
  }
}

export interface BugFileChange {
  path: string
  display: string
  added: number
  deleted: number
}

export interface ClientBug {
  key: string
  id: string
  title: string
  analysis: string
  note: string
  url: string
  severity?: string
  state?: string
  attachmentDir?: string
  registeredAt: string
  fix: {
    status: string
    attempt: number
    cause: string
    change: string
    summary: string
    detail: string
    verification: string
    verificationVerdict: string
    files: BugFileChange[]
    branch: string
    worktree: string
    baseBranch: string
    baseSha: string
    commitSha: string
    appliedBy: string
    childSessionId: string
    error: string
    startedAt: number
    guidance: Array<{ at: number; text: string }>
    attachments: Array<{ name: string; path: string; mime?: string }>
  }
}

export interface ClientState {
  repo?: { root: string; branch: string; detached: boolean; headShort: string }
  settings?: {
    parallel: number
    verify: boolean
    autoApply: boolean
    baseBranch: string
    commitTemplate: string
    diagnoseMode: string
    subagentProvider: string
    skillPath: string
  }
  settingsComplete?: boolean
  defaultCommitTemplate?: string
  branches?: Array<{ name: string; current: boolean; checkedOut: string }>
  skills?: Array<{ name: string; path: string }>
  integration?: {
    branch: string
    baseBranch: string
    status: 'active' | 'merged'
    appliedCount?: number
    activeBranchExists?: boolean
  } | null
  merge?: {
    kind: string
    key: string
    dir: string
    branch: string
    files: string[]
    message: string
    aiResolving?: boolean
    aiCancelling?: boolean
  } | null
  cleanupWarnings?: Array<{ path: string; branch: string; reason: string }>
  repoBrief?: { text?: string; generatedAt?: number } | null
  model?: { provider: string; model: string } | null
  counts?: Record<string, number>
  batch?: { running: boolean; activeKeys?: string[]; done?: number; total?: number; finishedAt?: number }
  bugs?: ClientBug[]
}
