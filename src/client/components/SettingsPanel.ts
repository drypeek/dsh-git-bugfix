import { h, useEffect, useMemo, useState } from '../react.js'
import type { ClientState, TranslateFn } from '../types.js'
import { text } from '../utils.js'

export interface SettingsPanelProps {
  t: TranslateFn
  state: ClientState
  busy: boolean
  onSave: (next: Record<string, unknown>) => void
  onCancel?: () => void
  onRescan?: () => void
  onRefreshBrief?: () => void
  onCreateShortcut?: () => void
  incomplete: boolean
}

const VALID_PROVIDERS = new Set(['spawn', 'opencode', 'codex', 'agy', 'claude'])

export function SettingsPanel({ t, state, busy, onSave, onCancel, onRescan, onRefreshBrief, onCreateShortcut, incomplete }: SettingsPanelProps) {
  const settings: NonNullable<ClientState['settings']> = state.settings ?? {
    parallel: 1,
    verify: false,
    autoApply: true,
    baseBranch: '',
    commitTemplate: '',
    diagnoseMode: 'ask_first',
    subagentProvider: 'spawn',
    skillPath: '',
  }
  const defaultTemplate = state.defaultCommitTemplate ?? 'fix(bug-{id}): {title}'
  const branches = useMemo(
    () => (state.branches ?? []).slice().sort((left, right) => Number(right.current === true) - Number(left.current === true) || left.name.localeCompare(right.name, 'en')),
    [state.branches],
  )
  const currentBranchName = useMemo(
    () => branches.find(branch => branch.current === true)?.name ?? '',
    [branches],
  )
  const resolvedBaseBranch = (settings.baseBranch ?? '') !== '' ? settings.baseBranch : currentBranchName
  const [draft, setDraft] = useState(() => ({
    baseBranch: resolvedBaseBranch,
    commitTemplate: settings.commitTemplate ?? '',
    autoApply: settings.autoApply !== false,
    verify: settings.verify === true,
    diagnoseMode: settings.diagnoseMode === 'thorough' ? 'thorough' : 'ask_first',
    subagentProvider: VALID_PROVIDERS.has(settings.subagentProvider) ? settings.subagentProvider : 'spawn',
    parallel: String(settings.parallel ?? 1),
    skillPath: settings.skillPath ?? '',
  }))
  const [localError, setLocalError] = useState('')
  useEffect(() => {
    setDraft({
      baseBranch: resolvedBaseBranch,
      commitTemplate: settings.commitTemplate ?? '',
      autoApply: settings.autoApply !== false,
      verify: settings.verify === true,
      diagnoseMode: settings.diagnoseMode === 'thorough' ? 'thorough' : 'ask_first',
      subagentProvider: VALID_PROVIDERS.has(settings.subagentProvider) ? settings.subagentProvider : 'spawn',
      parallel: String(settings.parallel ?? 1),
      skillPath: settings.skillPath ?? '',
    })
    setLocalError('')
  }, [state.repo?.root, resolvedBaseBranch, settings.commitTemplate, settings.autoApply, settings.verify, settings.diagnoseMode, settings.subagentProvider, settings.parallel, settings.skillPath])
  const sampleBug = (state.bugs ?? [])[0]
  const preview = useMemo(() => {
    const values: Record<string, string> = {
      id: sampleBug !== undefined && sampleBug.id !== '' ? sampleBug.id : '123',
      title: sampleBug !== undefined && sampleBug.title !== '' ? sampleBug.title : '修改某某问题',
      summary: '修复摘要',
      severity: sampleBug?.severity ?? '',
      state: sampleBug?.state ?? '',
      link: sampleBug?.url ?? '',
      date: new Date().toISOString().slice(0, 10),
    }
    const template = draft.commitTemplate.trim() === '' ? defaultTemplate : draft.commitTemplate
    let message = template
    for (const key of Object.keys(values)) message = message.split(`{${key}}`).join(String(values[key]))
    const trimmed = message.trim()
    return trimmed === '' ? '（空）' : trimmed.replace(/\n/g, ' ⏎ ')
  }, [draft.commitTemplate, defaultTemplate, sampleBug])
  const update = (key: string, value: unknown) => setDraft(current => ({ ...current, [key]: value }))
  const save = () => {
    if (draft.baseBranch === '') {
      setLocalError(t('settings.invalidBranch'))
      return
    }
    const parallel = Number(draft.parallel)
    if (!Number.isFinite(parallel) || parallel < 1 || parallel > 8 || Math.floor(parallel) !== parallel) {
      setLocalError(t('settings.invalidParallel'))
      return
    }
    setLocalError('')
    onSave({
      baseBranch: draft.baseBranch,
      commitTemplate: draft.commitTemplate,
      autoApply: draft.autoApply,
      verify: draft.verify,
      diagnoseMode: draft.diagnoseMode,
      subagentProvider: draft.subagentProvider,
      parallel,
      skillPath: draft.skillPath,
    })
  }
  return h('section', { className: `bf-settings-panel${incomplete ? ' bf-settings-panel--required' : ''}`, 'aria-label': t('settings.title') },
    h('div', { className: 'bf-settings-head' },
      h('span', { className: 'bf-settings-title' }, t('settings.title')),
      incomplete && h('span', { className: 'bf-settings-required' }, t('settings.required')),
    ),
    h('div', { className: 'bf-settings-grid' },
      h('label', { className: 'bf-field' },
        h('span', { className: 'bf-field-label' }, t('settings.baseBranch')),
        h('select', {
          className: 'bf-select',
          value: draft.baseBranch,
          disabled: busy,
          onChange: (event: any) => update('baseBranch', event.target.value),
        },
        h('option', { value: '' }, t('settings.baseBranchPlaceholder')),
        branches.map(branch => h('option', { key: branch.name, value: branch.name },
          `${branch.name}${branch.current ? t('settings.branchCurrent') : ''}${branch.checkedOut === 'elsewhere' ? t('settings.branchElsewhere') : ''}`,
        )),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.baseBranchHint')),
        branches.length === 0 && h('div', { className: 'bf-field-error' },
          h('span', null, t('settings.noBranches')),
          onRescan !== undefined && h('button', {
            type: 'button',
            className: 'bf-btn',
            style: { marginTop: '6px' },
            disabled: busy,
            onClick: onRescan,
          }, t('toolbar.rescan')),
        ),
      ),
      h('label', { className: 'bf-field bf-field--wide' },
        h('span', { className: 'bf-field-label' }, t('settings.commitTemplate')),
        h('textarea', {
          className: 'bf-textarea',
          rows: 2,
          value: draft.commitTemplate,
          disabled: busy,
          placeholder: defaultTemplate,
          onChange: (event: any) => update('commitTemplate', event.target.value),
        }),
        h('span', { className: 'bf-field-hint' }, text(t, 'settings.commitTemplateHint', { template: defaultTemplate })),
        h('span', { className: 'bf-field-preview' }, `${t('settings.commitPreview')}${preview}`),
      ),
      h('div', { className: 'bf-field' },
        h('label', { className: 'bf-check' },
          h('input', { type: 'checkbox', checked: draft.autoApply, disabled: busy, onChange: (event: any) => update('autoApply', event.target.checked) }),
          h('span', null, t('settings.autoApply')),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.autoApplyHint')),
      ),
      h('div', { className: 'bf-field' },
        h('label', { className: 'bf-check' },
          h('input', { type: 'checkbox', checked: draft.verify, disabled: busy, onChange: (event: any) => update('verify', event.target.checked) }),
          h('span', null, t('settings.verify')),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.verifyHint')),
      ),
      h('label', { className: 'bf-field' },
        h('span', { className: 'bf-field-label' }, t('settings.diagnoseMode')),
        h('select', {
          className: 'bf-select',
          value: draft.diagnoseMode,
          disabled: busy,
          onChange: (event: any) => update('diagnoseMode', event.target.value),
        },
        h('option', { value: 'ask_first' }, t('settings.diagnoseAskFirst')),
        h('option', { value: 'thorough' }, t('settings.diagnoseThorough')),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.diagnoseModeHint')),
      ),
      h('label', { className: 'bf-field bf-field--engine' },
        h('span', { className: 'bf-field-label' }, t('settings.subagentProvider')),
        h('select', {
          className: 'bf-select',
          value: draft.subagentProvider,
          disabled: busy,
          onChange: (event: any) => update('subagentProvider', event.target.value),
        },
        h('option', { value: 'spawn' }, t('settings.subagentProviderSpawn')),
        h('option', { value: 'opencode' }, t('settings.subagentProviderOpencode')),
        h('option', { value: 'codex' }, t('settings.subagentProviderCodex')),
        h('option', { value: 'agy' }, t('settings.subagentProviderAgy')),
        h('option', { value: 'claude' }, t('settings.subagentProviderClaude')),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.subagentProviderHint')),
      ),
      h('div', { className: 'bf-field bf-field--inline' },
        h('span', { className: 'bf-field-label' }, t('settings.parallel')),
        h('input', {
          className: 'bf-number',
          type: 'number',
          min: 1,
          max: 8,
          step: 1,
          value: draft.parallel,
          disabled: busy,
          'aria-label': t('settings.parallel'),
          onChange: (event: any) => update('parallel', event.target.value),
        }),
        h('span', { className: 'bf-field-hint' }, t('settings.parallelHint')),
      ),
      h('label', { className: 'bf-field' },
        h('span', { className: 'bf-field-label' }, t('settings.skill')),
        h('select', {
          className: 'bf-select',
          value: draft.skillPath,
          disabled: busy,
          onChange: (event: any) => update('skillPath', event.target.value),
        },
        h('option', { value: '' }, t('settings.skillNone')),
        (state.skills ?? []).map(skill => h('option', { key: skill.path, value: skill.path }, skill.name)),
        ),
        h('span', { className: 'bf-field-hint' }, t('settings.skillHint')),
      ),
      h('div', { className: 'bf-field bf-field--wide' },
        h('span', { className: 'bf-field-label' }, t('settings.briefTitle')),
        h('div', { className: 'bf-row bf-row--tight' },
          h('span', { className: 'bf-field-hint' }, state.repoBrief?.text
            ? text(t, 'settings.briefCached', {
                time: Number.isFinite(state.repoBrief.generatedAt) && (state.repoBrief.generatedAt ?? 0) > 0
                  ? new Date(state.repoBrief.generatedAt!).toLocaleString()
                  : '刚刚',
              })
            : t('settings.briefEmpty')),
          onRefreshBrief !== undefined && h('button', {
            type: 'button',
            className: 'bf-btn',
            disabled: busy || (state.bugs ?? []).length === 0,
            onClick: onRefreshBrief,
          }, t('settings.briefRefresh')),
        ),
      ),
    ),
    localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
    h('div', { className: 'bf-settings-actions' },
      h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: save }, t('settings.save')),
      onCancel !== undefined && h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('action.hideDetail')),
      onCreateShortcut !== undefined && h('button', {
        type: 'button',
        className: 'bf-btn bf-btn--shortcut',
        disabled: busy,
        onClick: onCreateShortcut,
      }, t('settings.createShortcut')),
    ),
  )
}
