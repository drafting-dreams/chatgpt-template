// Runs in the page's own JavaScript world. Gemini's composer is a Quill
// editor attached to <rich-textarea> as __quill. setText fills the model, but
// this composer keeps Dictate in the toolbar until execCommand runs inside a
// real keydown listener. A custom event from the content script does not
// count as that key, so the panel's Enter is handled here.
const DRAFT_ID = 'chatgpt-template-gemini-draft'
const BIND = 'chatgpt-template-gemini-bind'
const PENDING_KEY = 'chatgpt-template-pending-gemini'

type Quill = {
  setText: (text: string) => void
  getText: () => string
  focus: () => void
}

type RichTextarea = HTMLElement & { __quill?: Quill }

const plain = (value: string) => value.replace(/[\s\u200b]/g, '')

const inConversation = () => /^\/app\/[^/]+/.test(location.pathname)

// The sidebar row is the New chat control. With the sidebar collapsed that row
// has no box, and the visible control is the sparkle link with the same label.
// Both are router navigations. location.assign reloads the tab and drops the
// keypress, so the prompt never gets sent.
const newChatLink = (): HTMLAnchorElement | null => {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[aria-label="New chat"]')]
  const visible = (link: HTMLAnchorElement) => {
    const rect = link.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  return (
    links.find((link) => link.classList.contains('gem-nav-list-item') && visible(link)) ??
    links.find(visible) ??
    links.find((link) => link.classList.contains('gem-nav-list-item')) ??
    null
  )
}

const quillHost = (): RichTextarea | null => {
  const hosts = [...document.querySelectorAll('rich-textarea')] as RichTextarea[]
  const visible = hosts.filter((host) => {
    const rect = host.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && host.__quill
  })
  return visible[0] ?? hosts.find((host) => host.__quill) ?? null
}

const inserted = (quill: Quill, text: string) => {
  const snippet = plain(text).slice(0, 24)
  if (!snippet) return false
  return plain(quill.getText()).includes(snippet)
}

const sendButton = (): HTMLButtonElement | null => {
  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>(
      "input-area-v2 button[aria-label='Send message'], button[aria-label='Send message']",
    ),
  ]
  return (
    buttons.find((button) => {
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false
      const rect = button.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }) ?? null
  )
}

const editorOf = (host: RichTextarea | null) =>
  host?.querySelector<HTMLElement>('.ql-editor') ?? null

// setText never reveals Send. insertText does, while Enter is still a user
// action in this page-world listener. An identical replacement is ignored, so
// the edit has to change the text.
const revealSend = (text: string) => {
  const host = quillHost()
  const quill = host?.__quill
  const editor = editorOf(host)
  if (!quill || !editor) return 'no-editor'
  try {
    quill.focus()
    quill.setText(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'insert-failed'
    return `err:${message}`
  }
  if (!inserted(quill, text)) return 'empty-after'
  if (sendButton()) return 'ok'
  editor.focus()
  const focused = document.activeElement === editor || editor.contains(document.activeElement)
  if (!focused) return 'unfocused'
  // Replacing the text with itself does not count as an edit. A trailing
  // space is a real change, which is what reveals Send.
  const selection = window.getSelection()
  if (!selection) return 'no-selection'
  const range = document.createRange()
  range.selectNodeContents(editor)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
  document.execCommand('insertText', false, ' ')
  return sendButton() ? 'ok' : 'filled'
}

const finishSend = () => {
  const button = sendButton()
  if (!button) return false
  sessionStorage.removeItem(PENDING_KEY)
  const draft = document.getElementById(DRAFT_ID)
  if (draft) draft.textContent = ''
  button.click()
  return true
}

// Prime the composer once. A later setText drops the Send button that the
// trusted input just revealed. On a conversation, open a new chat first and
// wait until that composer is empty — the previous one stays mounted briefly
// and a full reload would throw away this keypress.
const sendDraft = (text: string) => {
  const previousPath = inConversation() ? location.pathname : null
  const started = Date.now()
  let primed = false
  let clickedNewChat = false
  let openedSidebar = false

  const leaveConversation = () => {
    if (!previousPath || location.pathname !== previousPath) return
    const link = newChatLink()
    if (!link && !openedSidebar) {
      openedSidebar = true
      document.querySelector<HTMLElement>('button[aria-label="Open sidebar"]')?.click()
      return
    }
    if (link && !clickedNewChat) {
      clickedNewChat = true
      link.click()
      return
    }
    if (clickedNewChat && !openedSidebar && Date.now() - started > 700) {
      openedSidebar = true
      clickedNewChat = false
      document.querySelector<HTMLElement>('button[aria-label="Open sidebar"]')?.click()
    }
  }

  const attempt = () => {
    if (!text || Date.now() - started > 5000) return
    leaveConversation()
    if (previousPath && (location.pathname === previousPath || inConversation())) {
      window.setTimeout(attempt, 50)
      return
    }
    const quill = quillHost()?.__quill
    if (!quill) {
      window.setTimeout(attempt, 50)
      return
    }
    if (primed && !inserted(quill, text)) primed = false
    if (!primed) {
      if (previousPath && plain(quill.getText()) !== '') {
        window.setTimeout(attempt, 50)
        return
      }
      const status = revealSend(text)
      primed = status === 'ok' || status === 'filled'
    }
    if (finishSend()) return
    window.setTimeout(attempt, 50)
  }
  attempt()
}

const onPanelKey = (event: Event) => {
  if (!(event instanceof KeyboardEvent)) return
  event.stopPropagation()
  if (event.key !== 'Enter' || event.altKey || event.isComposing) return
  const text = document.getElementById(DRAFT_ID)?.textContent ?? ''
  if (!text) return
  sendDraft(text)
}

document.addEventListener(
  BIND,
  (event) => {
    const host = event.target
    if (!(host instanceof HTMLElement) || host.dataset.geminiKeys) return
    host.dataset.geminiKeys = '1'
    host.addEventListener('keydown', onPanelKey)
  },
  true,
)
