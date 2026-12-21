export const NS = 'bugfix'
export const VIEW_ID = 'bugfix'
export const DIFF_ID = 'dsh-git-bugfix/diff'
export const DIFF_KIND = 'bugfix-diff'
export const TAB_PARAMS_KEY = 'dsh-git-bugfix:tab-params:v1'
export const TAB_PARAMS_LIMIT = 40
export const FILE_DISPLAY_LIMIT = 60

export const API = {
  state: '/api/dsh-git-bugfix/state',
  import: '/api/dsh-git-bugfix/import',
  importText: '/api/dsh-git-bugfix/import-text',
  edit: '/api/dsh-git-bugfix/edit',
  attachment: '/api/dsh-git-bugfix/attachment',
  appendDescription: '/api/dsh-git-bugfix/append-description',
  fix: '/api/dsh-git-bugfix/fix',
  continue: '/api/dsh-git-bugfix/continue',
  retry: '/api/dsh-git-bugfix/retry',
  batch: '/api/dsh-git-bugfix/batch',
  stop: '/api/dsh-git-bugfix/stop',
  merge: '/api/dsh-git-bugfix/merge',
  applyAll: '/api/dsh-git-bugfix/apply-all',
  mergeContinue: '/api/dsh-git-bugfix/merge/continue',
  mergeAbort: '/api/dsh-git-bugfix/merge/abort',
  mergeAiCancel: '/api/dsh-git-bugfix/merge/ai-cancel',
  mergeAiResolve: '/api/dsh-git-bugfix/merge/ai-resolve',
  integrate: '/api/dsh-git-bugfix/integrate',
  integrationReset: '/api/dsh-git-bugfix/integration/reset',
  discard: '/api/dsh-git-bugfix/discard',
  markFixed: '/api/dsh-git-bugfix/mark-fixed',
  delete: '/api/dsh-git-bugfix/delete',
  withdraw: '/api/dsh-git-bugfix/withdraw',
  cleanupRetry: '/api/dsh-git-bugfix/cleanup/retry',
  cleanupOpen: '/api/dsh-git-bugfix/cleanup/open',
  cleanupDismiss: '/api/dsh-git-bugfix/cleanup/dismiss',
  shortcut: '/api/dsh-git-bugfix/shortcut',
  settings: '/api/dsh-git-bugfix/settings',
  rescan: '/api/dsh-git-bugfix/rescan',
  briefRefresh: '/api/dsh-git-bugfix/brief/refresh',
  clear: '/api/dsh-git-bugfix/clear',
  diff: '/api/dsh-git-bugfix/diff',
  conflictFile: '/api/dsh-git-bugfix/conflict-file',
  activity: '/api/dsh-git-bugfix/activity',
} as const

export const STATUS_META: Record<string, { key: string; tone: string; glyph: string }> = {
  idle: { key: 'status.idle', tone: 'idle', glyph: '○' },
  preparing: { key: 'status.preparing', tone: 'running', glyph: '◌' },
  running: { key: 'status.running', tone: 'running', glyph: '◌' },
  question: { key: 'status.question', tone: 'question', glyph: '?' },
  done: { key: 'status.done', tone: 'done', glyph: '✓' },
  applied: { key: 'status.applied', tone: 'applied', glyph: '✓' },
  merged: { key: 'status.merged', tone: 'merged', glyph: '✓✓' },
  resolved: { key: 'status.resolved', tone: 'merged', glyph: '✓' },
  conflict: { key: 'status.conflict', tone: 'conflict', glyph: '⚠' },
  pending: { key: 'status.pending', tone: 'pending', glyph: '⏳' },
  failed: { key: 'status.failed', tone: 'failed', glyph: '✕' },
  stopped: { key: 'status.stopped', tone: 'idle', glyph: '■' },
  discarded: { key: 'status.discarded', tone: 'idle', glyph: '—' },
}

export const STARTABLE = new Set(['idle', 'discarded'])
