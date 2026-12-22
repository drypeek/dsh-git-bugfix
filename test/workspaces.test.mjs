import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createWorkspaceStore } from '../dist/server/workspaces.js'
import { makeRepo } from './helpers.mjs'

async function registryFixture(prefix = 'bf-workspaces-') {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix))
  return {
    path: path.join(directory, 'workspaces.json'),
    remove: () => rm(directory, { recursive: true, force: true }),
  }
}

test('a corrupt workspace registry is reported without being replaced', async () => {
  const repo = await makeRepo('workspace-registry-corrupt')
  const registry = await registryFixture()
  try {
    await writeFile(registry.path, '{"workspaces": [', 'utf8')
    const store = createWorkspaceStore(registry.path)
    await assert.rejects(
      () => store.list(),
      error => error?.code === 'workspace-registry-corrupt',
    )
    await assert.rejects(
      () => store.add(repo.path),
      error => error?.code === 'workspace-registry-corrupt',
    )
    assert.equal(await readFile(registry.path, 'utf8'), '{"workspaces": [')
  } finally {
    await registry.remove()
    await repo.remove()
  }
})

test('concurrent stores preserve both workspace additions', async () => {
  const first = await makeRepo('workspace-registry-first')
  const second = await makeRepo('workspace-registry-second')
  const registry = await registryFixture()
  try {
    const left = createWorkspaceStore(registry.path)
    const right = createWorkspaceStore(registry.path)
    await Promise.all([left.add(first.path), right.add(second.path)])
    const entries = await left.list()
    assert.equal(entries.length, 2)
    assert.deepEqual(new Set(entries.map(entry => path.resolve(entry.root))), new Set([
      path.resolve(first.path),
      path.resolve(second.path),
    ]))
  } finally {
    await registry.remove()
    await first.remove()
    await second.remove()
  }
})

test('workspace path matching follows platform case semantics', async () => {
  const registry = await registryFixture()
  try {
    const dir = path.dirname(registry.path)
    const upper = path.join(dir, 'Repo')
    const lower = path.join(dir, 'repo')
    await writeFile(registry.path, JSON.stringify({ workspaces: [{ root: upper }] }))
    const store = createWorkspaceStore(registry.path)
    const after = await store.remove(lower)
    assert.deepEqual(after.map(item => item.root), process.platform === 'win32' ? [] : [upper])
  } finally {
    await registry.remove()
  }
})

test('missing workspace registry starts empty', async () => {
  const registry = await registryFixture()
  try {
    assert.deepEqual(await createWorkspaceStore(registry.path).list(), [])
  } finally {
    await registry.remove()
  }
})
