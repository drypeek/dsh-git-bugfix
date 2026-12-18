import { API, DIFF_ID, DIFF_KIND } from '../constants.js'
import { h, useEffect, useState } from '../react.js'
import { DIFF_STYLE } from '../styles.js'
import type { TranslateFn } from '../types.js'
import { queryString, rememberTabParams, tabParams, text } from '../utils.js'

export function diffDefinition(t: TranslateFn) {
  return {
    id: DIFF_ID,
    kind: DIFF_KIND,
    priority: 'builtin',
    multiple: true,
    title: () => t('diff.title'),
  }
}

export function Hunk({ hunk, index }: {
  hunk: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }
  index: number
}) {
  let oldLine = hunk.oldStart
  let newLine = hunk.newStart
  const rows = hunk.lines.map((line, lineIndex) => {
    const prefix = line.charAt(0)
    let before = ''
    let after = ''
    if (prefix === '+') {
      after = String(newLine)
      newLine += 1
    } else if (prefix === '-') {
      before = String(oldLine)
      oldLine += 1
    } else if (prefix === '\\') {
      // "\ No newline at end of file"
    } else {
      before = String(oldLine)
      after = String(newLine)
      oldLine += 1
      newLine += 1
    }
    const tone = prefix === '+' ? 'add' : (prefix === '-' ? 'del' : 'ctx')
    return h('div', { key: `${index}-${lineIndex}`, className: `bf-diff-line bf-diff-line--${tone}` },
      h('span', { className: 'bf-diff-no', 'aria-hidden': true }, before),
      h('span', { className: 'bf-diff-no', 'aria-hidden': true }, after),
      h('span', { className: 'bf-diff-code' }, line),
    )
  })
  return h('div', { className: 'bf-diff-hunk' },
    h('div', { className: 'bf-diff-hunk-head' }, `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`),
    rows,
  )
}

export function createDiffView(t: TranslateFn) {
  return function BugFixDiffView({ useTabInfo }: { useTabInfo: () => { tab: any } }) {
    const { tab } = useTabInfo()
    const params = tabParams(tab)
    const contentId = typeof tab?.contentId === 'string' ? tab.contentId : ''
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
    const cwd = typeof params.cwd === 'string' ? params.cwd : ''
    const key = typeof params.key === 'string' ? params.key : ''
    const conflictMode = params.conflict === '1'
    const file = typeof params.file === 'string' ? params.file : ''
    const bugId = typeof params.bugId === 'string' ? params.bugId : ''
    const bugTitle = typeof params.bugTitle === 'string' ? params.bugTitle : ''
    const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: any }>({ status: 'loading' })
    useEffect(() => {
      if (contentId !== '' && file !== '') rememberTabParams(contentId, { sessionId, cwd, key, conflict: conflictMode ? '1' : '', file, bugId, bugTitle })
    }, [contentId, sessionId, cwd, key, conflictMode, file, bugId, bugTitle])
    useEffect(() => {
      if (sessionId === '' || cwd === '' || file === '' || (!conflictMode && key === '')) {
        setState({ status: 'error', message: t('diff.noParams') })
        return undefined
      }
      const controller = new AbortController()
      setState({ status: 'loading' })
      const url = conflictMode
        ? `${API.conflictFile}?${queryString({ sessionId, cwd, file })}`
        : `${API.diff}?${queryString({ sessionId, cwd, key, file })}`
      fetch(url, { signal: controller.signal })
        .then(async response => {
          let data: any = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          if (!response.ok || data === null || data.ok !== true) {
            throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `HTTP ${response.status}`)
          }
          return data
        })
        .then(data => {
          if (!controller.signal.aborted) setState({ status: 'ready', data })
        })
        .catch(error => {
          if (controller.signal.aborted) return
          setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
        })
      return () => controller.abort()
    }, [sessionId, cwd, key, conflictMode, file, t])

    const comparison = state.status === 'ready' ? state.data.comparison : undefined
    const shownTitle = conflictMode
      ? t('diff.conflictContext')
      : (bugId !== '' ? text(t, 'diff.context', { id: `#${bugId}` }) : '')
    const head = h('div', { className: 'bf-diff-head' },
      h('div', { className: 'bf-diff-titleblock' },
        shownTitle !== '' && h('div', { className: 'bf-diff-context', title: bugTitle }, `${shownTitle}${bugTitle === '' ? '' : ` · ${bugTitle}`}`),
        h('div', { className: 'bf-diff-title', title: file }, file),
        state.status === 'ready' && state.data.truncated === true && h('div', { className: 'bf-muted' }, t('diff.truncated')),
      ),
      comparison !== undefined && comparison.kind === 'text' && h('span', { className: 'bf-diff-stat' },
        h('span', { className: 'bf-file-add' }, text(t, 'diff.added', { count: comparison.added })),
        ' ',
        h('span', { className: 'bf-file-del' }, text(t, 'diff.deleted', { count: comparison.deleted })),
      ),
    )
    let content: any
    if (state.status === 'loading') content = h('div', { className: 'bf-diff-status' }, t('diff.loading'))
    else if (state.status === 'error') content = h('div', { className: 'bf-diff-status bf-diff-status--error' }, text(t, 'diff.error', { message: state.message }))
    else if (comparison === undefined) content = h('div', { className: 'bf-diff-status' }, t('diff.missing'))
    else if (comparison.kind === 'binary') content = h('div', { className: 'bf-diff-status' }, t('diff.binary'))
    else if (comparison.kind === 'missing') content = h('div', { className: 'bf-diff-status' }, t('diff.missing'))
    else if (comparison.kind === 'conflict') {
      let section = 'ctx'
      content = h('div', { className: 'bf-diff-body' },
        comparison.lines.map((line: string, lineIndex: number) => {
          let tone = section
          if (/^<<<<<<<\s/.test(line)) {
            tone = 'marker'
            section = 'add'
          } else if (/^=======\s*$/.test(line)) {
            tone = 'marker'
            section = 'del'
          } else if (/^>>>>>>>\s/.test(line)) {
            tone = 'marker'
            section = 'ctx'
          }
          return h('div', { key: lineIndex, className: `bf-diff-line bf-diff-line--${tone}` },
            h('span', { className: 'bf-diff-no', 'aria-hidden': true }, String(lineIndex + 1)),
            h('span', { className: 'bf-diff-no', 'aria-hidden': true }, ''),
            h('span', { className: 'bf-diff-code' }, line),
          )
        }),
      )
    } else {
      content = h('div', { className: 'bf-diff-body' },
        comparison.hunks.map((hunk: any, index: number) => h(Hunk, { key: index, hunk, index })),
      )
    }
    return h('div', { className: 'bf-diff-root' },
      h('style', null, DIFF_STYLE),
      head,
      content,
    )
  }
}

export function createDiffTitle(t: TranslateFn) {
  return function BugFixDiffTitle({ useTabInfo }: { useTabInfo: () => { tab: any } }) {
    const { tab } = useTabInfo()
    const params = tabParams(tab)
    const file = typeof params.file === 'string' ? params.file : ''
    const bugId = typeof params.bugId === 'string' ? params.bugId : ''
    const short = file.split(/[\\/]/).pop() ?? ''
    const conflictMode = params.conflict === '1'
    const label = short === '' ? t('diff.title') : (conflictMode ? `⚠ ${short}` : (bugId === '' ? short : `#${bugId} ${short}`))
    return h('span', { title: file === '' ? t('diff.title') : `${text(t, 'diff.context', { id: bugId === '' ? '' : `#${bugId}` })} ${file}` }, label)
  }
}
