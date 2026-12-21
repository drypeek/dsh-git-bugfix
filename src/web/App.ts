import { createDiffView } from '../client/components/DiffView.js'
import { createView } from '../client/components/WorkbenchView.js'
import { NS } from '../client/constants.js'
import { en } from '../client/i18n/en.js'
import { zh } from '../client/i18n/zh.js'
import { h, useCallback, useEffect, useMemo, useRef, useState } from '../client/react.js'
import type { ClientPluginContext, TranslateFn } from '../client/types.js'

interface WorkspaceEntry {
  root: string
  name: string
  branch: string
  addedAt: number
}

interface EngineInfo {
  id: string
  label: string
  available: boolean
  version: string
}

interface DirectoryEntry {
  name: string
  path: string
  isGit: boolean
}

interface OpenDiffTab {
  contentId: string
  params: Record<string, string>
}

export function App() {
  const [lang, setLang] = useState<'zh' | 'en'>(() => (navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'))
  const langRef = useRef<'zh' | 'en'>(lang)
  langRef.current = lang
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([])
  const [activeRoot, setActiveRoot] = useState('')
  const [engines, setEngines] = useState<EngineInfo[]>([])
  const [selectedEngine, setSelectedEngine] = useState('')
  const [engineBusy, setEngineBusy] = useState(false)
  const [engineError, setEngineError] = useState('')
  const [diffTab, setDiffTab] = useState<OpenDiffTab | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [browseParent, setBrowseParent] = useState('')
  const [browseCanGoUp, setBrowseCanGoUp] = useState(false)
  const [browseEntries, setBrowseEntries] = useState<DirectoryEntry[]>([])
  const [modalError, setModalError] = useState('')
  const [stopped, setStopped] = useState(false)
  const [quitConfirm, setQuitConfirm] = useState(false)
  const [quitError, setQuitError] = useState('')

  // Stable translator reference so toggling EN/中 never unmounts Workbench/DiffPane.
  const t: TranslateFn = useCallback((key: string) => {
    const dict = (langRef.current === 'zh' ? zh : en) as Record<string, string>
    return dict[key] ?? (en as Record<string, string>)[key] ?? key
  }, [])

  const webCtx: ClientPluginContext = useMemo(() => ({
    locale: {
      bind: () => t,
      register: () => () => {},
    },
    effect: fn => { fn() },
    slots: {
      inject: () => () => {},
      register: () => () => {},
    },
    sidebarRightTabs: {
      register: () => () => {},
    },
    sidebarRight: {
      openTab: (_kind: string, options: { params: Record<string, string> }) => {
        const params = options?.params ?? {}
        setDiffTab({ contentId: params.file ?? params.kind ?? 'diff', params })
      },
    },
  }), [t])

  const Workbench = useMemo(() => createView(t, webCtx), [t, webCtx])
  const DiffPane = useMemo(() => createDiffView(t), [t])

  const loadWorkspaces = useCallback(async () => {
    try {
      const res = await fetch('/api/dsh-git-bugfix/workspaces')
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok === true && Array.isArray(data.workspaces)) {
        setWorkspaces(data.workspaces)
        setActiveRoot(prev => {
          if (prev !== '' && data.workspaces.some((w: WorkspaceEntry) => w.root === prev)) return prev
          return data.workspaces[0]?.root ?? ''
        })
      }
    } catch {
      // Best-effort initial load.
    }
  }, [])

  const loadEngines = useCallback(async () => {
    try {
      const res = await fetch('/api/dsh-git-bugfix/engines')
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok === true && Array.isArray(data.engines)) {
        setEngines(data.engines)
      }
    } catch {
      // Best-effort initial load.
    }
  }, [])

  useEffect(() => {
    void loadWorkspaces()
    void loadEngines()
  }, [loadWorkspaces, loadEngines])

  useEffect(() => {
    if (stopped || typeof EventSource === 'undefined') return undefined
    const source = new EventSource('/api/dsh-git-bugfix/events')
    const onShutdown = () => {
      source.close()
      setStopped(true)
    }
    source.addEventListener('shutdown', onShutdown)
    return () => {
      source.removeEventListener('shutdown', onShutdown)
      source.close()
    }
  }, [stopped])

  const quitServer = useCallback(async (force = false) => {
    setQuitError('')
    try {
      const res = await fetch('/api/dsh-git-bugfix/shutdown', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force }),
      })
      const data = await res.json().catch(() => null)
      if (data?.ok === true && data.shuttingDown === true) {
        setQuitConfirm(false)
        setStopped(true)
        return
      }
      if (data?.code === 'active-fixes') {
        setQuitConfirm(true)
        setQuitError(data.error ?? '')
        return
      }
      setQuitError(data?.error ?? `HTTP ${res.status}`)
    } catch (error) {
      setQuitError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    if (activeRoot === '') {
      const first = engines.find(item => item.available)
      setSelectedEngine(first?.id ?? '')
      return
    }
    let cancelled = false
    const sid = `standalone:${activeRoot}`
    void fetch(`/api/dsh-git-bugfix/state?sessionId=${encodeURIComponent(sid)}&cwd=${encodeURIComponent(activeRoot)}`)
      .then(res => res.json())
      .then(payload => {
        if (cancelled) return
        const saved = payload?.state?.settings?.subagentProvider
        if (saved === 'opencode' || saved === 'codex' || saved === 'agy' || saved === 'claude') {
          setSelectedEngine(saved)
        } else {
          const first = engines.find(item => item.available)
          setSelectedEngine(first?.id ?? '')
        }
      })
      .catch(() => {
        if (cancelled) return
        const first = engines.find(item => item.available)
        setSelectedEngine(first?.id ?? '')
      })
    return () => { cancelled = true }
  }, [activeRoot, engines])

  const selectEngine = useCallback(async (engineId: string) => {
    const previous = selectedEngine
    setEngineError('')
    setSelectedEngine(engineId)
    if (activeRoot === '') return
    setEngineBusy(true)
    try {
      const sid = `standalone:${activeRoot}`
      const res = await fetch('/api/dsh-git-bugfix/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, cwd: activeRoot, subagentProvider: engineId }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || data?.ok !== true) {
        setSelectedEngine(previous)
        setEngineError(data?.error ?? `HTTP ${res.status}`)
      }
    } catch (error) {
      setSelectedEngine(previous)
      setEngineError(error instanceof Error ? error.message : String(error))
    } finally {
      setEngineBusy(false)
    }
  }, [activeRoot, selectedEngine])

  const browse = useCallback(async (dirPath: string) => {
    setModalError('')
    try {
      const res = await fetch(`/api/dsh-git-bugfix/workspaces/browse?path=${encodeURIComponent(dirPath)}`)
      const data = await res.json().catch(() => null)
      if (!res.ok || data?.ok !== true) {
        setModalError(data?.error ?? `HTTP ${res.status}`)
        return
      }
      setPathInput(data.current ?? '')
      setBrowseParent(data.parent ?? '')
      setBrowseCanGoUp(data.canGoUp === true)
      setBrowseEntries(Array.isArray(data.entries) ? data.entries : [])
    } catch (error) {
      setModalError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const openAddModal = useCallback(() => {
    setAddOpen(true)
    setModalError('')
    void browse('')
  }, [browse])

  const addWorkspace = useCallback(async (targetPath: string) => {
    setModalError('')
    try {
      const res = await fetch('/api/dsh-git-bugfix/workspaces/add', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: targetPath }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || data?.ok !== true) {
        setModalError(data?.error ?? `HTTP ${res.status}`)
        return
      }
      setWorkspaces(data.workspaces ?? [])
      if (data.workspace?.root) {
        setActiveRoot(data.workspace.root)
        setDiffTab(null)
      }
      setAddOpen(false)
    } catch (error) {
      setModalError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const removeWorkspace = useCallback(async (root: string, event: any) => {
    event.stopPropagation()
    try {
      const res = await fetch('/api/dsh-git-bugfix/workspaces/remove', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok === true && Array.isArray(data.workspaces)) {
        setWorkspaces(data.workspaces)
        setActiveRoot(prev => (prev === root ? (data.workspaces[0]?.root ?? '') : prev))
        if (activeRoot === root) setDiffTab(null)
      }
    } catch {
      // Ignore transient network failure.
    }
  }, [activeRoot])

  const sessionId = activeRoot !== '' ? `standalone:${activeRoot}` : ''
  const useSessions = useCallback((selector: (sessions: { byId: Record<string, { cwd?: string }> }) => string | undefined) => (
    selector({ byId: sessionId !== '' ? { [sessionId]: { cwd: activeRoot } } : {} })
  ), [sessionId, activeRoot])

  if (stopped) {
    return h('div', { className: 'sw-stopped' },
      h('div', { style: { fontSize: '18px', fontWeight: 600, color: '#111827' } },
        lang === 'zh' ? '本地服务已停止' : 'Local server stopped',
      ),
      h('div', { style: { fontSize: '13px', color: '#6b7280' } },
        lang === 'zh' ? '现在可以直接关闭此窗口或标签页。' : 'You can safely close this window or tab now.',
      ),
    )
  }

  return h('div', { className: 'sw-shell', 'data-ns': NS },
    h('aside', { className: 'sw-sidebar' },
      h('div', { className: 'sw-brand' },
        h('span', { className: 'sw-brand-title' }, lang === 'zh' ? 'AI 缺陷自动修复台' : 'AI Bug Fix Workbench'),
        h('button', {
          type: 'button',
          className: 'sw-lang-btn',
          onClick: () => setLang(prev => (prev === 'zh' ? 'en' : 'zh')),
        }, lang === 'zh' ? 'EN' : '中'),
      ),
      h('div', null,
        h('div', { className: 'sw-section-head', style: { marginBottom: '6px' } },
          h('span', null, lang === 'zh' ? 'AI 引擎' : 'AI Engine'),
        ),
        h('div', { className: 'sw-engines' },
          engines.map(engine => {
            const isSelected = selectedEngine === engine.id
            const classes = [
              'sw-engine-pill',
              engine.available ? 'sw-engine-pill--on' : '',
              isSelected ? 'sw-engine-pill--selected' : '',
            ].filter(Boolean).join(' ')
            return h('button', {
              key: engine.id,
              type: 'button',
              disabled: !engine.available || engineBusy,
              className: classes,
              title: engine.available
                ? `${engine.label} ${engine.version}`
                : `${engine.label} (${lang === 'zh' ? '未检测到' : 'not found'})`,
              onClick: () => void selectEngine(engine.id),
            },
            h('span', { className: 'sw-engine-dot' }),
            engine.id === 'opencode'
              ? 'OpenCode'
              : (engine.id === 'codex' ? 'Codex' : (engine.id === 'agy' ? 'Antigravity' : 'Claude')),
            )
          }),
        ),
        engineError !== '' && h('div', { className: 'sw-err', style: { marginTop: '4px' } }, engineError),
      ),
      h('div', { className: 'sw-section-head' },
        h('span', null, lang === 'zh' ? '项目仓库' : 'Repositories'),
        h('button', { type: 'button', className: 'sw-add-btn', onClick: openAddModal }, lang === 'zh' ? '+ 添加' : '+ Add'),
      ),
      h('div', { className: 'sw-repo-list' },
        workspaces.length === 0 && h('div', { className: 'sw-repo-sub', style: { padding: '8px 4px' } },
          lang === 'zh' ? '尚未添加 Git 仓库，点击右上角「+ 添加」开始。' : 'No repositories yet. Click "+ Add" to select a Git repo.',
        ),
        workspaces.map(ws => h('div', {
          key: ws.root,
          className: `sw-repo-item${ws.root === activeRoot ? ' sw-repo-item--active' : ''}`,
          title: ws.root,
          onClick: () => {
            setActiveRoot(ws.root)
            setDiffTab(null)
          },
        },
        h('div', { className: 'sw-repo-meta' },
          h('div', { className: 'sw-repo-name' }, ws.name),
          h('div', { className: 'sw-repo-sub' }, ws.branch || ws.root),
        ),
        h('button', {
          type: 'button',
          className: 'sw-repo-remove',
          title: lang === 'zh' ? '从列表移除' : 'Remove from list',
          onClick: (event: any) => void removeWorkspace(ws.root, event),
        }, '×'),
        )),
      ),
      h('div', { className: 'sw-sidebar-foot' },
        quitConfirm
          ? h('div', { className: 'sw-quit-confirm' },
              h('div', { className: 'sw-err' },
                quitError || (lang === 'zh' ? '当前有缺陷正在修复中，确认退出吗？' : 'Fixes are running. Force quit?'),
              ),
              h('div', { style: { display: 'flex', gap: '6px' } },
                h('button', { type: 'button', className: 'sw-quit-btn sw-quit-btn--danger', onClick: () => void quitServer(true) },
                  lang === 'zh' ? '强制退出' : 'Force quit',
                ),
                h('button', { type: 'button', className: 'sw-secondary-btn', onClick: () => { setQuitConfirm(false); setQuitError('') } },
                  lang === 'zh' ? '取消' : 'Cancel',
                ),
              ),
            )
          : h('button', {
              type: 'button',
              className: 'sw-quit-btn',
              title: lang === 'zh' ? '关闭全部页面 15 秒后也会自动退出' : 'Also stops automatically 15s after all pages close',
              onClick: () => void quitServer(false),
            }, lang === 'zh' ? '退出服务' : 'Quit Server'),
        !quitConfirm && quitError !== '' && h('div', { className: 'sw-err' }, quitError),
      ),
    ),
    h('main', { className: 'sw-main' },
      activeRoot === ''
        ? h('div', { className: 'sw-empty', style: { flex: 1 } },
            h('div', { style: { fontSize: '15px', fontWeight: 600, color: '#111827' } },
              lang === 'zh' ? '请选择或添加一个本地 Git 仓库' : 'Select or add a local Git repository',
            ),
            h('button', { type: 'button', className: 'sw-primary-btn', onClick: openAddModal },
              lang === 'zh' ? '+ 添加仓库' : '+ Add Repository',
            ),
          )
        : h('div', { className: 'sw-workbench' },
            h(Workbench, { key: activeRoot, sessionId, useSessions }),
          ),
      diffTab !== null && h('aside', { className: 'sw-diff-pane' },
        h('div', { className: 'sw-diff-head' },
          h('span', { className: 'sw-diff-file', title: diffTab.params.file ?? '' }, diffTab.params.file ?? 'Diff'),
          h('button', { type: 'button', className: 'sw-secondary-btn', onClick: () => setDiffTab(null) },
            lang === 'zh' ? '关闭' : 'Close',
          ),
        ),
        h('div', { className: 'sw-diff-body' },
          h(DiffPane, { useTabInfo: () => ({ tab: diffTab }) }),
        ),
      ),
    ),
    addOpen && h('div', { className: 'sw-modal-backdrop', onClick: () => setAddOpen(false) },
      h('div', { className: 'sw-modal', onClick: (event: any) => event.stopPropagation() },
        h('div', { className: 'sw-modal-head' },
          h('span', null, lang === 'zh' ? '添加本地 Git 仓库' : 'Add Local Git Repository'),
          h('button', { type: 'button', className: 'sw-secondary-btn', onClick: () => setAddOpen(false) },
            lang === 'zh' ? '关闭' : 'Close',
          ),
        ),
        h('div', { className: 'sw-modal-body' },
          h('div', { className: 'sw-path-row' },
            h('input', {
              className: 'sw-input',
              value: pathInput,
              placeholder: lang === 'zh' ? '输入 Git 仓库本地路径…' : 'Enter local Git repository path...',
              onChange: (event: any) => setPathInput(event.target.value),
              onKeyDown: (event: any) => {
                if (event.key === 'Enter' && pathInput.trim() !== '') void addWorkspace(pathInput)
              },
            }),
            h('button', { type: 'button', className: 'sw-secondary-btn', onClick: () => void browse(pathInput) },
              lang === 'zh' ? '浏览' : 'Browse',
            ),
            h('button', { type: 'button', className: 'sw-primary-btn', onClick: () => void addWorkspace(pathInput) },
              lang === 'zh' ? '添加' : 'Add',
            ),
          ),
          modalError !== '' && h('div', { className: 'sw-err' }, modalError),
          h('div', { className: 'sw-dir-list' },
            browseCanGoUp && h('div', { className: 'sw-dir-row', onClick: () => void browse(browseParent) },
              h('span', null, '⬆ ..'),
            ),
            browseEntries.map(entry => h('div', {
              key: entry.path,
              className: 'sw-dir-row',
              onClick: () => {
                if (entry.isGit) void addWorkspace(entry.path)
                else void browse(entry.path)
              },
            },
            h('span', null, `${entry.isGit ? '📦' : '📁'} ${entry.name}`),
            entry.isGit && h('span', { className: 'sw-git-badge' }, 'GIT'),
            )),
          ),
        ),
      ),
    ),
  )
}
