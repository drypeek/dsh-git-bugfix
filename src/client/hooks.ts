import { API } from './constants.js'
import { useCallback, useEffect, useRef, useState } from './react.js'
import type { ClientState, TranslateFn } from './types.js'
import { postJson, queryString, text } from './utils.js'

export interface BugfixSnap {
  status: 'loading' | 'ready' | 'error'
  data: ClientState | null
  error: string
}

export function useBugfix(sessionId: string | undefined, cwd: string | undefined, t: TranslateFn) {
  const [snap, setSnap] = useState<BugfixSnap>({ status: 'loading', data: null, error: '' })
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const alive = useRef(true)
  const requestRef = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (requestRef.current !== undefined) requestRef.current.abort()
    }
  }, [])

  const load = useCallback(async () => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return
    if (requestRef.current !== undefined) requestRef.current.abort()
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const response = await fetch(`${API.state}?${queryString({ sessionId, cwd })}`, { signal: controller.signal })
      const data = await response.json()
      if (!response.ok || data.ok !== true) {
        throw new Error(typeof data.error === 'string' && data.error !== '' ? data.error : `HTTP ${response.status}`)
      }
      if (!alive.current || controller.signal.aborted) return
      setSnap({ status: 'ready', data: data.state, error: '' })
      setVersion(value => value + 1)
    } catch (error) {
      if (controller.signal.aborted || !alive.current) return
      const message = error instanceof Error ? error.message : String(error)
      setSnap(previous => previous.data !== null
        ? { ...previous, error: message }
        : { status: 'error', data: null, error: message })
    }
  }, [sessionId, cwd])

  useEffect(() => {
    setSnap({ status: 'loading', data: null, error: '' })
    void load()
  }, [load])

  const data = snap.data
  const active = data !== null && (
    data.batch?.running === true
    || (data.counts?.preparing ?? 0) + (data.counts?.running ?? 0) > 0
    || data.merge?.aiResolving === true
  )
  useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => { void load() }, 1200)
    return () => clearTimeout(timer)
  }, [active, version, load])

  useEffect(() => {
    if (notice === '') return undefined
    const timer = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(timer)
  }, [notice, version])

  const applyState = useCallback((payload: any) => {
    if (payload !== null && typeof payload === 'object' && payload.state !== undefined) {
      setSnap({ status: 'ready', data: payload.state, error: '' })
      setVersion(value => value + 1)
    }
    return payload
  }, [])

  const call = useCallback(async (routePath: string, payload?: Record<string, unknown>, successText?: string) => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return undefined
    setBusy(true)
    setActionError('')
    try {
      const response = await postJson(sessionId, cwd, routePath, payload ?? {})
      applyState(response)
      if (typeof successText === 'string' && successText !== '') setNotice(successText)
      return response
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
      return undefined
    } finally {
      setBusy(false)
    }
  }, [sessionId, cwd, applyState])

  const importFile = useCallback(async (file: File | null | undefined, mode = 'replace') => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '' || file === null || file === undefined) return
    setBusy(true)
    setActionError('')
    try {
      const buffer = await file.arrayBuffer()
      const response = await fetch(`${API.import}?${queryString({ sessionId, cwd, mode, name: file.name })}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: buffer,
      })
      let parsed: any = null
      try {
        parsed = await response.json()
      } catch {
        parsed = null
      }
      if (!response.ok || parsed === null || parsed.ok !== true) {
        throw new Error((parsed !== null && typeof parsed.error === 'string' ? parsed.error : '') || `导入失败（HTTP ${response.status}）`)
      }
      applyState(parsed)
      const counts = parsed.counts ?? { added: 0, updated: 0, removed: 0 }
      setNotice(`${text(t, 'notice.imported', { name: file.name })}：${text(t, 'notice.importedCounts', counts)}`)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [sessionId, cwd, applyState, t])

  return { snap, busy, notice, actionError, call, importFile, load, setActionError, setNotice }
}

export function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
