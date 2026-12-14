import { decodeCsvText, parseCsvRows } from './xlsx/csv.js'
import { decodeXml, firstWorksheetPath, readSheetImages, readSheetRows, readStyles, xmlText, type WorkbookImage } from './xlsx/xml.js'
import { isZipBuffer, readZipDirectory, readZipText } from './xlsx/zip.js'

const HEADER_ALIASES = {
  id: ['Bug序号', '缺陷编号', '缺陷序号', 'bug序号', 'Bug编号', '问题编号', '工单号', '编号', '序号', 'id', 'bugid', 'issueid', 'key'],
  title: ['缺陷概述', '缺陷标题', 'bug概述', '缺陷描述', '问题描述', '问题概述', '故障描述', '标题', '概述', '描述', '摘要', '主题', 'title', 'summary', 'subject', 'description', 'issue', 'bug'],
  analysis: ['缺陷分析', '原因分析', '详细描述', '问题详情', '详情', '分析', '复现步骤', 'detail', 'analysis', 'repro'],
  tags: ['问题标签', '标签', '分类', '模块', 'tags', 'label', 'category'],
  note: ['注释信息', '备注', '处理说明', '补充说明', '说明', 'note', 'comment', 'remark'],
  url: ['缺陷链接', '缺陷地址', '链接', '地址', 'url', 'link'],
  attachmentDir: ['附件目录', '附件路径', '附件文件夹', 'attachmentdir', 'attachmentpath'],
  registeredAt: ['登记时间', '创建时间', '创建日期', '提交时间', '提交日期', '日期', '时间', 'created', 'date'],
} as const

export interface ImportedBugRow {
  key: string
  row: number
  id: string
  title: string
  analysis: string
  tags: string
  note: string
  url: string
  attachmentDir: string
  registeredAt: string
}

export function readWorkbookRows(input: Buffer | Uint8Array): {
  sheetName: string | undefined
  rows: string[][]
  imagesByRow: Map<number, WorkbookImage[]>
} {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const directory = readZipDirectory(buffer)
  const workbook = readZipText(directory, buffer, 'xl/workbook.xml')
  const sheetName = workbook === undefined
    ? undefined
    : decodeXml(/<sheet\b[^>]*\bname="([^"]*)"/.exec(workbook)?.[1] ?? '')
  const shared = readZipText(directory, buffer, 'xl/sharedStrings.xml')
  const sharedStrings = shared === undefined
    ? []
    : [...shared.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(match => xmlText(match[1]))
  const styles = readStyles(readZipText(directory, buffer, 'xl/styles.xml'))
  const sheetPath = firstWorksheetPath(directory, buffer)
  if (sheetPath === undefined) throw new Error('xlsx 中没有找到工作表')
  const sheetXml = readZipText(directory, buffer, sheetPath)
  if (sheetXml === undefined) throw new Error(`xlsx 中缺少工作表数据：${sheetPath}`)
  const rows = readSheetRows(sheetXml, sharedStrings, styles)
  const imagesByRow = readSheetImages(directory, buffer, sheetPath)
  return { sheetName: sheetName === '' ? undefined : sheetName, rows, imagesByRow }
}

function normalizeHeader(value: string): string {
  return String(value).replace(/[\s\u3000]+/g, '').replace(/[：:]+$/, '')
}

export function mapHeader(header: string[]): Record<string, number> {
  const normalized = header.map(normalizeHeader)
  const indexes: Record<string, number> = {}
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    let found = -1
    for (const alias of aliases) {
      found = normalized.indexOf(normalizeHeader(alias))
      if (found >= 0) break
    }
    if (found < 0) {
      for (const alias of aliases) {
        found = normalized.findIndex(cell => cell !== '' && cell.includes(normalizeHeader(alias)))
        if (found >= 0) break
      }
    }
    if (found >= 0) indexes[field] = found
  }
  return indexes
}

function cellText(value: string | undefined): string {
  return value === undefined ? '' : String(value).trim()
}

// Strip ".0" suffixes that Excel exports leave on integer ID cells.
function integerText(value: string | undefined): string {
  const text = cellText(value)
  return /^\d+\.0+$/.test(text) ? text.replace(/\.0+$/, '') : text
}

export function readBugList(input: Buffer | Uint8Array, filename = ''): {
  sheetName: string | undefined
  columns: string[]
  bugs: ImportedBugRow[]
  rowImagesByRow: Map<number, WorkbookImage[]>
} {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let sheetName: string | undefined
  let rows: string[][]
  let imagesByRow = new Map<number, WorkbookImage[]>()
  const isCsvName = filename.toLowerCase().endsWith('.csv')
  if (!isCsvName && isZipBuffer(buffer)) {
    const parsed = readWorkbookRows(buffer)
    sheetName = parsed.sheetName
    rows = parsed.rows
    imagesByRow = parsed.imagesByRow
  } else if (!buffer.includes(0) && (isCsvName || buffer.includes(10) || buffer.includes(13))) {
    sheetName = 'CSV'
    rows = parseCsvRows(decodeCsvText(buffer))
  } else {
    throw new Error('不是有效的 xlsx 或 csv 文件（未找到 ZIP 目录结尾）')
  }
  const headerIndex = rows.findIndex(row => row !== undefined && mapHeader(row).title !== undefined)
  if (headerIndex < 0) throw new Error('没有在表格中找到「缺陷概述 / 问题描述」列，请确认表头包含描述或标题列')
  const header = rows[headerIndex] ?? []
  const columns = header.map(cellText)
  const indexes = mapHeader(header)
  const bugs: ImportedBugRow[] = []
  const rowImagesByRow = new Map<number, WorkbookImage[]>()
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? []
    const title = cellText(row[indexes.title])
    const id = integerText(row[indexes.id])
    if (title === '' && id === '') continue
    const key = id !== '' ? `bug-${id}` : `row-${rowIndex + 1}`
    const rowNumber = rowIndex + 1
    bugs.push({
      key,
      row: rowNumber,
      id,
      title,
      analysis: cellText(row[indexes.analysis]),
      tags: cellText(row[indexes.tags]),
      note: cellText(row[indexes.note]),
      url: cellText(row[indexes.url]),
      attachmentDir: cellText(row[indexes.attachmentDir]),
      registeredAt: cellText(row[indexes.registeredAt]),
    })
    const rowImages = imagesByRow.get(rowIndex)
    if (rowImages !== undefined && rowImages.length > 0) {
      rowImagesByRow.set(rowNumber, rowImages)
    }
  }
  if (bugs.length === 0) throw new Error('Excel 中没有读到缺陷行')
  return { sheetName, columns, bugs, rowImagesByRow }
}
