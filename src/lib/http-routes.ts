import { checkedCliModel, isCliEngineId } from './cli-agents/adapters.js'
import { Fixer, FixerError } from './fixer.js'
import { createDesktopShortcut } from './shortcut.js'
import type { CordisLogger, RequestFacts } from './types.js'

const MAX_IMPORT_BYTES = 32 * 1024 * 1024

export interface RouteEntry {
  path: string
  method: 'GET' | 'POST'
  fetch: (request: Request) => Promise<Response>
}

export function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

export function requestFacts(params: URLSearchParams, body: Record<string, unknown> | null): RequestFacts {
  const source = body !== null && typeof body === 'object' ? body : {}
  const sessionId = typeof source.sessionId === 'string' ? source.sessionId : (params.get('sessionId') ?? '')
  const cwd = typeof source.cwd === 'string' ? source.cwd : (params.get('cwd') ?? '')
  return { sessionId, cwd }
}

export function createFixerRoutes(fixer: Fixer, logger?: CordisLogger, mode: 'desktop' | 'web' = 'web'): RouteEntry[] {
  const routes: RouteEntry[] = []

  const route = (
    path: string,
    method: 'GET' | 'POST',
    bodyMode: 'json' | 'bytes' | 'none',
    handler: (context: {
      request: Request
      params: URLSearchParams
      body: any
      bytes: Buffer | undefined
      facts: RequestFacts
    }) => Promise<unknown>,
  ) => {
    routes.push({
      path,
      method,
      fetch: async (request: Request) => {
        try {
          const url = new URL(request.url)
          const params = url.searchParams
          let body: any = null
          let bytes: Buffer | undefined
          if (method !== 'GET') {
            const buffer = Buffer.from(await request.arrayBuffer())
            if (buffer.length > MAX_IMPORT_BYTES) {
              return jsonResponse({ ok: false, code: 'body-too-large', error: '请求内容过大' }, 413)
            }
            if (bodyMode === 'json') {
              const text = buffer.toString('utf8').trim()
              if (text === '') {
                body = {}
              } else {
                try {
                  body = JSON.parse(text)
                } catch {
                  throw new FixerError('invalid-json', '请求 JSON 格式无效')
                }
              }
            } else if (bodyMode === 'bytes') {
              bytes = buffer
            }
          }
          const facts = requestFacts(params, body)
          const value = await handler({ request, params, body, bytes, facts })
          if (mode === 'desktop' && value && typeof value === 'object' && 'state' in value) {
            const state = value.state as { settings?: Record<string, unknown> } | null
            if (state?.settings) state.settings = { ...state.settings, subagentProvider: 'spawn', subagentModel: '', subagentModels: {} }
          }
          return jsonResponse(value)
        } catch (error) {
          if (error instanceof FixerError) {
            return jsonResponse({ ok: false, code: error.code, error: error.message }, error.code === 'state-stale' || error.code === 'repository-busy' ? 409 : 400)
          }
          logger?.warn?.(`[dsh-git-bugfix] 请求失败：${String(error)}`)
          return jsonResponse({
            ok: false,
            code: 'internal',
            error: error instanceof Error ? error.message : String(error),
          }, 500)
        }
      },
    })
  }

  route('/api/dsh-git-bugfix/state', 'GET', 'none', async ({ facts }) => ({ ok: true, state: await fixer.getState(facts) }))

  route('/api/dsh-git-bugfix/import', 'POST', 'bytes', async ({ facts, params, bytes }) => {
    if (bytes === undefined || bytes.length === 0) throw new FixerError('empty-body', '没有收到表格文件内容')
    const mode = params.get('mode') === 'append' ? 'append' : 'replace'
    const filename = params.get('name') ?? ''
    const result = await fixer.importExcel(facts, bytes, mode, filename)
    return { ok: true, state: result.state, counts: result.counts }
  })

  route('/api/dsh-git-bugfix/append-description', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const text = typeof body?.text === 'string' ? body.text : ''
    return { ok: true, state: await fixer.appendDescription(facts, key, text) }
  })

  route('/api/dsh-git-bugfix/import-text', 'POST', 'json', async ({ facts, body }) => {
    const result = await fixer.importText(facts, {
      title: body?.title,
      content: body?.content,
      mode: body?.mode,
      images: body?.images,
    })
    return { ok: true, state: result.state, bug: result.bug }
  })

  route('/api/dsh-git-bugfix/edit', 'POST', 'json', async ({ facts, body }) => ({
    ok: true,
    state: await fixer.editDefect(facts, {
      key: body?.key,
      title: body?.title,
      analysis: body?.analysis,
      addImages: body?.addImages,
      removeImages: body?.removeImages,
    }),
  }))

  route('/api/dsh-git-bugfix/fix', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const state = await fixer.startSingle(facts, key, { verify: body?.verify, retry: body?.retry })
    return { ok: true, state }
  })

  route('/api/dsh-git-bugfix/continue', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const guidance = typeof body?.guidance === 'string' ? body.guidance : ''
    return { ok: true, state: await fixer.continueFix(facts, key, guidance, body?.images) }
  })

  route('/api/dsh-git-bugfix/batch', 'POST', 'json', async ({ facts, body }) => {
    const state = await fixer.startBatch(facts, {
      keys: body?.keys,
      parallel: body?.parallel,
      verify: body?.verify,
    })
    return { ok: true, state }
  })

  route('/api/dsh-git-bugfix/stop', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key.trim() : ''
    return { ok: true, state: await fixer.stop(facts, key) }
  })

  route('/api/dsh-git-bugfix/merge', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const result = await fixer.merge(facts, key)
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/dsh-git-bugfix/apply-all', 'POST', 'json', async ({ facts }) => {
    const result = await fixer.applyPending(facts)
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/dsh-git-bugfix/integrate', 'POST', 'json', async ({ facts, body }) => {
    const result = await fixer.integrate(facts, { confirmCleanup: body?.confirmCleanup === true })
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/dsh-git-bugfix/integration/reset', 'POST', 'json', async ({ facts }) => ({
    ok: true,
    state: await fixer.resetIntegration(facts),
  }))

  route('/api/dsh-git-bugfix/merge/continue', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.continueMerge(facts) }))

  route('/api/dsh-git-bugfix/merge/abort', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.abortMerge(facts) }))

  route('/api/dsh-git-bugfix/merge/ai-cancel', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.cancelMergeAi(facts) }))

  route('/api/dsh-git-bugfix/merge/ai-resolve', 'POST', 'json', async ({ facts, body }) => {
    const guidance = typeof body?.guidance === 'string' ? body.guidance.trim() : ''
    const result = await fixer.resolveMergeWithAi(facts, guidance)
    return { ok: true, state: result.state, resolved: result.resolved, message: result.message }
  })

  route('/api/dsh-git-bugfix/conflict-file', 'GET', 'none', async ({ facts, params }) => {
    const file = params.get('file') ?? ''
    if (file === '') throw new FixerError('missing-argument', '缺少文件路径')
    return fixer.conflictFile(facts, file)
  })

  route('/api/dsh-git-bugfix/discard', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.discard(facts, key) }
  })

  route('/api/dsh-git-bugfix/mark-fixed', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.markFixed(facts, key) }
  })

  route('/api/dsh-git-bugfix/delete', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.deleteDefect(facts, key) }
  })

  route('/api/dsh-git-bugfix/withdraw', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.withdraw(facts, key) }
  })

  route('/api/dsh-git-bugfix/retry', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.retry(facts, key) }
  })

  route('/api/dsh-git-bugfix/settings', 'POST', 'json', async ({ facts, body }) => {
    if (mode === 'web') {
      if (body?.subagentProvider !== undefined && body.subagentProvider !== 'spawn' && !isCliEngineId(body.subagentProvider)) {
        throw new FixerError('invalid-engine', '无效的 AI 引擎')
      }
      try {
        checkedCliModel(body?.subagentModel)
      } catch (error) {
        throw new FixerError('invalid-model', error instanceof Error ? error.message : String(error))
      }
    }
    const state = await fixer.updateSettings(facts, {
      parallel: body?.parallel,
      verify: body?.verify,
      skillPath: body?.skillPath,
      baseBranch: body?.baseBranch,
      commitTemplate: body?.commitTemplate,
      autoApply: body?.autoApply,
      diagnoseMode: body?.diagnoseMode,
      ...(mode === 'web' ? { subagentProvider: body?.subagentProvider, subagentModel: body?.subagentModel } : {}),
    })
    return { ok: true, state }
  })

  route('/api/dsh-git-bugfix/rescan', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rescan(facts) }))

  route('/api/dsh-git-bugfix/brief/refresh', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rebuildBrief(facts) }))

  route('/api/dsh-git-bugfix/clear', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.clear(facts) }))

  route('/api/dsh-git-bugfix/cleanup/retry', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.retryCleanup(facts) }))

  route('/api/dsh-git-bugfix/cleanup/open', 'POST', 'json', async ({ facts, body }) => {
    const targetPath = typeof body?.path === 'string' ? body.path : ''
    return fixer.openCleanupPath(facts, targetPath)
  })

  route('/api/dsh-git-bugfix/cleanup/dismiss', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.dismissCleanup(facts) }))

  route('/api/dsh-git-bugfix/shortcut', 'POST', 'json', async () => {
    const created = await createDesktopShortcut()
    return { ok: true, path: created.path }
  })

  route('/api/dsh-git-bugfix/diff', 'GET', 'none', async ({ facts, params }) => {
    const key = params.get('key') ?? ''
    const file = params.get('file') ?? ''
    if (key === '' || file === '') throw new FixerError('missing-argument', '缺少缺陷标识或文件路径')
    return fixer.diff(facts, key, file)
  })

  route('/api/dsh-git-bugfix/activity', 'GET', 'none', async ({ facts, params }) => {
    const key = params.get('key') ?? ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return fixer.activity(facts, key)
  })

  routes.push({
    path: '/api/dsh-git-bugfix/attachment',
    method: 'GET',
    fetch: async (request: Request) => {
      try {
        const url = new URL(request.url)
        const facts = requestFacts(url.searchParams, null)
        const file = url.searchParams.get('path') ?? ''
        if (file === '') return jsonResponse({ ok: false, code: 'missing-argument', error: '缺少附件路径' }, 400)
        const { bytes, mime } = await fixer.readAttachment(facts, file)
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: { 'content-type': mime, 'cache-control': 'no-store' },
        })
      } catch (error) {
        if (error instanceof FixerError) {
          return jsonResponse({ ok: false, code: error.code, error: error.message }, error.code === 'state-stale' || error.code === 'repository-busy' ? 409 : 400)
        }
        return jsonResponse({ ok: false, code: 'internal', error: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  })

  return routes
}
