import { inflateRawSync } from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
const MAX_ENTRY_BYTES = 16 * 1024 * 1024
const MAX_WORKBOOK_BYTES = 64 * 1024 * 1024

export interface ZipEntry {
  method: number
  compressedSize: number
  localOffset: number
  budget: { remaining: number }
}

export function isZipBuffer(buffer: Buffer): boolean {
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === SIG_LOCAL) return true
  const minimum = Math.max(0, buffer.length - 0xffff - 22)
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) return true
  }
  return false
}

export function readZipDirectory(buffer: Buffer): Map<string, ZipEntry> {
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
  const directory = new Map<string, ZipEntry>()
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

export function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  const offset = entry.localOffset
  if (buffer.readUInt32LE(offset) !== SIG_LOCAL) throw new Error('xlsx 的 ZIP 条目损坏')
  const nameLength = buffer.readUInt16LE(offset + 26)
  const extraLength = buffer.readUInt16LE(offset + 28)
  const start = offset + 30 + nameLength + extraLength
  const data = buffer.subarray(start, start + entry.compressedSize)
  // Bound both per-entry and cumulative inflation to guard against zip bombs.
  const limit = Math.min(MAX_ENTRY_BYTES, entry.budget.remaining)
  if (limit <= 0 || (entry.method === 0 && data.length > limit)) throw new Error('xlsx 解压内容过大')
  let bytes: Buffer
  if (entry.method === 0) bytes = Buffer.from(data)
  else if (entry.method === 8) bytes = inflateRawSync(data, { maxOutputLength: limit })
  else throw new Error(`不支持的 xlsx 压缩方式：${entry.method}`)
  entry.budget.remaining -= bytes.length
  return bytes
}

export function readZipText(directory: Map<string, ZipEntry>, buffer: Buffer, name: string): string | undefined {
  const entry = directory.get(name)
  if (entry === undefined) return undefined
  return readZipEntry(buffer, entry).toString('utf8')
}
