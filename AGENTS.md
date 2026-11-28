# AGENTS.md

Browser extension (Manifest V3) that fills prompt templates into ChatGPT, Claude, DeepSeek, and Grok. Templates are a JavaScript file of template literals fetched from GitHub and stored in `browser.storage.local`.

Package manager is pnpm (`pnpm@9.15.0`). There is no test runner and no lint script.

## Commands

- `pnpm install` — install dependencies
- `pnpm build` — wipe `dist`, bundle with Rspack, then copy `src/manifest.json` and `src/logo.png` into `dist`

Load the unpacked extension from `dist`. After a rebuild, reload the extension in the browser. `dist/` is gitignored.

Typecheck is `tsc --noEmit` only if you need it; the build uses SWC and does not typecheck. ESLint config is `.eslintrc.js`; Prettier is `.prettierrc.js` (no semicolons, single quotes, trailing commas, print width 100). Match that style.

## Layout

| Path | Role |
| --- | --- |
| `src/content/App.tsx` | Shared template panel. Every host renders this. |
| `src/chatgpt_content/`, `src/claude/`, `src/deep_seek/`, `src/grok/` | Host entry: mount the panel and implement `onSubmit`. |
| `src/grok/page.ts` | Page-world helper for Grok's ProseMirror editor. |
| `src/popup/` | "Update templates" button. Fetches the GitHub file. |
| `src/options/` | Saves `{owner}/{repo}/{path}` and an optional GitHub token. |
| `src/components/ui/` | Radix / shadcn-style primitives. Use `cn` from `src/lib/utils.ts`. |
| `src/utils/formatCamel.ts` | Turns a camelCase identifier into a title or placeholder. |
| `src/utils/initializeExtension.ts` | Unused poll helper. Do not switch hosts over to it. |
| `rspack.config.js` | One entry per content script, popup, and options page. |
| `preBuild.js` / `postBuild.js` | Delete `dist`, then copy the manifest and icon. |

`@/` maps to `src/`.

## How templates work

A template file is an ES module of exported or top-level `const` bindings whose values are template literals. The variable name (camelCase) is the accordion title. Each `${identifier}` inside the literal becomes an editable field; the identifier is the placeholder. Static quasis render as text.

`src/content/App.tsx` parses the stored source with `@babel/parser` and assumes every statement is a variable declaration whose initializer is a template literal, with `Identifier` expressions. Do not loosen that parser unless the template format changes.

Enter in a field submits the filled template and resets the fields. Alt/Option+Enter inserts a newline. `inComposition` blocks submit during IME composition. Empty fields fall back to their placeholder text.

Storage keys, all in `browser.storage.local`:

- `owner`, `repo`, `path` — GitHub contents API coordinates. Options splits the input on `/` and keeps only the first three segments, so `path` cannot contain a slash.
- `token` — optional PAT. Never log it, echo it, or commit it.
- `templates` — raw JavaScript source, not parsed JSON.

The popup calls `GET /repos/{owner}/{repo}/contents/{path}` via Octokit and stores `atob(res.data.content)`.

## Host content scripts

Each host entry creates `#chatgpt-template`, attaches an open shadow root, injects its extracted CSS with `browser.runtime.getURL('<entry>.css')`, and renders `<App onSubmit={...} />`. CSS variables in `src/globals.css` are defined on `:root` and `:host` so they apply inside the shadow tree. The stylesheet name matches the Rspack entry name (`chatgpt_content.css`, `claude_content.css`, `deep_seek_content.css`, `grok_content.css`) and must be listed in `web_accessible_resources`.

Panel width is 350px. ChatGPT, Claude, and Grok pin the panel to `document.body` and reserve space by setting `paddingRight` on the host's content column, reapplied from a `MutationObserver`. Do not insert the panel inside the host React tree. ChatGPT's React 19 hydration rejects foreign nodes anywhere but as direct children of `body` (error #418).

Submit behavior is host-specific and fragile. Keep it in the host file; do not unify it.

- **ChatGPT** (`submit.ts`): if a New chat control exists, click it, then wait for the composer. Fill with `document.execCommand('insertText')`. Click the enabled send button only after the inserted text is still intact. A mutation observer plus a 10s timeout drives retries.
- **Claude**: click New chat, then `execCommand('insertText')` into the ProseMirror composer. `stopPropagation` on key and paste events on the panel host so Claude's document-level listeners do not steal input. React handlers inside the shadow tree still run.
- **DeepSeek**: the panel is appended into the page's chat column, not fixed to `body`. Submit clicks a "new chat" text node, assigns `textarea.value`, dispatches `input`, then clicks `div[role="button"]`.
- **Grok**: two scripts. `grok_content.js` is the isolated-world UI. `grok_page.js` runs in the page world (`"world": "MAIN"`, `document_start`) because the content script cannot see ProseMirror's editor view, and `execCommand` stops working after New chat. They talk through a hidden `<span>` using `chatgpt-template-grok-request` / `chatgpt-template-grok-result`. A pending prompt is stored in `sessionStorage` (`chatgpt-template-pending-grok-v2`) so a full navigation to `https://grok.com/` can finish the send. The panel also `stopPropagation`s keyboard events.

When a host's DOM changes, update selectors in that host only. Prefer stable attributes (`data-testid`, `aria-label`) and keep the fallbacks. Do not assign `innerHTML` on ProseMirror or TipTap editors.

## Adding a host

1. Add `src/<host>/index.tsx` that mounts the shared `App` and implements `onSubmit`.
2. Add an entry in `rspack.config.js`. The output filename is the entry name.
3. Add a `content_scripts` match and a `web_accessible_resources` CSS entry in `src/manifest.json`.
4. If the editor lives in the page world and isolated-world DOM writes fail, add a `MAIN` world script the way Grok does. Do not relax host permissions beyond `storage` unless the new host requires it.

## UI changes

Verify in the browser: `pnpm build`, reload the unpacked extension, and exercise the changed surface (options save, popup fetch, or a host panel). A content-script change has to be checked on that site. Confirm Enter submits, Alt/Option+Enter inserts a newline, and the page composer still receives only the submitted prompt.
