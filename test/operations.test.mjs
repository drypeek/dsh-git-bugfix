import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Fixer } from '../dist/lib/fixer.js'
import { withOperation } from '../dist/lib/fixer/operations.js'

const request = { sessionId: 'session', cwd: 'fixture' }
function fixture() {
  const record = {
    batch: { running: false },
    runtime: { active: new Map(), waiters: new Map() },
    merge: null,
    integration: { status: 'active' },
    bugs: [{ key: 'a', fix: { status: 'applied', commitSha: 'sha' } }],
  }
  const fixer = new Fixer({ ctx: {}, store: { ensure: async () => ({ record }) } })
  return { fixer, record }
}

function barrier(fixer) {
  let release, entered
  const ready = new Promise(resolve => { entered = resolve })
  const blocked = new Promise(resolve => { release = resolve })
  fixer.requireReady = async () => {
    entered()
    await blocked
    throw new Error('end fixture')
  }
  return { ready, release }
}

test('final merge reserves the repository before readiness checks, including across async failures', async () => {
  const { fixer, record } = fixture()
  const { ready, release } = barrier(fixer)
  const finishing = assert.rejects(fixer.integrate(request), /end fixture/)
  await ready
  try {
    for (const action of ['clear', 'startBatch', 'startSingle', 'retry', 'resetIntegration', 'withdraw', 'merge', 'applyPending']) {
      await assert.rejects(fixer[action](request, 'a'), { code: 'repository-busy' })
    }
    assert.equal(record.runtime.waiters.size, 0)
    assert.equal(record.bugs[0].fix.status, 'applied')
  } finally {
    release()
    await finishing
  }
  await withOperation(record, null, async () => {})
})

test('a manual apply and a starting batch both exclude reset and clear', async () => {
  for (const action of ['merge', 'startBatch']) {
    const { fixer, record } = fixture()
    record.bugs[0].fix.status = 'done'
    const { ready, release } = barrier(fixer)
    const running = assert.rejects(fixer[action](request, 'a'), /end fixture/)
    await ready
    try {
      await assert.rejects(fixer.resetIntegration(request), { code: 'repository-busy' })
      await assert.rejects(fixer.clear(request), { code: 'repository-busy' })
    } finally {
      release()
      await running
    }
  }
})

test('an unfinished final merge cannot acquire new fixes that would be discarded on continue', async () => {
  const { fixer, record } = fixture()
  record.merge = { kind: 'integration-merge' }
  for (const action of ['startSingle', 'startBatch', 'retry', 'continueFix']) {
    await assert.rejects(fixer[action](request, 'a'), { code: 'merge-pending' })
  }
})

test('independent defect edits can overlap while excluding destructive repository operations', async () => {
  const { record } = fixture()
  await withOperation(record, 'first', async () => {
    await withOperation(record, 'second', async () => {})
    await assert.rejects(withOperation(record, 'first', async () => {}), { code: 'already-running' })
    await assert.rejects(withOperation(record, null, async () => {}), { code: 'repository-busy' })
  })
})
