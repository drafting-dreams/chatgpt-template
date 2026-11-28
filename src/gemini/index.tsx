import { createRoot } from 'react-dom/client'
import browser from 'webextension-polyfill'
import App from '../content/App'
import React from 'react'
import '../globals.css'

const PENDING_KEY = 'chatgpt-template-pending-gemini'
const DRAFT_ID = 'chatgpt-template-gemini-draft'
const BIND = 'chatgpt-template-gemini-bind'

// The page-world script reads this during the same Enter keydown, after React
// has called onSubmit and before the event leaves the panel.
const publish = (value: string) => {
  let node = document.getElementById(DRAFT_ID)
  if (!node) {
    node = document.createElement('span')
    node.id = DRAFT_ID
    node.style.display = 'none'
    document.documentElement.appendChild(node)
  }
  node.textContent = value
}

const handleSubmit = (value: string) => {
  publish(value)
  sessionStorage.setItem(PENDING_KEY, value)
}

const PANEL_WIDTH = 350

const extensionRoot = document.createElement('div')
extensionRoot.id = 'chatgpt-template'
extensionRoot.style.cssText = `position:fixed;top:0;right:0;width:${PANEL_WIDTH}px;height:100vh;overflow-y:auto;z-index:2147483647;border-left:1px solid rgba(255,255,255,0.1);`

// Gemini's composer listens for document-level keystrokes. Keep events from
// the panel from reaching the page; React's handlers run inside the shadow
// tree before the event reaches this host, so submitting still works.
// keydown is stopped by the page-world listener, which is registered first so
// it can insertText while Enter is still a user action.
;['keyup', 'keypress', 'beforeinput', 'paste'].forEach((type) => {
  extensionRoot.addEventListener(type, (e) => e.stopPropagation())
})

const shadowRoot = extensionRoot.attachShadow({ mode: 'open' })

const styleLink = document.createElement('link')
styleLink.rel = 'stylesheet'
styleLink.href = browser.runtime.getURL('gemini_content.css')
shadowRoot.appendChild(styleLink)

const mountPoint = document.createElement('div')
shadowRoot.appendChild(mountPoint)

// The chat column is the region beside the sidebar. Padding its right edge
// re-centers the conversation and the composer into the space left of the panel.
const findContentColumn = (): HTMLElement | null => document.querySelector('bard-sidenav-content')

let reservedColumn: HTMLElement | null = null
const reserveSpace = () => {
  if (
    reservedColumn &&
    document.contains(reservedColumn) &&
    reservedColumn.style.paddingRight === `${PANEL_WIDTH}px`
  ) {
    return
  }
  const column = findContentColumn()
  if (column) {
    column.style.paddingRight = `${PANEL_WIDTH}px`
    reservedColumn = column
  }
}

setTimeout(() => {
  document.body.appendChild(extensionRoot)
  extensionRoot.dispatchEvent(new Event(BIND, { bubbles: true }))
  createRoot(mountPoint).render(<App onSubmit={handleSubmit} />)

  reserveSpace()
  // Gemini re-renders the content column on navigation (including our own
  // "New chat" click), so re-apply the reservation whenever the DOM changes.
  let scheduled = false
  const observer = new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      reserveSpace()
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
}, 1000)
