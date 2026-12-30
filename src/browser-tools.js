// The browser tools an agent drives Lit with: list, open and navigate its
// tabs, read snapshots, click, hover, scroll, type, fill several fields,
// press keys, and take screenshots. They drive each page in Lit's own
// process through the DevTools protocol of its WebContents, with no
// debugging port open to anyone else; its input events reach a page even in
// a window out of sight.
//
// TOOLS describes them, as MCP lists tools (see src/mcp.js), and
// createBrowserTools(agent) runs them for one agent. They need nothing from
// where the agent is (src/agents.js serves them to coding agents over a
// socket), only `agent`, which owns the tabs:
//   tabs()          its tabs, each { id, title, url, error, page }, page
//                   being the WebContents; `edited` is set here on one
//                   with something picked in it
//   current()       the tab it acts on, or null
//   select(id, show)  makes its tab `id` current; false if none. Shows it
//                   too, unless it works in the background of the person's
//                   window, where only `show` does
//   close(id)       closes its tab `id` (its window's last is left blank,
//                   to keep the window, answering 'cleared'); answers,
//                   once it has closed or its page stayed, false if there
//                   is none
//   finish(keep, show)  hands all its tabs to the person, closing those not
//                   in `keep`, a Set of ids, unless the person uses them.
//                   `show` says whether they see the results then, their
//                   setting if undefined; answers whether its window is hidden
//   inputPage       set here: the page getting the agent's own input, to tell
//                   it from the person's
//   handOver()      its tabs became the person's as a sign-in was cancelled:
//                   leaves its window to them
//   open(url, where)  a new tab of its own on `url`, made current; answers
//                   it. `where` (one of PLACES) says where it works, the
//                   person's setting if undefined
//   navigate(tab, url)  loads `url` in the tab; answers a promise that
//                   fails if it doesn't (as Electron's loadURL does)
//   resolve(input)  the address typed `input` opens, as the address bar
//                   would (a search for anything that isn't one)
//   describeError(tab)  what went wrong loading the tab's page, or null
//   name, profile, window  for request_login (src/agent-login.js): what the
//                   person knows it by, its Lit profile and its window
// Nothing here reads Lit's saved passwords, addresses or cards.
const { requestLogin } = require('./agent-login')
const { originOf } = require('./permissions')
const { setTimeout: delay } = require('node:timers/promises')
const { words } = require('./forms')
const { ABOUT, secret } = require('./page-text')
const { snapshot, metadataOf, MAX_QUERY } = require('./snapshot')

// How long, in milliseconds, wait_for waits unless told, and at most.
const DEFAULT_WAIT = 5000
const MAX_WAIT = 30_000

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const ref = { type: 'string', description: 'The element’s ref from the current tab’s latest snapshot, such as e12.' }

// How far one scroll may go, in CSS pixels.
const MAX_SCROLL = 10_000

// Where an agent can work: in a window of its own, on show or hidden, or in
// the background of the person's (the While an agent works setting).
const PLACES = ['window', 'hidden', 'existing']

const TOOLS = [
  {
    name: 'tabs',
    description: 'Lists your tabs in Lit, the current one marked. Give `select` to make another of them current, or `close` to close one.',
    inputSchema: object({
      select: { type: 'integer', description: 'The id of a tab to make current.' },
      close: { type: 'integer', description: 'The id of a tab to close. Your last tab is left on a blank page instead.' },
    }),
  },
  {
    name: 'open',
    description: 'Opens a separate tab in the authorized Lit profile, makes it current and returns its snapshot. Use navigate to reuse your current tab.',
    inputSchema: object({
      url: { type: 'string', description: 'A web address, or words to search for.' },
      where: { type: 'string', enum: PLACES, description: 'Only if the person said for this task whether they want to see you work; otherwise leave it out, and their setting decides. window: a window of your own they can see. hidden: a window of your own out of sight. existing: the background of the window they have open. Give it with your first open.' },
    }, ['url']),
  },
  {
    name: 'navigate',
    description: 'Give exactly one of `url` or `go`. Load an address in the current tab (opening one if needed), or go back, forward or reload in it. Go back to return to search results or a list, rather than opening another tab. Answers the page’s snapshot once it loads.',
    inputSchema: object({
      url: { type: 'string', description: 'A web address, or words to search for.' },
      go: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'Instead of `url`: back or forward one page in the current tab’s history, or reload its page.' },
    }),
  },
  {
    name: 'snapshot',
    description: 'Answers the current tab’s page as an accessibility tree: each element’s role, name and state, with a ref to click, type or press keys on. An element keeps its ref in later snapshots while it stays on the page; a ref missing from the latest snapshot, or from another tab, is refused. A long page is cut; give `from` to read on, or `query` to find words anywhere on it.',
    inputSchema: object({
      query: { type: 'string', minLength: 1, maxLength: MAX_QUERY, description: 'Words to find, as written but in any case, in each element’s role, name, state or value, a link’s address, or the page’s text. Marks matching lines with *, including nearby context and refs. Repeat the query with the suggested from line for more.' },
      from: { type: 'integer', minimum: 1, description: 'The line to start at, as a cut snapshot or search says. Leave it out for the top.' },
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'wait_for',
    description: 'Waits in the current tab and returns a fresh snapshot. Give exactly one condition. Matches are literal and case-sensitive, with runs of spaces and line breaks in text taken as one space. Text is what the page shows, offscreen too, but not field values, names given only by attributes, or what is inside frames.',
    inputSchema: object({
      text: { type: 'string', description: 'Text to wait for on the page.' },
      textGone: { type: 'string', description: 'Text to wait for the page to stop showing.' },
      urlContains: { type: 'string', description: 'Part of the address to wait for.' },
      urlChanged: { type: 'boolean', description: 'True to wait for a different URL from when the wait starts.' },
      timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_WAIT, default: DEFAULT_WAIT, description: 'How long to wait at most, in milliseconds, the snapshot included.' },
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'click',
    description: 'Clicks an element of the current tab’s page, scrolling it into view first, and answers the page’s snapshot after.',
    inputSchema: object({ ref }, ['ref']),
  },
  {
    name: 'hover',
    description: 'Moves the pointer over an element of the current tab’s page, scrolling it into view first, as to open a menu or show a tooltip, and answers the page’s snapshot after.',
    inputSchema: object({ ref }, ['ref']),
  },
  {
    name: 'scroll',
    description: 'Scrolls the current tab’s page, or with `ref` the list or box inside it that holds that element and scrolls on its own, as a mouse wheel over it would, and answers the page’s snapshot after.',
    inputSchema: object({
      direction: { type: 'string', enum: ['down', 'up', 'right', 'left'], description: 'Which way to scroll. Down if left out.' },
      distance: { type: 'integer', minimum: 1, maximum: MAX_SCROLL, description: 'How far, in CSS pixels. Leave it out for most of what shows of the page, or of the list or box.' },
      ref: { ...ref, description: 'The list or box to scroll, or anything in it, by its ref from the latest snapshot. Leave it out to scroll at the middle of the page.' },
    }),
  },
  {
    name: 'type',
    description: 'Replaces what is in a text field (or picks the option of a select whose text or value matches) with `text`, then submits if `submit` is true (pressing Enter, or for a select submitting its form), and answers the page’s snapshot after.',
    inputSchema: object({
      ref,
      text: { type: 'string', description: 'The text to put in the field. Empty clears it.' },
      submit: { type: 'boolean', description: 'Whether to submit after, as Enter does.' },
    }, ['ref', 'text']),
  },
  {
    name: 'fill',
    description: 'Fills several fields of the current tab’s page at once, in order: each, by its ref, as type would (text, number and date fields, text areas, and selects). Use it instead of type when there is more than one to fill. Never submits, and refuses passwords, codes, card details and other secrets. Answers one snapshot after all of them, or, if it has to stop, which it filled.',
    inputSchema: object({
      fields: {
        type: 'array',
        minItems: 1,
        description: 'The fields to fill, in order.',
        items: object({
          ref,
          text: { type: 'string', description: 'The text to put in the field, replacing what is there (empty clears it; a date as yyyy-mm-dd), or the option of a select.' },
        }, ['ref', 'text']),
      },
    }, ['fields']),
  },
  {
    name: 'press',
    description: 'Presses a key, such as Enter, Escape, ArrowDown, Tab, PageDown or a, with modifiers as in Shift+Tab or Meta+a, on an element (focusing it first) or on whatever has focus, and answers the page’s snapshot after.',
    inputSchema: object({
      key: { type: 'string', description: 'The key, with any of Alt, Control, Meta and Shift before it, joined by +.' },
      ref: { ...ref, description: 'The element to focus first, by its ref from the latest snapshot. Leave it out for whatever has focus.' },
    }, ['key']),
  },
  {
    name: 'screenshot',
    description: 'Answers a PNG image of what the current tab shows.',
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'request_login',
    description: 'Asks the person to sign in themselves on the current tab’s page (a password, a one-time code), and waits, up to 10 minutes, until they say they are done. Never ask for a password or code in chat, or type one yourself. You can’t do anything in Lit meanwhile, and refs no longer hold after: take a snapshot to see whether it worked. If they don’t finish, the tab becomes theirs.',
    inputSchema: object({}),
  },
  {
    name: 'finish',
    description: 'Call once you are done browsing. Your tabs become the person’s: those in `keep` stay open for them, and Lit closes the rest, unless the person is using them or turned that off. You can’t use them after; open starts anew.',
    inputSchema: object({
      keep: { type: 'array', items: { type: 'integer' }, description: 'The ids of the tabs to leave open, such as a result to look at or a form to send. Leave it out to keep none.' },
      show: { type: 'boolean', description: 'Only if the person said for this task whether to show them the results: true brings them up, false leaves them out of sight. Otherwise leave it out, and their setting decides.' },
    }),
  },
]

// The pages an agent may read and use: web pages, and blank ones.
const WEB_PAGE = /^(https?:|about:blank$|blob:https?:)/i

// A mistake the agent can fix, answered as the tool's error.
class ToolError extends Error {}
// One about an element, or a script's place, no longer on the page.
class GoneError extends ToolError {}

// How long, in milliseconds: the page may take to answer a command, and a
// load is waited for.
const ANSWER_TIME = 10_000
const LOAD_TIME = 15_000
// And after an action (see settle): the page must stay unchanged once it has
// reacted, it has to react at all, and all of that may take.
const QUIET_TIME = 100
const SETTLE_TIME = 300
const REACTION_TIME = 2_000
// What tells that a page reacted: its elements, their attributes, styles or
// text changed. The protocol sends these once read has asked for the DOM.
const DOM_CHANGE = /^DOM\.(childNode|characterData|attribute|inlineStyle)/
// The requests pages make to answer an action: data, and code to show it.
// Not streams, pictures or beacons, which can outlast it or tell nothing.
const ANSWERING = new Set(['XHR', 'Fetch', 'Script'])
// How often wait_for looks, and how long it lets a page that already has
// what it waits for go on loading.
const POLL_TIME = 200
const LOAD_GRACE = 1000

// Keys: for a name, its key code, DOM `code` and the text it types.
const NAMED_KEYS = {
  Enter: [13, 'Enter', '\r'], Tab: [9, 'Tab'], Escape: [27, 'Escape'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'],
  Space: [32, 'Space', ' '], Insert: [45, 'Insert'], Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'],
  ArrowLeft: [37, 'ArrowLeft'], ArrowUp: [38, 'ArrowUp'], ArrowRight: [39, 'ArrowRight'], ArrowDown: [40, 'ArrowDown'],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, [112 + index, `F${index + 1}`]])),
}
// The DevTools protocol's modifier bits, by the names agents use for them.
const MODIFIERS = { Alt: 1, Option: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 }
// On a Mac, ⌘ shortcuts for editing are the menu's, which a key event sent
// to the page never reaches, so they go as the editing command itself.
// Never paste: the clipboard is the person's, and could hold a password.
const MAC_COMMANDS = { a: 'selectAll', z: 'undo' }
// The keys that read or change the clipboard, on any system: ⌘ or Ctrl
// with C, X or V (with ⇧ too), ⇧Insert, Ctrl+Insert and ⇧Delete.
const usesClipboard = (key, modifiers) => (/^[cvx]$/i.test(key) && Boolean(modifiers & (MODIFIERS.Control | MODIFIERS.Meta))) ||
  (key === 'Insert' && Boolean(modifiers & (MODIFIERS.Shift | MODIFIERS.Control))) ||
  (key === 'Delete' && Boolean(modifiers & MODIFIERS.Shift))

// A key as `press` takes it ('Enter', 'Shift+Tab', 'Meta+a', 'Control++')
// as the DevTools protocol's key event fields: { key, code, keyCode, text,
// modifiers, commands }. Throws a ToolError for one it doesn't know.
function parseKey(combo, platform = process.platform) {
  const match = typeof combo === 'string' && /^((?:[A-Za-z]+\+)*)(.+)$/s.exec(combo)
  if (!match) throw new ToolError('Give a key to press, such as Enter or Shift+Tab.')
  let modifiers = 0
  for (const name of match[1].split('+').filter(Boolean)) {
    const bit = MODIFIERS[Object.keys(MODIFIERS).find((each) => each.toLowerCase() === name.toLowerCase())]
    if (!bit) throw new ToolError(`${name} isn’t a modifier. Use Alt, Control, Meta or Shift.`)
    modifiers |= bit
  }
  const shift = Boolean(modifiers & MODIFIERS.Shift)
  const shortcut = Boolean(modifiers & (MODIFIERS.Alt | MODIFIERS.Control | MODIFIERS.Meta))
  let key = match[2]
  let keyCode
  let code
  let text = ''
  const named = Object.keys(NAMED_KEYS).find((each) => each.toLowerCase() === key.toLowerCase())
  if (named) {
    [keyCode, code, text = ''] = NAMED_KEYS[named]
    key = named === 'Space' ? ' ' : named
    // Enter still sends its return, as ⌘Enter does to send in many apps.
    if (shortcut && named !== 'Enter') text = ''
  } else if ([...key].length === 1) {
    if (shift) key = key.toUpperCase()
    const upper = key.toUpperCase()
    keyCode = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0
    code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^\d$/.test(key) ? `Digit${key}` : ''
    text = shortcut ? '' : key
  } else {
    throw new ToolError(`${key} isn’t a key Lit knows. Use a single character, or one of ${Object.keys(NAMED_KEYS).slice(0, 16).join(', ')} or F1–F12.`)
  }
  if (usesClipboard(key, modifiers)) throw new ToolError('Agents can’t copy, cut or paste in Lit: the clipboard is the person’s. Type text instead.')
  const command = platform === 'darwin' && (modifiers & ~MODIFIERS.Shift) === MODIFIERS.Meta && MAC_COMMANDS[key.toLowerCase()]
  const commands = command ? [command === 'undo' && shift ? 'redo' : command] : []
  return { key, code, keyCode, text, modifiers, commands }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Resolves once the page isn't loading (at once if it already isn't),
// closes, or LOAD_TIME passes. `loaded`, a promise of a load just asked for,
// puts off the first look until it settles, as that load may not have begun.
// A stop while another load has taken over isn't the end.
function loadEnd(page, loaded) {
  return new Promise((resolve) => {
    if (page.isDestroyed()) return resolve()
    const done = () => {
      clearTimeout(timer)
      page.removeListener('did-stop-loading', check)
      page.removeListener('destroyed', done)
      resolve()
    }
    const check = () => {
      if (page.isDestroyed() || !page.isLoadingMainFrame()) done()
    }
    const timer = setTimeout(done, LOAD_TIME)
    page.on('did-stop-loading', check)
    page.on('destroyed', done)
    if (loaded) loaded.then(check)
    else check()
  })
}

// Run in the element `type` fills: a select picks the option named by the
// text; a field is focused and what is in it selected, for the text to
// replace. Answers { selected } or { ready }, or { error } saying why not;
// `edited` if an option was picked, even when submission was requested.
const PREPARE_FIELD = `function (text, submit) {
  if (!this.isConnected) return { error: 'That element is no longer on the page. Take a new snapshot.' }
  if (this.tagName === 'SELECT') {
    // Focused first, as the page may then fill it, or swap it for another.
    this.focus()
    if (!this.isConnected) return { error: 'That element is no longer on the page. Take a new snapshot.' }
    const form = this.form
    const wanted = text.trim().toLowerCase()
    const option = [...this.options].find((each) => each.label.trim().toLowerCase() === wanted || each.value.toLowerCase() === wanted)
    if (!option) return { error: 'It has no option ' + JSON.stringify(text) + '. Its options: ' + [...this.options].map((each) => JSON.stringify(each.label.trim())).join(', ') + '.' }
    if (this.disabled) return { error: 'It is disabled.' }
    if (option.disabled || option.closest('optgroup')?.disabled) return { error: 'Its option ' + JSON.stringify(option.label.trim()) + ' is disabled.' }
    const { value } = option
    // By its place, as two options may share a value.
    this.selectedIndex = option.index
    this.dispatchEvent(new Event('input', { bubbles: true }))
    this.dispatchEvent(new Event('change', { bubbles: true }))
    // Enter on a select submits nothing (on a Mac it opens its menu), so
    // its form is submitted as Enter in one of its fields would: by its
    // first submit button, if it has one, and not while that is disabled.
    if (submit && form) {
      if (!this.isConnected || this.form !== form || this.value !== value) return { error: 'Picked ' + JSON.stringify(option.label.trim()) + ', but the page then changed the select, so its form wasn’t sent. Take a new snapshot.', edited: true }
      const button = [...form.elements].find((each) => each.type === 'submit' && /^(BUTTON|INPUT)$/.test(each.tagName))
      if (button?.disabled) return { error: 'Picked ' + JSON.stringify(option.label.trim()) + ', but its form’s submit button is disabled, so it wasn’t sent.', edited: true }
      form.requestSubmit(button)
    }
    return { selected: option.label.trim(), edited: true }
  }
  const field = this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && !/^(checkbox|radio|file|button|submit|reset|image|range|color|hidden)$/i.test(this.type))
  if (!field && !this.isContentEditable) return { error: 'It isn’t a text field. Click it instead.' }
  if (this.disabled || this.readOnly) return { error: 'It is disabled or read-only.' }
  this.focus()
  // In a shadow root, the document's active element is the root's host.
  if (this.getRootNode().activeElement !== this) return { error: 'It wouldn’t take focus.' }
  if (field) this.select()
  else document.execCommand('selectAll')
  return { ready: true }
}`

// More words that say a field is for a secret, on top of those `secret` in
// src/page-text.js knows.
const SECRET_WORDS = /\b(api ?keys?|(private|secret|access) keys?|secret|tokens?|passphrase|(auth(entication|orization)?|access|verification|security|recovery|backup) codes?)\b|密碼|密码|驗證碼|验证码/

// Run in a field `fill` fills, in a world of its own, where the page
// can't stand in for what it calls. By `step`:
//   'describe'  answers { about } (see ABOUT in src/page-text.js), which
//               main tells a secret's field by. A disabled or hidden one
//               passes: one filled before it may bring it out
//   'write'     puts the text in, if it is still the field described and
//               has focus. Straight into this field, not as keys to
//               whatever has focus, which the page can move in between
//   'check'     whether it still holds the text
// Each answers { error } when it can't. Selects are written by
// PREPARE_FIELD.
const FILL_FIELD = `function (step, text, expected) {
  const about = (${ABOUT})(this)
  const select = this instanceof HTMLSelectElement
  const loose = (value) => value.toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '')
  // A page may write a phone number or a name its own way as it is filled.
  const holds = () => {
    if (select) return [...this.selectedOptions].some((each) => [each.label, each.value].some((name) => name.trim().toLowerCase() === text.trim().toLowerCase()))
    const typed = text.replace(/\\r\\n?/g, '\\n')
    return this.value === typed || (loose(typed) !== '' && loose(this.value) === loose(typed))
  }
  const held = () => (this.isConnected && holds() ? { ok: true } : { error: 'It didn’t keep the text.' })
  if (step === 'check') return held()
  const field = select || this instanceof HTMLTextAreaElement ||
    (this instanceof HTMLInputElement && !/^(checkbox|radio|file|button|submit|reset|image|range|color|hidden)$/.test(this.type))
  if (!field) return { error: 'fill can’t fill it. Use click or type.' }
  if (step === 'describe') return { about }
  if (!this.isConnected || !this.checkVisibility({ visibilityProperty: true })) return { error: 'It isn’t on show.' }
  if (this.matches(':disabled') || this.readOnly) return { error: 'It is disabled or read-only.' }
  if (Object.keys(about).some((key) => about[key] !== expected[key])) return { error: 'It is no longer the field it was.' }
  if (select) return { ok: true }
  if (this.getRootNode().activeElement !== this) return { error: 'It wouldn’t take focus.' }
  if (this.maxLength >= 0 && text.length > this.maxLength) return { error: 'It takes ' + this.maxLength + ' characters at most.' }
  this.value = text
  this.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: text }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  return held()
}`

// Run in the element keys or text are meant for, just before they are sent:
// they go to whatever has focus, which the page may have moved since, or
// swapped the element for another. Focus on something inside it isn't
// enough, as an editor can hold fields of its own; but focus in a custom
// element's shadow root is its own, as the DOM has it. Answers { ready }.
const HOLDS_FOCUS = `function () {
  return { ready: this.isConnected && this.getRootNode().activeElement === this }
}`

// Run in the element a click is meant for, with the point it would land on,
// just before the button goes down: answers { ready } when what is there is
// it or inside it, { gone } when it has left the page (as a page may swap
// it for another), else what is in the way as { over }: its tag with its id
// and classes, and nothing of its other attributes or what is in it (a
// value there could be a password). The element's own root is asked, as a
// document only sees the host of a shadow root.
const AT_POINT = `function (x, y) {
  if (!this.isConnected) return { gone: true }
  const hit = this.getRootNode().elementFromPoint(x, y)
  if (!hit) return {}
  for (let node = hit; node; node = node.parentNode || node.host) if (node === this) return { ready: true }
  const named = ['id', 'class'].filter((name) => hit.getAttribute(name)).map((name) => ' ' + name + '=' + JSON.stringify(hit.getAttribute(name).slice(0, 80)))
  return { over: '<' + hit.localName + named.join('') + '>' }
}`

// Run in a world of Lit's own, which the page's scripts can't reach, for
// wait_for: null while the document is still being read, else whether the
// page shows `text` (its spaces already collapsed).
const SHOWS_TEXT = `function (text) {
  if (document.readyState === 'loading') return null
  // innerText is what is shown, but reads all of an element that isn't drawn.
  const shown = (node) => {
    if (node.nodeType === 3) return node.data
    if (node.nodeType !== 1) return ''
    if (node.checkVisibility()) return node.innerText ?? node.textContent
    return getComputedStyle(node).display === 'contents' ? [...node.childNodes].map(shown).join('') : ''
  }
  const has = (string) => string.replace(/\\s+/g, ' ').includes(text)
  if (has(shown(document.body || document.documentElement))) return true
  // Nor does it read shadow roots, which a snapshot does.
  const roots = [document]
  for (const root of roots) {
    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot || !element.checkVisibility()) continue
      if (has([...element.shadowRoot.childNodes].map(shown).join(''))) return true
      roots.push(element.shadowRoot)
    }
  }
  return false
}`

// Run in the element a scroll is meant for: the box that scrolls it that
// way (itself, or the nearest around it), as a list is often named apart
// from the shorter box it scrolls in. With none but the page, or one that
// scrolls in a way of its own (a map), the element itself.
const SCROLLER = `function (across) {
  for (let node = this; node; node = node.assignedSlot || node.parentNode || node.host) {
    if (node.nodeType !== 1 || !/auto|scroll/.test(getComputedStyle(node)[across ? 'overflowX' : 'overflowY'])) continue
    if (across ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight) return node
  }
  return this
}`

function createBrowserTools(agent) {
  // Refs count up across all of the agent's tabs and are never given twice,
  // so one names a single element of one document in one tab. Each page's
  // current document is in `documents`, as { page, refs }, its refs being
  // those of its latest snapshot (ref to backendDOMNodeId); another takes
  // its place as the page goes somewhere else (whoever sent it), as
  // Chromium gives the new document's nodes the same ids again.
  let lastRef = 0
  const documents = new WeakMap()
  // The pages it listens to for that, to let go of (release), each with
  // whether it was this that attached to the page's debugger.
  const watching = new Map()
  // The page's document now, to pass to what reads it or acts on it.
  function documentOf(page) {
    if (released) throw new ToolError('Lit stopped you.')
    if (page.isDestroyed()) throw new ToolError('The tab closed.')
    if (!watching.has(page)) {
      const debuggerEvents = page.debugger
      const forget = () => documents.delete(page)
      const stop = () => {
        forget()
        watching.delete(page)
        page.removeListener('did-navigate', forget)
        page.removeListener('render-process-gone', forget)
        page.removeListener('destroyed', stop)
        debuggerEvents.removeListener('detach', stop)
      }
      page.on('did-navigate', forget)
      page.on('render-process-gone', forget)
      page.once('destroyed', stop)
      debuggerEvents.once('detach', stop)
      watching.set(page, { stop, attached: false })
    }
    if (!documents.has(page)) documents.set(page, { page, refs: new Map() })
    return documents.get(page)
  }

  // Input and reads are only ever for the document they were meant for.
  function check(document) {
    if (documents.get(document.page) !== document) throw new GoneError('The page changed before Lit could act on it. Take a new snapshot.')
  }

  // Once released, a tool still running sends nothing more.
  let fills = 0
  const disconnected = new AbortController()
  let released = false
  // The tab the person is signing in on (request_login), while the agent is
  // paused for it, and how many times it has been.
  let signingIn = null
  let pauses = 0

  // A DevTools protocol command to the page. The first attaches, and makes
  // the page act as if it has focus, as its window may not. The page must
  // be on the web as it is sent and still as it answers, in case the person
  // took the tab somewhere else while a tool was working in it.
  async function cdp(document, method, params = {}) {
    const { page } = document
    if (released) throw new ToolError('Lit stopped you.')
    if (page.isDestroyed()) throw new ToolError('The tab closed.')
    check(document)
    if (!page.debugger.isAttached()) {
      try {
        page.debugger.attach('1.3')
      } catch (error) {
        throw new ToolError(`Lit can’t control this tab: ${error.message}`)
      }
      watching.get(page).attached = true
      await inTime(page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })).catch(() => {})
    }
    try {
      check(document)
      onWeb(page)
      // Electron also reports our own dispatched clicks and keys to Tab.
      const input = method.startsWith('Input.')
      if (input) agent.inputPage = page
      let answer
      try {
        answer = await inTime(page.debugger.sendCommand(method, params))
      } finally {
        if (input) agent.inputPage = null
      }
      onWeb(page)
      return answer
    } catch (error) {
      if (error instanceof ToolError) throw error
      if (/no node|node .*not found|could not find node|cannot find context|detached from document/i.test(error.message)) throw new GoneError('That element is no longer on the page. Take a new snapshot.')
      throw error
    }
  }

  // A page's answer, or a refusal once ANSWER_TIME passes without one.
  async function inTime(answer) {
    let timer
    const late = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new ToolError('The page didn’t answer in time. A dialog in Lit may be waiting for the person using it.')), ANSWER_TIME)
    })
    try {
      return await Promise.race([answer, late])
    } finally {
      clearTimeout(timer)
    }
  }

  function current() {
    const tab = agent.current()
    if (!tab) throw new ToolError('You have no tab open. Use open first.')
    if (tab.page.isDestroyed()) throw new ToolError('The tab closed. Use tabs to pick another, or open one.')
    return readable(tab)
  }

  // Only web pages are the agent's to read or use, wherever the tab has
  // gone since: never a file, nor one of Lit's or an extension's pages.
  function onWeb(page) {
    if (!page.isDestroyed() && !WEB_PAGE.test(page.getURL() || 'about:blank')) throw new ToolError('This tab is on a page that isn’t on the web, which agents can’t use. Use navigate to leave it, or open another tab.')
  }
  function readable(tab) {
    onWeb(tab.page)
    return tab
  }

  function address(input) {
    if (typeof input !== 'string' || !input.trim()) throw new ToolError('Give an address to open.')
    const url = agent.resolve(input)
    if (!/^https?:/i.test(url) && url !== 'about:blank') throw new ToolError('Only web addresses (http and https) can be opened.')
    return url
  }

  // The backendDOMNodeId the document's latest snapshot gave `name`.
  function nodeOf(document, name) {
    if (typeof name !== 'string' || !name) throw new ToolError('Give the ref of an element, such as e12, from the latest snapshot.')
    const id = document.refs.get(name)
    if (id === undefined) throw new ToolError(`There is no ${name} in this tab’s latest snapshot. Take a snapshot and use a ref from it.`)
    return id
  }

  // The page's accessibility and DOM trees, both of its one `document`. If
  // it goes to another as they are read, as a redirect after a click does,
  // they are read again from that one.
  async function treesOf(page, stable) {
    for (let tries = 1; ; tries++) {
      const document = documentOf(page)
      try {
        const [{ nodes }, { root }] = await Promise.all([
          cdp(document, 'Accessibility.getFullAXTree'),
          cdp(document, 'DOM.getDocument', { depth: -1, pierce: true }),
        ])
        if (documents.get(page) === document) return { document, nodes, root }
      } catch (error) {
        if (released || page.isDestroyed() || documents.get(page) === document) throw error
      }
      if (stable && !stable()) return null
      if (tries === 3) throw new ToolError('The page kept going to other pages as Lit read it. Take a snapshot once it settles.')
      if (!page.isDestroyed() && page.isLoadingMainFrame()) await loadEnd(page)
    }
  }

  // The tab's page as text, its refs kept for the actions that follow.
  async function read(tab, note = '', from = 1, query = '', stable) {
    const { page } = readable(tab)
    const trees = await treesOf(page, stable)
    if (!trees || (stable && !stable())) return null
    const { document, nodes, root } = trees
    const names = new Map()
    for (const [ref, id] of document.refs) names.set(id, ref)
    const { text, refs } = snapshot(nodes, metadataOf(root, root.baseURL || page.getURL()), from, query, (id) => {
      if (!names.has(id)) names.set(id, `e${++lastRef}`)
      return names.get(id)
    })
    document.refs = refs
    const error = agent.describeError(tab)
    return [
      note,
      `- Tab: ${tab.id}`,
      `- Page URL: ${page.getURL()}`,
      `- Page Title: ${page.getTitle()}`,
      error && `- Error: ${error}`,
      '- Page Snapshot:',
      query ? '```text' : '```yaml',
      text,
      '```',
    ].filter(Boolean).join('\n')
  }

  // Give delayed reactions time to start, then wait for network replies and
  // DOM quiet. A main-frame load takes over as soon as it starts.
  async function settle(page, action, quiet, elsewhere) {
    const events = page.debugger
    const requests = new Set()
    let finish = null
    let still, minimum, limit
    let ready = quiet
    let idle = false
    const done = () => { if (ready && idle) finish() }
    const wait = () => {
      clearTimeout(still)
      idle = false
      if (finish && !requests.size) still = setTimeout(() => { idle = true; done() }, QUIET_TIME)
    }
    const heard = (_event, method, params) => {
      if (DOM_CHANGE.test(method)) wait()
      else if (method === 'Network.requestWillBeSent' && ANSWERING.has(params.type)) {
        requests.add(params.requestId)
        wait()
      } else if (/^Network\.loading(Finished|Failed)$/.test(method) && requests.delete(params.requestId)) wait()
    }
    let gone = false
    const go = () => { gone = true; finish?.() }
    const started = ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) go() }
    events.on('message', heard)
    page.on('did-start-navigation', started)
    page.on('destroyed', go)
    try {
      // Only meanwhile, as the page keeps every answer while it is on.
      await cdp(documentOf(page), 'Network.enable')
      await action()
      if (gone || elsewhere()) return
      await new Promise((resolve) => {
        finish = resolve
        if (!ready) minimum = setTimeout(() => { ready = true; done() }, SETTLE_TIME)
        limit = setTimeout(resolve, REACTION_TIME)
        wait()
      })
    } finally {
      clearTimeout(still)
      clearTimeout(minimum)
      clearTimeout(limit)
      events.removeListener('message', heard)
      page.removeListener('did-start-navigation', started)
      page.removeListener('destroyed', go)
      if (!released && !page.isDestroyed() && page.debugger.isAttached()) page.debugger.sendCommand('Network.disable').catch(() => {})
    }
  }

  // Does `action` on the tab, waits for what comes of it (see settle) and
  // for a load, then answers the snapshot of the current tab: a tab the
  // action opened, made current, else the same one.
  async function act(tab, action, quiet = false) {
    const before = new Set(agent.tabs().map((each) => each.id))
    const newTab = () => agent.tabs().find((each) => !before.has(each.id) && !each.page.isDestroyed())
    // A tab opened blank is yet to be sent somewhere by this page.
    await settle(tab.page, action, quiet, () => newTab()?.page.isLoadingMainFrame())
    const opened = newTab()
    if (opened) agent.select(opened.id)
    const now = agent.current()
    if (!now || now.page.isDestroyed()) return 'The tab closed. Use tabs to pick another, or open one.'
    await loadEnd(now.page)
    if (now === tab) return read(tab)
    return read(now, now === opened ? `A new tab opened, ${now.id}, and is now current.` : `That tab closed; ${now.id} is now current.`)
  }

  async function press(document, combo) {
    const { key, code, keyCode, text, modifiers, commands } = parseKey(combo)
    await cdp(document, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, text, unmodifiedText: text, modifiers, commands })
    // The key may have sent the page elsewhere, which gets none of it.
    if (documents.get(document.page) !== document) return
    await cdp(document, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }

  // Chromium drops input sent to a page before it has drawn, so a page just
  // loaded, or scrolled, gets a frame or two first (but not forever: a page
  // out of sight may draw none).
  async function painted(document) {
    const frames = cdp(document, 'Runtime.evaluate', { expression: 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true })
    await Promise.race([frames.catch(() => {}), sleep(500)])
  }

  // The element, to run a function in (Runtime.callFunctionOn), by its
  // objectId: in a world of Lit's own, whose answers the page's scripts
  // can't change, as they could by redefining elementFromPoint.
  async function elementOf(document, backendNodeId) {
    const { frameTree } = await cdp(document, 'Page.getFrameTree')
    const { executionContextId } = await cdp(document, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'Lit agent tools' })
    const { object } = await cdp(document, 'DOM.resolveNode', { backendNodeId, executionContextId })
    return object.objectId
  }

  // Refuses, saying `refusal`, unless the element still has focus.
  async function holdsFocus(document, objectId, refusal) {
    const { result } = await cdp(document, 'Runtime.callFunctionOn', { objectId, functionDeclaration: HOLDS_FOCUS, returnByValue: true })
    if (!result?.value?.ready) throw new ToolError(refusal)
  }

  async function focus(document, backendNodeId, refusal = 'The page moved focus off that element, so the key wasn’t pressed. Leave out ref to press it where focus is now, or take a new snapshot.') {
    await cdp(document, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    await cdp(document, 'DOM.focus', { backendNodeId })
    const objectId = await elementOf(document, backendNodeId)
    await holdsFocus(document, objectId, refusal)
  }

  // Clicks the element's middle, once it is in view, unless something else
  // is over it there as the button goes down (after the pointer moves
  // there, which can open a menu over it).
  async function click(document, backendNodeId) {
    await cdp(document, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    const { quads } = await cdp(document, 'DOM.getContentQuads', { backendNodeId })
    const { cssLayoutViewport: view } = await cdp(document, 'Page.getLayoutMetrics')
    const points = (quads ?? []).map((quad) => ({ x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }))
    const point = points.find(({ x, y }) => x >= 0 && y >= 0 && (!view || (x < view.clientWidth && y < view.clientHeight))) ?? points[0]
    if (!point) throw new ToolError('That element takes up no room on the page, so it can’t be clicked.')
    const x = Math.round(point.x)
    const y = Math.round(point.y)
    const mouse = (type) => cdp(document, 'Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    const objectId = await elementOf(document, backendNodeId)
    await painted(document)
    await mouse('mouseMoved')
    await painted(document)
    const { result } = await cdp(document, 'Runtime.callFunctionOn', { objectId, functionDeclaration: AT_POINT, arguments: [{ value: x }, { value: y }], returnByValue: true })
    const { ready, gone, over } = result?.value ?? {}
    if (gone) throw new ToolError('That element is no longer on the page. Take a new snapshot.')
    if (over) throw new ToolError(`Something else is over that element and would take the click: ${over}`)
    if (!ready) throw new ToolError('Lit couldn’t tell what is at that element’s middle, so it didn’t click. Take a new snapshot.')
    await mouse('mousePressed')
    // Wherever the press left the pointer, as a real mouse's button comes up.
    if (documents.get(document.page) === document) await mouse('mouseReleased')
  }

  async function aim(document, backendNodeId, what) {
    await cdp(document, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    await painted(document)
    const { quads } = await cdp(document, 'DOM.getContentQuads', { backendNodeId })
    const { cssLayoutViewport: view } = await cdp(document, 'Page.getLayoutMetrics')
    const boxes = (quads ?? []).map((quad) => {
      const xs = [quad[0], quad[2], quad[4], quad[6]]
      const ys = [quad[1], quad[3], quad[5], quad[7]]
      const left = Math.max(0, Math.min(...xs))
      const top = Math.max(0, Math.min(...ys))
      const width = Math.min(view.clientWidth, Math.max(...xs)) - left
      const height = Math.min(view.clientHeight, Math.max(...ys)) - top
      return { x: Math.round(left + width / 2), y: Math.round(top + height / 2), width, height }
    })
    const box = boxes.find(({ width, height }) => width > 0 && height > 0)
    if (!box) throw new ToolError('That element has no visible area on the page.')
    const { x, y } = box
    const move = () => cdp(document, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    const objectId = await elementOf(document, backendNodeId)
    const { result } = await cdp(document, 'Runtime.callFunctionOn', { objectId, functionDeclaration: AT_POINT, arguments: [{ value: x }, { value: y }], returnByValue: true })
    if (result?.value?.over) throw new ToolError(`Something else is over that element and would take the ${what}: ${result.value.over}`)
    if (!result?.value?.ready) throw new ToolError(`Lit couldn’t tell what is at that element’s middle, so it didn’t give it the ${what}. Take a new snapshot.`)
    if (what === 'pointer') await move()
    return box
  }

  async function scroll(document, backendNodeId, direction, distance) {
    const across = direction === 'left' || direction === 'right'
    let point
    if (backendNodeId === null) {
      await painted(document)
      const { cssLayoutViewport: { clientWidth: width, clientHeight: height } } = await cdp(document, 'Page.getLayoutMetrics')
      point = { x: Math.round(width / 2), y: Math.round(height / 2), width, height }
    } else {
      const { object } = await cdp(document, 'DOM.resolveNode', { backendNodeId })
      const { result } = await cdp(document, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: SCROLLER, arguments: [{ value: across }] })
      const { node } = await cdp(document, 'DOM.describeNode', { objectId: result.objectId })
      point = await aim(document, node.backendNodeId, 'scroll')
    }
    const { x, y, width, height } = point
    const pixels = distance ?? Math.min(MAX_SCROLL, Math.max(1, Math.round(0.8 * (across ? width : height))))
    const delta = direction === 'up' || direction === 'left' ? -pixels : pixels
    await cdp(document, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: across ? delta : 0, deltaY: across ? 0 : delta })
  }

  async function type(tab, document, backendNodeId, text, submit) {
    await cdp(document, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    const objectId = await elementOf(document, backendNodeId)
    const { pageId } = tab
    // A disconnect during the script must keep a tab it may have edited.
    tab.preparingField = true
    let answer
    try {
      const { result, exceptionDetails } = await cdp(document, 'Runtime.callFunctionOn', { objectId, functionDeclaration: PREPARE_FIELD, arguments: [{ value: text }, { value: Boolean(submit) }], returnByValue: true })
      answer = result?.value
      if (exceptionDetails || !answer) throw new ToolError('That element can’t be typed into.')
      // A script's selection doesn't emit a trusted input event. Also, the
      // page can cancel submission or fail validation. Keep the edit until
      // its document changes.
      if (answer.edited && tab.pageId === pageId) tab.edited = true
    } finally {
      delete tab.preparingField
    }
    if (answer.error) throw new ToolError(answer.error)
    if (!answer.ready) return
    await holdsFocus(document, objectId, 'The page moved focus off that field, so nothing was typed. Take a new snapshot.')
    if (text) await cdp(document, 'Input.insertText', { text })
    else await press(document, 'Backspace')
    if (!submit) return
    await holdsFocus(document, objectId, 'The text was typed, but the page then moved focus off that field, so Enter wasn’t pressed to submit it. Take a new snapshot.')
    await press(document, 'Enter')
  }

  // Takes the current tab back or forward one entry of its history, or
  // reloads it, and answers its snapshot. Back and forward go to the very
  // entry checked to be on the web: Chromium's own Back may skip entries a
  // page added by itself, and Electron doesn't say which.
  async function step(go) {
    if (!['back', 'forward', 'reload'].includes(go)) throw new ToolError('`go` is back, forward or reload.')
    const tab = current()
    const { page } = tab
    const list = page.navigationHistory
    const index = list.getActiveIndex() + { back: -1, forward: 1, reload: 0 }[go]
    const entry = index >= 0 && list.getEntryAtIndex(index)
    if (!entry) throw new ToolError(go === 'reload' ? 'This tab has no page to reload.' : `This tab has no page to go ${go} to.`)
    if (!/^https?:/i.test(entry.url)) throw new ToolError('Agents can only go to, or reload, web pages (http and https).')
    // Whether it left for the page, which may yet fail to load.
    let left = false
    const leaving = (details) => { if (details.isMainFrame) left = true }
    page.on('did-start-navigation', leaving)
    try {
      if (go === 'reload') page.reload()
      else list.goToIndex(index)
      // A step within the document (a #hash or pushState entry) loads
      // nothing, and only needs the moment its page takes to redraw.
      await sleep(SETTLE_TIME)
      if (!page.isDestroyed() && page.isLoadingMainFrame()) await loadEnd(page)
    } finally {
      page.removeListener('did-start-navigation', leaving)
    }
    if (page.isDestroyed()) throw new ToolError('The tab closed. Use tabs to pick another, or open one.')
    // Chromium reloads nothing when that would send a form again, and a page
    // can ask the person before it is left, and stay.
    const note = page.isLoadingMainFrame() ? 'The page is still loading. Take another snapshot in a while.'
      : go === 'reload' ? (left ? '' : 'The page didn’t reload: it came from a form, which isn’t sent again, or it asked to stay.')
        : list.getActiveIndex() === index ? '' : `The page didn’t go ${go}: it asked to stay, or there was nothing to show.`
    return read(tab, note)
  }

  const reply = (text) => ({ content: [{ type: 'text', text }] })

  // Whether the page shows `text`, or null while it can't be told yet.
  async function showsText(document, text) {
    const { frameTree } = await cdp(document, 'Page.getFrameTree')
    // The same world each time, until the page goes to another document.
    const { executionContextId } = await cdp(document, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'lit-wait' })
    const { result } = await cdp(document, 'Runtime.callFunctionOn', { functionDeclaration: SHOWS_TEXT, executionContextId, arguments: [{ value: text }], returnByValue: true })
    return result?.value ?? null
  }

  // Looks at the current tab's address, or text, every POLL_TIME until the
  // one condition holds, then answers a snapshot of that same document. All
  // of it, the snapshot included, is done or given up within `timeoutMs`,
  // and at once if the tab closes, the agent stops or `signal` aborts.
  async function waitFor(args, signal) {
    const { timeoutMs = DEFAULT_WAIT, ...condition } = args
    const [[key, value] = [], ...others] = Object.entries(condition)
    const valid = key === 'urlChanged' ? value === true
      : ['text', 'textGone', 'urlContains'].includes(key) && typeof value === 'string' && value.trim()
    if (!valid || others.length) throw new ToolError('Give exactly one of text, textGone or urlContains (some text), or urlChanged: true.')
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT) throw new ToolError(`timeoutMs is a whole number from 1 to ${MAX_WAIT}.`)
    const tab = current()
    const { page } = tab
    const start = page.getURL()
    const text = String(value).trim().replace(/\s+/g, ' ')
    // Whether the address is as asked, when that is what is waited for.
    const atAddress = () => (key === 'urlChanged' ? page.getURL() !== start : key !== 'urlContains' || page.getURL().includes(value.trim()))
    const holds = async () => (key.startsWith('url') ? atAddress() : await showsText(documentOf(page), text) === (key === 'text'))

    const over = new AbortController()
    const ended = AbortSignal.any([over.signal, disconnected.signal, ...(signal ? [signal] : [])])
    const stopIfEnded = () => { if (ended.aborted) throw over.signal.reason ?? new ToolError('Cancelled.') }
    // The wait is long enough for the person to take the tab elsewhere.
    const stillTheirs = () => {
      stopIfEnded()
      if (agent.current()?.page !== page) throw new ToolError('The tab you were waiting in is no longer your current one.')
      onWeb(page)
    }
    // Whether it is the page that is being waited on, to say if it never
    // answered, and how many documents it has been through. (Going to
    // another address in the same document leaves its refs good.)
    let asking = false
    let documents = 0
    const moved = () => { documents++ }
    const closed = () => over.abort(new ToolError('The tab closed.'))
    const timer = setTimeout(() => {
      over.abort(new ToolError(`Timed out after ${timeoutMs} ms waiting for ${key} ${JSON.stringify(value).slice(0, 120)}.${asking ? ' The page was still busy; a dialog in Lit may be waiting for the person using it.' : ''}`))
    }, timeoutMs)
    page.on('did-navigate', moved)
    page.on('destroyed', closed)

    async function look() {
      // Since when the condition has held.
      let since = null
      for (;;) {
        stillTheirs()
        const before = documents
        const stable = () => { stillTheirs(); return documents === before && atAddress() }
        asking = true
        try {
          if (await holds() && stable()) {
            since ??= performance.now()
            // A page still loading gets a little longer to fill in, but one
            // that never finishes isn't waited for.
            if (!page.isLoadingMainFrame() || performance.now() - since >= Math.min(LOAD_GRACE, timeoutMs / 4)) {
              const snapshot = await read(tab, '', 1, '', stable)
              if (snapshot) return reply(snapshot)
            }
          } else {
            since = null
          }
        } catch (error) {
          stillTheirs()
          // Asked as the page went to another document: look again there.
          if (error instanceof ToolError && !(error instanceof GoneError)) throw error
          since = null
        }
        asking = false
        await delay(POLL_TIME, undefined, { signal: ended })
      }
    }
    try {
      return await Promise.race([look(), new Promise((_resolve, reject) => {
        ended.addEventListener('abort', () => { try { stopIfEnded() } catch (error) { reject(error) } }, { once: true })
      })])
    } finally {
      clearTimeout(timer)
      page.removeListener('did-navigate', moved)
      page.removeListener('destroyed', closed)
      over.abort()
    }
  }

  async function fill(tab, document, fields) {
    const { page, pageId } = tab
    const targets = fields.map(({ ref: name, text }) => ({ name, text, backendNodeId: nodeOf(document, name) }))
    if (new Set(targets.map((field) => field.name)).size !== targets.length) throw new ToolError('Give each field only once.')
    // The page's elements are kept for this call only.
    const objectGroup = `lit-fill-${++fills}`
    let leaving = false
    const started = (details) => { if (details?.isMainFrame && !details.isSameDocument) leaving = true }
    const changed = () => leaving || documents.get(page) !== document
    const samePage = () => {
      if (changed()) throw new ToolError('The page changed. Take a new snapshot.')
    }
    async function ask(field, functionDeclaration, ...args) {
      samePage()
      const { result, exceptionDetails } = await cdp(document, 'Runtime.callFunctionOn', { objectId: field.objectId, functionDeclaration, arguments: args.map((value) => ({ value })), returnByValue: true })
      if (exceptionDetails || !result?.value) throw new ToolError('Lit couldn’t fill it.')
      if (result.value.error) throw new ToolError(result.value.error)
      return result.value
    }

    let at = null
    let filled = []
    page.on('did-start-navigation', started)
    try {
      const { frameTree } = await cdp(document, 'Page.getFrameTree')
      const { executionContextId } = await cdp(document, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'lit-fill' })
      for (const field of targets) {
        at = field
        const { object: element } = await cdp(document, 'DOM.resolveNode', { backendNodeId: field.backendNodeId, executionContextId, objectGroup })
        field.objectId = element.objectId
        field.about = (await ask(field, FILL_FIELD, 'describe')).about
        if (secret(field.about) || SECRET_WORDS.test(words(field.about.text))) throw new ToolError('It looks like a field for a password, code, card or other secret, which fill doesn’t take. Leave it out.')
      }
      for (const field of targets) {
        at = field
        samePage()
        await focus(document, field.backendNodeId, 'It wouldn’t take focus.')
        tab.preparingField = true
        try {
          await ask(field, FILL_FIELD, 'write', field.text, field.about)
          if (field.about.tag === 'select') await ask(field, PREPARE_FIELD, field.text, false)
        } finally {
          if (tab.pageId === pageId) tab.edited = true
          delete tab.preparingField
        }
        filled.push(field)
      }
      // Filling one can clear or change another.
      for (const field of targets) {
        at = field
        await ask(field, FILL_FIELD, 'check', field.text)
      }
    } catch (error) {
      const reason = changed() ? 'The page changed. Take a new snapshot.'
        : error instanceof ToolError ? error.message : `Lit couldn’t do that: ${error.message}.`
      filled = filled.filter((field) => field !== at)
      const names = (list) => list.map((field) => field.name).join(', ')
      throw new ToolError(`${at ? `Stopped at ${at.name}: ` : ''}${reason} Filled ${filled.length} of ${targets.length}${filled.length ? `: ${names(filled)}, left as filled` : ''}.`)
    } finally {
      page.removeListener('did-start-navigation', started)
      if (!released && !page.isDestroyed() && page.debugger.isAttached()) page.debugger.sendCommand('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
    }
  }

  const handlers = {
    finish(args) {
      const { keep = [], show } = args
      if (show !== undefined && typeof show !== 'boolean') throw new ToolError('`show` is true or false.')
      if (Object.keys(args).some((key) => key !== 'keep' && key !== 'show') || !Array.isArray(keep) || !keep.every(Number.isSafeInteger)) throw new ToolError('Give keep as an array of tab IDs.')
      const ids = new Set(agent.tabs().map((tab) => tab.id))
      for (const id of keep) if (!ids.has(id)) throw new ToolError(`You have no tab ${id}.`)
      detach()
      const hidden = agent.finish(new Set(keep), show)
      if (!keep.length) return reply('Your tabs are the person’s now.')
      return reply(`Your tabs are the person’s now, with ${keep.join(', ')} left open.${hidden ? ' Their window is hidden: tell the person they can see it with Show Hidden Agent Windows in Lit’s Window menu.' : ''}`)
    },
    wait_for: waitFor,
    async tabs({ select, close }) {
      if (select !== undefined && !agent.select(select)) throw new ToolError(`You have no tab ${select}.`)
      const closed = close === undefined ? null : await agent.close(close)
      if (closed === false) throw new ToolError(`You have no tab ${close}.`)
      const tabs = agent.tabs()
      // A page can ask the person before it closes, and stay.
      const stayed = closed === 'cleared' ? `Tab ${close} is the last in your window, so it was left on a blank page instead.\n`
        : closed && tabs.some((tab) => tab.id === close) ? `Tab ${close} didn’t close: its page asked to stay, and was kept.\n` : ''
      if (!tabs.length) return reply('You have no tabs. Use open to start one.')
      const now = agent.current()
      // A tab off the web says nothing of where it is.
      const line = (tab) => (WEB_PAGE.test((!tab.page.isDestroyed() && tab.page.getURL()) || tab.url || 'about:blank')
        ? `${tab.title || 'Untitled'} — ${tab.url || 'about:blank'}`
        : 'A page that isn’t on the web, which agents can’t use')
      return reply(stayed + tabs.map((tab) => `- ${tab.id}: ${line(tab)}${tab === now ? ' (current)' : ''}`).join('\n'))
    },
    async open({ url, where }) {
      if (where !== undefined && !PLACES.includes(where)) throw new ToolError(`\`where\` is one of ${PLACES.join(', ')}.`)
      const tab = agent.open(address(url), where)
      if (!tab) throw new ToolError('You already have tabs in another window. Call finish first, then open with `where`.')
      await loadEnd(tab.page)
      return reply(await read(tab))
    },
    async navigate({ url, go }) {
      if (go !== undefined) {
        if (url !== undefined) throw new ToolError('Give `url` or `go`, not both.')
        return reply(await step(go))
      }
      if (url === undefined) throw new ToolError('Give `url`, an address to open, or `go`.')
      const target = address(url)
      const tab = agent.current()
      if (!tab || tab.page.isDestroyed()) return handlers.open({ url: target })
      // The load fails at once if the page stays, as for an address that
      // downloads or has nothing to show, with no load to wait for.
      const from = tab.page.getURL()
      let failed = null
      const loaded = Promise.resolve(agent.navigate(tab, target)).catch((error) => { failed = error })
      await loadEnd(tab.page, loaded)
      const stayed = Boolean(failed) && target !== from && !tab.page.isDestroyed() && tab.page.getURL() === from
      return reply(await read(tab, stayed ? 'The page didn’t change: the address had nothing to show, or downloaded a file.' : ''))
    },
    async snapshot({ from, query }) {
      if (from !== undefined && !(Number.isInteger(from) && from >= 1)) throw new ToolError('`from` is a line number, 1 or more.')
      if (query !== undefined && !(typeof query === 'string' && query.trim())) throw new ToolError('Give nonblank text to find on the page as `query`.')
      if (query?.length > MAX_QUERY) throw new ToolError(`\`query\` is ${MAX_QUERY} characters at most.`)
      return reply(await read(current(), '', from, query))
    },
    async click({ ref: name }) {
      const tab = current()
      const document = documentOf(tab.page)
      const node = nodeOf(document, name)
      return reply(await act(tab, () => click(document, node)))
    },
    async hover({ ref: name }) {
      const tab = current()
      const document = documentOf(tab.page)
      const node = nodeOf(document, name)
      return reply(await act(tab, () => aim(document, node, 'pointer')))
    },
    async scroll({ direction = 'down', distance, ref: name }) {
      if (!['down', 'up', 'right', 'left'].includes(direction)) throw new ToolError('`direction` is down, up, right or left.')
      if (distance !== undefined && !(Number.isInteger(distance) && distance >= 1 && distance <= MAX_SCROLL)) throw new ToolError(`\`distance\` is a whole number of pixels, from 1 to ${MAX_SCROLL}.`)
      const tab = current()
      const document = documentOf(tab.page)
      const node = name === undefined ? null : nodeOf(document, name)
      return reply(await act(tab, () => scroll(document, node, direction, distance)))
    },
    async type({ ref: name, text, submit = false }) {
      if (typeof text !== 'string') throw new ToolError('Give the text to type.')
      const tab = current()
      const document = documentOf(tab.page)
      const node = nodeOf(document, name)
      return reply(await act(tab, () => type(tab, document, node, text, submit === true)))
    },
    async fill({ fields }) {
      if (!Array.isArray(fields) || !fields.length) throw new ToolError('Give the fields to fill, each as { ref, text }.')
      for (const field of fields) {
        if (typeof field?.ref !== 'string' || typeof field.text !== 'string') throw new ToolError('Give each field as { ref, text }, its text a string.')
      }
      const tab = current()
      const document = documentOf(tab.page)
      return reply(await act(tab, () => fill(tab, document, fields)))
    },
    async press({ key, ref: name }) {
      parseKey(key)
      const tab = current()
      const document = documentOf(tab.page)
      const node = name === undefined ? null : nodeOf(document, name)
      return reply(await act(tab, async () => {
        if (node !== null) await focus(document, node)
        await press(document, key)
      }, /(^|\+)Tab$/i.test(key)))
    },
    // Lit lets go of every page before the person types anything, and reads
    // nothing after: the agent has to ask for that.
    async request_login(args, signal) {
      if (Object.keys(args).length) throw new ToolError('request_login takes no arguments.')
      const tab = current()
      if (!originOf(tab.signInPage?.()?.url ?? tab.page.getURL())) throw new ToolError('Open the page to sign in on first.')
      const pages = new Set([...watching.keys(), ...agent.tabs(true).map((each) => each.page)])
      detach()
      if ([...pages].some((page) => !page.isDestroyed() && page.debugger.isAttached())) throw new ToolError('Lit couldn’t detach a debugger for sign-in.')
      signingIn = tab
      pauses++
      try {
        const outcome = await requestLogin(agent, tab, signal)
        if (outcome === 'cancelled') throw new ToolError('The person cancelled sign-in and kept your tabs. Don’t ask for their password or code another way.')
        if (outcome === 'late') throw new ToolError('The person didn’t say they were done in time, so your tabs are now theirs.')
        if (outcome === 'closed') throw new ToolError('The tab closed before the person said they were done.')
        // Resumed as what they typed was being sent: the page it leads to.
        if (!tab.page.isDestroyed() && tab.page.isLoadingMainFrame()) await loadEnd(tab.page)
      } finally {
        signingIn = null
      }
      return reply('The person says they are done signing in. Take a snapshot to see the page now; earlier refs no longer hold.')
    },
    async screenshot() {
      const { page } = current()
      const document = documentOf(page)
      const image = await page.capturePage()
      if (documents.get(page) !== document) throw new ToolError('The page went to another as Lit captured it. Take the screenshot again.')
      onWeb(page)
      if (image.isEmpty()) throw new ToolError('The tab has nothing on show to capture yet.')
      // At the page's own size, not the screen's pixels.
      const { width } = image.getSize()
      return { content: [{ type: 'image', mimeType: 'image/png', data: image.resize({ width, quality: 'good' }).toPNG().toString('base64') }] }
    },
  }

  // Runs tool `name`, answering an MCP tool result: { content, isError? }.
  // Released, it does nothing, and a tool still running answers nothing it
  // found.
  async function call(name, args, signal) {
    const stopped = { content: [{ type: 'text', text: 'Lit stopped you.' }], isError: true }
    if (released) return stopped
    if (signingIn) return { ...reply('The person is still signing in, at your request. Wait until they are done.'), isError: true }
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : null
    if (!handler) return { content: [{ type: 'text', text: `Lit has no tool ${name}.` }], isError: true }
    try {
      const result = await handler(args && typeof args === 'object' ? args : {}, signal)
      return released ? stopped : result
    } catch (error) {
      if (released) return stopped
      return { content: [{ type: 'text', text: error instanceof ToolError ? error.message : `Lit couldn’t do that: ${error.message}` }], isError: true }
    }
  }

  // Lets go of every page it attached to, as the agent stops, for good.
  function release() {
    released = true
    disconnected.abort()
    signingIn?.login?.cancel()
    detach()
  }

  function detach() {
    for (const [page, { stop, attached }] of watching) {
      stop()
      try {
        if (attached && !page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach()
      } catch {}
    }
  }

  return { call, release, paused: () => Boolean(signingIn), pauses: () => pauses }
}

module.exports = { TOOLS, createBrowserTools, parseKey, ToolError }
