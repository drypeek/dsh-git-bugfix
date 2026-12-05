import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { readBugList, readWorkbookRows, mapHeader } from '../lib/xlsx.js'

const here = dirname(fileURLToPath(import.meta.url))

test('reads the defect workbook columns and rows', async () => {
  const buffer = await readFile(join(here, 'fixtures', 'bugs.xlsx'))
  const result = readBugList(buffer)
  assert.equal(result.sheetName, '项目缺陷列表')
  assert.equal(result.bugs.length, 3)
  const first = result.bugs[0]
  assert.equal(first.key, 'bug-1003')
  assert.equal(first.id, '1003')
  assert.equal(first.severity, '一般')
  assert.equal(first.state, '关闭')
  assert.equal(first.registeredAt, '2026-10-20')
  assert.equal(first.reopenCount, '0')
  assert.match(first.title, /折扣商品总价计算结果偏差/)
  assert.equal(first.url, 'https://oa.example.com/bug/1')
})

test('decodes inline XML entities in cell text', async () => {
  const buffer = await readFile(join(here, 'fixtures', 'bugs.xlsx'))
  const result = readBugList(buffer)
  const second = result.bugs[1]
  assert.equal(second.id, '1002')
  assert.match(second.title, /强提醒 & 提示/)
  assert.equal(second.note, '李四 2026-10-21 补充复现步骤;')
  assert.equal(second.registeredAt, '2026-10-21')
})

test('maps the header aliases case-insensitively', () => {
  const indexes = mapHeader(['bug序号', '缺陷概述', '登记时间'])
  assert.equal(indexes.id, 0)
  assert.equal(indexes.title, 1)
  assert.equal(indexes.registeredAt, 2)
})

test('rejects bytes that are not an xlsx package', () => {
  assert.throws(() => readBugList(Buffer.from('not a zip file')), /有效的 xlsx|ZIP/)
})

test('reads CSV files with only a broad description header', () => {
  const csv = '\uFEFF问题描述,备注\n"首页加载白屏，控制台报 TypeError",复现率100%\n"导出按钮点击无反应",\n'
  const result = readBugList(Buffer.from(csv, 'utf8'), 'bugs.csv')
  assert.equal(result.bugs.length, 2)
  assert.equal(result.bugs[0].title, '首页加载白屏，控制台报 TypeError')
  assert.equal(result.bugs[0].note, '复现率100%')
  assert.equal(result.bugs[1].title, '导出按钮点击无反应')
})

test('xlsx inflation rejects an entry beyond the output limit', async () => {
  const { deflateRawSync } = await import('node:zlib')
  const name = Buffer.from('xl/workbook.xml')
  const data = deflateRawSync(Buffer.alloc(16 * 1024 * 1024 + 1, 32))
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt16LE(name.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50)
  directory.writeUInt16LE(8, 10)
  directory.writeUInt32LE(data.length, 20)
  directory.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(directory.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + data.length, 16)
  const bytes = Buffer.concat([local, name, data, directory, name, end])
  assert.throws(() => readBugList(bytes), { code: 'ERR_BUFFER_TOO_LARGE' })
})
