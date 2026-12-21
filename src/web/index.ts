import { createRoot } from 'react-dom/client'
import { h } from '../client/react.js'
import { STYLE } from '../client/styles.js'
import { App } from './App.js'
import { WEB_STYLE } from './styles.js'

function mount() {
  if (typeof document === 'undefined') return
  const style = document.createElement('style')
  style.textContent = `${STYLE}\n${WEB_STYLE}`
  document.head.appendChild(style)

  const container = document.getElementById('root')
  if (!container) return
  createRoot(container).render(h(App))
}

mount()
