import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

/**
 * Read and parse one JSON file.
 * @param {string} relative - package-relative path.
 * @returns {Promise<any>} parsed JSON.
 */
async function readJson(relative) {
  return JSON.parse(await readFile(join(root, relative), 'utf8'))
}

test('the bundle manifest is complete for local install and npm packing', async () => {
  const pkg = await readJson('package.json')
  assert.equal(pkg.type, 'module')
  assert.notEqual(pkg.private, true)
  assert.equal(pkg.repository.url, 'git+https://github.com/drypeek/dsh-git-bugfix.git')
  assert.equal(pkg.publishConfig.access, 'public')
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/')
  assert.equal(pkg.license, 'MIT')
  assert.match(pkg.engines.dsh, /0\.2\.2-rc\.5/)
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'))
  assert.equal(pkg.exports['.'], './dist/index.js')
  assert.equal(pkg.exports['./client'], './dist/client.js')
  assert.equal(pkg.scripts.clean, 'node scripts/clean-dist.mjs')
  assert.equal(pkg.scripts.prepack, 'npm run build && npm run check')
  assert.equal(pkg.scripts['verify:package'], 'node scripts/verify-package.mjs')
  assert.equal(pkg.scripts.test, 'npm run build && node scripts/run-tests.mjs')
  for (const required of ['dist', 'docs', 'icon.svg', 'cordis.patch.yml']) {
    assert.ok(pkg.files.includes(required), `files must include ${required}`)
  }
  for (const exported of ['./locale/*.json', './icon']) assert.ok(exported in pkg.exports)
})

test('the source checkout instructions build generated entries before linking', async () => {
  const readme = await readFile(join(root, 'README.md'), 'utf8')
  const readmeEn = await readFile(join(root, 'README.en.md'), 'utf8')
  for (const document of [readme, readmeEn]) {
    assert.match(document, /npm (?:ci|install)/)
    assert.match(document, /npm run build/)
    assert.match(document, /dist[\\/]index\.js|generated/i)
  }
})

test('the bundle patch inserts the host row', async () => {
  const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /insert:/)
  assert.match(patch, /id: dsh-git-bugfix/)
  assert.match(patch, /name: 'dsh-git-bugfix'/)
})

test('locale metadata, detail documents, and artwork are present and valid', async () => {
  for (const localeName of ['zh', 'en']) {
    const locale = await readJson(join('locale', `${localeName}.json`))
    assert.ok(locale.meta.title.length > 0)
    assert.ok(locale.meta.description.length > 40)
    assert.match(locale.meta.detail, /^docs\/DETAIL/)
    const detailPath = locale.meta.detail
    const detail = await readFile(join(root, detailPath), 'utf8')
    const lines = detail.split(/\r?\n/).filter(line => line.trim() !== '')
    assert.ok(lines.length >= 2, `${detailPath} must include the preview image and plugin introduction`)
    const image = /!\[[^\]]+\]\(([^)]+)\)/.exec(lines[0])
    assert.ok(image !== null)
    assert.equal(image[1], 'preview.svg')
    assert.ok((await stat(join(root, 'docs', image[1]))).size > 0)
    assert.ok(detail.trim().length > 100, `${detailPath} should provide a meaningful introduction`)
  }
  assert.equal((await readFile(join(root, 'locale', 'zh.json'), 'utf8')).includes('缺陷'), true)
})

test('artwork stays within the accepted format and size limits', async () => {
  for (const relative of ['icon.svg', 'docs/preview.svg']) {
    const info = await stat(join(root, relative))
    assert.ok(info.size > 0)
    assert.ok(info.size <= 5 * 1024 * 1024)
    const text = await readFile(join(root, relative), 'utf8')
    assert.match(text, /^<svg[\s\S]*<\/svg>\s*$/)
    assert.doesNotMatch(text, /<script|<image|foreignObject|onload=/i)
  }
  assert.ok((await stat(join(root, 'icon.svg'))).size <= 256 * 1024)
})
