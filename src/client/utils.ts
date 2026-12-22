import { TAB_PARAMS_KEY, TAB_PARAMS_LIMIT } from './constants.js'
import type { ClipboardImage, TranslateFn } from './types.js'

export function text(t: TranslateFn, key: string, values?: Record<string, unknown>): string {
  let value = t(key)
  if (values === undefined) return value
  for (const name of Object.keys(values)) value = value.split(`{${name}}`).join(String(values[name]))
  return value
}

export function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(key, value)
  return params.toString()
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function recallTabParams(contentId: string): Record<string, string> | undefined {
  if (contentId === '' || typeof localStorage === 'undefined') return undefined
  try {
    const raw = localStorage.getItem(TAB_PARAMS_KEY)
    if (raw === null) return undefined
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed[contentId] : undefined
  } catch {
    return undefined
  }
}

export function rememberTabParams(contentId: string, params: Record<string, string>): void {
  if (contentId === '' || typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(TAB_PARAMS_KEY)
    const parsed = raw === null ? {} : JSON.parse(raw)
    const map: Record<string, Record<string, string>> = typeof parsed === 'object' && parsed !== null ? parsed : {}
    map[contentId] = params
    const keys = Object.keys(map)
    while (keys.length > TAB_PARAMS_LIMIT) {
      const oldest = keys.shift()
      if (oldest !== undefined) delete map[oldest]
    }
    localStorage.setItem(TAB_PARAMS_KEY, JSON.stringify(map))
  } catch {
    // Storage unavailable; tab remains functional until page reload.
  }
}

export function tabParams(tab: any): Record<string, string> {
  const params = tab?.navigation?.params
  if (params !== null && typeof params === 'object' && Object.keys(params).length > 0) return params
  const directParams = tab?.params
  if (directParams !== null && typeof directParams === 'object' && Object.keys(directParams).length > 0) return directParams
  const contentId = typeof tab?.contentId === 'string' ? tab.contentId : ''
  return recallTabParams(contentId) ?? {}
}

export async function postJson(sessionId: string, cwd: string, routePath: string, payload: Record<string, unknown>): Promise<any> {
  const response = await fetch(routePath, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, cwd, ...payload }),
  })
  let data: any = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || data === null || data.ok !== true) {
    throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `请求失败（HTTP ${response.status}）`)
  }
  return data
}

export async function readClipboardImages(event: ClipboardEvent | any, currentCount: number): Promise<ClipboardImage[]> {
  const items = event?.clipboardData?.items
  if (!items || currentCount >= 4) return []
  const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  const files: File[] = []
  for (const item of items) {
    if (item.kind === 'file' && allowed.has(item.type)) {
      const file = item.getAsFile()
      if (file && file.size <= 4 * 1024 * 1024) files.push(file)
    }
  }
  if (files.length === 0) return []
  event.preventDefault()
  const slots = Math.max(0, 4 - currentCount)
  const picked = files.slice(0, slots)
  const results = await Promise.all(picked.map(file => new Promise<ClipboardImage | null>(resolve => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      resolve({
        name: file.name || `screenshot-${Date.now()}.png`,
        mime: file.type || 'image/png',
        dataBase64: dataUrl,
        previewUrl: dataUrl,
      })
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })))
  return results.filter((img): img is ClipboardImage => img !== null)
}
