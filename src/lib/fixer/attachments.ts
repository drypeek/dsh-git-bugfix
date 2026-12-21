import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { FixerError } from '../errors.js'
import { removeAttachment, resolvePluginPath } from '../paths.js'
import { STATE_DIR } from '../state.js'
import { recordCleanupWarning } from './cleanup.js'

const MAX_IMAGES_PER_BUG = 4
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const IMAGE_EXT_BY_MIME = new Map<string, string>([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
])

export async function saveBugImages(root: string, bug: any, rawImages: unknown): Promise<void> {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return
  const current = Array.isArray(bug.fix.attachments) ? [...bug.fix.attachments] : []
  // Hash bug.key so case-colliding IDs (e.g. "A" vs "a") get distinct directories on Windows.
  const directoryKey = createHash('sha256').update(bug.key).digest('hex')
  const dirRel = path.posix.join(STATE_DIR, 'attachments', directoryKey)
  const dirAbs = await resolvePluginPath(root, dirRel, 'attachments')
  await mkdir(dirAbs, { recursive: true })
  for (const item of rawImages) {
    if (current.length >= MAX_IMAGES_PER_BUG) break
    if (item === null || typeof item !== 'object') continue
    const candidate = item as Record<string, unknown>
    const mime = typeof candidate.mime === 'string' ? candidate.mime.toLowerCase().trim() : ''
    const ext = IMAGE_EXT_BY_MIME.get(mime)
    if (ext === undefined) continue
    let buffer: Buffer
    if (Buffer.isBuffer(candidate.buffer)) {
      buffer = candidate.buffer
    } else {
      const rawData = typeof candidate.dataBase64 === 'string' ? candidate.dataBase64 : ''
      const base64 = rawData.replace(/^data:[^;]+;base64,/i, '').trim()
      if (base64 === '') continue
      buffer = Buffer.from(base64, 'base64')
    }
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) continue
    const filename = `img-${randomUUID()}${ext}`
    await writeFile(path.join(dirAbs, filename), buffer)
    current.push({
      name: typeof candidate.name === 'string' && candidate.name.trim() !== '' ? candidate.name.trim().slice(0, 80) : filename,
      path: `${dirRel}/${filename}`,
      mime,
    })
  }
  bug.fix.attachments = current
}

export async function cleanupBugAttachments(root: string, bug: any, record?: any): Promise<void> {
  const retained: any[] = []
  const attachments = Array.isArray(bug?.fix?.attachments) ? bug.fix.attachments : []
  for (const att of attachments) {
    if (typeof att?.path === 'string' && att.path !== '') {
      try {
        await removeAttachment(root, att.path)
      } catch (error) {
        retained.push(att)
        if (record) {
          recordCleanupWarning(record, {
            path: path.resolve(root, att.path),
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
  }
  if (bug?.fix) bug.fix.attachments = retained
}

export async function readAttachmentFile(root: string, relPath: string): Promise<{ bytes: Buffer; mime: string }> {
  const target = await resolvePluginPath(root, relPath, 'attachments').catch(() => {
    throw new FixerError('invalid-path', '附件路径无效')
  })
  const info = await stat(target).catch(() => null)
  if (!info || !info.isFile()) throw new FixerError('not-found', '图片附件不存在')
  const bytes = await readFile(target)
  const ext = path.extname(target).toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg'
    ? 'image/jpeg'
    : (ext === '.webp' ? 'image/webp' : (ext === '.gif' ? 'image/gif' : 'image/png'))
  return { bytes, mime }
}
