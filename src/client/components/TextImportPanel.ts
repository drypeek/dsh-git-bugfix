import { h, useState } from '../react.js'
import type { ClipboardImage, TranslateFn } from '../types.js'
import { readClipboardImages, text } from '../utils.js'

export function TextImportPanel({ t, busy, onSubmit, onCancel }: {
  t: TranslateFn
  busy: boolean
  onSubmit: (payload: { title: string; content: string; mode: string; images: Array<{ name: string; mime: string; dataBase64: string }> }) => Promise<boolean>
  onCancel: () => void
}) {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [images, setImages] = useState<ClipboardImage[]>([])
  const [mode, setMode] = useState<'append' | 'replace'>('append')
  const [localError, setLocalError] = useState('')
  const onPaste = async (event: any) => {
    const added = await readClipboardImages(event, images.length)
    if (added.length > 0) setImages(prev => [...prev, ...added].slice(0, 4))
  }
  const submit = async () => {
    if (title.trim() === '' && content.trim() === '') {
      setLocalError(t('textImport.empty'))
      return
    }
    setLocalError('')
    const ok = await onSubmit({
      title,
      content,
      mode,
      images: images.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
    })
    if (ok) {
      setTitle('')
      setContent('')
      setImages([])
    }
  }
  return h('section', { className: 'bf-settings-panel', 'aria-label': t('textImport.title') },
    h('div', { className: 'bf-settings-head' },
      h('span', { className: 'bf-settings-title' }, t('textImport.title')),
      h('span', { className: 'bf-muted' }, t('toolbar.importTextHint')),
    ),
    h('div', { className: 'bf-settings-grid' },
      h('label', { className: 'bf-field bf-field--wide' },
        h('span', { className: 'bf-field-label' }, t('textImport.summaryLabel')),
        h('input', {
          className: 'bf-search',
          style: { width: '100%', boxSizing: 'border-box' },
          type: 'text',
          value: title,
          disabled: busy,
          placeholder: t('textImport.summaryPlaceholder'),
          onChange: (event: any) => {
            setTitle(event.target.value)
            setLocalError('')
          },
        }),
      ),
      h('label', { className: 'bf-field bf-field--wide' },
        h('span', { className: 'bf-field-label' }, t('textImport.contentLabel')),
        h('textarea', {
          className: 'bf-textarea',
          rows: 4,
          value: content,
          disabled: busy,
          placeholder: t('textImport.contentPlaceholder'),
          onPaste,
          onChange: (event: any) => {
            setContent(event.target.value)
            setLocalError('')
          },
        }),
        h('span', { className: 'bf-field-hint' }, t('bug.pasteImageHint')),
      ),
      images.length > 0 && h('div', { className: 'bf-field bf-field--wide' },
        h('span', { className: 'bf-muted' }, text(t, 'bug.imagesLabel', { count: images.length })),
        h('div', { className: 'bf-thumbs' }, images.map((img, idx) => h('div', { key: idx, className: 'bf-thumb' },
          h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
          h('button', {
            type: 'button',
            className: 'bf-thumb-remove',
            onClick: () => setImages(prev => prev.filter((_, i) => i !== idx)),
            'aria-label': 'Remove image',
          }, '×'),
        ))),
      ),
    ),
    localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
    h('div', { className: 'bf-settings-actions bf-row' },
      h('select', {
        className: 'bf-select',
        value: mode,
        disabled: busy,
        'aria-label': t('import.mode'),
        onChange: (event: any) => setMode(event.target.value === 'replace' ? 'replace' : 'append'),
      },
      h('option', { value: 'append' }, t('import.append')),
      h('option', { value: 'replace' }, t('import.replace')),
      ),
      h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: submit }, t('textImport.submit')),
      h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('textImport.cancel')),
    ),
  )
}
