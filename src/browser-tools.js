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
//                   being the WebContents
//   current()       the tab it acts on, or null
//   select(id)      makes its tab `id` current, and shows it; false if none
//   close(id)       closes its tab `id` (its window's last is left blank,
//                   to keep the window, answering 'cleared'); answers,
//                   once it has closed or its page stayed, false if there
//                   is none
//   open(url)       a new tab of its own on `url`, made current; answers it
//   navigate(tab, url)  loads `url` in the tab; answers a promise that
//                   fails if it doesn't (as Electron's loadURL does)
//   resolve(input)  the address typed `input` opens, as the address bar
//                   would (a search for anything that isn't one)
//   describeError(tab)  what went wrong loading the tab's page, or null
// Nothing here reads Lit's saved passwords, addresses or cards.
const { setTimeout: delay } = require('node:timers/promises')
const { words } = require('./forms')
const { ABOUT, secret } = require('./page-text')
const { snapshot, metadataOf } = require('./snapshot')

// How long, in milliseconds, wait_for waits unless told, and at most.
const DEFAULT_WAIT = 5000
const MAX_WAIT = 30_000

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const ref = { type: 'string', description: 'The element’s ref from the latest snapshot, such as e12.' }

// How far one scroll may go, in CSS pixels.
const MAX_SCROLL = 10_000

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
    description: 'Opens a new tab of your own in Lit, in a window of its own, signed in to sites as the person’s Lit profile, makes it current, and answers its snapshot once it loads.',
    inputSchema: object({ url: { type: 'string', description: 'A web address, or words to search for.' } }, ['url']),
  },
  {
    name: 'navigate',
    description: 'Loads an address in the current tab (opening one if you have none), and answers its snapshot once it loads.',
    inputSchema: object({ url: { type: 'string', description: 'A web address, or words to search for.' } }, ['url']),
  },
  {
    name: 'snapshot',
    description: 'Answers the current tab’s page as an accessibility tree: each element’s role, name and state, with a ref to click, type or press keys on. Refs hold until the next snapshot. A long page is cut; give `from` to read on.',
    inputSchema: object({ from: { type: 'integer', minimum: 1, description: 'The line to start at, as a cut snapshot says. Leave it out for the top.' } }),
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
// replace. Answers { selected } or { ready }, or { error } saying why not.
const PREPARE_FIELD = `function (text, submit) {
  if (this.tagName === 'SELECT') {
    const wanted = text.trim().toLowerCase()
    const option = [...this.options].find((each) => each.label.trim().toLowerCase() === wanted || each.value.toLowerCase() === wanted)
    if (!option) return { error: 'It has no option ' + JSON.stringify(text) + '. Its options: ' + [...this.options].map((each) => JSON.stringify(each.label.trim())).join(', ') + '.' }
    if (this.disabled) return { error: 'It is disabled.' }
    if (option.disabled || option.closest('optgroup')?.disabled) return { error: 'Its option ' + JSON.stringify(option.label.trim()) + ' is disabled.' }
    this.focus()
    // By its place, as two options may share a value.
    this.selectedIndex = option.index
    this.dispatchEvent(new Event('input', { bubbles: true }))
    this.dispatchEvent(new Event('change', { bubbles: true }))
    // Enter on a select submits nothing (on a Mac it opens its menu), so
    // its form is submitted as Enter in one of its fields would: by its
    // first submit button, if it has one, and not while that is disabled.
    if (submit && this.form) {
      const button = [...this.form.elements].find((each) => each.type === 'submit' && /^(BUTTON|INPUT)$/.test(each.tagName))
      if (button?.disabled) return { error: 'Picked ' + JSON.stringify(option.label.trim()) + ', but its form’s submit button is disabled, so it wasn’t sent.' }
      this.form.requestSubmit(button)
    }
    return { selected: option.label.trim() }
  }
  const field = this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && !/^(checkbox|radio|file|button|submit|reset|image|range|color|hidden)$/i.test(this.type))
  if (!field && !this.isContentEditable) return { error: 'It isn’t a text field. Click it instead.' }
  if (this.disabled || this.readOnly) return { error: 'It is disabled or read-only.' }
  this.focus()
  // In a shadow root, the document's active element is the root's host.
  const active = this.getRootNode().activeElement
  if (active !== this && !this.contains(active)) return { error: 'It wouldn’t take focus.' }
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

// Run in the element a click is meant for, given what is at the point it
// would land: null when that is it or inside it, else what is in the way,
// as its tag with its id and classes, and nothing of its other attributes
// or what is in it (a value there could be a password).
const COVERED_BY = `function (hit) {
  for (let node = hit; node; node = node.parentNode || node.host) if (node === this) return null
  const element = hit && (hit.nodeType === 1 ? hit : hit.parentElement)
  if (!element) return 'something else'
  const named = ['id', 'class'].filter((name) => element.getAttribute(name)).map((name) => ' ' + name + '=' + JSON.stringify(element.getAttribute(name).slice(0, 80)))
  return '<' + element.localName + named.join('') + '>'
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
  // The pages it has attached to, to let go of (release), and each page's
  // refs from its latest snapshot.
  const attached = new Set()
  const refsOf = new WeakMap()
  let fills = 0

  // Once released, a tool still running sends nothing more, and one
  // waiting stops.
  const disconnected = new AbortController()
  let released = false

  // A DevTools protocol command to the page. The first attaches, and makes
  // the page act as if it has focus, as its window may not. The page must
  // be on the web as it is sent and still as it answers, in case the person
  // took the tab somewhere else while a tool was working in it.
  async function cdp(page, method, params = {}) {
    if (released) throw new ToolError('Lit stopped you.')
    if (page.isDestroyed()) throw new ToolError('The tab closed.')
    if (!page.debugger.isAttached()) {
      try {
        page.debugger.attach('1.3')
      } catch (error) {
        throw new ToolError(`Lit can’t control this tab: ${error.message}`)
      }
      attached.add(page)
      // Refs name the document they were read from; another, as the page
      // goes somewhere else (whoever sent it), has none.
      const forget = () => refsOf.delete(page)
      page.on('did-navigate', forget)
      page.debugger.once('detach', () => { attached.delete(page); forget(); page.removeListener('did-navigate', forget) })
      await inTime(page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })).catch(() => {})
    }
    try {
      onWeb(page)
      const answer = await inTime(page.debugger.sendCommand(method, params))
      onWeb(page)
      return answer
    } catch (error) {
      if (error instanceof ToolError) throw error
      if (/no node|node .*not found|could not find node|cannot find context/i.test(error.message)) throw new GoneError('That element is no longer on the page. Take a new snapshot.')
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

  // The backendDOMNodeId the latest snapshot gave `name`.
  function nodeOf(page, name) {
    if (typeof name !== 'string' || !name) throw new ToolError('Give the ref of an element, such as e12, from the latest snapshot.')
    const id = refsOf.get(page)?.get(name)
    if (id === undefined) throw new ToolError(`There is no ${name} in this tab’s latest snapshot. Take a snapshot and use a ref from it.`)
    return id
  }
  // Just before input meant for an element by ref: the page must still be
  // the document the ref was read from.
  function stillThere(page) {
    if (!refsOf.has(page)) throw new ToolError('The page changed before Lit could act on it. Take a new snapshot.')
  }

  // The tab's page as text, its refs kept for the actions that follow. With
  // `stable`, answers null, keeping the refs there were, if that says the
  // page moved on as it was read.
  async function read(tab, note = '', from = 1, stable) {
    const { page } = readable(tab)
    const [{ nodes }, { root }] = await Promise.all([
      cdp(page, 'Accessibility.getFullAXTree'),
      cdp(page, 'DOM.getDocument', { depth: -1, pierce: true }),
    ])
    if (stable && !stable()) return null
    const { text, refs } = snapshot(nodes, metadataOf(root, root.baseURL || page.getURL()), from)
    refsOf.set(page, refs)
    const error = agent.describeError(tab)
    return [
      note,
      `- Tab: ${tab.id}`,
      `- Page URL: ${page.getURL()}`,
      `- Page Title: ${page.getTitle()}`,
      error && `- Error: ${error}`,
      '- Page Snapshot:',
      '```yaml',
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
      await cdp(page, 'Network.enable')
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
      cdp(page, 'Network.disable').catch(() => {})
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

  async function press(page, combo) {
    const { key, code, keyCode, text, modifiers, commands } = parseKey(combo)
    await cdp(page, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, text, unmodifiedText: text, modifiers, commands })
    await cdp(page, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }

  // Chromium drops input sent to a page before it has drawn, so a page just
  // loaded, or scrolled, gets a frame or two first (but not forever: a page
  // out of sight may draw none).
  async function painted(page) {
    const frames = cdp(page, 'Runtime.evaluate', { expression: 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true })
    await Promise.race([frames.catch(() => {}), sleep(500)])
  }

  async function focus(page, backendNodeId) {
    await cdp(page, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    await cdp(page, 'DOM.focus', { backendNodeId })
  }

  // Scrolls the element into view and answers the middle of what shows of
  // it, { x, y, width, height }, unless something else is over it there and
  // would take what is meant for it: `what`, the click, pointer or scroll.
  // For a click the pointer moves there first, as that can open a menu over
  // it; for the pointer it moves only after, as a menu that opens is what
  // it is for.
  async function aim(page, backendNodeId, what) {
    await cdp(page, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    await painted(page)
    const { quads } = await cdp(page, 'DOM.getContentQuads', { backendNodeId })
    const { cssLayoutViewport: view } = await cdp(page, 'Page.getLayoutMetrics')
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
    const move = () => cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    if (what === 'click') {
      stillThere(page)
      await move()
      await painted(page)
    }
    const hit = await cdp(page, 'DOM.getNodeForLocation', { x, y, includeUserAgentShadowDOM: true }).catch(() => null)
    if (!hit?.backendNodeId) throw new ToolError(`Lit couldn’t tell what is at that element’s middle, so it didn’t give it the ${what}. Take a new snapshot.`)
    if (hit.backendNodeId !== backendNodeId) {
      const [target, over] = await Promise.all([backendNodeId, hit.backendNodeId].map((id) => cdp(page, 'DOM.resolveNode', { backendNodeId: id })))
      const { result } = await cdp(page, 'Runtime.callFunctionOn', { objectId: target.object.objectId, functionDeclaration: COVERED_BY, arguments: [{ objectId: over.object.objectId }], returnByValue: true })
      if (result?.value) throw new ToolError(`Something else is over that element and would take the ${what}: ${result.value}`)
    }
    stillThere(page)
    if (what === 'pointer') await move()
    return box
  }

  // Clicks the element's middle, as aim finds it.
  async function click(page, backendNodeId) {
    const { x, y } = await aim(page, backendNodeId, 'click')
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp(page, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    }
  }

  // Turns the wheel over the middle of the page, or of the box that scrolls
  // the element given, leaving what scrolls to Chromium and the page.
  async function scroll(page, backendNodeId, direction, distance) {
    const across = direction === 'left' || direction === 'right'
    let point
    if (backendNodeId === null) {
      await painted(page)
      const { cssLayoutViewport: { clientWidth: width, clientHeight: height } } = await cdp(page, 'Page.getLayoutMetrics')
      point = { x: Math.round(width / 2), y: Math.round(height / 2), width, height }
    } else {
      const { object } = await cdp(page, 'DOM.resolveNode', { backendNodeId })
      const { result } = await cdp(page, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: SCROLLER, arguments: [{ value: across }] })
      const { node } = await cdp(page, 'DOM.describeNode', { objectId: result.objectId })
      point = await aim(page, node.backendNodeId, 'scroll')
    }
    const { x, y, width, height } = point
    const pixels = distance ?? Math.min(MAX_SCROLL, Math.max(1, Math.round(0.8 * (across ? width : height))))
    const delta = direction === 'up' || direction === 'left' ? -pixels : pixels
    await cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: across ? delta : 0, deltaY: across ? 0 : delta })
  }

  async function type(page, backendNodeId, text, submit) {
    await cdp(page, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    const { object: element } = await cdp(page, 'DOM.resolveNode', { backendNodeId })
    const { result, exceptionDetails } = await cdp(page, 'Runtime.callFunctionOn', { objectId: element.objectId, functionDeclaration: PREPARE_FIELD, arguments: [{ value: text }, { value: Boolean(submit) }], returnByValue: true })
    const answer = result?.value
    if (exceptionDetails || !answer) throw new ToolError('That element can’t be typed into.')
    if (answer.error) throw new ToolError(answer.error)
    if (!answer.ready) return
    stillThere(page)
    if (text) await cdp(page, 'Input.insertText', { text })
    else await press(page, 'Backspace')
    if (submit) await press(page, 'Enter')
  }

  const reply = (text) => ({ content: [{ type: 'text', text }] })

  // Whether the page shows `text`, or null while it can't be told yet.
  async function showsText(page, text) {
    const { frameTree } = await cdp(page, 'Page.getFrameTree')
    // The same world each time, until the page goes to another document.
    const { executionContextId } = await cdp(page, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'lit-wait' })
    const { result } = await cdp(page, 'Runtime.callFunctionOn', { functionDeclaration: SHOWS_TEXT, executionContextId, arguments: [{ value: text }], returnByValue: true })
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
    const holds = async () => (key.startsWith('url') ? atAddress() : await showsText(page, text) === (key === 'text'))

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
              const snapshot = await read(tab, '', 1, stable)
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

  async function fill(page, fields) {
    const refs = refsOf.get(page)
    const targets = fields.map(({ ref: name, text }) => ({ name, text, backendNodeId: nodeOf(page, name) }))
    if (new Set(targets.map((field) => field.name)).size !== targets.length) throw new ToolError('Give each field only once.')
    // The page's elements are kept for this call only.
    const objectGroup = `lit-fill-${++fills}`
    let leaving = false
    const started = (details) => { if (details?.isMainFrame && !details.isSameDocument) leaving = true }
    const samePage = () => {
      if (leaving || refsOf.get(page) !== refs) throw new ToolError('The page changed. Take a new snapshot.')
    }
    async function ask(field, functionDeclaration, ...args) {
      samePage()
      const { result, exceptionDetails } = await cdp(page, 'Runtime.callFunctionOn', { objectId: field.objectId, functionDeclaration, arguments: args.map((value) => ({ value })), returnByValue: true })
      if (exceptionDetails || !result?.value) throw new ToolError('Lit couldn’t fill it.')
      if (result.value.error) throw new ToolError(result.value.error)
      return result.value
    }

    let at = null
    let filled = []
    page.on('did-start-navigation', started)
    try {
      const { frameTree } = await cdp(page, 'Page.getFrameTree')
      const { executionContextId } = await cdp(page, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'lit-fill' })
      for (const field of targets) {
        at = field
        const { object: element } = await cdp(page, 'DOM.resolveNode', { backendNodeId: field.backendNodeId, executionContextId, objectGroup })
        field.objectId = element.objectId
        field.about = (await ask(field, FILL_FIELD, 'describe')).about
        if (secret(field.about) || SECRET_WORDS.test(words(field.about.text))) throw new ToolError('It looks like a field for a password, code, card or other secret, which fill doesn’t take. Leave it out.')
      }
      for (const field of targets) {
        at = field
        samePage()
        await focus(page, field.backendNodeId)
        await ask(field, FILL_FIELD, 'write', field.text, field.about)
        if (field.about.tag === 'select') await ask(field, PREPARE_FIELD, field.text, false)
        filled.push(field)
      }
      // Filling one can clear or change another.
      for (const field of targets) {
        at = field
        await ask(field, FILL_FIELD, 'check', field.text)
      }
    } catch (error) {
      const reason = error instanceof ToolError ? error.message : `Lit couldn’t do that: ${error.message}.`
      filled = filled.filter((field) => field !== at)
      const names = (list) => list.map((field) => field.name).join(', ')
      throw new ToolError(`${at ? `Stopped at ${at.name}: ` : ''}${reason} Filled ${filled.length} of ${targets.length}${filled.length ? `: ${names(filled)}, left as filled` : ''}.`)
    } finally {
      page.removeListener('did-start-navigation', started)
      if (!released && !page.isDestroyed() && page.debugger.isAttached()) page.debugger.sendCommand('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
    }
  }

  const handlers = {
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
    async open({ url }) {
      const tab = agent.open(address(url))
      await loadEnd(tab.page)
      return reply(await read(tab))
    },
    async navigate({ url }) {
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
    async snapshot({ from }) {
      if (from !== undefined && !(Number.isInteger(from) && from >= 1)) throw new ToolError('`from` is a line number, 1 or more.')
      return reply(await read(current(), '', from))
    },
    async click({ ref: name }) {
      const tab = current()
      const node = nodeOf(tab.page, name)
      return reply(await act(tab, () => click(tab.page, node)))
    },
    async hover({ ref: name }) {
      const tab = current()
      const node = nodeOf(tab.page, name)
      return reply(await act(tab, () => aim(tab.page, node, 'pointer')))
    },
    async scroll({ direction = 'down', distance, ref: name }) {
      if (!['down', 'up', 'right', 'left'].includes(direction)) throw new ToolError('`direction` is down, up, right or left.')
      if (distance !== undefined && !(Number.isInteger(distance) && distance >= 1 && distance <= MAX_SCROLL)) throw new ToolError(`\`distance\` is a whole number of pixels, from 1 to ${MAX_SCROLL}.`)
      const tab = current()
      const node = name === undefined ? null : nodeOf(tab.page, name)
      return reply(await act(tab, () => scroll(tab.page, node, direction, distance)))
    },
    async type({ ref: name, text, submit = false }) {
      if (typeof text !== 'string') throw new ToolError('Give the text to type.')
      const tab = current()
      const node = nodeOf(tab.page, name)
      return reply(await act(tab, () => type(tab.page, node, text, submit === true)))
    },
    async fill({ fields }) {
      if (!Array.isArray(fields) || !fields.length) throw new ToolError('Give the fields to fill, each as { ref, text }.')
      for (const field of fields) {
        if (typeof field?.ref !== 'string' || typeof field.text !== 'string') throw new ToolError('Give each field as { ref, text }, its text a string.')
      }
      const tab = current()
      return reply(await act(tab, () => fill(tab.page, fields)))
    },
    async press({ key, ref: name }) {
      parseKey(key)
      const tab = current()
      const node = name === undefined ? null : nodeOf(tab.page, name)
      return reply(await act(tab, async () => {
        if (node !== null) {
          await focus(tab.page, node)
          stillThere(tab.page)
        }
        await press(tab.page, key)
      }, /(^|\+)Tab$/i.test(key)))
    },
    async screenshot() {
      const { page } = current()
      const image = await page.capturePage()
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
    for (const page of attached) {
      try {
        if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach()
      } catch {}
    }
    attached.clear()
  }

  return { call, release }
}

module.exports = { TOOLS, createBrowserTools, parseKey, ToolError }
