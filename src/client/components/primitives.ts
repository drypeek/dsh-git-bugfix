import { STATUS_META } from '../constants.js'
import { h } from '../react.js'
import type { TranslateFn } from '../types.js'

export function StatusBadge({ status, t }: { status: string; t: TranslateFn }) {
  const meta = STATUS_META[status] ?? STATUS_META.idle
  const running = meta.tone === 'running'
  return h('span', { className: `bf-badge bf-badge--${meta.tone}` },
    running
      ? h('span', { className: 'bf-spinner', 'aria-hidden': true })
      : h('span', { className: 'bf-badge-glyph', 'aria-hidden': true }, meta.glyph),
    h('span', null, t(meta.key)),
  )
}

export function Tag({ children, tone, title }: { children?: any; tone?: string; title?: string }) {
  return h('span', { className: `bf-tag${tone === undefined ? '' : ` bf-tag--${tone}`}`, title }, children)
}

export function Button({ children, onClick, variant, disabled, title, busy, ariaLabel }: {
  children?: any
  onClick?: () => void
  variant?: string
  disabled?: boolean
  title?: string
  busy?: boolean
  ariaLabel?: string
}) {
  const className = `bf-btn${variant === undefined ? '' : ` bf-btn--${variant}`}${disabled ? ' bf-btn--disabled' : ''}`
  return h('button', {
    type: 'button',
    className,
    onClick: disabled ? undefined : onClick,
    disabled: disabled === true,
    title,
    'aria-label': ariaLabel,
    'aria-busy': busy === true ? 'true' : undefined,
  }, children)
}

export function EmptyState({ title, detail, cwd, t }: { title: string; detail?: string; cwd?: string; t: TranslateFn }) {
  return h('div', { className: 'bf-empty' },
    h('div', { className: 'bf-empty-title' }, title),
    detail !== undefined && detail !== '' && h('div', { className: 'bf-empty-detail' }, detail),
    cwd !== undefined && cwd !== '' && h('div', { className: 'bf-empty-path' }, h('span', { className: 'bf-muted' }, `${t('empty.cwd')}：`), h('code', { className: 'bf-code' }, cwd)),
  )
}
