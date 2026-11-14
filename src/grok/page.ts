// Runs in the page's own JavaScript world. The content script cannot see
// ProseMirror's editor object, and execCommand stops working once "New chat"
// has consumed the keypress.
const REQUEST = 'chatgpt-template-grok-request'
const RESULT = 'chatgpt-template-grok-result'

type EditorView = {
  state: {
    doc: { content: { size: number }; textContent: string }
    tr: { insertText: (text: string, from?: number, to?: number) => unknown }
  }
  dispatch: (tr: unknown) => void
  focus: () => void
}

const editorEl = () =>
  (document.querySelector("div.ProseMirror[contenteditable='true'][aria-label='Message Grok']") ||
    document.querySelector("div.ProseMirror[contenteditable='true']")) as HTMLElement | null

const findView = (editor: HTMLElement): EditorView | null => {
  const candidates: Element[] = [editor, ...editor.querySelectorAll('*')]
  if (editor.parentElement) candidates.push(editor.parentElement)
  for (const node of candidates) {
    const host = node as HTMLElement & {
      pmViewDesc?: { view?: EditorView }
      editor?: { view?: EditorView; commands?: { insertContent?: (text: string) => boolean } }
    }
    if (host.pmViewDesc?.view?.dispatch) return host.pmViewDesc.view
    if (host.editor?.view?.dispatch) return host.editor.view
  }
  return null
}

const plain = (value: string) => value.replace(/[\s\u200b]/g, '')

const inserted = (editor: HTMLElement, view: EditorView | null, text: string) => {
  const snippet = plain(text).slice(0, 24)
  if (!snippet) return false
  const docText = view ? plain(view.state.doc.textContent || '') : ''
  return docText.includes(snippet) || plain(editor.innerText).includes(snippet)
}

const insert = (text: string) => {
  const editor = editorEl()
  if (!editor) return 'no-editor'
  const view = findView(editor)
  if (!view) return 'no-view'
  try {
    view.focus()
    const size = view.state.doc.content.size
    view.dispatch(view.state.tr.insertText(text, 1, Math.max(1, size - 1)))
  } catch (error) {
    try {
      view.dispatch(view.state.tr.insertText(text))
    } catch (fallbackError) {
      const message = fallbackError instanceof Error ? fallbackError.message : 'insert-failed'
      return `err:${message}`
    }
    if (!inserted(editor, view, text)) {
      const message = error instanceof Error ? error.message : 'insert-failed'
      return `err:${message}`
    }
  }
  return inserted(editor, view, text) ? 'ok' : 'empty-after'
}

const sendButton = (editor: HTMLElement | null) => {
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

const send = () => {
  const editor = editorEl()
  const button = sendButton(editor)
  if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
    button.click()
    return 'clicked'
  }
  const root = editor?.closest('form') ?? editor?.parentElement?.parentElement?.parentElement
  const labels = [...(root?.querySelectorAll('button') ?? [])]
    .map(
      (button) =>
        button.getAttribute('aria-label') || button.getAttribute('data-testid') || 'icon',
    )
    .slice(0, 8)
    .join('|')
  if (!editor) return `no-editor:${labels}`
  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    }),
  )
  return `enter:${labels}`
}

document.addEventListener(
  REQUEST,
  (event) => {
    const node = event.target
    if (!(node instanceof HTMLElement) || !node.dataset.action) return
    const status = node.dataset.action === 'send' ? send() : insert(node.textContent ?? '')
    node.dataset.status = status
    node.dispatchEvent(new Event(RESULT))
  },
  true,
)
