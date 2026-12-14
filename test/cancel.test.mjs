import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Fixer, FixerError } from '../dist/lib/fixer.js'
import { RepoStore } from '../dist/lib/state.js'
import { makeRepo } from './helpers.mjs'

const logger = { warn() {} }

function fakeContext() {
  const parent = {
    id: 'sess-root',
    model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' }) },
  }
  return {
    logger,
    get(name) {
      if (name === 'agents') return { get: () => parent }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
      return undefined
    },
  }
}

async function prepare() {
  const repo = await makeRepo('cancel-merge-ai')
  const context = fakeContext()
  const store = new RepoStore({ ctx: context, logger })
  const record = (await store.ensure(repo.path)).record
  record.settings.baseBranch = 'main'
  await store.refreshBranches(record)
  const fixer = new Fixer({ ctx: context, store, autoBrief: false })
  return { repo, record, fixer }
}

test('cancelMergeAi aborts the active resolver and keeps the merge pending', async () => {
  const { repo, record, fixer } = await prepare()
  try {
    const controller = new AbortController()
    let disposed = false
    record.merge = {
      kind: 'fix-apply',
      key: 'missing-bug',
      dir: repo.path,
      files: ['src.txt'],
      branch: 'bugfix/test',
      mode: 'manual',
      temp: false,
      message: 'conflict',
      startedAt: Date.now(),
      aiResolving: true,
      aiCancelling: false,
    }
    record.runtime.mergeAi = {
      controller,
      activation: { dispose: async () => { disposed = true } },
      cancelled: false,
      committing: false,
    }
    const state = await fixer.cancelMergeAi({ sessionId: 'sess-root', cwd: repo.path })
    assert.equal(controller.signal.aborted, true)
    assert.equal(record.runtime.mergeAi.cancelled, true)
    assert.equal(record.merge.aiResolving, true)
    assert.equal(record.merge.aiCancelling, true)
    assert.equal(disposed, true)
    assert.equal(state.merge.aiCancelling, true)
  } finally {
    await repo.remove()
  }
})

test('continue and abort refuse to race an active AI resolver', async () => {
  const { repo, record, fixer } = await prepare()
  try {
    record.merge = {
      kind: 'fix-apply',
      key: 'missing-bug',
      dir: repo.path,
      files: [],
      branch: 'bugfix/test',
      mode: 'manual',
      temp: false,
      message: 'conflict',
      startedAt: Date.now(),
      aiResolving: true,
    }
    await assert.rejects(
      fixer.continueMerge({ sessionId: 'sess-root', cwd: repo.path }),
      error => error instanceof FixerError && error.code === 'ai-resolving',
    )
    await assert.rejects(
      fixer.abortMerge({ sessionId: 'sess-root', cwd: repo.path }),
      error => error instanceof FixerError && error.code === 'ai-resolving',
    )
  } finally {
    await repo.remove()
  }
})
