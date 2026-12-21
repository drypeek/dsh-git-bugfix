import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { runInNewContext } from 'node:vm'

// Exercise the actual hook with deterministic effects, timers and delayed HTTP responses.
async function harness() {
  const slots = [], effects = [], requests = [], timers = new Map()
  let cursor = 0
  const changed = (old, deps) => !old || deps.some((dep, i) => old.deps[i] !== dep)
  const react = {
    useState(value) {
      const i = cursor++
      if (!(i in slots)) slots[i] = value
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
    },
    useRef(value) { return slots[cursor++] ??= { current: value } },
    useCallback(callback, deps) {
      const i = cursor++
      if (changed(slots[i], deps)) slots[i] = { deps, callback }
      return slots[i].callback
    },
    useEffect(callback, deps) {
      const i = cursor++
      if (changed(slots[i], deps)) effects.push(() => {
        slots[i]?.cleanup?.()
        slots[i] = { deps, cleanup: callback() }
      })
    },
  }
  const bundle = await build({
    entryPoints: ['src/client/hooks.ts'], bundle: true, write: false,
    format: 'cjs', external: ['react'], platform: 'browser',
  })
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module, require: () => react, Error, AbortController, URLSearchParams,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    fetch: () => new Promise((resolve, reject) => requests.push({
      reply: state => resolve({ ok: true, json: async () => ({ ok: true, state }) }), reject,
    })),
  })
  const t = key => key
  return {
    render(session = 'A') {
      cursor = 0
      const result = module.exports.useBugfix(session, '/repo', t)
      effects.splice(0).forEach(effect => effect())
      return result
    },
    timers, requests,
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('a failed active poll retries, and a delayed GET cannot undo a successful POST', async () => {
  const { render, timers, requests } = await harness()
  render()
  requests.shift().reply({ batch: { running: true } })
  await flush()
  render()
  const [poll] = timers.keys()
  poll()
  requests.shift().reject(new Error('offline'))
  await flush()
  assert.equal(render().snap.error, 'offline')
  const [[retry, delay]] = timers
  assert.ok(delay > 1200 && delay <= 19200)
  retry()
  const slow = requests.shift()
  const action = render().call('/fix')
  requests.shift().reply({ marker: 'new' })
  await action
  slow.reply({ marker: 'stale' })
  await flush()
  assert.equal(render().snap.data.marker, 'new')
})

test('A to B to A invalidates a pending action even if the final session ID matches', async () => {
  const { render, requests } = await harness()
  const action = render().call('/fix')
  const old = requests[1]
  render('B')
  render('A')
  requests.at(-1).reply({ marker: 'fresh' })
  await flush()
  old.reply({ marker: 'stale' })
  assert.equal(await action, undefined)
  const view = render()
  assert.equal(view.busy, false)
  assert.equal(view.snap.data.marker, 'fresh')
})

test('polling stays active while batch.activeKeys is non-empty during autoApply', async () => {
  const { render, requests, timers } = await harness()
  render()
  requests.shift().reply({
    batch: { running: false, activeKeys: ['bug-1'] },
    counts: { preparing: 0, running: 0, done: 1 },
  })
  await flush()
  render()
  assert.equal(timers.size, 1)
  const [poll] = timers.keys()
  poll()
  requests.shift().reply({
    batch: { running: false, activeKeys: [] },
    counts: { preparing: 0, running: 0, applied: 1 },
  })
  await flush()
  render()
  assert.equal(timers.size, 0)
})

test('notice toast auto-dismisses even while active polling ticks', async () => {
  const { render, requests, timers } = await harness()
  render()
  requests.shift().reply({ batch: { running: true }, counts: { running: 1 } })
  await flush()
  render().setNotice('已开始修复')
  render()
  const dismissTimer = [...timers.entries()].find(([, delay]) => delay === 6000)?.[0]
  assert.ok(dismissTimer, 'expected 6000ms dismiss timer')
  const pollTimer = [...timers.entries()].find(([, delay]) => delay === 1200)?.[0]
  assert.ok(pollTimer, 'expected 1200ms poll timer')
  pollTimer()
  requests.shift().reply({ batch: { running: true }, counts: { running: 1 } })
  await flush()
  render()
  assert.equal(timers.has(dismissTimer), true, 'polling tick must not reset dismiss timer')
  dismissTimer()
  assert.equal(render().notice, '')
})
