import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

function fakeReact() {
  const slots = []
  let cursor = 0
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useState(value) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value
      return [slots[index], next => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next
      }]
    },
    useEffect(callback) {
      cursor++
      callback()
    },
    useMemo(factory) {
      cursor++
      return factory()
    },
    useCallback(callback) {
      cursor++
      return callback
    },
    useRef(value) {
      const index = cursor++
      if (!(index in slots)) slots[index] = { current: value }
      return slots[index]
    },
  }
}

async function load(entry, { fetch = async () => ({ ok: true, json: async () => ({ ok: true }) }) } = {}) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    external: ['react'],
    platform: 'browser',
  })
  const module = { exports: {} }
  runInNewContext(result.outputFiles[0].text, {
    module,
    exports: module.exports,
    require: () => fakeReact(),
    AbortController,
    Error,
    URLSearchParams,
    navigator: { language: 'en-US' },
    fetch,
    console,
  })
  return module.exports
}

function walk(value, predicate, result = []) {
  if (value === null || value === undefined) return result
  if (Array.isArray(value)) {
    for (const item of value) walk(item, predicate, result)
    return result
  }
  if (typeof value !== 'object') return result
  if (predicate(value)) result.push(value)
  if (Array.isArray(value.children)) walk(value.children, predicate, result)
  return result
}

function renderSettings(SettingsPanel, standalone) {
  let saved
  const tree = SettingsPanel({
    t: key => key,
    state: {
      repo: { root: '/repo' },
      settings: {
        baseBranch: 'main',
        commitTemplate: '',
        autoApply: true,
        verify: false,
        diagnoseMode: 'ask_first',
        subagentProvider: 'opencode',
        parallel: 1,
        skillPath: '',
      },
      branches: [{ name: 'main', current: true, checkedOut: 'here' }],
      bugs: [],
      skills: [],
    },
    busy: false,
    standalone,
    incomplete: false,
    onSave: payload => { saved = payload },
  })
  const save = walk(tree, item => item.type === 'button' && item.children?.includes('settings.save'))[0]
  assert.ok(save, 'settings save button should be rendered')
  save.props.onClick()
  return saved
}

test('standalone diff consumes direct tab params and requests the selected file', async () => {
  const requests = []
  const { createDiffView } = await load('src/client/components/DiffView.ts', {
    fetch: async url => {
      requests.push(String(url))
      return { ok: true, json: async () => ({ ok: true, comparison: { kind: 'missing' } }) }
    },
  })
  const DiffView = createDiffView(key => key)
  DiffView({
    useTabInfo: () => ({
      tab: {
        contentId: 'src/app.ts',
        params: { sessionId: 'standalone:repo', cwd: '/repo', key: 'bug-1', file: 'src/app.ts' },
      },
    }),
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 1)
  assert.match(requests[0], /sessionId=standalone%3Arepo/)
  assert.match(requests[0], /cwd=%2Frepo/)
  assert.match(requests[0], /key=bug-1/)
  assert.match(requests[0], /file=src%2Fapp.ts/)
})

test('DSH settings hide standalone CLI provider and never submit it', async () => {
  const { SettingsPanel } = await load('src/client/components/SettingsPanel.ts')
  const dshPayload = renderSettings(SettingsPanel, false)
  assert.equal(Object.hasOwn(dshPayload, 'subagentProvider'), false)
  const webPayload = renderSettings(SettingsPanel, true)
  assert.equal(Object.hasOwn(webPayload, 'subagentProvider'), false)
})

test('workspace startup selection honors initialRoot and refuses invalid startup auto-selection', async () => {
  const { chooseInitialWorkspaceRoot } = await load('src/web/App.ts')
  const workspaces = [{ root: '/one' }, { root: '/two' }]
  assert.equal(chooseInitialWorkspaceRoot('', workspaces, '/two', ''), '/two')
  assert.equal(chooseInitialWorkspaceRoot('', workspaces, '/two', '启动目录不是 Git 仓库'), '')
  assert.equal(chooseInitialWorkspaceRoot('/one', workspaces, '/two', '启动目录不是 Git 仓库'), '/one')
  assert.equal(chooseInitialWorkspaceRoot('', workspaces, '/missing', ''), '/one')
})
