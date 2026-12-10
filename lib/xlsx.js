/**
 * Zero-dependency reader for defect spreadsheet exports (`.xlsx` and `.csv`).
 *
 * For `.xlsx` workbooks (Office Open XML ZIP containers holding `xl/workbook.xml`,
 * worksheet XML, and shared strings), this module reads the first worksheet with
 * `node:zlib` for raw deflate and small regex scanners, then maps header aliases
 * onto the defect fields the fixer uses. For `.csv`, it decodes UTF-8 or GB18030.
 */

import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** ZIP local file header signature. */
const SIG_LOCAL = 0x04034b50
/** ZIP central directory header signature. */
const SIG_CENTRAL = 0x02014b50
/** ZIP end-of-central-directory signature. */
const SIG_EOCD = 0x06054b50
const MAX_ENTRY_BYTES = 16 * 1024 * 1024
const MAX_WORKBOOK_BYTES = 64 * 1024 * 1024
/** Built-in Excel number formats that render as dates or times. */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

/** Supported embedded image extensions mapped to MIME types. */
const IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

/** Header aliases, in priority order; first exact match wins. */
const HEADER_ALIASES = {
  id: ['Bug序号', '缺陷编号', '缺陷序号', 'bug序号', 'Bug编号', '问题编号', '工单号', '编号', '序号', 'id', 'bugid', 'issueid', 'key'],
  title: ['缺陷概述', '缺陷标题', 'bug概述', '缺陷描述', '问题描述', '问题概述', '故障描述', '标题', '概述', '描述', '摘要', '主题', 'title', 'summary', 'subject', 'description', 'issue', 'bug'],
  analysis: ['缺陷分析', '原因分析', '详细描述', '问题详情', '详情', '分析', '复现步骤', 'detail', 'analysis', 'repro'],
  tags: ['问题标签', '标签', '分类', '模块', 'tags', 'label', 'category'],
  note: ['注释信息', '备注', '处理说明', '补充说明', '说明', 'note', 'comment', 'remark'],
  url: ['缺陷链接', '缺陷地址', '链接', '地址', 'url', 'link'],
  attachmentDir: ['附件目录', '附件路径', '附件文件夹', 'attachmentdir', 'attachmentpath'],
  registeredAt: ['登记时间', '创建时间', '创建日期', '提交时间', '提交日期', '日期', '时间', 'created', 'date'],
}

/**
 * Decode the XML entities that appear in cell text.
 * @param {string} text - raw XML text content.
 * @returns {string} decoded text.
 */
function decodeXml(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Extract the visible text of one shared-string or inline-string fragment:
 * strip rich-run properties and phonetic hints, then concatenate the text
 * nodes so multi-run cells read as one string.
 * @param {string} xml - fragment inner XML.
 * @returns {string} plain text.
 */
function xmlText(xml) {
  const cleaned = xml
    .replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    .replace(/<rPr\b[\s\S]*?<\/rPr>/g, '')
    .replace(/<phoneticPr\b[^>]*\/>/g, '')
  const runs = [...cleaned.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(match => match[1])
  if (runs.length > 0) return decodeXml(runs.join(''))
  return decodeXml(cleaned.replace(/<[^>]+>/g, ''))
}

/**
 * Read the central directory of a ZIP container.
 * @param {Buffer} buffer - the whole `.xlsx` file.
 * @returns {Map<string, { method: number, compressedSize: number, localOffset: number }>}
 *   entry name to its central-directory facts.
 */
function readZipDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 0xffff - 22)
  let eocd = -1
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) {
      eocd = offset
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx（未找到 ZIP 目录结尾）')
  const entries = buffer.readUInt16LE(eocd + 10)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (entries === 0xffff || directoryOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式的 xlsx')
  }
  const directory = new Map()
  const budget = { remaining: MAX_WORKBOOK_BYTES }
  let cursor = directoryOffset
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIG_CENTRAL) {
      throw new Error('xlsx 的 ZIP 目录损坏')
    }
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    directory.set(name, { method, compressedSize, localOffset, budget })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return directory
}

/**
 * Read and inflate one ZIP entry.
 * @param {Buffer} buffer - the whole package.
 * @param {{ method: number, compressedSize: number, localOffset: number }} entry - central directory facts.
 * @returns {Buffer} the entry bytes.
 */
function readZipEntry(buffer, entry) {
  const offset = entry.localOffset
  if (buffer.readUInt32LE(offset) !== SIG_LOCAL) throw new Error('xlsx 的 ZIP 条目损坏')
  const nameLength = buffer.readUInt16LE(offset + 26)
  const extraLength = buffer.readUInt16LE(offset + 28)
  const start = offset + 30 + nameLength + extraLength
  const data = buffer.subarray(start, start + entry.compressedSize)
  const limit = Math.min(MAX_ENTRY_BYTES, entry.budget.remaining)
  if (limit <= 0 || (entry.method === 0 && data.length > limit)) throw new Error('xlsx 解压内容过大')
  let bytes
  if (entry.method === 0) bytes = Buffer.from(data)
  else if (entry.method === 8) bytes = inflateRawSync(data, { maxOutputLength: limit })
  else throw new Error(`不支持的 xlsx 压缩方式：${entry.method}`)
  entry.budget.remaining -= bytes.length
  return bytes
}

/**
 * Read an entry's text if it exists.
 * @param {Map<string, { method: number, compressedSize: number, localOffset: number }>} directory - package index.
 * @param {Buffer} buffer - the whole package.
 * @param {string} name - entry path.
 * @returns {string | undefined} UTF-8 text or undefined.
 */
function readText(directory, buffer, name) {
  const entry = directory.get(name)
  if (entry === undefined) return undefined
  return readZipEntry(buffer, entry).toString('utf8')
}

/**
 * A1-style cell reference to a zero-based column index.
 * @param {string} reference - cell reference such as `AB12`.
 * @returns {number} zero-based column index.
 */
function columnIndex(reference) {
  const letters = /^[A-Z]+/i.exec(reference)?.[0] ?? ''
  let index = 0
  for (const character of letters.toUpperCase()) index = index * 26 + (character.charCodeAt(0) - 64)
  return Math.max(0, index - 1)
}

/**
 * Convert an Excel serial day number to a display string.
 * @param {number} serial - Excel date/time serial.
 * @param {boolean} withTime - whether the number format carried a time part.
 * @returns {string} `YYYY-MM-DD` or `YYYY-MM-DD HH:mm:ss`.
 */
function formatExcelDate(serial, withTime) {
  const days = Math.floor(serial)
  const fraction = serial - days
  const date = new Date(Date.UTC(1899, 11, 30) + days * 86400000 + Math.round(fraction * 86400000))
  if (!Number.isFinite(date.getTime())) return String(serial)
  const pad = value => String(value).padStart(2, '0')
  const dateText = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  if (!withTime) return dateText
  return `${dateText} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

/**
 * Decide whether a number format renders a date or a time.
 * @param {number} id - number format id.
 * @param {string | undefined} code - custom format code, when the id is custom.
 * @returns {{ date: boolean, time: boolean }} the rendering facts.
 */
function classifyNumberFormat(id, code) {
  if (BUILTIN_DATE_FORMATS.has(id)) {
    const time = id >= 18 && id <= 22 || id === 45 || id === 46 || id === 47
    return { date: true, time }
  }
  if (code === undefined) return { date: false, time: false }
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
  return { date: /[yd]/i.test(bare), time: /[hs]/i.test(bare) }
}

/**
 * Parse `xl/styles.xml` into cell style facts.
 * @param {string | undefined} xml - styles part text.
 * @returns {{ dateStyles: boolean[], timeStyles: boolean[] }} style flags by cellXfs index.
 */
function readStyles(xml) {
  const dateStyles = []
  const timeStyles = []
  if (xml === undefined) return { dateStyles, timeStyles }
  const formats = new Map()
  for (const match of xml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const attributes = match[1]
    const id = Number.parseInt(/\bnumFmtId="(\d+)"/.exec(attributes)?.[1] ?? '', 10)
    const code = /\bformatCode="([^"]*)"/.exec(attributes)?.[1]
    if (Number.isFinite(id)) formats.set(id, code === undefined ? '' : decodeXml(code))
  }
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? ''
  for (const match of cellXfs.matchAll(/<xf\b([^>]*)\/?>/g)) {
    const id = Number.parseInt(/\bnumFmtId="(\d+)"/.exec(match[1])?.[1] ?? '0', 10)
    const { date, time } = classifyNumberFormat(Number.isFinite(id) ? id : 0, formats.get(id))
    dateStyles.push(date)
    timeStyles.push(time)
  }
  return { dateStyles, timeStyles }
}

/**
 * Resolve the worksheet path the first sheet of the workbook points at.
 * @param {Map<string, unknown>} directory - package index.
 * @param {Buffer} buffer - the whole package.
 * @returns {string | undefined} worksheet entry path.
 */
function firstWorksheetPath(directory, buffer) {
  const workbook = readText(directory, buffer, 'xl/workbook.xml')
  const relId = workbook === undefined
    ? undefined
    : /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1]
  if (relId !== undefined) {
    const rels = readText(directory, buffer, 'xl/_rels/workbook.xml.rels')
    const relPattern = new RegExp(`<Relationship\\b[^>]*\\bId="${relId}"[^>]*>`, 'i')
    const relation = rels === undefined ? undefined : relPattern.exec(rels)?.[0]
    const target = relation === undefined ? undefined : /\bTarget="([^"]+)"/.exec(relation)?.[1]
    if (target !== undefined) {
      const normalized = target.replace(/^\/?xl\//, '').replace(/^\.\//, '')
      const candidate = normalized.startsWith('xl/') ? normalized : `xl/${normalized}`
      if (directory.has(candidate)) return candidate
    }
  }
  const sheets = [...directory.keys()]
    .filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
  return sheets[0]
}

/**
 * Read one worksheet into a dense row matrix of display strings.
 * @param {string} sheetXml - worksheet part text.
 * @param {string[]} sharedStrings - shared string table.
 * @param {{ dateStyles: boolean[], timeStyles: boolean[] }} styles - cell style facts.
 * @returns {string[][]} rows, sparse cells filled with empty strings.
 */
function readSheetRows(sheetXml, sharedStrings, styles) {
  const rows = []
  for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number.parseInt(/\br="(\d+)"/.exec(rowMatch[1])?.[1] ?? '', 10)
    const body = rowMatch[2] ?? ''
    const values = []
    for (const cellMatch of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cellMatch[1]
      const inner = cellMatch[2] ?? ''
      const reference = /\br="([A-Z]+)\d+"/i.exec(attributes)?.[1] ?? ''
      const type = /\bt="([^"]+)"/.exec(attributes)?.[1] ?? 'n'
      const styleIndex = Number.parseInt(/\bs="(\d+)"/.exec(attributes)?.[1] ?? '', 10)
      let value = ''
      if (type === 's') {
        const index = Number.parseInt(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '', 10)
        value = sharedStrings[index] ?? ''
      } else if (type === 'inlineStr') {
        value = xmlText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '')
      } else if (type === 'b') {
        value = (/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '').trim() === '1' ? '是' : '否'
      } else if (type === 'str' || type === 'e') {
        value = decodeXml(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '')
      } else {
        const raw = (/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '').trim()
        const numeric = Number(raw)
        const dateStyle = Number.isFinite(styleIndex) && styleIndex >= 0
          ? styles.dateStyles[styleIndex] === true
          : false
        if (dateStyle && raw !== '' && Number.isFinite(numeric)) {
          const timeStyle = styles.timeStyles[styleIndex] === true
          value = numeric > 0 && numeric < 1
            ? formatExcelDate(numeric, true).replace(/^\d{4}-\d{2}-\d{2}\s/, '')
            : formatExcelDate(numeric, timeStyle)
        } else {
          value = raw
        }
      }
      const index = columnIndex(reference)
      while (values.length < index) values.push('')
      values[index] = value
    }
    const index = Number.isFinite(rowNumber) && rowNumber > 0 ? rowNumber - 1 : rows.length
    while (rows.length < index) rows.push([])
    rows[index] = values
  }
  return rows
}

/**
 * Build the OPC `.rels` path for a package part.
 * @param {string} partPath - package entry path.
 * @returns {string} corresponding `.rels` entry path.
 */
function relsPath(partPath) {
  return path.posix.join(path.posix.dirname(partPath), '_rels', `${path.posix.basename(partPath)}.rels`)
}

/**
 * Resolve an OPC relationship target relative to its source part.
 * @param {string} basePartPath - source package entry path.
 * @param {string} target - relationship `Target` attribute.
 * @returns {string} normalized package entry path.
 */
function resolveOpcTarget(basePartPath, target) {
  const slashTarget = target.replace(/\\/g, '/')
  if (slashTarget.startsWith('/')) return path.posix.normalize(slashTarget.slice(1))
  return path.posix.normalize(path.posix.join(path.posix.dirname(basePartPath), slashTarget))
}

/**
 * Parse OPC `<Relationship>` entries from a `.rels` XML document.
 * @param {string | undefined} relsXml - `.rels` XML text.
 * @returns {Array<{ id: string, type: string, target: string }>} parsed relationships.
 */
function parseRelationships(relsXml) {
  if (relsXml === undefined) return []
  const items = []
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = match[1]
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1] ?? ''
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] ?? ''
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1] ?? ''
    if (id !== '' && target !== '') items.push({ id, type, target: decodeXml(target) })
  }
  return items
}

/**
 * Extract embedded drawing images grouped by 0-based worksheet row index.
 * @param {Map<string, { method: number, compressedSize: number, localOffset: number, budget: { remaining: number } }>} directory - ZIP directory.
 * @param {Buffer} buffer - workbook bytes.
 * @param {string} sheetPath - worksheet entry path.
 * @returns {Map<number, Array<{ name: string, mime: string, buffer: Buffer }>>} row index to image payloads.
 */
function readSheetImages(directory, buffer, sheetPath) {
  const imagesByRow = new Map()
  const sheetRels = parseRelationships(readText(directory, buffer, relsPath(sheetPath)))
  const drawingPaths = sheetRels
    .filter(rel => rel.type.toLowerCase().endsWith('/drawing'))
    .map(rel => resolveOpcTarget(sheetPath, rel.target))
  if (drawingPaths.length === 0) return imagesByRow

  const mediaCache = new Map()
  for (const drawingPath of drawingPaths) {
    const drawingXml = readText(directory, buffer, drawingPath)
    if (drawingXml === undefined) continue
    const drawingRels = parseRelationships(readText(directory, buffer, relsPath(drawingPath)))
    const imageTargets = new Map()
    for (const rel of drawingRels) {
      if (rel.type.toLowerCase().endsWith('/image')) {
        imageTargets.set(rel.id, resolveOpcTarget(drawingPath, rel.target))
      }
    }
    if (imageTargets.size === 0) continue

    const anchorPattern = /<(?:[a-z0-9_]+:)?(?:oneCellAnchor|twoCellAnchor)\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_]+:)?(?:oneCellAnchor|twoCellAnchor)>/gi
    for (const anchorMatch of drawingXml.matchAll(anchorPattern)) {
      const anchorBody = anchorMatch[1]
      const fromXml = /<(?:[a-z0-9_]+:)?from\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_]+:)?from>/i.exec(anchorBody)?.[1]
      if (fromXml === undefined) continue
      const rowText = /<(?:[a-z0-9_]+:)?row\b[^>]*>(\d+)<\/(?:[a-z0-9_]+:)?row>/i.exec(fromXml)?.[1]
      if (rowText === undefined) continue
      const rowIndex = Number.parseInt(rowText, 10)
      if (!Number.isFinite(rowIndex) || rowIndex < 0) continue

      const blipAttrs = /<(?:[a-z0-9_]+:)?blip\b([^>]*)\/?>/i.exec(anchorBody)?.[1]
      if (blipAttrs === undefined) continue
      const embedId = /\b(?:r:)?embed="([^"]+)"/i.exec(blipAttrs)?.[1]
      if (embedId === undefined) continue
      const mediaPath = imageTargets.get(embedId)
      if (mediaPath === undefined) continue

      let cached = mediaCache.get(mediaPath)
      if (cached === undefined) {
        const entry = directory.get(mediaPath)
        const ext = path.posix.extname(mediaPath).toLowerCase()
        const mime = IMAGE_MIME_BY_EXT.get(ext)
        if (entry === undefined || mime === undefined) {
          mediaCache.set(mediaPath, null)
          continue
        }
        try {
          const bytes = readZipEntry(buffer, entry)
          cached = bytes.length > 0 ? { name: `excel-${path.posix.basename(mediaPath)}`, mime, buffer: bytes } : null
        } catch {
          cached = null
        }
        mediaCache.set(mediaPath, cached)
      }
      if (cached === null) continue
      const list = imagesByRow.get(rowIndex) ?? []
      list.push(cached)
      imagesByRow.set(rowIndex, list)
    }
  }
  return imagesByRow
}

/**
 * Parse the first worksheet of a defect-export workbook.
 * @param {Buffer | Uint8Array} input - workbook bytes.
 * @returns {{ sheetName: string | undefined, rows: string[][], imagesByRow: Map<number, Array<{ name: string, mime: string, buffer: Buffer }>> }} parsed rows and embedded images.
 */
export function readWorkbookRows(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const directory = readZipDirectory(buffer)
  const workbook = readText(directory, buffer, 'xl/workbook.xml')
  const sheetName = workbook === undefined
    ? undefined
    : decodeXml(/<sheet\b[^>]*\bname="([^"]*)"/.exec(workbook)?.[1] ?? '')
  const shared = readText(directory, buffer, 'xl/sharedStrings.xml')
  const sharedStrings = shared === undefined
    ? []
    : [...shared.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(match => xmlText(match[1]))
  const styles = readStyles(readText(directory, buffer, 'xl/styles.xml'))
  const sheetPath = firstWorksheetPath(directory, buffer)
  if (sheetPath === undefined) throw new Error('xlsx 中没有找到工作表')
  const sheetXml = readText(directory, buffer, sheetPath)
  if (sheetXml === undefined) throw new Error(`xlsx 中缺少工作表数据：${sheetPath}`)
  const rows = readSheetRows(sheetXml, sharedStrings, styles)
  const imagesByRow = readSheetImages(directory, buffer, sheetPath)
  return { sheetName: sheetName === '' ? undefined : sheetName, rows, imagesByRow }
}

/**
 * Normalize a header cell for alias matching.
 * @param {string} value - raw header text.
 * @returns {string} trimmed text without trailing punctuation.
 */
function normalizeHeader(value) {
  return String(value).replace(/[\s\u3000]+/g, '').replace(/[：:]+$/, '')
}

/**
 * Map one header row onto the canonical defect field indexes.
 * @param {string[]} header - header cells.
 * @returns {Record<string, number>} field name to zero-based column index.
 */
export function mapHeader(header) {
  const normalized = header.map(normalizeHeader)
  const indexes = {}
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

/**
 * Trim a cell for display and storage.
 * @param {string | undefined} value - raw cell value.
 * @returns {string} trimmed value.
 */
function cellText(value) {
  return value === undefined ? '' : String(value).trim()
}

/**
 * Strip the `1003.0` style integer formatting some exports leave in number cells.
 * @param {string} value - raw cell value.
 * @returns {string} integer text when the value is one.
 */
function integerText(value) {
  const text = cellText(value)
  return /^\d+\.0+$/.test(text) ? text.replace(/\.0+$/, '') : text
}

/**
 * Check whether a buffer looks like a ZIP archive (xlsx).
 * @param {Buffer} buffer - raw file bytes.
 * @returns {boolean} true when a ZIP signature is present.
 */
function isZipBuffer(buffer) {
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === SIG_LOCAL) return true
  const minimum = Math.max(0, buffer.length - 0xffff - 22)
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) return true
  }
  return false
}

/**
 * Decode CSV bytes, preferring UTF-8 and falling back to GB18030 for Windows Excel exports.
 * @param {Buffer} buffer - raw CSV bytes.
 * @returns {string} decoded text.
 */
function decodeCsvText(buffer) {
  let text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030').decode(buffer)
    } catch {
      // keep utf8 text if gb18030 is unavailable
    }
  }
  return text.replace(/^\uFEFF/, '')
}

/**
 * Parse RFC-4180 CSV text into a dense row matrix.
 * @param {string} text - CSV text.
 * @returns {string[][]} rows.
 */
function parseCsvRows(text) {
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

/**
 * Convert the first worksheet of an `.xlsx` or `.csv` export into defect rows.
 * @param {Buffer | Uint8Array} input - workbook or CSV bytes.
 * @param {string} [filename] - optional file name hint.
 * @returns {{ sheetName: string | undefined, columns: string[], bugs: object[] }} parsed defects.
 */
export function readBugList(input, filename = '') {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let sheetName
  let rows
  let imagesByRow = new Map()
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
  const bugs = []
  const rowImagesByRow = new Map()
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
