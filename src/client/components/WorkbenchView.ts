import { API, DIFF_KIND, STATUS_META } from '../constants.js'
import { useBugfix } from '../hooks.js'
import { h, useCallback, useEffect, useMemo, useRef, useState } from '../react.js'
import type { ClientBug, ClientPluginContext, TranslateFn } from '../types.js'
import { text } from '../utils.js'
import { BugBlock } from './BugBlock.js'
import { MergeBanner } from './MergeBanner.js'
import { Button, EmptyState } from './primitives.js'
import { SettingsPanel } from './SettingsPanel.js'
import { TextImportPanel } from './TextImportPanel.js'

export function createView(t: TranslateFn, ctx: ClientPluginContext, options: { standalone?: boolean } = {}) {
  const standalone = options.standalone === true
  return function BugFixView({ sessionId, useSessions }: {
    sessionId: string
    useSessions: (selector: (sessions: { byId: Record<string, { cwd?: string }> }) => string | undefined) => string | undefined
  }) {
    const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
    const { snap, busy, notice, actionError, call, importFile, load, setActionError, setNotice } = useBugfix(sessionId, cwd, t)
    const [statusFilter, setStatusFilter] = useState('all')
    const [query, setQuery] = useState('')
    const [settingsOpen, setSettingsOpen] = useState(false)
    const [textImportOpen, setTextImportOpen] = useState(false)
    const [importMode, setImportMode] = useState<'replace' | 'append'>('replace')
    const [clearConfirm, setClearConfirm] = useState(false)
    const [resolvingAi, setResolvingAi] = useState(false)
    const [cancellingAi, setCancellingAi] = useState(false)
    const [resetIntegrationConfirm, setResetIntegrationConfirm] = useState(false)
    const [integrateCleanupConfirm, setIntegrateCleanupConfirm] = useState(false)
    const [briefRefreshConfirm, setBriefRefreshConfirm] = useState(false)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const previousBatchRunning = useRef<boolean | null>(null)

    const data = snap.data
    const settings = data?.settings ?? {
      parallel: 1,
      verify: false,
      autoApply: true,
      baseBranch: '',
      commitTemplate: '',
      diagnoseMode: 'ask_first',
      subagentProvider: 'spawn',
      skillPath: '',
    }
    const ready = data?.settingsComplete === true

    const bugs = data?.bugs ?? []
    const filtered = useMemo(() => {
      const needle = query.trim().toLowerCase()
      return bugs.filter(bug => {
        if (statusFilter !== 'all') {
          const fixStatus = bug.fix.status
          if (statusFilter === 'running' && fixStatus !== 'preparing' && fixStatus !== 'running') return false
          if (statusFilter !== 'running' && fixStatus !== statusFilter) return false
        }
        if (needle !== '') {
          const haystack = `${bug.id}\n${bug.title}\n${bug.analysis}\n${bug.note}`.toLowerCase()
          if (!haystack.includes(needle)) return false
        }
        return true
      })
    }, [bugs, statusFilter, query])

    const counts = data?.counts ?? {}
    const batch = data?.batch ?? { running: false }
    const merge = data?.merge ?? null
    const integration = data?.integration ?? null
    const integrationActive = integration !== null && integration.status === 'active'
    const appliedOnBranch = integration?.appliedCount ?? 0
    const cleanupBeforeIntegrate = bugs.filter(bug => !['idle', 'merged', 'resolved', 'applied'].includes(bug.fix.status)).length
    const canIntegrate = integrationActive && appliedOnBranch > 0 && merge === null && batch.running !== true
      && (counts.preparing ?? 0) + (counts.running ?? 0) === 0
    const repo = data?.repo
    const model = data?.model
    const mergeBug = merge === null ? undefined : bugs.find(bug => bug.key === merge.key)
    const filtersActive = query.trim() !== '' || statusFilter !== 'all'
    const idleVisible = filtered.filter(bug => bug.fix.status === 'idle')
    const idleAll = bugs.filter(bug => bug.fix.status === 'idle')
    const applyableCount = bugs.filter(bug => (bug.fix.status === 'done' || bug.fix.status === 'pending') && bug.fix.commitSha !== '').length

    useEffect(() => {
      if (data === null) return
      const running = data.batch?.running === true
      if (previousBatchRunning.current === true && running === false) {
        setNotice(text(t, 'batch.finished', {
          done: counts.done ?? 0,
          applied: counts.applied ?? 0,
          merged: counts.merged ?? 0,
          question: counts.question ?? 0,
          failed: counts.failed ?? 0,
          pending: counts.pending ?? 0,
          stopped: counts.stopped ?? 0,
        }))
      }
      previousBatchRunning.current = running
    }, [data?.batch?.running, data?.batch?.finishedAt, t, setNotice])

    const settingsVisible = ready === false || settingsOpen
    const openSettings = () => { setSettingsOpen(value => !value) }
    const saveSettings = useCallback(async (next: Record<string, unknown>) => {
      const payload = { ...next }
      delete payload.subagentProvider
      const response = await call(API.settings, payload, t('notice.settingsSaved'))
      if (response !== undefined) setSettingsOpen(false)
    }, [call, t])

    const onRefreshBrief = useCallback(() => {
      if (bugs.length === 0) return
      if (standalone && !briefRefreshConfirm) {
        setBriefRefreshConfirm(true)
        return
      }
      setBriefRefreshConfirm(false)
      void call(API.briefRefresh, {}, t('notice.briefRefreshed'))
    }, [bugs.length, briefRefreshConfirm, call, standalone, t])

    const onStartBatch = useCallback(() => {
      if (!data || !ready) return
      const keys = filtersActive ? idleVisible.map(bug => bug.key) : idleAll.map(bug => bug.key)
      if (keys.length === 0) {
        setActionError(t('batch.none'))
        return
      }
      void call(API.batch, { keys, parallel: settings.parallel }, t('notice.batchStarted'))
    }, [call, data, ready, filtersActive, idleVisible, idleAll, settings.parallel, setActionError, t])

    const onStop = useCallback(() => { void call(API.stop, {}, t('notice.stopped')) }, [call, t])

    const onFix = useCallback((bug: ClientBug) => {
      void call(API.fix, { key: bug.key }, t('notice.started'))
    }, [call, t])

    const onRetry = useCallback((bug: ClientBug) => {
      void call(API.retry, { key: bug.key }, t('notice.retried'))
    }, [call, t])

    const onContinue = useCallback(async (
      bug: ClientBug,
      guidance: string,
      imagesOrSetError: any,
      maybeSetError?: any,
      maybeOnSuccess?: () => void,
    ) => {
      const hasImagesArg = Array.isArray(imagesOrSetError)
      const images = hasImagesArg ? imagesOrSetError : []
      const setGuidanceError = hasImagesArg ? maybeSetError : imagesOrSetError
      const onSuccess = hasImagesArg ? maybeOnSuccess : maybeSetError
      if (guidance.trim() === '' && images.length === 0) {
        setGuidanceError(t('bug.guidanceEmpty'))
        return
      }
      const response = await call(API.continue, { key: bug.key, guidance, images }, t('notice.continuedFix'))
      if (response !== undefined) onSuccess?.()
    }, [call, t])

    const onEditDefect = useCallback(async (
      bug: ClientBug,
      payload: Record<string, unknown>,
      setEditError: (msg: string) => void,
      onSuccess: () => void,
    ) => {
      if (String(payload.title ?? '').trim() === '') {
        setEditError(t('bug.editTitleEmpty'))
        return
      }
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.edit, { key: bug.key, ...payload }, text(t, 'notice.edited', { id }))
      if (response !== undefined) onSuccess?.()
    }, [call, t])

    const onMerge = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.merge, { key: bug.key })
      if (response !== undefined && response.merge === null) setNotice(text(t, 'notice.merged', { id }))
    }, [call, setNotice, t])

    const onDiscard = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.discard, { key: bug.key })
      if (response !== undefined) setNotice(text(t, 'notice.discarded', { id }))
    }, [call, setNotice, t])

    const onMarkFixed = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.markFixed, { key: bug.key })
      if (response !== undefined) setNotice(text(t, 'notice.markedFixed', { id }))
    }, [call, setNotice, t])

    const onDelete = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.delete, { key: bug.key })
      if (response !== undefined) setNotice(text(t, 'notice.deleted', { id }))
    }, [call, setNotice, t])

    const onStopOne = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.stop, { key: bug.key })
      if (response !== undefined) setNotice(text(t, 'notice.stoppedOne', { id }))
    }, [call, setNotice, t])

    const onWithdraw = useCallback(async (bug: ClientBug) => {
      const id = bug.id !== '' ? `#${bug.id}` : bug.key
      const response = await call(API.withdraw, { key: bug.key })
      if (response !== undefined) setNotice(text(t, 'notice.withdrawn', { id }))
    }, [call, setNotice, t])

    const onRetryCleanup = useCallback(async () => {
      await call(API.cleanupRetry, {}, t('notice.cleanupRetried'))
    }, [call, t])

    const onOpenCleanup = useCallback(async (targetPath: string) => {
      await call(API.cleanupOpen, { path: targetPath })
    }, [call])

    const onDismissCleanup = useCallback(async () => {
      await call(API.cleanupDismiss, {}, t('notice.cleanupDismissed'))
    }, [call, t])

    const onOpenDiff = useCallback((bug: ClientBug, file: string) => {
      if (typeof ctx.sidebarRight?.openTab !== 'function') {
        setActionError('右侧栏不可用')
        return
      }
      try {
        ctx.sidebarRight.openTab(DIFF_KIND, {
          params: {
            sessionId,
            cwd: cwd ?? '',
            key: bug.key,
            file,
            bugId: bug.id,
            bugTitle: bug.title,
          },
        })
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error))
      }
    }, [ctx, cwd, sessionId, setActionError])

    const onImportClick = useCallback(() => {
      if (fileInputRef.current !== null) fileInputRef.current.click()
    }, [])

    const onFileChange = useCallback((event: any) => {
      const file = event.target.files !== null && event.target.files.length > 0 ? event.target.files[0] : undefined
      event.target.value = ''
      if (file !== undefined) void importFile(file, importMode)
    }, [importFile, importMode])

    const onImportText = useCallback(async (payload: Record<string, unknown>) => {
      const response = await call(API.importText, payload)
      if (response === undefined) return false
      const id = response.bug?.id !== '' && response.bug?.id !== undefined ? `#${response.bug.id}` : (response.bug?.key ?? '')
      setNotice(text(t, 'notice.textImported', { id }))
      setTextImportOpen(false)
      return true
    }, [call, setNotice, t])

    const onContinueMerge = useCallback(async () => {
      const response = await call(API.mergeContinue, {})
      if (response !== undefined) {
        setNotice(t('notice.continued'))
        void load()
      }
    }, [call, load, setNotice, t])

    const onAbortMerge = useCallback(async () => {
      const response = await call(API.mergeAbort, {})
      if (response !== undefined) {
        setNotice(t('notice.aborted'))
        void load()
      }
    }, [call, load, setNotice, t])

    const onAiResolveMerge = useCallback(async (guidance = '') => {
      setResolvingAi(true)
      try {
        const response = await call(API.mergeAiResolve, { guidance })
        if (response !== undefined) {
          if (response.resolved === true) setNotice(response.message || t('notice.continued'))
          else if (typeof response.message === 'string' && response.message !== '') setActionError(response.message)
          await load()
        }
      } finally {
        setResolvingAi(false)
      }
    }, [call, load, setActionError, setNotice, t])

    const onCancelAiResolve = useCallback(async () => {
      setCancellingAi(true)
      try {
        const response = await call(API.mergeAiCancel, {})
        if (response !== undefined) {
          setNotice(t('notice.aiCancelled'))
          await load()
        }
      } finally {
        setCancellingAi(false)
        setResolvingAi(false)
      }
    }, [call, load, setCancellingAi, setNotice, setResolvingAi, t])

    const onApplyAll = useCallback(async () => {
      const response = await call(API.applyAll, {})
      if (response !== undefined && response.merge === null) {
        setNotice(t('notice.appliedAll'))
      }
    }, [call, setNotice, t])

    const onOpenConflictFile = useCallback((file: string) => {
      if (typeof ctx.sidebarRight?.openTab !== 'function') {
        setActionError('右侧栏不可用')
        return
      }
      try {
        ctx.sidebarRight.openTab(DIFF_KIND, {
          params: {
            sessionId,
            cwd: cwd ?? '',
            conflict: '1',
            file,
          },
        })
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error))
      }
    }, [ctx, cwd, sessionId, setActionError])

    useEffect(() => {
      previousBatchRunning.current = null
    }, [sessionId, cwd])

    useEffect(() => {
      setIntegrateCleanupConfirm(false)
      setResetIntegrationConfirm(false)
      setClearConfirm(false)
      setBriefRefreshConfirm(false)
    }, [sessionId, cwd, integration?.branch, cleanupBeforeIntegrate, canIntegrate])

    const onIntegrate = useCallback(async () => {
      if (cleanupBeforeIntegrate > 0 && !integrateCleanupConfirm) {
        setIntegrateCleanupConfirm(true)
        return
      }
      const response = await call(API.integrate, { confirmCleanup: cleanupBeforeIntegrate > 0 })
      if (response !== undefined) {
        setResetIntegrationConfirm(false)
        setIntegrateCleanupConfirm(false)
        if (response.merge === null) setNotice(t('integration.mergeDone'))
      }
    }, [call, cleanupBeforeIntegrate, integrateCleanupConfirm, setNotice, t])

    const onResetIntegration = useCallback(async () => {
      const response = await call(API.integrationReset, {}, t('integration.resetDone'))
      if (response !== undefined) setResetIntegrationConfirm(false)
    }, [call, t])

    const onClear = useCallback(async () => {
      const response = await call(API.clear, {}, t('notice.cleared'))
      if (response !== undefined) setClearConfirm(false)
    }, [call, t])

    if (typeof cwd !== 'string' || cwd === '') {
      return h('div', { className: 'bf-root', 'data-bugfix-view': 'true' },
        h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), detail: t('empty.cwdUnknown'), t })))
    }

    const header = h('header', { className: 'bf-head' },
      h('div', { className: 'bf-row bf-row--between' },
        h('div', { className: 'bf-row bf-row--tight' },
          h('span', { className: 'bf-title' }, t('page.title')),
          repo !== undefined && h('code', { className: 'bf-code', title: repo.root }, repo.detached ? t('repo.detached') : `${repo.branch} @ ${repo.headShort}`),
          !standalone && settings?.subagentProvider && settings.subagentProvider !== 'spawn'
            ? h('span', { className: 'bf-muted' },
                ` · ${t('settings.subagentProvider')} `,
                h('code', { className: 'bf-code', title: t('settings.subagentProviderHint') }, settings.subagentProvider),
              )
            : (model !== null && model !== undefined && h('span', { className: 'bf-muted' },
                ` · ${t('model.label')} `,
                h('code', { className: 'bf-code', title: `${model.provider}/${model.model}` }, model.model),
              )),
        ),
        h('div', { className: 'bf-row bf-row--tight' },
          ready && h('button', {
            type: 'button',
            className: `bf-btn${settingsOpen ? ' bf-btn--primary' : ''}`,
            disabled: busy,
            onClick: openSettings,
            'aria-expanded': settingsOpen ? 'true' : 'false',
          }, settingsOpen ? t('toolbar.hideSettings') : t('toolbar.settings')),
          h('input', {
            ref: fileInputRef,
            type: 'file',
            accept: '.xlsx,.csv',
            style: { display: 'none' },
            onChange: onFileChange,
            'aria-label': t('toolbar.import'),
          }),
          h('div', { className: 'bf-import-group' },
            h('select', {
              className: 'bf-select bf-select--small',
              value: importMode,
              disabled: busy,
              'aria-label': t('import.mode'),
              title: t('import.mode'),
              onChange: (event: any) => setImportMode(event.target.value === 'append' ? 'append' : 'replace'),
            },
            h('option', { value: 'replace' }, t('import.replace')),
            h('option', { value: 'append' }, t('import.append')),
            ),
            h(Button, { variant: 'soft', disabled: busy || (importMode === 'replace' && batch.running === true), onClick: onImportClick, title: t('toolbar.importHint') }, t('toolbar.import')),
            h(Button, {
              variant: 'soft',
              disabled: busy,
              onClick: () => setTextImportOpen(value => !value),
              title: t('toolbar.importTextHint'),
            }, t('toolbar.importText')),
          ),
          h(Button, { variant: 'ghost', disabled: busy, onClick: () => { void call(API.rescan, {}, t('notice.rescanned')) }, title: t('toolbar.rescan') }, t('toolbar.refresh')),
        ),
      ),
      notice !== '' && h('div', { className: 'bf-toast', role: 'status', 'aria-live': 'polite' }, notice),
      actionError !== '' && h('div', { className: 'bf-banner bf-banner--error', role: 'alert' },
        h('span', { className: 'bf-banner-text' }, `${t('error.title')}：${actionError}`),
        h('button', { type: 'button', className: 'bf-banner-close', onClick: () => setActionError('') }, t('error.dismiss')),
      ),
      snap.error !== '' && data !== null && h('div', { className: 'bf-banner bf-banner--stale' },
        h('span', null, `${t('error.staleTitle')}：${snap.error}`),
        h('button', { type: 'button', className: 'bf-banner-close', onClick: () => { void load() } }, t('error.staleAction')),
      ),
      merge !== null && h(MergeBanner, {
        merge,
        bug: mergeBug,
        t,
        busy,
        resolvingAi: resolvingAi || merge?.aiResolving === true,
        cancellingAi: cancellingAi || merge?.aiCancelling === true,
        onOpenConflictFile,
        onAiResolve: onAiResolveMerge,
        onCancelAi: onCancelAiResolve,
        onContinue: onContinueMerge,
        onAbort: onAbortMerge,
      }),
      settingsVisible && data !== null && h(SettingsPanel, {
        t,
        state: data,
        busy,
        onSave: saveSettings,
        onCancel: ready ? () => setSettingsOpen(false) : undefined,
        onRescan: () => { void call(API.rescan, {}, t('notice.rescanned')) },
        onRefreshBrief,
        briefRefreshConfirm,
        onConfirmBriefRefresh: onRefreshBrief,
        onCancelBriefRefresh: () => setBriefRefreshConfirm(false),
        onCreateShortcut: () => {
          void call(API.shortcut, {}, t('notice.shortcutCreated'))
        },
        incomplete: ready === false,
        standalone,
      }),
      textImportOpen && data !== null && h(TextImportPanel, {
        t,
        busy,
        onSubmit: onImportText,
        onCancel: () => setTextImportOpen(false),
      }),
      integration !== null
        ? h('div', { className: `bf-integration${integrationActive ? ' bf-integration--active' : ''}` },
          h('div', { className: 'bf-row bf-row--between' },
            h('div', { className: 'bf-row bf-row--tight' },
              h('span', { className: 'bf-integration-title' }, t('integration.title')),
              h('code', { className: 'bf-code' }, integration.branch),
              h('span', { className: 'bf-muted' }, `${t('integration.baseLabel')} ${integration.baseBranch}`),
              h('span', { className: 'bf-muted' }, text(t, 'integration.applied', { count: appliedOnBranch })),
              integrationActive && integration.activeBranchExists === false && h('span', { className: 'bf-tag bf-tag--danger' }, t('integration.branchMissing')),
              integration.status === 'merged' && h('span', { className: 'bf-tag bf-tag--success' }, text(t, 'integration.mergedAt', { branch: integration.baseBranch })),
            ),
            h('div', { className: 'bf-row bf-row--tight' },
              canIntegrate && !integrateCleanupConfirm && h(Button, {
                variant: 'soft',
                disabled: busy,
                onClick: onIntegrate,
                title: t('integration.mergeHint'),
              }, t('integration.merge')),
              canIntegrate && integrateCleanupConfirm && h(Button, {
                variant: 'danger',
                disabled: busy,
                onClick: onIntegrate,
              }, t('integration.mergeCleanupConfirm')),
              canIntegrate && integrateCleanupConfirm && h(Button, {
                variant: 'ghost',
                disabled: busy,
                onClick: () => setIntegrateCleanupConfirm(false),
              }, t('integration.mergeCleanupCancel')),
              integrationActive && !resetIntegrationConfirm && h(Button, {
                variant: 'ghost',
                disabled: busy,
                onClick: () => setResetIntegrationConfirm(true),
              }, t('integration.reset')),
              integrationActive && resetIntegrationConfirm && h(Button, {
                variant: 'danger',
                disabled: busy,
                onClick: onResetIntegration,
              }, t('integration.resetConfirm')),
              integrationActive && resetIntegrationConfirm && h(Button, {
                variant: 'ghost',
                onClick: () => setResetIntegrationConfirm(false),
              }, t('integration.resetCancel')),
            ),
          ),
          canIntegrate && integrateCleanupConfirm && h('div', { className: 'bf-muted bf-integration-hint' }, text(t, 'integration.cleanupWarning', { count: cleanupBeforeIntegrate })),
          integrationActive && resetIntegrationConfirm && h('div', { className: 'bf-muted bf-integration-hint' }, t('integration.resetHint')),
        )
        : h('div', { className: 'bf-muted bf-integration-hint' }, t('integration.none')),
      Array.isArray(data?.cleanupWarnings) && data.cleanupWarnings.length > 0 && h('div', { className: 'bf-banner bf-banner--warn', role: 'alert', style: { flexDirection: 'column', alignItems: 'stretch', gap: '6px' } },
        h('div', { className: 'bf-row bf-row--between' },
          h('strong', null, t('cleanup.title')),
          h('div', { className: 'bf-row bf-row--tight' },
            h(Button, { variant: 'primary', disabled: busy, onClick: onRetryCleanup }, t('cleanup.retry')),
            h(Button, { variant: 'ghost', disabled: busy, onClick: onDismissCleanup }, t('cleanup.dismiss')),
          ),
        ),
        h('div', { className: 'bf-muted' }, t('cleanup.hint')),
        data.cleanupWarnings.map((item, idx) => h('div', { key: item.path || item.branch || idx, className: 'bf-row bf-row--between', style: { gap: '8px', flexWrap: 'wrap' } },
          h('div', { className: 'bf-row bf-row--tight', style: { minWidth: 0, flex: '1 1 auto' } },
            item.path !== '' && h('code', { className: 'bf-code bf-break' }, item.path),
            item.branch !== '' && h('code', { className: 'bf-code' }, item.branch),
            item.reason !== '' && h('span', { className: 'bf-muted' }, item.reason),
          ),
          item.path !== '' && h(Button, { variant: 'ghost', disabled: busy, onClick: () => onOpenCleanup(item.path) }, t('cleanup.open')),
        )),
      ),
      h('div', { className: 'bf-row bf-row--between bf-filters' },
        h('div', { className: 'bf-row bf-row--tight' },
          h('button', {
            type: 'button',
            className: 'bf-btn bf-btn--primary',
            disabled: busy || !ready || batch.running === true || idleVisible.length === 0,
            title: !ready ? t('setup.title') : (idleVisible.length === 0 ? t('batch.none') : (batch.running === true ? t('batch.hint') : t('batch.startHint'))),
            onClick: onStartBatch,
          }, text(t, filtersActive ? 'batch.scopeFiltered' : 'batch.scopeAll', { count: idleVisible.length })),
          ((counts.preparing ?? 0) + (counts.running ?? 0) > 0 || batch.running === true) && h(Button, { variant: 'danger-solid', onClick: onStop }, t('action.stop')),
          applyableCount > 0 && merge === null && batch.running !== true && (counts.preparing ?? 0) + (counts.running ?? 0) === 0 && h(Button, {
            disabled: busy || !ready,
            onClick: onApplyAll,
            title: t('action.applyToBranchHint'),
          }, text(t, 'action.applyAll', { count: applyableCount })),
          bugs.length > 0 && !clearConfirm && h(Button, {
            variant: 'ghost',
            disabled: busy || batch.running === true || (counts.preparing ?? 0) + (counts.running ?? 0) > 0 || merge !== null,
            onClick: () => setClearConfirm(true),
          }, t('action.clear')),
          bugs.length > 0 && clearConfirm && h(Button, {
            variant: 'danger',
            disabled: busy,
            onClick: onClear,
          }, t('action.clearConfirm')),
          bugs.length > 0 && clearConfirm && h(Button, {
            variant: 'ghost',
            onClick: () => setClearConfirm(false),
          }, t('action.clearCancel')),
          (counts.done ?? 0) > 0 && !ready && h('span', { className: 'bf-muted' }, t('setup.title')),
        ),
        h('div', { className: 'bf-row bf-row--tight' },
          h('input', {
            className: 'bf-search',
            type: 'search',
            value: query,
            placeholder: t('search.placeholder'),
            'aria-label': t('search.placeholder'),
            onChange: (event: any) => setQuery(event.target.value),
          }),
          h('select', {
            className: 'bf-select bf-select--small',
            value: statusFilter,
            onChange: (event: any) => setStatusFilter(event.target.value),
            'aria-label': t('filter.status'),
          },
          h('option', { value: 'all' }, t('filter.all')),
          h('option', { value: 'idle' }, t('filter.pending')),
          h('option', { value: 'running' }, t('filter.running')),
          h('option', { value: 'question' }, t('filter.question')),
          h('option', { value: 'done' }, t('filter.done')),
          h('option', { value: 'applied' }, t('filter.applied')),
          h('option', { value: 'merged' }, t('filter.merged')),
          h('option', { value: 'resolved' }, t('filter.resolved')),
          h('option', { value: 'pending' }, t('filter.pendingApply')),
          h('option', { value: 'conflict' }, t('filter.conflict')),
          h('option', { value: 'failed' }, t('filter.failed')),
          h('option', { value: 'stopped' }, t('filter.stopped')),
          ),
        ),
      ),
      h('div', { className: 'bf-row bf-row--tight bf-counts' },
        ['idle', 'running', 'question', 'done', 'applied', 'merged', 'resolved', 'pending', 'conflict', 'failed', 'stopped'].map(status => {
          const count = status === 'running' ? (counts.running ?? 0) + (counts.preparing ?? 0) : (counts[status] ?? 0)
          return count > 0
            ? h('button', {
              key: status,
              type: 'button',
              className: `bf-count bf-count--${status}`,
              onClick: () => setStatusFilter(status === 'running' ? 'running' : status),
              title: t(STATUS_META[status].key),
            }, text(t, `counts.${status}`, { count }))
            : null
        }),
        !ready && h('span', { className: 'bf-muted' }, t('settings.required')),
      ),
      batch.running === true && h('div', { className: 'bf-progress' },
        h('div', { className: 'bf-progress-text' }, text(t, 'batch.running', {
          done: batch.done ?? 0,
          total: batch.total ?? 0,
          parallel: settings.parallel ?? 1,
        })),
        h('div', { className: 'bf-progress-bar' }, h('div', {
          className: 'bf-progress-fill',
          style: { width: `${Math.min(100, Math.round(((batch.done ?? 0) / Math.max(1, batch.total ?? 0)) * 100))}%` },
        })),
        h('div', { className: 'bf-muted bf-progress-hint' }, t('batch.hint')),
      ),
    )

    let body: any
    if (snap.status === 'loading' && data === null) {
      body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), t }))
    } else if (snap.status === 'error' && data === null) {
      const notGit = /不是 Git 仓库|not a git repository|not-git-repository/i.test(snap.error)
      body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
        title: notGit ? t('empty.notGitTitle') : t('empty.errorTitle'),
        detail: notGit ? t('empty.notGitDetail') : snap.error,
        cwd,
        t,
      }))
    } else if (bugs.length === 0) {
      body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
        title: t('empty.noBugs'),
        detail: t('empty.noBugsDetail'),
        cwd,
        t,
      }))
    } else if (filtered.length === 0) {
      body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.noMatch'), cwd, t }))
    } else {
      body = h('div', { className: 'bf-scroll' }, h('div', { className: 'bf-list' },
        filtered.map(bug => h(BugBlock, {
          key: bug.key,
          bug,
          t,
          busy,
          ready,
          settings,
          integrationActive,
          sessionId,
          cwd,
          onFix,
          onStopOne,
          onRetry,
          onMerge,
          onDiscard,
          onMarkFixed,
          onDelete,
          onWithdraw,
          onOpenDiff,
          onContinue,
          onEditDefect,
        })),
      ))
    }

    return h('div', { className: 'bf-root', 'data-bugfix-view': 'true' }, header, body)
  }
}
