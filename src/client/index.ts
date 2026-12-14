import { createDiffTitle, createDiffView, diffDefinition } from './components/DiffView.js'
import { createView } from './components/WorkbenchView.js'
import { DIFF_ID, NS, VIEW_ID } from './constants.js'
import { en } from './i18n/en.js'
import { zh } from './i18n/zh.js'
import { STYLE } from './styles.js'
import type { ClientPluginContext } from './types.js'

function apply(ctx: ClientPluginContext): void {
  const t = ctx.locale.bind(NS)

  // Isolate each registration so an optional surface failure never breaks the host UI.
  const register = (label: string, start: () => (() => void) | void) => {
    try {
      ctx.effect(() => {
        try {
          return start()
        } catch (error) {
          console.error(`[dsh-git-bugfix] ${label} failed`, error)
          return undefined
        }
      }, label)
    } catch (error) {
      console.error(`[dsh-git-bugfix] ${label} failed`, error)
    }
  }

  register('dsh-git-bugfix: dictionaries', () => ctx.locale.register(NS, { zh, en }))

  register('dsh-git-bugfix: styles', () => {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return undefined
    if (document.head === null || document.head === undefined) return undefined
    const style = document.createElement('style')
    style.textContent = STYLE
    document.head.appendChild(style)
    return () => style.remove()
  })

  register('dsh-git-bugfix: diff type', () => ctx.sidebarRightTabs.register(diffDefinition(t)))

  register('dsh-git-bugfix: diff body', () =>
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab', key: DIFF_ID, locale: NS }, createDiffView(t)),
    ),
  )

  register('dsh-git-bugfix: diff title', () =>
    ctx.slots.inject('sidebar.right.pane.tab.title', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: DIFF_ID }, createDiffTitle(t)),
    ),
  )

  register('dsh-git-bugfix: view', () =>
    ctx.slots.inject('conversation.view', () =>
      ctx.slots.register({
        name: 'conversation.view',
        id: VIEW_ID,
        order: 1000,
        label: () => t('view.label'),
        locale: NS,
      }, createView(t, ctx)),
    ),
  )
}

export default {
  inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
  apply,
}
