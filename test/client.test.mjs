import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

/**
 * Minimal React stand-in; the registration path never renders a component.
 * @returns {object} fake React module.
 */
function fakeReact() {
  return {
    createElement: () => ({}),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useCallback: callback => callback,
    useMemo: factory => factory(),
    useRef: value => ({ current: value }),
  }
}

test('the browser half registers the view, diff tab, dictionaries, and styles', async () => {
  let loaded = null
  globalThis.window = {
    __ModuleLoader__: {
      load: entry => { loaded = entry },
    },
  }
  await import(pathToFileURL(join(root, 'dist', 'client.js')).href)
  assert.ok(loaded !== null)
  assert.equal(loaded.id, 'dsh-git-bugfix')

  const plugin = loaded.factory(name => {
    assert.equal(name, 'react')
    return fakeReact()
  })
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'])

  const registrations = []
  const dictionaries = {}
  const styles = []
  const originalDocument = globalThis.document
  let viewComponent = null
  globalThis.document = {
    createElement: () => ({ textContent: '', remove() {} }),
    head: { appendChild: style => styles.push(style) },
  }
  try {
    const allowedProps = new Set(['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'effect'])
    const rawCtx = {
      locale: {
        bind: () => (key => key),
        register: (namespace, entries) => {
          dictionaries[namespace] = entries
          return () => {}
        },
      },
      effect: callback => callback(),
      slots: {
        inject: (name, setup) => {
          registrations.push(name)
          return setup()
        },
        register: (options, component) => {
          registrations.push(`${options.name}:${options.id ?? options.key}`)
          assert.equal(typeof component, 'function')
          if (options.name === 'conversation.view') viewComponent = component
          return () => {}
        },
      },
      sidebarRightTabs: {
        register: definition => {
          registrations.push(`sidebarRightTabs:${definition.id}:${definition.kind}`)
          return () => {}
        },
      },
      sidebarRight: { openTab: () => {} },
    }
    const ctx = new Proxy(rawCtx, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && !allowedProps.has(prop)) {
          throw new Error(`cannot get property "${prop}" without inject`)
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    plugin.apply(ctx)
    assert.ok(viewComponent !== null)
    // Must render without touching undeclared properties on the Cordis ctx proxy.
    assert.doesNotThrow(() => viewComponent({
      sessionId: 's1',
      useSessions: selector => selector({ byId: { s1: { cwd: '/repo' } } }),
    }))
  } finally {
    globalThis.document = originalDocument
  }

  for (const expected of [
    'sidebarRightTabs:dsh-git-bugfix/diff:bugfix-diff',
    'sidebar.right.pane.tab:dsh-git-bugfix/diff',
    'sidebar.right.pane.tab.title:dsh-git-bugfix/diff',
    'conversation.view:bugfix',
  ]) {
    assert.ok(registrations.includes(expected), `missing registration ${expected}`)
  }
  assert.ok(registrations.includes('conversation.view'))
  assert.ok(registrations.includes('sidebar.right.pane.tab'))
  assert.ok(styles.length >= 1)
  const bugfix = dictionaries.bugfix
  assert.ok(bugfix !== undefined)
  const zhKeys = Object.keys(bugfix.zh)
  const enKeys = Object.keys(bugfix.en)
  assert.deepEqual([...enKeys].sort(), [...zhKeys].sort())
})

async function collectTsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await collectTsFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full)
  }
  return files
}

test('every literal locale key used by the browser half exists', async () => {
  const clientFiles = await collectTsFiles(join(root, 'src', 'client'))
  const used = new Set()
  for (const file of clientFiles) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(/(?<![\w.])t\('([^'`]+)'\)/g)) used.add(match[1])
    for (const match of source.matchAll(/text\(t, '([^'`]+)'/g)) used.add(match[1])
  }
  const locale = JSON.parse(await readFile(join(root, 'locale', 'zh.json'), 'utf8'))
  const zhSource = await readFile(join(root, 'src', 'client', 'i18n', 'zh.ts'), 'utf8')
  const dictionarySource = /export const zh = \{([\s\S]*?)\n\} as const/.exec(zhSource)?.[1] ?? ''
  assert.ok(dictionarySource !== '')
  const zhKeys = new Set([...dictionarySource.matchAll(/'([a-zA-Z][\w.-]+)':/g)].map(match => match[1]))
  for (const key of used) assert.ok(zhKeys.has(key), `missing locale key: ${key}`)
  for (const status of ['idle', 'running', 'question', 'done', 'applied', 'merged', 'pending', 'conflict', 'failed', 'stopped']) {
    assert.ok(zhKeys.has(`counts.${status}`), `missing counts.${status}`)
  }
  assert.equal(typeof locale.meta.description, 'string')
})

test('integration UI requires explicit confirmation before cleaning unfinished fixes', async () => {
  const source = await readFile(join(root, 'src', 'client', 'components', 'WorkbenchView.ts'), 'utf8')
  assert.match(source, /confirmCleanup: cleanupBeforeIntegrate > 0/)
  assert.match(source, /integrateCleanupConfirm/)
  assert.match(source, /integration\.cleanupWarning/)
})
