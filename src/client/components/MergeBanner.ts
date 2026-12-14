import { h, useState } from '../react.js'
import type { ClientBug, TranslateFn } from '../types.js'
import { text } from '../utils.js'

export interface MergeBannerProps {
  merge: { kind: string; key: string; dir: string; branch: string; files: string[]; message: string }
  bug: ClientBug | undefined
  t: TranslateFn
  busy: boolean
  resolvingAi: boolean
  cancellingAi: boolean
  onOpenConflictFile: (file: string) => void
  onAiResolve: (guidance: string) => void
  onCancelAi: () => void
  onContinue: () => void
  onAbort: () => void
}

export function MergeBanner({
  merge,
  bug,
  t,
  busy,
  resolvingAi,
  cancellingAi,
  onOpenConflictFile,
  onAiResolve,
  onCancelAi,
  onContinue,
  onAbort,
}: MergeBannerProps) {
  const [showAllFiles, setShowAllFiles] = useState(false)
  const [showMessage, setShowMessage] = useState(false)
  const [guidance, setGuidance] = useState('')
  const integrationMerge = merge.kind === 'integration-merge'
  const id = bug !== undefined && bug.id !== '' ? `#${bug.id}` : merge.key
  const files = Array.isArray(merge.files) ? merge.files : []
  const previewLimit = 6
  const visibleFiles = showAllFiles ? files : files.slice(0, previewLimit)
  return h('div', { className: 'bf-banner bf-banner--warn', role: 'alert' },
    h('div', { className: 'bf-row bf-row--between' },
      h('div', { className: 'bf-banner-title' }, t(integrationMerge ? 'integration.mergeConflictTitle' : 'merge.title')),
      merge.message !== '' && h('button', {
        type: 'button',
        className: 'bf-detail-toggle',
        onClick: () => setShowMessage(value => !value),
      }, t(showMessage ? 'merge.hideMessage' : 'merge.showMessage')),
    ),
    h('div', { className: 'bf-banner-text' }, integrationMerge
      ? text(t, 'integration.mergeConflictDetail', { branch: merge.branch })
      : text(t, 'merge.detail', { id, branch: merge.branch })),
    h('div', { className: 'bf-banner-line' },
      h('span', { className: 'bf-muted' }, `${t('merge.dir')}：`),
      h('code', { className: 'bf-code bf-break' }, merge.dir),
    ),
    files.length > 0 && h('div', { className: 'bf-banner-files-wrap' },
      h('div', { className: 'bf-row bf-row--tight' },
        h('span', { className: 'bf-muted' }, text(t, 'merge.filesCount', { count: files.length })),
        files.length > previewLimit && h('button', {
          type: 'button',
          className: 'bf-detail-toggle',
          onClick: () => setShowAllFiles(value => !value),
        }, showAllFiles ? t('merge.hideExtraFiles') : text(t, 'merge.showAllFiles', { count: files.length })),
      ),
      h('div', { className: `bf-banner-files${showAllFiles ? ' bf-banner-files--scroll' : ''}` },
        visibleFiles.map(file => h('button', {
          key: file,
          type: 'button',
          className: 'bf-file-chip',
          title: file,
          onClick: () => onOpenConflictFile(file),
        }, file)),
      ),
    ),
    showMessage && merge.message !== '' && h('pre', { className: 'bf-banner-pre' }, merge.message),
    h('textarea', {
      className: 'bf-textarea',
      rows: 2,
      placeholder: t('merge.aiGuidancePlaceholder'),
      value: guidance,
      disabled: busy || resolvingAi,
      onChange: (event: any) => setGuidance(event.target.value),
    }),
    h('div', { className: 'bf-row' },
      resolvingAi
        ? h('button', { type: 'button', className: 'bf-btn bf-btn--danger', disabled: cancellingAi, onClick: onCancelAi },
            cancellingAi ? t('merge.aiCancelling') : t('merge.aiCancel'))
        : h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: () => onAiResolve(guidance) }, t('merge.aiResolve')),
      h('button', { type: 'button', className: 'bf-btn', disabled: busy || resolvingAi, onClick: onContinue }, t('merge.continue')),
      h('button', { type: 'button', className: 'bf-btn bf-btn--danger', disabled: busy || resolvingAi, onClick: onAbort }, t('merge.abort')),
    ),
  )
}
