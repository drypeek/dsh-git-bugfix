import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { readBugList, readWorkbookRows, mapHeader } from '../dist/lib/xlsx.js'

const here = dirname(fileURLToPath(import.meta.url))

test('reads the defect workbook columns and rows', async () => {
  const buffer = await readFile(join(here, 'fixtures', 'bugs.xlsx'))
  const result = readBugList(buffer)
  assert.equal(result.sheetName, '项目缺陷列表')
  assert.equal(result.bugs.length, 3)
  const first = result.bugs[0]
  assert.equal(first.key, 'bug-1003')
  assert.equal(first.id, '1003')
  assert.equal(first.registeredAt, '2026-10-20')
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
  const indexes = mapHeader(['BUG序号', 'Title', 'AttachmentDir', '登记时间'])
  assert.equal(indexes.id, 0)
  assert.equal(indexes.title, 1)
  assert.equal(indexes.attachmentDir, 2)
  assert.equal(indexes.registeredAt, 3)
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

/**
 * Build a minimal stored-entry ZIP archive in memory for `.xlsx` unit tests.
 * @param {Array<[string, Buffer | string]>} entries - `[path, content]` pairs.
 * @returns {Buffer} ZIP bytes.
 */
function buildTestZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(dataBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, dataBuf)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(dataBuf.length, 20)
    central.writeUInt32LE(dataBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)

    offset += local.length + nameBuf.length + dataBuf.length
  }
  const centralDir = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDir, eocd])
}

test('extracts attachmentDir and row-anchored drawing images from xlsx', () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
  const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
  const workbook = buildTestZip([
    ['xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', [
      '<worksheet><sheetData>',
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Bug序号</t></is></c><c r="B1" t="inlineStr"><is><t>缺陷概述</t></is></c><c r="C1" t="inlineStr"><is><t>创建日期</t></is></c><c r="D1" t="inlineStr"><is><t>附件目录</t></is></c></row>',
      '<row r="2"><c r="A2" t="inlineStr"><is><t>2001</t></is></c><c r="B2" t="inlineStr"><is><t>第一条缺陷</t></is></c><c r="C2" t="inlineStr"><is><t>2026-12-01 10:00</t></is></c><c r="D2" t="inlineStr"><is><t>attachments/Bug_2001/</t></is></c></row>',
      '<row r="3"><c r="A3" t="inlineStr"><is><t>2002</t></is></c><c r="B3" t="inlineStr"><is><t>第二条缺陷</t></is></c><c r="C3" t="inlineStr"><is><t>2026-12-02 11:00</t></is></c><c r="D3" t="inlineStr"><is><t>attachments/Bug_2002/</t></is></c></row>',
      '</sheetData></worksheet>',
    ].join('')],
    ['xl/worksheets/_rels/sheet1.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'],
    ['xl/drawings/drawing1.xml', [
      '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<xdr:oneCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></xdr:oneCellAnchor>',
      '<xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:row>2</xdr:row></xdr:from><xdr:pic><xdr:blipFill><a:blip r:embed="rId2"/></xdr:blipFill></xdr:pic></xdr:twoCellAnchor>',
      '</xdr:wsDr>',
    ].join('')],
    ['xl/drawings/_rels/drawing1.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.gif"/></Relationships>'],
    ['xl/media/image1.png', pngBytes],
    ['xl/media/image2.gif', gifBytes],
  ])

  const result = readBugList(workbook)
  assert.equal(result.bugs.length, 2)
  assert.equal(result.bugs[0].attachmentDir, 'attachments/Bug_2001/')
  assert.equal(result.bugs[0].registeredAt, '2026-12-01 10:00')
  assert.equal(result.bugs[1].attachmentDir, 'attachments/Bug_2002/')
  assert.equal(result.rowImagesByRow.get(2)?.length, 1)
  assert.equal(result.rowImagesByRow.get(2)?.[0].mime, 'image/png')
  assert.deepEqual(result.rowImagesByRow.get(2)?.[0].buffer, pngBytes)
  assert.equal(result.rowImagesByRow.get(3)?.length, 1)
  assert.equal(result.rowImagesByRow.get(3)?.[0].mime, 'image/gif')
  assert.deepEqual(result.rowImagesByRow.get(3)?.[0].buffer, gifBytes)
})
