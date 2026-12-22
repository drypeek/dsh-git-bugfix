import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { createStandaloneServer } from '../dist/server/index.js'
import { makeRepo, run } from './helpers.mjs'

test('Web login redirects to a clean URL and the first Diff renders real Git content', async t => {
  const repo = await makeRepo('browser-diff')
  t.after(() => repo.remove())
  const git = async (...args) => {
    const result = await run(repo.path, args)
    assert.equal(result.code, 0, result.stderr)
    return result.stdout.trim()
  }
  const baseSha = await git('rev-parse', 'HEAD')
  await writeFile(path.join(repo.path, 'src.txt'), 'export const value = 2789\n')
  await git('commit', '-am', 'test change')
  const commitSha = await git('rev-parse', 'HEAD')
  const dir = path.join(repo.path, '.dsh-git-bugfix')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({
    version: 1,
    settings: { baseBranch: 'main' },
    bugs: [{
      key: 'sample', id: '42', title: 'sample change',
      fix: { status: 'done', baseSha, commitSha, files: [{ path: 'src.txt', display: 'src.txt', added: 1, deleted: 1 }] },
    }],
  }))
  const server = await createStandaloneServer({ initialCwd: repo.path, registryPath: path.join(dir, 'registry.json') })
  t.after(() => server.close())
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : 'chrome',
    headless: true,
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1536, height: 960 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  // Keep browser regression runs independent of installed CLI accounts.
  await page.route('**/api/dsh-git-bugfix/engines', route => route.fulfill({ json: {
    ok: true, engines: ['opencode', 'codex'].map(id => ({ id, available: true, version: 'test' })),
  } }))
  let unblock
  const delayed = new Promise(resolve => { unblock = resolve })
  await page.route('**/api/dsh-git-bugfix/engines/models?*', async route => {
    const engine = new URL(route.request().url()).searchParams.get('engine')
    if (engine === 'opencode') await delayed
    await route.fulfill({ json: { ok: true, engine, source: 'cli', models: [{ id: engine + '-model', label: engine }] } })
  })
  await page.goto(server.url)
  assert.equal(new URL(page.url()).search, '')
  const title = page.getByText('sample change').first()
  await title.waitFor()
  if (!await page.locator('.bf-file').count()) await title.click()
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().includes('/diff?')),
    page.locator('.bf-file').first().click(),
  ])
  assert.equal(response.status(), 200)
  await page.locator('.sw-diff-pane').getByText('2789').first().waitFor()
  const engine = page.getByLabel('AI CLI 引擎')
  await page.locator('.sw-diff-head button').click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const selectEngine = page.waitForResponse(r => r.url().endsWith('/settings'))
  await engine.selectOption('codex')
  assert.equal((await selectEngine).status(), 200)
  const model = page.getByLabel('模型', { exact: true })
  await model.waitFor()
  unblock()
  const selectModel = page.waitForResponse(r => r.url().endsWith('/settings'))
  await model.selectOption('codex-model')
  assert.equal((await selectModel).status(), 200)
  const save = page.waitForResponse(r => r.url().endsWith('/settings'))
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  const saved = await save
  assert.equal(Object.hasOwn(saved.request().postDataJSON(), 'subagentProvider'), false)
  const { state } = await saved.json()
  assert.equal(state.settings.subagentProvider, 'codex')
  assert.equal(state.settings.subagentModel, 'codex-model')
  assert.deepEqual(errors, [])
})
