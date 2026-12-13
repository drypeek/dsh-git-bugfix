/**
 * dsh-git-bugfix — Host half.
 *
 * Registers the authenticated `/api/dsh-git-bugfix/*` routes on the Web connection and
 * owns the per-repository defect-fix state. The browser half registers the
 * 「bug修改」 conversation view and the right-sidebar file comparison tab.
 *
 * Git remains local-only: fixes run in dedicated local worktrees on local
 * `bugfix/*` branches, and applying a fix to the user's branch is a local
 * cherry-pick. No route touches a remote.
 */

import { Fixer, FixerError } from './lib/fixer.js'
import { RepoStore } from './lib/state.js'

/** The Host services this plugin requires; the browser surface provides them. */
export const inject = ['connection']

/** Largest request body the import route accepts, in bytes. */
const MAX_IMPORT_BYTES = 32 * 1024 * 1024

/**
 * Wrap one value as a JSON response.
 * @param {unknown} value - JSON-safe payload.
 * @param {number} [status] - HTTP status.
 * @returns {Response} the response.
 */
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Extract session facts from query parameters and a JSON body.
 * @param {URLSearchParams} params - query parameters.
 * @param {object} body - parsed JSON body, when any.
 * @returns {{ sessionId: string, cwd: string }} request facts.
 */
function requestFacts(params, body) {
  const source = body !== null && typeof body === 'object' ? body : {}
  const sessionId = typeof source.sessionId === 'string' ? source.sessionId : (params.get('sessionId') ?? '')
  const cwd = typeof source.cwd === 'string' ? source.cwd : (params.get('cwd') ?? '')
  return { sessionId, cwd }
}

/**
 * Host plugin entry: construct the store and fixer, then register the routes.
 * @param {object} ctx - Host Cordis context.
 */
export function apply(ctx) {
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new Fixer({ ctx, store })

  /**
   * Register one bounded JSON route.
   * @param {string} path - exact route path.
   * @param {'GET' | 'POST'} method - HTTP method.
   * @param {'json' | 'bytes' | 'none'} bodyMode - request body handling.
   * @param {(context: { request: Request, params: URLSearchParams, body: any, bytes: Buffer | undefined, facts: { sessionId: string, cwd: string } }) => Promise<object>} handler - route body.
   */
  const route = (path, method, bodyMode, handler) => {
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods: [method],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url)
          const params = url.searchParams
          let body = null
          let bytes
          if (method !== 'GET') {
            const buffer = Buffer.from(await request.arrayBuffer())
            if (buffer.length > MAX_IMPORT_BYTES) {
              return jsonResponse({ ok: false, code: 'body-too-large', error: '请求内容过大' }, 413)
            }
            if (bodyMode === 'json') {
              const text = buffer.toString('utf8').trim()
              body = text === '' ? {} : JSON.parse(text)
            } else if (bodyMode === 'bytes') {
              bytes = buffer
            }
          }
          const facts = requestFacts(params, body)
          const value = await handler({ request, params, body, bytes, facts })
          return jsonResponse(value)
        } catch (error) {
          if (error instanceof FixerError) {
            return jsonResponse({ ok: false, code: error.code, error: error.message }, 400)
          }
          ctx.logger?.warn?.(`[dsh-git-bugfix] 请求失败：${String(error)}`)
          return jsonResponse({
            ok: false,
            code: 'internal',
            error: error instanceof Error ? error.message : String(error),
          }, 500)
        }
      },
    }), `dsh-git-bugfix: route ${path}`)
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

  route('/api/dsh-git-bugfix/integrate', 'POST', 'json', async ({ facts }) => {
    const result = await fixer.integrate(facts)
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

  route('/api/dsh-git-bugfix/settings', 'POST', 'json', async ({ facts, body }) => ({
    ok: true,
    state: await fixer.updateSettings(facts, {
      parallel: body?.parallel,
      verify: body?.verify,
      skillPath: body?.skillPath,
      baseBranch: body?.baseBranch,
      commitTemplate: body?.commitTemplate,
      autoApply: body?.autoApply,
      diagnoseMode: body?.diagnoseMode,
      subagentProvider: body?.subagentProvider,
    }),
  }))

  route('/api/dsh-git-bugfix/rescan', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rescan(facts) }))

  route('/api/dsh-git-bugfix/brief/refresh', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rebuildBrief(facts) }))

  route('/api/dsh-git-bugfix/clear', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.clear(facts) }))

  route('/api/dsh-git-bugfix/cleanup/retry', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.retryCleanup(facts) }))

  route('/api/dsh-git-bugfix/cleanup/open', 'POST', 'json', async ({ facts, body }) => {
    const targetPath = typeof body?.path === 'string' ? body.path : ''
    return fixer.openCleanupPath(facts, targetPath)
  })

  route('/api/dsh-git-bugfix/cleanup/dismiss', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.dismissCleanup(facts) }))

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

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/dsh-git-bugfix/attachment',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url)
        const facts = requestFacts(url.searchParams, null)
        const file = url.searchParams.get('path') ?? ''
        if (file === '') return jsonResponse({ ok: false, code: 'missing-argument', error: '缺少附件路径' }, 400)
        const { bytes, mime } = await fixer.readAttachment(facts, file)
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': mime, 'cache-control': 'no-store' },
        })
      } catch (error) {
        if (error instanceof FixerError) {
          return jsonResponse({ ok: false, code: error.code, error: error.message }, 400)
        }
        return jsonResponse({ ok: false, code: 'internal', error: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  }), 'dsh-git-bugfix: route /api/dsh-git-bugfix/attachment')
}
