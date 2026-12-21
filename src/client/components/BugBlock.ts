import { API, FILE_DISPLAY_LIMIT, STARTABLE, STATUS_META } from '../constants.js'
import { useTick } from '../hooks.js'
import { h, useEffect, useRef, useState } from '../react.js'
import type { ClientBug, ClipboardImage, TranslateFn } from '../types.js'
import { duration, queryString, readClipboardImages, text } from '../utils.js'
import { Button, StatusBadge, Tag } from './primitives.js'

export interface BugBlockProps {
  bug: ClientBug
  t: TranslateFn
  busy: boolean
  ready: boolean
  settings: { verify?: boolean; autoApply?: boolean }
  integrationActive: boolean
  sessionId: string
  cwd: string
  onFix: (bug: ClientBug) => void
  onStopOne: (bug: ClientBug) => void
  onRetry: (bug: ClientBug) => void
  onMerge: (bug: ClientBug) => void
  onDiscard: (bug: ClientBug) => void
  onMarkFixed: (bug: ClientBug) => void
  onDelete: (bug: ClientBug) => void
  onWithdraw: (bug: ClientBug) => void
  onOpenDiff: (bug: ClientBug, file: string) => void
  onContinue: (
    bug: ClientBug,
    guidance: string,
    imagesOrSetError: any,
    maybeSetError?: any,
    maybeOnSuccess?: () => void,
  ) => void
  onEditDefect: (
    bug: ClientBug,
    payload: Record<string, unknown>,
    setEditError: (msg: string) => void,
    onSuccess: () => void,
  ) => void
}

export function BugBlock({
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
}: BugBlockProps) {
  const fix = bug.fix
  const status = fix.status
  const isHandled = status === 'applied' || status === 'merged' || status === 'discarded' || status === 'resolved'
  const [collapsed, setCollapsed] = useState(() => isHandled)
  const previousStatus = useRef(status)
  useEffect(() => {
    const wasHandled = previousStatus.current === 'applied' || previousStatus.current === 'merged' || previousStatus.current === 'discarded' || previousStatus.current === 'resolved'
    if (!wasHandled && isHandled) setCollapsed(true)
    else if (wasHandled && !isHandled) setCollapsed(false)
    previousStatus.current = status
  }, [status, isHandled])
  const [expanded, setExpanded] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editTitle, setEditTitle] = useState(bug.title)
  const [editAnalysis, setEditAnalysis] = useState(bug.analysis)
  const [editAddImages, setEditAddImages] = useState<ClipboardImage[]>([])
  const [editRemoveImages, setEditRemoveImages] = useState<string[]>([])
  const [editError, setEditError] = useState('')
  const [liveData, setLiveData] = useState<any>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [confirmWithdraw, setConfirmWithdraw] = useState(false)
  const [guidance, setGuidance] = useState('')
  const [guidanceImages, setGuidanceImages] = useState<ClipboardImage[]>([])
  const [guidanceError, setGuidanceError] = useState('')
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const running = status === 'preparing' || status === 'running'
  const now = useTick(running)
  useEffect(() => {
    setLiveData(null)
    if (!running || collapsed || typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') {
      return undefined
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let activeController: AbortController | undefined
    const fetchActivity = async () => {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      try {
        const response = await fetch(`${API.activity}?${queryString({ sessionId, cwd, key: bug.key })}`, {
          signal: controller.signal,
        })
        const payload = await response.json()
        if (!cancelled && !controller.signal.aborted && response.ok && payload?.ok === true) {
          setLiveData(payload)
        }
      } catch {
        // Best-effort live polling.
      } finally {
        if (!cancelled) {
          timer = setTimeout(() => { void fetchActivity() }, 2000)
        }
      }
    }
    void fetchActivity()
    return () => {
      cancelled = true
      activeController?.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [collapsed, running, sessionId, cwd, bug.key])
  const meta = STATUS_META[status] ?? STATUS_META.idle
  const id = bug.id !== '' ? `#${bug.id}` : t('bug.noId')
  const hasChanges = (Array.isArray(fix.files) && fix.files.length > 0) || fix.commitSha !== ''
  const canStart = STARTABLE.has(status) && !busy
  const canEditDefect = (status === 'idle' || status === 'stopped' || status === 'failed') && !busy
  const canApply = (status === 'done' || status === 'pending') && fix.commitSha !== '' && !busy
  const canRetry = (status === 'question' || status === 'failed' || status === 'stopped'
    || (status === 'merged' && integrationActive !== true)) && !busy
  const canDiscard = (status === 'done' || status === 'question' || status === 'failed' || status === 'stopped' || status === 'pending') && !busy
  const canMarkFixed = (status === 'idle' || status === 'stopped' || status === 'failed' || status === 'question') && !busy
  const canDelete = !running && status !== 'applied' && status !== 'conflict' && !busy
  const canWithdraw = status === 'applied' && integrationActive === true && !busy
  const canFeedback = (status === 'done' || status === 'pending' || status === 'failed' || status === 'stopped' || (status === 'applied' && integrationActive === true)) && !busy
  const files = Array.isArray(fix.files) ? fix.files : []
  const shownFiles = files.slice(0, FILE_DISPLAY_LIMIT)
  const diffAvailable = fix.baseSha !== '' && (fix.commitSha !== '' || fix.worktree !== '')
  const headingId = `bf-bug-${bug.key}-title`
  const verifyOn = settings.verify === true && (fix.verificationVerdict === 'pass' || fix.verificationVerdict === 'fail' || fix.verification !== '')
  const showApplyHint = status === 'done' && settings.autoApply === false
  const guidanceHistory = Array.isArray(fix.guidance) ? fix.guidance : []
  if (collapsed) {
    return h('article', { className: `bf-bug bf-bug--${meta.tone} bf-bug--compact`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
      h('div', {
        className: 'bf-row bf-row--between bf-bug-compact-row bf-bug-toggle',
        role: 'button',
        tabIndex: 0,
        'aria-expanded': 'false',
        title: t('action.expand'),
        onClick: () => setCollapsed(false),
        onKeyDown: (event: any) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setCollapsed(false)
          }
        },
      },
      h('div', { className: 'bf-bug-compact-main' },
        h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▸'),
        h('span', { className: 'bf-bug-id', title: bug.key }, id),
        h(StatusBadge, { status, t }),
        h('span', { id: headingId, className: 'bf-bug-title--compact', title: bug.title }, bug.title),
      ),
      files.length > 0 && h('div', { className: 'bf-row bf-row--tight bf-bug-actions', onClick: (event: any) => event.stopPropagation() },
        h('span', { className: 'bf-muted' }, text(t, 'bug.filesCount', { count: files.length })),
      ),
      ),
    )
  }
  return h('article', { className: `bf-bug bf-bug--${meta.tone}`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
    h('header', {
      className: 'bf-bug-head bf-bug-toggle',
      role: 'button',
      tabIndex: 0,
      'aria-expanded': 'true',
      title: t('action.collapse'),
      onClick: () => setCollapsed(true),
      onKeyDown: (event: any) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setCollapsed(true)
        }
      },
    },
    h('div', { className: 'bf-bug-titleline' },
      h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▾'),
      h('span', { className: 'bf-bug-id', title: bug.key }, id),
      h(StatusBadge, { status, t }),
      verifyOn && h(Tag, {
        tone: fix.verificationVerdict === 'fail' ? 'danger' : (fix.verificationVerdict === 'pass' ? 'success' : 'muted'),
      }, t(fix.verificationVerdict === 'pass' ? 'bug.verificationPass' : (fix.verificationVerdict === 'fail' ? 'bug.verificationFail' : 'bug.verificationNone'))),
      running && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.elapsed', { time: duration(now - (fix.startedAt || now)) })),
      fix.attempt > 1 && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.attempt', { count: fix.attempt })),
    ),
    h('div', { className: 'bf-row bf-bug-actions', onClick: (event: any) => event.stopPropagation() },
      running && h(Button, {
        variant: 'danger',
        disabled: busy,
        onClick: () => onStopOne(bug),
        ariaLabel: `${t('action.stop')} ${id}`,
      }, t('action.stop')),
      canStart && h(Button, {
        variant: 'soft',
        disabled: !ready || busy,
        onClick: () => onFix(bug),
        ariaLabel: `${t('action.fix')} ${id}`,
        title: ready ? t('action.fix') : t('setup.title'),
      }, t('action.fix')),
      canEditDefect && h(Button, {
        variant: editOpen ? 'primary' : 'ghost',
        disabled: busy,
        onClick: () => {
          if (!editOpen) {
            setEditTitle(bug.title)
            setEditAnalysis(bug.analysis)
            setEditAddImages([])
            setEditRemoveImages([])
          }
          setEditOpen(value => !value)
          setEditError('')
        },
        ariaLabel: `${t('action.editDesc')} ${id}`,
      }, t('action.editDesc')),
      canApply && h(Button, {
        onClick: () => onMerge(bug),
        title: t('action.applyToBranchHint'),
        ariaLabel: `${t('action.applyToBranch')} ${id}`,
      }, t('action.applyToBranch')),
      canFeedback && h(Button, {
        variant: feedbackOpen ? 'primary' : 'ghost',
        onClick: () => {
          setFeedbackOpen(value => !value)
          setGuidanceError('')
        },
        title: t(status === 'applied' ? 'action.feedbackAppliedHint' : 'action.feedbackHint'),
        ariaLabel: `${t('action.feedback')} ${id}`,
      }, t('action.feedback')),
      canRetry && !confirmRetry && h(Button, {
        variant: 'ghost',
        onClick: () => setConfirmRetry(true),
        ariaLabel: `${t('action.retry')} ${id}`,
      }, t('action.retry')),
      canRetry && confirmRetry && h(Button, {
        variant: 'danger',
        onClick: () => {
          setConfirmRetry(false)
          onRetry(bug)
        },
        title: hasChanges ? t('action.retryHintChanges') : undefined,
      }, t('action.retryConfirm')),
      canRetry && confirmRetry && h(Button, { variant: 'ghost', onClick: () => setConfirmRetry(false) }, t('action.retryCancel')),
      canDiscard && !confirmDiscard && h(Button, {
        variant: 'ghost',
        onClick: () => setConfirmDiscard(true),
        ariaLabel: `${t('action.discard')} ${id}`,
      }, t('action.discard')),
      canDiscard && confirmDiscard && h(Button, {
        variant: 'danger',
        onClick: () => {
          setConfirmDiscard(false)
          onDiscard(bug)
        },
      }, t('action.confirmDiscard')),
      canDiscard && confirmDiscard && h(Button, { variant: 'ghost', onClick: () => setConfirmDiscard(false) }, t('action.cancelDiscard')),
      canMarkFixed && h(Button, {
        variant: 'ghost',
        onClick: () => onMarkFixed(bug),
        ariaLabel: `${t('action.markFixed')} ${id}`,
      }, t('action.markFixed')),
      canDelete && !confirmDelete && h(Button, {
        variant: 'ghost',
        onClick: () => setConfirmDelete(true),
        ariaLabel: `${t('action.delete')} ${id}`,
      }, t('action.delete')),
      canDelete && confirmDelete && h(Button, {
        variant: 'danger',
        onClick: () => {
          setConfirmDelete(false)
          onDelete(bug)
        },
      }, t('action.confirmDelete')),
      canDelete && confirmDelete && h(Button, { variant: 'ghost', onClick: () => setConfirmDelete(false) }, t('action.cancelDelete')),
      canWithdraw && !confirmWithdraw && h(Button, {
        variant: 'ghost',
        title: t('action.withdrawHint'),
        onClick: () => setConfirmWithdraw(true),
        ariaLabel: `${t('action.withdraw')} ${id}`,
      }, t('action.withdraw')),
      canWithdraw && confirmWithdraw && h(Button, {
        variant: 'danger',
        onClick: () => {
          setConfirmWithdraw(false)
          onWithdraw(bug)
        },
      }, t('action.withdrawConfirm')),
      canWithdraw && confirmWithdraw && h(Button, { variant: 'ghost', onClick: () => setConfirmWithdraw(false) }, t('action.withdrawCancel')),
    ),
    ),
    h('h3', { id: headingId, className: 'bf-bug-title', title: bug.title }, bug.title),
    (bug.registeredAt !== '' || fix.baseBranch !== '') && h('div', { className: 'bf-bug-meta' },
      bug.registeredAt !== '' && h('span', null, `${t('bug.registeredAt')} ${bug.registeredAt}`),
      fix.baseBranch !== '' && h('span', null, `${t('bug.baseBranch')} ${fix.baseBranch}`),
    ),
    (fix.cause || fix.change || fix.summary !== '') && h('div', { className: 'bf-bug-summary' },
      (fix.cause || fix.change)
        ? h('div', { className: 'bf-bug-brief' },
            fix.cause && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.cause')}：`), h('span', null, fix.cause)),
            (fix.change || fix.summary) && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.change')}：`), h('span', null, fix.change || fix.summary)),
          )
        : fix.summary,
    ),
    Array.isArray(fix.attachments) && fix.attachments.length > 0 && !editOpen && h('div', { className: 'bf-thumbs' },
      fix.attachments.map((att, idx) => h('div', { key: att.path || idx, className: 'bf-thumb' },
        h('img', {
          className: 'bf-thumb-img',
          src: `${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`,
          alt: att.name,
          title: att.name,
        }),
      )),
    ),
    canEditDefect && editOpen && h('div', { className: 'bf-detail', role: 'group', 'aria-label': t('action.editDesc') },
      h('label', { className: 'bf-field' },
        h('span', { className: 'bf-field-label' }, t('bug.editTitleLabel')),
        h('input', {
          className: 'bf-search',
          style: { width: '100%', boxSizing: 'border-box' },
          type: 'text',
          value: editTitle,
          disabled: busy,
          onChange: (event: any) => {
            setEditTitle(event.target.value)
            setEditError('')
          },
        }),
      ),
      h('label', { className: 'bf-field' },
        h('span', { className: 'bf-field-label' }, t('bug.editAnalysisLabel')),
        h('textarea', {
          className: 'bf-textarea',
          rows: 3,
          value: editAnalysis,
          placeholder: t('bug.appendDescPlaceholder'),
          disabled: busy,
          onPaste: async (event: any) => {
            const keptCount = (Array.isArray(fix.attachments) ? fix.attachments.filter(a => !editRemoveImages.includes(a.path)).length : 0) + editAddImages.length
            const added = await readClipboardImages(event, keptCount)
            if (added.length > 0) setEditAddImages(prev => [...prev, ...added])
          },
          onChange: (event: any) => {
            setEditAnalysis(event.target.value)
            setEditError('')
          },
        }),
      ),
      ((Array.isArray(fix.attachments) && fix.attachments.some(a => !editRemoveImages.includes(a.path))) || editAddImages.length > 0) && h('div', { className: 'bf-thumbs' },
        (fix.attachments ?? []).filter(a => !editRemoveImages.includes(a.path)).map(att => h('div', { key: att.path, className: 'bf-thumb' },
          h('img', { className: 'bf-thumb-img', src: `${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`, alt: att.name }),
          h('button', {
            type: 'button',
            className: 'bf-thumb-remove',
            onClick: () => setEditRemoveImages(prev => [...prev, att.path]),
          }, '×'),
        )),
        editAddImages.map((img, idx) => h('div', { key: `new-${idx}`, className: 'bf-thumb' },
          h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
          h('button', {
            type: 'button',
            className: 'bf-thumb-remove',
            onClick: () => setEditAddImages(prev => prev.filter((_, i) => i !== idx)),
          }, '×'),
        )),
      ),
      editError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, editError),
      h('div', { className: 'bf-row' },
        h(Button, {
          variant: 'primary',
          disabled: busy,
          onClick: () => onEditDefect(bug, {
            title: editTitle,
            analysis: editAnalysis,
            addImages: editAddImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
            removeImages: editRemoveImages,
          }, setEditError, () => {
            setEditAddImages([])
            setEditRemoveImages([])
            setEditOpen(false)
          }),
        }, t('action.editDescSave')),
        h(Button, {
          variant: 'ghost',
          disabled: busy,
          onClick: () => {
            setEditOpen(false)
            setEditError('')
          },
        }, t('action.cancelDiscard')),
      ),
    ),
    running && h('div', { className: 'bf-detail', role: 'region', 'aria-label': t('bug.liveTitle') },
      h('div', { className: 'bf-row bf-row--between' },
        h('span', { className: 'bf-settings-title' }, t('bug.liveTitle')),
        (liveData?.childSessionId || fix.childSessionId) !== '' && h('code', { className: 'bf-code' }, liveData?.childSessionId || fix.childSessionId),
      ),
      h('div', { className: 'bf-muted' }, status === 'preparing' ? t('bug.livePhasePreparing') : t('bug.livePhaseRunning')),
      (Array.isArray(liveData?.files) && liveData.files.length > 0)
        ? h('div', { className: 'bf-file-list' }, liveData.files.slice(0, FILE_DISPLAY_LIMIT).map((file: any) => h('button', {
          key: file.path,
          type: 'button',
          className: 'bf-file',
          title: file.path,
          onClick: () => onOpenDiff(bug, file.path),
        },
        h('span', { className: 'bf-file-path' }, file.display),
        h('span', { className: 'bf-file-add' }, `+${file.added}`),
        h('span', { className: 'bf-file-del' }, `-${file.deleted}`),
        )))
        : h('div', { className: 'bf-muted' }, t('bug.liveNoChanges')),
      h('div', { className: 'bf-guidance', style: { marginTop: '6px' } },
        h('textarea', {
          className: 'bf-textarea',
          rows: 2,
          value: guidance,
          placeholder: t('bug.liveSteerPlaceholder'),
          disabled: busy,
          'aria-label': t('bug.guidanceTitle'),
          onChange: (event: any) => {
            setGuidance(event.target.value)
            setGuidanceError('')
          },
        }),
        guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
        h('div', { className: 'bf-row' },
          h(Button, {
            variant: 'primary',
            disabled: busy,
            onClick: () => onContinue(bug, guidance, setGuidanceError, () => setGuidance('')),
          }, t('action.steer')),
        ),
      ),
    ),
    (status === 'question' || (canFeedback && feedbackOpen)) && h('div', {
      className: 'bf-question',
      role: 'group',
      'aria-label': t(status === 'question' ? 'bug.questionTitle' : 'bug.feedbackTitle'),
    },
      status === 'question' && h('div', { className: 'bf-question-title' }, t('bug.questionTitle')),
      status === 'question' && h('div', { className: 'bf-question-body bf-pre' }, fix.detail === '' ? '（AI 没有提供疑问说明）' : fix.detail),
      h('label', { className: 'bf-guidance' },
        h('span', { className: 'bf-field-label' }, t(status === 'question' ? 'bug.guidanceTitle' : 'bug.feedbackTitle')),
        h('textarea', {
          className: 'bf-textarea',
          rows: 3,
          value: guidance,
          placeholder: t(status === 'question' ? 'bug.guidancePlaceholder' : 'bug.feedbackPlaceholder'),
          disabled: busy,
          'aria-label': t(status === 'question' ? 'bug.guidanceTitle' : 'bug.feedbackTitle'),
          onPaste: async (event: any) => {
            const existingCount = Array.isArray(fix.attachments) ? fix.attachments.length : 0
            const added = await readClipboardImages(event, existingCount + guidanceImages.length)
            if (added.length > 0) {
              setGuidanceImages(prev => [...prev, ...added])
              setGuidanceError('')
            }
          },
          onChange: (event: any) => {
            setGuidance(event.target.value)
            setGuidanceError('')
          },
        }),
      ),
      guidanceImages.length > 0 && h('div', { className: 'bf-thumbs' },
        guidanceImages.map((img, idx) => h('div', { key: `g-${idx}`, className: 'bf-thumb' },
          h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
          h('button', {
            type: 'button',
            className: 'bf-thumb-remove',
            onClick: () => setGuidanceImages(prev => prev.filter((_, i) => i !== idx)),
          }, '×'),
        )),
      ),
      guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
      h('div', { className: 'bf-row bf-row--between' },
        h('div', { className: 'bf-muted' }, t('action.continueHint')),
        h('div', { className: 'bf-row' },
          status !== 'question' && h(Button, {
            variant: 'ghost',
            disabled: busy,
            onClick: () => {
              setFeedbackOpen(false)
              setGuidanceError('')
            },
          }, t('action.feedbackCancel')),
          h(Button, {
            variant: 'primary',
            disabled: busy,
            onClick: () => onContinue(
              bug,
              guidance,
              guidanceImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
              setGuidanceError,
              () => {
                setGuidance('')
                setGuidanceImages([])
                setFeedbackOpen(false)
              },
            ),
          }, t(status === 'question' ? 'action.continue' : (status === 'applied' ? 'action.feedbackAppliedSubmit' : 'action.feedbackSubmit'))),
        ),
      ),
    ),
    (status === 'failed' || status === 'stopped' || status === 'pending' || status === 'conflict') && (fix.error !== '' || fix.detail !== '') && h('div', {
      className: `bf-bug-note bf-bug-note--${meta.tone}`,
    }, fix.error !== '' ? fix.error : fix.detail),
    status === 'conflict' && h('div', { className: 'bf-muted' }, t('merge.title')),
    showApplyHint && h('div', { className: 'bf-muted' }, t('bug.autoApplyOff')),
    files.length > 0 && h('div', { className: 'bf-files' },
      h('div', { className: 'bf-files-head' },
        h('span', { className: 'bf-muted' }, `${t('bug.files')} · ${text(t, 'bug.filesCount', { count: files.length })}`),
        files.length > FILE_DISPLAY_LIMIT && h('span', { className: 'bf-muted' }, text(t, 'bug.filesTruncated', { shown: FILE_DISPLAY_LIMIT, count: files.length })),
        diffAvailable && h('span', { className: 'bf-muted' }, t('bug.diffHint')),
      ),
      h('div', { className: 'bf-file-list' }, shownFiles.map(file => h('button', {
        key: file.path,
        type: 'button',
        className: 'bf-file',
        title: diffAvailable ? file.path : t('diff.missing'),
        disabled: !diffAvailable,
        onClick: () => onOpenDiff(bug, file.path),
      },
      h('span', { className: 'bf-file-path' }, file.display),
      h('span', { className: 'bf-file-add' }, `+${file.added}`),
      h('span', { className: 'bf-file-del' }, `-${file.deleted}`),
      ))),
    ),
    h('button', {
      type: 'button',
      className: 'bf-detail-toggle',
      onClick: () => setExpanded(value => !value),
      'aria-expanded': expanded ? 'true' : 'false',
      'aria-controls': `bf-bug-${bug.key}-detail`,
    }, expanded ? t('action.hideDetail') : t('action.detail')),
    expanded && h('div', { className: 'bf-detail', id: `bf-bug-${bug.key}-detail` },
      fix.detail !== '' && status !== 'question' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.detailTitle')), h('div', { className: 'bf-detail-value bf-pre' }, fix.detail)),
      status === 'failed' && fix.error !== '' && fix.error !== fix.detail && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.errorTitle')), h('div', { className: 'bf-detail-value bf-pre' }, fix.error)),
      fix.verification !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.verification')), h('div', { className: 'bf-detail-value bf-pre' }, fix.verification)),
      bug.note !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.note')), h('div', { className: 'bf-detail-value bf-pre' }, bug.note)),
      guidanceHistory.length > 0 && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.guidanceTitle')), h('div', { className: 'bf-detail-value' },
        guidanceHistory.map((item, index) => h('div', { key: index, className: 'bf-pre' }, `• ${item.text}`)),
      )),
      fix.branch !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.branch')), h('code', { className: 'bf-code' }, fix.branch)),
      fix.baseBranch !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.baseBranch')), h('code', { className: 'bf-code' }, fix.baseBranch)),
      fix.baseSha !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.base')), h('code', { className: 'bf-code' }, fix.baseSha.slice(0, 12))),
      fix.commitSha !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.commit')), h('code', { className: 'bf-code' }, fix.commitSha.slice(0, 12))),
      fix.appliedBy !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.appliedBy')), h('div', null, t(fix.appliedBy === 'auto' ? 'bug.appliedAuto' : 'bug.appliedManual'))),
      (fix.worktree !== '' || fix.startedAt > 0 || fix.attempt > 0) && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.worktree')),
        fix.worktree === ''
          ? h('span', { className: 'bf-muted' }, t('bug.worktreeCleaned'))
          : h('code', { className: 'bf-code bf-break' }, fix.worktree)),
      fix.childSessionId !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.child')), h('code', { className: 'bf-code' }, fix.childSessionId)),
      /^https?:\/\//i.test(bug.url) && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.link')), h('a', { className: 'bf-link', href: bug.url, target: '_blank', rel: 'noreferrer' }, bug.url)),
      (bug.attachmentDir ?? '') !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.attachmentDir')), h('span', { className: 'bf-detail-value bf-mono' }, bug.attachmentDir)),
      bug.analysis !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.analysis')), h('div', { className: 'bf-detail-value' }, bug.analysis)),
    ),
  )
}
