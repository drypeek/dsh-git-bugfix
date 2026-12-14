import path from 'node:path'
import { readZipEntry, readZipText, type ZipEntry } from './zip.js'

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

const IMAGE_MIME_BY_EXT = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

export interface WorkbookImage {
  name: string
  mime: string
  buffer: Buffer
}

export function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function xmlText(xml: string): string {
  // Strip phonetic/rich-run metadata before joining <t> nodes.
  const cleaned = xml
    .replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    .replace(/<rPr\b[\s\S]*?<\/rPr>/g, '')
    .replace(/<phoneticPr\b[^>]*\/>/g, '')
  const runs = [...cleaned.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(match => match[1])
  if (runs.length > 0) return decodeXml(runs.join(''))
  return decodeXml(cleaned.replace(/<[^>]+>/g, ''))
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/i.exec(reference)?.[0] ?? ''
  let index = 0
  for (const character of letters.toUpperCase()) index = index * 26 + (character.charCodeAt(0) - 64)
  return Math.max(0, index - 1)
}

function formatExcelDate(serial: number, withTime: boolean): string {
  const days = Math.floor(serial)
  const fraction = serial - days
  const date = new Date(Date.UTC(1899, 11, 30) + days * 86400000 + Math.round(fraction * 86400000))
  if (!Number.isFinite(date.getTime())) return String(serial)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const dateText = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  if (!withTime) return dateText
  return `${dateText} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

function classifyNumberFormat(id: number, code: string | undefined): { date: boolean; time: boolean } {
  if (BUILTIN_DATE_FORMATS.has(id)) {
    const time = (id >= 18 && id <= 22) || id === 45 || id === 46 || id === 47
    return { date: true, time }
  }
  if (code === undefined) return { date: false, time: false }
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
  return { date: /[yd]/i.test(bare), time: /[hs]/i.test(bare) }
}

export function readStyles(xml: string | undefined): { dateStyles: boolean[]; timeStyles: boolean[] } {
  const dateStyles: boolean[] = []
  const timeStyles: boolean[] = []
  if (xml === undefined) return { dateStyles, timeStyles }
  const formats = new Map<number, string>()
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

export function firstWorksheetPath(directory: Map<string, ZipEntry>, buffer: Buffer): string | undefined {
  const workbook = readZipText(directory, buffer, 'xl/workbook.xml')
  const relId = workbook === undefined
    ? undefined
    : /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1]
  if (relId !== undefined) {
    const rels = readZipText(directory, buffer, 'xl/_rels/workbook.xml.rels')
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

export function readSheetRows(
  sheetXml: string,
  sharedStrings: string[],
  styles: { dateStyles: boolean[]; timeStyles: boolean[] },
): string[][] {
  const rows: string[][] = []
  for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number.parseInt(/\br="(\d+)"/.exec(rowMatch[1])?.[1] ?? '', 10)
    const body = rowMatch[2] ?? ''
    const values: string[] = []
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

function relsPath(partPath: string): string {
  return path.posix.join(path.posix.dirname(partPath), '_rels', `${path.posix.basename(partPath)}.rels`)
}

function resolveOpcTarget(basePartPath: string, target: string): string {
  const slashTarget = target.replace(/\\/g, '/')
  if (slashTarget.startsWith('/')) return path.posix.normalize(slashTarget.slice(1))
  return path.posix.normalize(path.posix.join(path.posix.dirname(basePartPath), slashTarget))
}

function parseRelationships(relsXml: string | undefined): Array<{ id: string; type: string; target: string }> {
  if (relsXml === undefined) return []
  const items: Array<{ id: string; type: string; target: string }> = []
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = match[1]
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1] ?? ''
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] ?? ''
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1] ?? ''
    if (id !== '' && target !== '') items.push({ id, type, target: decodeXml(target) })
  }
  return items
}

export function readSheetImages(
  directory: Map<string, ZipEntry>,
  buffer: Buffer,
  sheetPath: string,
): Map<number, WorkbookImage[]> {
  const imagesByRow = new Map<number, WorkbookImage[]>()
  const sheetRels = parseRelationships(readZipText(directory, buffer, relsPath(sheetPath)))
  const drawingPaths = sheetRels
    .filter(rel => rel.type.toLowerCase().endsWith('/drawing'))
    .map(rel => resolveOpcTarget(sheetPath, rel.target))
  if (drawingPaths.length === 0) return imagesByRow

  const mediaCache = new Map<string, WorkbookImage | null>()
  for (const drawingPath of drawingPaths) {
    const drawingXml = readZipText(directory, buffer, drawingPath)
    if (drawingXml === undefined) continue
    const drawingRels = parseRelationships(readZipText(directory, buffer, relsPath(drawingPath)))
    const imageTargets = new Map<string, string>()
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
