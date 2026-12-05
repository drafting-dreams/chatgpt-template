import { createRoot } from 'react-dom/client'
import browser from 'webextension-polyfill'
import App from '../content/App'
import React from 'react'
import '../globals.css'

const PENDING_KEY = 'chatgpt-template-pending-grok-v2'
const PENDING_PATH_KEY = 'chatgpt-template-pending-grok-path'
const PAGE_REQUEST = 'chatgpt-template-grok-request'
const PAGE_RESULT = 'chatgpt-template-grok-result'

const normalized = (value: string | null | undefined) =>
  (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

const isNewChatControl = (el: Element) => {
  const label = normalized(el.getAttribute('aria-label'))
  const text = normalized(el.textContent)
  return label === 'new chat' || text === 'new chat'
}

// Grok's sidebar "New chat" control is a button (the old "New Chat" anchor is gone).
// A second control with the same name sits beside the chat list, so prefer the
// topmost visible one, which is the primary sidebar action.
const findNewChat = (): HTMLElement | null => {
  const controls = [...document.querySelectorAll('button, a, [role="button"]')].filter(isNewChatControl)
  if (controls.length === 0) {
    const label = [...document.querySelectorAll('span, div, p')].find(
      (el) => el.childElementCount === 0 && normalized(el.textContent) === 'new chat',
    )
    const control = label?.closest('button, a, [role="button"]')
    if (control) controls.push(control)
  }

  const visible = controls.filter((el) => {
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  visible.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  return (visible[0] as HTMLElement | undefined) ?? null
}

const press = (el: HTMLElement) => {
  const eventInit = { bubbles: true, cancelable: true, view: window }
  el.dispatchEvent(new PointerEvent('pointerdown', eventInit))
  el.dispatchEvent(new MouseEvent('mousedown', eventInit))
  el.dispatchEvent(new PointerEvent('pointerup', eventInit))
  el.dispatchEvent(new MouseEvent('mouseup', eventInit))
  el.click()
}

const getEditor = () =>
  (document.querySelector("div.ProseMirror[contenteditable='true'][aria-label='Message Grok']") ||
    document.querySelector(
      "div.ProseMirror[contenteditable='true'][aria-label='Ask Grok anything']",
    ) ||
    document.querySelector("div.ProseMirror[contenteditable='true']")) as HTMLElement | null

const plain = (value: string) => value.replace(/[\s\u200b]/g, '')

const snippetOf = (value: string) => plain(value).slice(0, 24)

const composerHasValue = (value: string) => {
  const editor = getEditor()
  const snippet = snippetOf(value)
  if (!editor || !snippet) return false
  return plain(editor.innerText).includes(snippet)
}

const contentArea = () => document.getElementById('grok-content-area')

const youHeading = () =>
  [...(contentArea()?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])].some(
    (heading) => heading.textContent?.trim() === 'You',
  )

// The sidebar and the conversation we are leaving both contain earlier prompts.
// Only a "You" message in the current content column counts as this prompt
// already having been sent.
const promptPosted = (value: string) => {
  const snippet = snippetOf(value)
  const column = contentArea()
  if (!snippet || !column || composerHasValue(value) || !youHeading()) return false
  return plain(column.innerText).includes(snippet)
}

// Ask the page-world helper to drive ProseMirror. DOM events and data
// attributes are shared; the editor object itself is not.
const callPage = (action: 'insert' | 'send', text = '') =>
  new Promise<string>((resolve) => {
    const node = document.createElement('span')
    node.dataset.action = action
    node.textContent = text
    node.style.display = 'none'
    document.documentElement.appendChild(node)
    let settled = false
    const finish = (status: string) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      node.remove()
      resolve(status)
    }
    const timer = window.setTimeout(() => finish('timeout'), 1000)
    node.addEventListener(PAGE_RESULT, () => finish(node.dataset.status || 'none'))
    node.dispatchEvent(new Event(PAGE_REQUEST, { bubbles: true }))
  })

const findSendButton = (editor: HTMLElement | null) => {
  const labeled = document.querySelector<HTMLButtonElement>(
    "button[data-testid='chat-submit'], button[type='submit'], button[aria-label='Submit'], button[aria-label='Send'], button[aria-label='Send message'], button[aria-label='Send prompt']",
  )
  if (labeled) return labeled
  const root = editor?.closest('form') ?? editor?.parentElement?.parentElement?.parentElement
  return (
    [...(root?.querySelectorAll('button') ?? [])].find((button) =>
      /send|submit/i.test(
        `${button.getAttribute('aria-label') ?? ''} ${button.getAttribute('data-testid') ?? ''}`,
      ),
    ) ?? null
  )
}

let lastInsertStatus = ''

const placeText = async (value: string) => {
  const editor = getEditor()
  if (!editor) return false
  if (composerHasValue(value)) return true

  editor.focus()
  const selection = window.getSelection()
  if (selection) {
    const range = document.createRange()
    range.selectNodeContents(editor)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  document.execCommand('insertText', false, value)
  if (composerHasValue(value)) return true

  lastInsertStatus = await callPage('insert', value)
  return composerHasValue(value) || lastInsertStatus === 'ok'
}

const clickSend = (value: string) => {
  const started = Date.now()
  const attempt = () => {
    if (!composerHasValue(value) && lastInsertStatus !== 'ok') return
    const editor = getEditor()
    const button = findSendButton(editor)
    if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
      button.click()
      return
    }
    if (Date.now() - started > 2000) {
      void callPage('send')
      return
    }
    window.setTimeout(attempt, 100)
  }
  attempt()
}

// The route can flip to grok.com, or to a new /c/<id>, before the old transcript
// unmounts, and that same navigation clears anything typed too early. Wait until
// this document has left the conversation we started from and its "You" message
// is gone, then put the text back if the fresh composer wipes it.
const freshChatReady = (previousPath: string | null) => {
  if (previousPath && location.pathname === previousPath) return false
  if (!getEditor()) return false
  if (previousPath && youHeading()) return false
  return true
}

const clearPending = () => {
  sessionStorage.removeItem(PENDING_KEY)
  sessionStorage.removeItem(PENDING_PATH_KEY)
}

const sendWhenReady = (value: string, previousPath: string | null) => {
  const started = Date.now()
  let didSend = false
  const attempt = async () => {
    if (didSend) return
    // Restoring after a reload: the prompt is already in this chat.
    if (!previousPath && promptPosted(value)) {
      clearPending()
      return
    }
    const timedOut = Date.now() - started > 8000
    if (!freshChatReady(previousPath) && !timedOut) {
      window.setTimeout(attempt, 150)
      return
    }
    const placed = await placeText(value)
    if (!placed) {
      if (!timedOut) window.setTimeout(attempt, 200)
      return
    }
    await new Promise((resolve) => window.setTimeout(resolve, 250))
    if (!composerHasValue(value) && lastInsertStatus !== 'ok') {
      if (!timedOut) window.setTimeout(attempt, 150)
      return
    }
    didSend = true
    clearPending()
    clickSend(value)
  }
  void attempt()
}

const handleSubmit = (value: string) => {
  const previousPath = location.pathname
  const inConversation = /^\/c\//.test(previousPath)
  if (!inConversation) {
    sendWhenReady(value, null)
    return
  }

  // Survive a full navigation if the button click reloads the page. A new chat
  // can land on grok.com or on a different /c/<id>, so remember the path we left.
  sessionStorage.setItem(PENDING_KEY, value)
  sessionStorage.setItem(PENDING_PATH_KEY, previousPath)
  const newChat = findNewChat()
  if (newChat) {
    press(newChat)
    sendWhenReady(value, previousPath)
    return
  }

  location.assign('https://grok.com/')
}

const PANEL_WIDTH = 350

const extensionRoot = document.createElement('div')
extensionRoot.id = 'chatgpt-template'
extensionRoot.style.cssText = `position:fixed;top:0;right:0;width:${PANEL_WIDTH}px;height:100vh;overflow-y:auto;z-index:2147483647;border-left:1px solid rgba(255,255,255,0.1);`

// Grok's TipTap composer grabs focus on document-level keystrokes, so keep
// keyboard events inside our panel to stop typing here from jumping focus back
// to Grok's input. React's handlers run inside the shadow tree before the event
// reaches this host, so submitting still works.
;['keydown', 'keyup', 'keypress', 'beforeinput'].forEach((type) => {
  extensionRoot.addEventListener(type, (e) => e.stopPropagation())
})

const shadowRoot = extensionRoot.attachShadow({ mode: 'open' })

const styleLink = document.createElement('link')
styleLink.rel = 'stylesheet'
styleLink.href = browser.runtime.getURL('grok_content.css')
shadowRoot.appendChild(styleLink)

const mountPoint = document.createElement('div')
shadowRoot.appendChild(mountPoint)

// Grok centers its conversation and sticky composer inside #grok-content-area,
// the full-height region beside the sidebar. Padding its right edge shrinks that
// region so everything re-centers into the space left of the panel.
const findContentColumn = (): HTMLElement | null =>
  document.getElementById('grok-content-area')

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
  createRoot(mountPoint).render(<App onSubmit={handleSubmit} />)

  sessionStorage.removeItem('chatgpt-template-pending-grok')
  const pending = sessionStorage.getItem(PENDING_KEY)
  const pendingPath = sessionStorage.getItem(PENDING_PATH_KEY)
  if (pending && location.pathname !== pendingPath) {
    sendWhenReady(pending, null)
  }

  reserveSpace()
  // Grok re-renders the content area on navigation (including our own "New Chat"
  // click), so re-apply the reservation whenever the DOM changes.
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
