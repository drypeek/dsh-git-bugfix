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

interface ModelOption {
  id: string
  label: string
}

interface EngineModelsInfo {
  engine: string
  source: 'cli' | 'alias' | 'manual'
  defaultModel: string
  models: ModelOption[]
  error?: string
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

export function chooseInitialWorkspaceRoot(
  currentRoot: string,
  workspaces: WorkspaceEntry[],
  initialRoot: string,
  invalidStartup: string,
): string {
  if (currentRoot !== '' && workspaces.some(item => item.root === currentRoot)) return currentRoot
  if (invalidStartup.trim() !== '') return ''
  if (initialRoot !== '' && workspaces.some(item => item.root === initialRoot)) return initialRoot
  return workspaces[0]?.root ?? ''
}

function formatCliVersion(version: string): string {
  const trimmed = version.trim()
  if (trimmed === '') return ''
  return trimmed.match(/\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?/)?.[0] ?? trimmed
}

export function App() {
  const [lang, setLang] = useState<'zh' | 'en'>(() => (navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'))
  const langRef = useRef<'zh' | 'en'>(lang)
  langRef.current = lang
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([])
  const [activeRoot, setActiveRoot] = useState('')
  const [engines, setEngines] = useState<EngineInfo[]>([])
  const [allowAutoApprove, setAllowAutoApprove] = useState(false)
  const [serverMode, setServerMode] = useState(false)
  const [selectedEngine, setSelectedEngine] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [modelMemory, setModelMemory] = useState<Record<string, string>>({})
  const [modelsData, setModelsData] = useState<EngineModelsInfo | null>(null)
  const [modelsLoading, setModelsLoading] = useState(false)
  const [customMode, setCustomMode] = useState(false)
  const [customModelInput, setCustomModelInput] = useState('')
  const [engineBusy, setEngineBusy] = useState(false)
  const [engineError, setEngineError] = useState('')
  const [diffTab, setDiffTab] = useState<OpenDiffTab | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [browseParent, setBrowseParent] = useState('')
  const [browseCanGoUp, setBrowseCanGoUp] = useState(false)
  const [browseEntries, setBrowseEntries] = useState<DirectoryEntry[]>([])
  const [modalError, setModalError] = useState('')
  const [startupError, setStartupError] = useState('')
  const [stopped, setStopped] = useState(false)
  const [quitConfirm, setQuitConfirm] = useState(false)
  const [quitError, setQuitError] = useState('')
  const modelsRequestRef = useRef(0)
  const settingsRequestRef = useRef(0)
  const settingsAbortRef = useRef<AbortController | undefined>(undefined)
  const browseRequestRef = useRef(0)
  const workspaceRequestRef = useRef(0)
  const enginesRequestRef = useRef(0)
  const activeRootRef = useRef(activeRoot)
  activeRootRef.current = activeRoot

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
        setDiffTab({ contentId: JSON.stringify([params.cwd, params.key, params.conflict, params.file]), params })
      },
    },
  }), [t])

  const Workbench = useMemo(() => createView(t, webCtx, { standalone: true }), [t, webCtx])
  const DiffPane = useMemo(() => createDiffView(t), [t])

  const loadWorkspaces = useCallback(async () => {
    const requestId = ++workspaceRequestRef.current
    try {
      const res = await fetch('/api/dsh-git-bugfix/workspaces')
      const data = await res.json().catch(() => null)
      if (requestId !== workspaceRequestRef.current) return
      if (res.ok && data?.ok === true && Array.isArray(data.workspaces)) {
        const nextWorkspaces = data.workspaces as WorkspaceEntry[]
        const initialRoot = typeof data.initialRoot === 'string' ? data.initialRoot.trim() : ''
        const invalidStartup = typeof data.invalidStartup === 'string' ? data.invalidStartup.trim() : ''
        setWorkspaces(nextWorkspaces)
        setAllowAutoApprove(data.allowAutoApprove === true)
        setServerMode(data.serverMode === true)
        setStartupError(invalidStartup)
        setActiveRoot(prev => chooseInitialWorkspaceRoot(prev, nextWorkspaces, initialRoot, invalidStartup))
      } else {
        const detail = typeof data?.error === 'string' && data.error !== '' ? data.error : `HTTP ${res.status}`
        setStartupError(`${t('web.workspaceLoadFailed')} ${detail}`)
      }
    } catch (error) {
      if (requestId !== workspaceRequestRef.current) return
      const detail = error instanceof Error ? error.message : String(error)
      setStartupError(`${t('web.workspaceLoadFailed')} ${detail}`)
    }
  }, [t])

  const loadEngines = useCallback(async () => {
    const requestId = ++enginesRequestRef.current
    try {
      const res = await fetch('/api/dsh-git-bugfix/engines')
      const data = await res.json().catch(() => null)
      if (requestId !== enginesRequestRef.current) return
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

  const loadModels = useCallback(async (engineId: string, refresh = false) => {
    const requestId = ++modelsRequestRef.current
    const isCurrent = () => requestId === modelsRequestRef.current
    if (engineId === '') {
      if (isCurrent()) {
        setModelsData(null)
        setModelsLoading(false)
      }
      return
    }
    setModelsLoading(true)
    try {
      const res = await fetch(`/api/dsh-git-bugfix/engines/models?engine=${encodeURIComponent(engineId)}${refresh ? '&refresh=1' : ''}`)
      const data = await res.json().catch(() => null)
      if (!isCurrent()) return
      if (res.ok && data?.ok === true) {
        setModelsData({
          engine: data.engine ?? engineId,
          source: data.source === 'cli' || data.source === 'alias' ? data.source : 'manual',
          defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : '',
          models: Array.isArray(data.models) ? data.models : [],
          ...(typeof data.error === 'string' && data.error !== '' ? { error: data.error } : {}),
        })
      } else {
        setModelsData({ engine: engineId, source: 'manual', defaultModel: '', models: [], error: data?.error ?? `HTTP ${res.status}` })
      }
    } catch (error) {
      if (!isCurrent()) return
      setModelsData({ engine: engineId, source: 'manual', defaultModel: '', models: [], error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (isCurrent()) setModelsLoading(false)
    }
  }, [])

  const beginSettingsRequest = useCallback((root: string) => {
    settingsAbortRef.current?.abort()
    const requestId = ++settingsRequestRef.current
    const controller = new AbortController()
    settingsAbortRef.current = controller
    setEngineBusy(true)
    return {
      requestId,
      controller,
      isCurrent: () => requestId === settingsRequestRef.current && activeRootRef.current === root,
    }
  }, [])

  useEffect(() => {
    settingsAbortRef.current?.abort()
    settingsAbortRef.current = undefined
    settingsRequestRef.current += 1
    setEngineBusy(false)
    setEngineError('')
    setModelMemory({})
    setSelectedModel('')
    setSelectedEngine('')
    setCustomModelInput('')
    if (activeRoot) setStartupError('')
  }, [activeRoot])

  useEffect(() => {
    if (activeRoot === '') {
      const first = engines.find(item => item.available)
      setSelectedEngine(first?.id ?? '')
      setSelectedModel('')
      return
    }
    let cancelled = false
    const sid = `standalone:${activeRoot}`
    const stateRequestGeneration = settingsRequestRef.current
    const controller = new AbortController()
    void fetch(`/api/dsh-git-bugfix/state?sessionId=${encodeURIComponent(sid)}&cwd=${encodeURIComponent(activeRoot)}`, { signal: controller.signal })
      .then(async res => {
        const payload = await res.json().catch(() => null)
        if (!res.ok || payload?.ok !== true || payload?.state === undefined) throw new Error('state load failed')
        return payload
      })
      .then(payload => {
        if (cancelled || stateRequestGeneration !== settingsRequestRef.current) return
        const saved = payload?.state?.settings?.subagentProvider
        const savedModel = typeof payload?.state?.settings?.subagentModel === 'string' ? payload.state.settings.subagentModel : ''
        const rawMap = payload?.state?.settings?.subagentModels
        const savedMap: Record<string, string> = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? rawMap : {}
        setModelMemory(savedMap)
        if (saved === 'opencode' || saved === 'codex' || saved === 'agy' || saved === 'claude') {
          setSelectedEngine(saved)
          const activeModel = savedModel || savedMap[saved] || ''
          setSelectedModel(activeModel)
          setCustomModelInput(activeModel)
          setCustomMode(false)
        } else {
          const first = engines.find(item => item.available)
          const fallbackId = first?.id ?? ''
          const fallbackModel = fallbackId !== '' ? (savedMap[fallbackId] ?? '') : ''
          setSelectedEngine(fallbackId)
          setSelectedModel(fallbackModel)
          setCustomModelInput(fallbackModel)
          setCustomMode(false)
        }
      })
      .catch(() => {
        if (controller.signal.aborted || cancelled || stateRequestGeneration !== settingsRequestRef.current) return
        const first = engines.find(item => item.available)
        setSelectedEngine(first?.id ?? '')
        setSelectedModel('')
        setCustomModelInput('')
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [activeRoot, engines])

  useEffect(() => {
    const info = engines.find(item => item.id === selectedEngine)
    if (!selectedEngine || !info?.available) {
      modelsRequestRef.current += 1
      setModelsData(null)
      setModelsLoading(false)
      return
    }
    setCustomMode(false)
    void loadModels(selectedEngine, false)
  }, [selectedEngine, engines, loadModels])

  const selectEngine = useCallback(async (engineId: string) => {
    const previousEngine = selectedEngine
    const previousModel = selectedModel
    const remembered = modelMemory[engineId] ?? ''
    setEngineError('')
    setSelectedEngine(engineId)
    setSelectedModel(remembered)
    setCustomModelInput(remembered)
    setCustomMode(false)
    if (activeRoot === '') return
    const request = beginSettingsRequest(activeRoot)
    try {
      const sid = `standalone:${activeRoot}`
      const res = await fetch('/api/dsh-git-bugfix/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, cwd: activeRoot, subagentProvider: engineId }),
        signal: request.controller.signal,
      })
      const data = await res.json().catch(() => null)
      if (!request.isCurrent()) return
      if (!res.ok || data?.ok !== true) {
        setSelectedEngine(previousEngine)
        setSelectedModel(previousModel)
        setCustomModelInput(previousModel)
        setEngineError(data?.error ?? `HTTP ${res.status}`)
      } else if (data?.state?.settings) {
        const nextModel = typeof data.state.settings.subagentModel === 'string' ? data.state.settings.subagentModel : ''
        setSelectedModel(nextModel)
        setCustomModelInput(nextModel)
        if (data.state.settings.subagentModels && typeof data.state.settings.subagentModels === 'object') {
          setModelMemory(data.state.settings.subagentModels)
        }
      }
    } catch (error) {
      if (!request.isCurrent()) return
      setSelectedEngine(previousEngine)
      setSelectedModel(previousModel)
      setCustomModelInput(previousModel)
      setEngineError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request.isCurrent()) {
        setEngineBusy(false)
        if (settingsAbortRef.current === request.controller) settingsAbortRef.current = undefined
      }
    }
  }, [activeRoot, beginSettingsRequest, modelMemory, selectedEngine, selectedModel])

  const selectModel = useCallback(async (modelValue: string) => {
    const trimmed = modelValue.trim()
    const previous = selectedModel
    const previousMap = modelMemory
    setEngineError('')
    setSelectedModel(trimmed)
    setCustomModelInput(trimmed)
    if (selectedEngine !== '') {
      setModelMemory(prev => ({ ...prev, [selectedEngine]: trimmed }))
    }
    if (activeRoot === '') return
    const request = beginSettingsRequest(activeRoot)
    try {
      const sid = `standalone:${activeRoot}`
      const res = await fetch('/api/dsh-git-bugfix/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, cwd: activeRoot, subagentProvider: selectedEngine, subagentModel: trimmed }),
        signal: request.controller.signal,
      })
      const data = await res.json().catch(() => null)
      if (!request.isCurrent()) return
      if (!res.ok || data?.ok !== true) {
        setSelectedModel(previous)
        setCustomModelInput(previous)
        setModelMemory(previousMap)
        setEngineError(data?.error ?? `HTTP ${res.status}`)
      } else if (data?.state?.settings?.subagentModels && typeof data.state.settings.subagentModels === 'object') {
        setModelMemory(data.state.settings.subagentModels)
      }
    } catch (error) {
      if (!request.isCurrent()) return
      setSelectedModel(previous)
      setCustomModelInput(previous)
      setModelMemory(previousMap)
      setEngineError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request.isCurrent()) {
        setEngineBusy(false)
        if (settingsAbortRef.current === request.controller) settingsAbortRef.current = undefined
      }
    }
  }, [activeRoot, beginSettingsRequest, modelMemory, selectedEngine, selectedModel])

  const refreshEnginesAndModels = useCallback(() => {
    setEngineError('')
    void loadEngines()
    if (selectedEngine !== '') void loadModels(selectedEngine, true)
  }, [loadEngines, loadModels, selectedEngine])

  const browse = useCallback(async (dirPath: string) => {
    const requestId = ++browseRequestRef.current
    setModalError('')
    try {
      const res = await fetch(`/api/dsh-git-bugfix/workspaces/browse?path=${encodeURIComponent(dirPath)}`)
      const data = await res.json().catch(() => null)
      if (requestId !== browseRequestRef.current) return
      if (!res.ok || data?.ok !== true) {
        setModalError(data?.error ?? `HTTP ${res.status}`)
        return
      }
      setPathInput(data.current ?? '')
      setBrowseParent(data.parent ?? '')
      setBrowseCanGoUp(data.canGoUp === true)
      setBrowseEntries(Array.isArray(data.entries) ? data.entries : [])
    } catch (error) {
      if (requestId !== browseRequestRef.current) return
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
      workspaceRequestRef.current++
      browseRequestRef.current++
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
      else setStartupError(data?.error ?? `HTTP ${res.status}`)
    } catch (error) {
      setStartupError(error instanceof Error ? error.message : String(error))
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

  return h('div', { className: `sw-shell${serverMode ? ' sw-shell--server' : ''}`, 'data-ns': NS },
    h('aside', { className: 'sw-sidebar' },
      h('div', { className: 'sw-brand' },
        h('span', { className: 'sw-brand-title' }, lang === 'zh' ? 'AI 缺陷自动修复台' : 'AI Bug Fix Workbench'),
        h('button', {
          type: 'button',
          className: 'sw-lang-btn',
          onClick: () => setLang(prev => (prev === 'zh' ? 'en' : 'zh')),
        }, lang === 'zh' ? 'EN' : '中'),
      ),
      h('div', { className: 'sw-engine-card' },
        h('div', { className: 'sw-engine-card-head' },
          h('span', { className: 'sw-engine-card-title' }, lang === 'zh' ? 'AI 引擎与模型' : 'AI Engine & Model'),
          h('button', {
            type: 'button',
            className: 'sw-icon-btn',
            disabled: engineBusy || modelsLoading,
            title: lang === 'zh' ? '刷新引擎与模型列表' : 'Refresh engines and models',
            onClick: refreshEnginesAndModels,
          }, '↻'),
        ),
        (() => {
          const activeEngineInfo = engines.find(item => item.id === selectedEngine)
          const engineName = (id: string) => (
            id === 'opencode' ? 'OpenCode' : (id === 'codex' ? 'Codex' : (id === 'agy' ? 'Antigravity' : 'Claude Code'))
          )
          const activeTitle = activeEngineInfo
            ? `${activeEngineInfo.label}${activeEngineInfo.version ? ` (${activeEngineInfo.version})` : ''}${activeEngineInfo.available ? '' : (lang === 'zh' ? ' - 未检测到' : ' - not found')}`
            : ''
          return h('select', {
            className: 'sw-select',
            'aria-label': lang === 'zh' ? 'AI CLI 引擎' : 'AI CLI engine',
            title: activeTitle,
            value: selectedEngine,
            disabled: engineBusy || engines.length === 0,
            onChange: (event: any) => void selectEngine(event.target.value),
          },
            engines.length === 0 && h('option', { value: '' }, lang === 'zh' ? '正在检测 CLI…' : 'Detecting CLIs...'),
            engines.map(engine => {
              const name = engineName(engine.id)
              const cleanVer = formatCliVersion(engine.version)
              const suffix = engine.available
                ? (cleanVer ? ` (${cleanVer})` : '')
                : ` (${lang === 'zh' ? '未检测到' : 'not found'})`
              return h('option', {
                key: engine.id,
                value: engine.id,
                disabled: !engine.available,
              }, `${engine.available ? '●' : '○'} ${name}${suffix}`)
            }),
          )
        })(),
        selectedEngine !== '' && (modelsLoading
          ? h('select', { className: 'sw-select', disabled: true, value: '' },
              h('option', { value: '' }, lang === 'zh' ? '正在读取模型列表…' : 'Loading models...'),
            )
          : (() => {
              const list = modelsData?.engine === selectedEngine ? modelsData.models : []
              const defaultModel = modelsData?.engine === selectedEngine ? modelsData.defaultModel : ''
              const hasSelectedInList = selectedModel === '' || list.some(item => item.id === selectedModel)
              const showCustomInput = customMode || list.length === 0
              const defaultLabel = defaultModel !== ''
                ? (lang === 'zh' ? `CLI 默认 (${defaultModel})` : `CLI default (${defaultModel})`)
                : (lang === 'zh' ? 'CLI 默认' : 'CLI default')
              const selectedOption = list.find(item => item.id === selectedModel)
              const modelTitle = showCustomInput
                ? (customModelInput || defaultLabel)
                : (selectedModel === '' ? defaultLabel : (selectedOption?.label ?? selectedModel))
              return h('div', { className: 'sw-engine-model-box' },
                list.length > 0 && h('select', {
                  className: 'sw-select',
                  'aria-label': lang === 'zh' ? '模型' : 'Model',
                  title: modelTitle,
                  disabled: engineBusy,
                  value: showCustomInput ? '__custom__' : selectedModel,
                  onChange: (event: any) => {
                    const value = event.target.value
                    if (value === '__custom__') {
                      setCustomMode(true)
                      setCustomModelInput(selectedModel)
                    } else {
                      setCustomMode(false)
                      void selectModel(value)
                    }
                  },
                },
                  h('option', { value: '' }, defaultLabel),
                  !hasSelectedInList && selectedModel !== '' && h('option', { value: selectedModel }, selectedModel),
                  list.map(item => h('option', { key: item.id, value: item.id }, item.label)),
                  h('option', { value: '__custom__' }, lang === 'zh' ? '自定义模型…' : 'Custom model...'),
                ),
                showCustomInput && h('div', { className: 'sw-model-custom' },
                  h('input', {
                    className: 'sw-input sw-input--sm',
                    value: customModelInput,
                    disabled: engineBusy,
                    placeholder: lang === 'zh' ? '输入模型名，留空走默认' : 'Model name (blank = default)',
                    onChange: (event: any) => setCustomModelInput(event.target.value),
                    onKeyDown: (event: any) => {
                      if (event.key === 'Enter') void selectModel(customModelInput)
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-secondary-btn sw-btn--sm',
                    disabled: engineBusy,
                    onClick: () => void selectModel(customModelInput),
                  }, lang === 'zh' ? '应用' : 'Apply'),
                ),
              )
            })()),
        (() => {
          if (modelsLoading || !modelsData || modelsData.engine !== selectedEngine) return null
          if (modelsData.error) return h('div', { className: 'sw-engine-hint sw-err' }, modelsData.error)
          if (modelsData.source === 'cli') {
            return h('div', { className: 'sw-engine-hint' },
              lang === 'zh' ? `已从 CLI 读取 ${modelsData.models.length} 个模型` : `Loaded ${modelsData.models.length} models from CLI`,
            )
          }
          if (modelsData.source === 'alias') {
            return h('div', { className: 'sw-engine-hint' },
              lang === 'zh' ? '官方别名，也可选择「自定义模型…」手填完整名' : 'CLI aliases; pick Custom to enter a full model ID',
            )
          }
          return h('div', { className: 'sw-engine-hint' },
            lang === 'zh'
              ? (modelsData.defaultModel ? `CLI 默认：${modelsData.defaultModel}，可手填覆盖` : '此 CLI 无列出命令，可手填模型名或留空走默认')
              : (modelsData.defaultModel ? `CLI default: ${modelsData.defaultModel}` : 'Enter a model ID or leave blank for CLI default'),
          )
        })(),
        engineError !== '' && h('div', { className: 'sw-err' }, engineError),
      ),
      h('div', { className: 'sw-execution-note' },
        h('div', { className: 'sw-execution-note-title' }, t('web.executionTitle')),
        h('div', { className: 'sw-execution-note-line' },
          t('web.executionDirectory'),
          activeRoot === '' ? t('web.executionDirectoryUnset') : ` ${activeRoot}`,
        ),
        h('div', { className: 'sw-execution-note-line' },
          allowAutoApprove ? t('web.autoApproveEnabled') : t('web.autoApproveDisabled'),
        ),
        h('div', { className: 'sw-execution-note-line' }, t('web.briefDefault')),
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
      startupError !== '' && h('div', { className: 'sw-err sw-startup-error' }, startupError),
      h('div', { className: 'sw-sidebar-foot' },
        serverMode
          ? h('button', {
              type: 'button',
              className: 'sw-quit-btn',
              onClick: async () => {
                await fetch('/api/dsh-git-bugfix/auth/logout', { method: 'POST' }).catch(() => {})
                window.location.reload()
              },
            }, lang === 'zh' ? '退出登录' : 'Sign Out')
          : (quitConfirm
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
                }, lang === 'zh' ? '退出服务' : 'Quit Server')),
        !serverMode && !quitConfirm && quitError !== '' && h('div', { className: 'sw-err' }, quitError),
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
          h(DiffPane, { useTabInfo: () => ({ tab: { contentId: diffTab.contentId, navigation: { params: diffTab.params } } }) }),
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
              onChange: (event: any) => {
                browseRequestRef.current++
                setPathInput(event.target.value)
              },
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
