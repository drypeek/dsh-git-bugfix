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
  const [noticeState, setNoticeState] = useState({ id: 0, text: '' })
  const notice = noticeState.text
  const setNotice = useCallback((text: string) => {
    setNoticeState(prev => ({ id: prev.id + 1, text }))
  }, [])
  const [actionError, setActionError] = useState('')
  const alive = useRef(true)
  const requestRef = useRef<AbortController | undefined>(undefined)
  const failureCount = useRef(0)
  const inFlightRef = useRef(0)
  const scopeRef = useRef('')
  const scopeGenerationRef = useRef(0)
  const scopeKey = `${sessionId ?? ''}\u0000${cwd ?? ''}`

  const isCurrentScope = useCallback((scope: string, generation: number) => (
    alive.current && scopeRef.current === scope && scopeGenerationRef.current === generation
  ), [])

  useEffect(() => {
    failureCount.current = 0
    inFlightRef.current = 0
    scopeRef.current = scopeKey
    scopeGenerationRef.current += 1
    requestRef.current?.abort()
    requestRef.current = undefined
    setSnap({ status: 'loading', data: null, error: '' })
    setBusy(false)
    setActionError('')
    setNotice('')
  }, [scopeKey])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (requestRef.current !== undefined) requestRef.current.abort()
    }
  }, [])

  const load = useCallback(async () => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return
    const requestScope = `${sessionId}\u0000${cwd}`
    const requestGeneration = scopeGenerationRef.current
    if (requestRef.current !== undefined) requestRef.current.abort()
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const response = await fetch(`${API.state}?${queryString({ sessionId, cwd })}`, { signal: controller.signal })
      const data: any = await response.json().catch(() => null)
      if (!response.ok || data === null || data.ok !== true) {
        throw new Error(typeof data?.error === 'string' && data.error !== '' ? data.error : `HTTP ${response.status}`)
      }
      if (controller.signal.aborted || !isCurrentScope(requestScope, requestGeneration)) return
      failureCount.current = 0
      setSnap({ status: 'ready', data: data.state, error: '' })
      setVersion(value => value + 1)
    } catch (error) {
      if (controller.signal.aborted || !isCurrentScope(requestScope, requestGeneration)) return
      const message = error instanceof Error ? error.message : String(error)
      failureCount.current = Math.min(failureCount.current + 1, 4)
      setSnap(previous => previous.data !== null
        ? { ...previous, error: message }
        : { status: 'error', data: null, error: message })
      // Advance the polling cycle even after a transient failure. The active
      // effect then schedules another bounded retry instead of getting stuck.
      setVersion(value => value + 1)
    }
  }, [sessionId, cwd, isCurrentScope])

  useEffect(() => {
    void load()
  }, [load])

  const data = snap.data
  const active = data !== null && (
    data.batch?.running === true
    || (data.batch?.activeKeys?.length ?? 0) > 0
    || (data.counts?.preparing ?? 0) + (data.counts?.running ?? 0) > 0
    || data.merge?.aiResolving === true
  )
  useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => { void load() }, 1200 * 2 ** failureCount.current)
    return () => clearTimeout(timer)
  }, [active, version, load])

  useEffect(() => {
    if (noticeState.text === '') return undefined
    const timer = setTimeout(() => setNoticeState({ id: 0, text: '' }), 6000)
    return () => clearTimeout(timer)
  }, [noticeState.id, noticeState.text])

  const applyState = useCallback((payload: any, requestScope: string, requestGeneration: number) => {
    if (isCurrentScope(requestScope, requestGeneration) && payload !== null && typeof payload === 'object' && payload.state !== undefined) {
      requestRef.current?.abort()
      failureCount.current = 0
      setSnap({ status: 'ready', data: payload.state, error: '' })
      setVersion(value => value + 1)
    }
    return payload
  }, [isCurrentScope])

  const call = useCallback(async (routePath: string, payload?: Record<string, unknown>, successText?: string) => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return undefined
    const requestScope = `${sessionId}\u0000${cwd}`
    const requestGeneration = scopeGenerationRef.current
    inFlightRef.current += 1
    setBusy(true)
    setActionError('')
    try {
      const response = await postJson(sessionId, cwd, routePath, payload ?? {})
      if (!isCurrentScope(requestScope, requestGeneration)) return undefined
      applyState(response, requestScope, requestGeneration)
      if (typeof successText === 'string' && successText !== '') setNotice(successText)
      return response
    } catch (error) {
      if (isCurrentScope(requestScope, requestGeneration)) setActionError(error instanceof Error ? error.message : String(error))
      return undefined
    } finally {
      if (isCurrentScope(requestScope, requestGeneration)) {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1)
        setBusy(inFlightRef.current > 0)
      }
    }
  }, [sessionId, cwd, applyState, isCurrentScope])

  const importFile = useCallback(async (file: File | null | undefined, mode = 'replace') => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '' || file === null || file === undefined) return
    const requestScope = `${sessionId}\u0000${cwd}`
    const requestGeneration = scopeGenerationRef.current
    inFlightRef.current += 1
    setBusy(true)
    setActionError('')
    try {
      const buffer = await file.arrayBuffer()
      if (!isCurrentScope(requestScope, requestGeneration)) return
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
      if (!isCurrentScope(requestScope, requestGeneration)) return
      applyState(parsed, requestScope, requestGeneration)
      const counts = parsed.counts ?? { added: 0, updated: 0, removed: 0 }
      setNotice(`${text(t, 'notice.imported', { name: file.name })}：${text(t, 'notice.importedCounts', counts)}`)
    } catch (error) {
      if (isCurrentScope(requestScope, requestGeneration)) setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (isCurrentScope(requestScope, requestGeneration)) {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1)
        setBusy(inFlightRef.current > 0)
      }
    }
  }, [sessionId, cwd, applyState, isCurrentScope, t])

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
