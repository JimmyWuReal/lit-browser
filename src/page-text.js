// What the agent sidebar (src/chat-panel.js) sends of a page the person
// adds to a message: the text they selected on it, or else the page's text
// as they see it, with what is in its fields. The agent then needn't open
// the page again, which would miss what only the person's tab has: a page
// they are signed in to, what they typed. Read in an isolated world of its
// own (see runInFrame in src/frames.js), where the page can't stand in for
// what the script calls, and never a password, a card's details or a
// one-time code: by the field's type and autocomplete name in the page, and
// in main by its words too, as Lit's card filling tells a card's fields
// (kindOf in src/forms.js).
// Plain Node, but for SCRIPT, so it is tested in test/page-text.test.js.
const { kindOf, words } = require('./forms')

const WORLD = 1003
// How much is sent at most, in characters: about 8,000 tokens.
const MAX_TEXT = 30_000
// How much of a selection the sidebar shows (excerpt).
const EXCERPT_LENGTH = 80
// How long a frame gets to answer, in milliseconds: a page's text takes
// laying out, which a big page can take a while to.
const READ_TIME = 3000

// Run in the page: a field's `about`, as kindOf in src/forms.js reads it
// (see SCRIPT). The agent tools' fill (src/browser-tools.js) uses it too.
const ABOUT = `(field) => {
  const labelled = (field.getAttribute('aria-labelledby') || '').split(/\\s+/).map((id) => id && field.getRootNode().getElementById?.(id)?.textContent)
  const said = [field.getAttribute('aria-label'), ...labelled, ...[...(field.labels || [])].map((label) => label.textContent)].filter(Boolean)
  const before = said.length ? '' : field.previousElementSibling?.textContent || ''
  return { autocomplete: field.getAttribute('autocomplete') || '', type: field.type, tag: field.localName, text: [field.name, field.id, field.getAttribute('placeholder'), ...said, before.length < 60 ? before : ''].filter(Boolean).join(' ') }
}`

// Runs in the frame. Answers { selection, selectedIn, text, fields }: the
// text selected (in a text field too, `selectedIn` then describing it), the
// page's text as drawn (Chromium's innerText, which leaves out what is
// hidden and what fields hold; nothing if the page isn't drawn, where it
// would answer its scripts' source too), and each field with something in
// it as [label, value, about], in open shadow roots too; a select only once
// changed from the option it starts on. A field's `about` is what kindOf
// in src/forms.js reads: { autocomplete, type, tag, text }, `text` its
// name, id, placeholder and labels, as src/forms.js gathers them.
const SCRIPT = `(() => {
  const SKIPPED = /^(hidden|password|submit|button|reset|image|file|checkbox|radio|range|color)$/
  const SECRET = /cc-|one-time-code|password/i
  const flat = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim()
  const kept = (field) => !SKIPPED.test(field.type) && !SECRET.test(field.autocomplete || field.getAttribute('autocomplete') || '')
  let focused = document.activeElement
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement
  const about = ${ABOUT}
  // With a field focused, the selection is the field's own, none in a
  // secret one or one the person can't see (a page can select in it): by its offsets, or where it has none (an email or number
  // field), by getSelection, which Chromium gives a field's selection too.
  // Elsewhere, getSelection's text only where the page's own text backs it:
  // it also gives what is selected in a field inside a closed shadow root,
  // which can't be told from a secret one.
  // Only fields the person can see, as Lit's autofill takes them (visible
  // in src/forms.js): shown, at a size that can be seen, and not moved off
  // the page's left or top, where a page can keep what it fills in for
  // itself. Those further down or right are a scroll away.
  const visible = (field) => {
    if (!field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const { width, height, right, bottom } = field.getBoundingClientRect()
    return width > 1 && height > 1 && right + scrollX > 0 && bottom + scrollY > 0
  }
  const chosen = getSelection()
  let selection = ''
  let selectedIn = null
  if (focused?.tagName === 'INPUT' || focused?.tagName === 'TEXTAREA') {
    if (kept(focused) && visible(focused)) {
      let start = null
      let end = null
      try { ({ selectionStart: start, selectionEnd: end } = focused) } catch {}
      selection = typeof start === 'number' && typeof end === 'number' ? focused.value.slice(start, end) : String(chosen ?? '')
      selectedIn = about(focused)
    }
  } else if (chosen?.rangeCount) {
    const own = Array.from({ length: chosen.rangeCount }, (_, at) => chosen.getRangeAt(at).toString()).join('')
    if (own.trim()) selection = String(chosen)
  }
  // A label's own words, without the fields in it (a select's options).
  const words = (label) => {
    if (!label) return ''
    const copy = label.cloneNode(true)
    for (const inner of copy.querySelectorAll('input, select, textarea, button')) inner.remove()
    return copy.textContent
  }
  const labelOf = (field) => (flat(words(field.labels?.[0])) || flat(field.getAttribute('aria-label') || field.placeholder || field.name || field.id) || 'Field').slice(0, 80)
  // Every field, in the document and the open shadow roots in it.
  const all = []
  const collect = (root) => {
    for (const node of root.querySelectorAll('*')) {
      if (node.matches('input, textarea, select')) all.push(node)
      if (node.shadowRoot) collect(node.shadowRoot)
    }
  }
  collect(document)
  const fields = []
  for (const field of all) {
    if (!kept(field) || !visible(field)) continue
    if (field.tagName === 'SELECT') {
      // What it starts on: the option marked so, else the first.
      const start = [...field.options].filter((option) => option.defaultSelected)
      if (!start.length && !field.multiple && field.options.length) start.push(field.options[0])
      const chosen = [...field.selectedOptions]
      if (chosen.length !== start.length || chosen.some((option) => !start.includes(option))) fields.push([labelOf(field), chosen.map((option) => flat(option.text)).join(', '), about(field)])
    } else if (field.value.trim()) fields.push([labelOf(field), field.value, about(field)])
  }
  const body = document.body
  const drawn = body && (!body.checkVisibility || body.checkVisibility())
  return { selection, selectedIn, text: drawn ? body.innerText : '', fields }
})()`

// Text as sent: runs of spaces inside a line as one (those starting it
// kept, as code's), none at line ends, and no more than one empty line in
// a row. Line by line, so it takes as long as the text is long, however
// it is spaced; and of RAW_MOST characters at most, as no more is sent.
const RAW_MOST = MAX_TEXT * 4
const tidy = (text) => String(text ?? '').slice(0, RAW_MOST).replace(/\r\n?/g, '\n').split('\n')
  .map((line) => line.trimEnd().replace(/(\S)[ \t\u00a0]{2,}(?=\S)/g, '$1 '))
  .join('\n').replace(/\n{3,}/g, '\n\n').trim()

// `text` cut to MAX_TEXT, saying so where it was; `cutBefore` when it
// was cut already, by tidy.
function cut(text, most = MAX_TEXT, cutBefore = false) {
  const note = `[Lit cut the rest: it is longer than ${most.toLocaleString('en-US')} characters.]`
  if (text.length <= most) return cutBefore ? `${text}\n${note}` : text
  const end = text.lastIndexOf('\n', most)
  return `${text.slice(0, end > most / 2 ? end : most).trimEnd()}\n${note}`
}
// `text` as sent, tidied and cut.
const sent = (text) => cut(tidy(text), MAX_TEXT, String(text ?? '').length > RAW_MOST)

// Words that say a field holds a secret, where kindOf finds nothing.
const SECRET_WORDS = /\b(password|passcode|pin|otp|one time|2fa|mfa)\b/
// Whether a field, as SCRIPT describes it (`about`), holds a card's details
// or a secret: what is never sent. One not described is taken as safe, as
// SCRIPT only leaves out what it filtered already.
function secret(about) {
  if (!about || typeof about !== 'object') return false
  const field = { autocomplete: String(about.autocomplete ?? ''), type: String(about.type ?? 'text'), tag: String(about.tag ?? 'input'), text: String(about.text ?? '') }
  // By its markup, as SCRIPT already leaves out, for callers that don't.
  if (/^password$/i.test(field.type) || /cc-|one-time-code|password/i.test(field.autocomplete)) return true
  return Boolean(kindOf(field)?.kind.startsWith('cc-')) || SECRET_WORDS.test(words(field.text))
}

// The selection in an answer of SCRIPT, as sent, or '' when there is none,
// or it is in a field that holds a secret.
const selectionOf = (answer) => (secret(answer?.selectedIn) || !answer?.selection ? '' : sent(answer.selection))

// The page's text in an answer of SCRIPT, as sent: its text, then what is
// in its fields. '' when there is nothing.
function textOf(answer) {
  const text = sent(answer?.text)
  const fields = (Array.isArray(answer?.fields) ? answer.fields : [])
    .filter((field) => Array.isArray(field) && typeof field[0] === 'string' && typeof field[1] === 'string' && field[1].trim() && !secret(field[2]))
    .map(([label, value]) => `${label}: ${tidy(value)}`)
  return cut([text, ...(fields.length ? [`In its fields:\n${fields.join('\n')}`] : [])].filter(Boolean).join('\n\n'))
}

// A selection as the sidebar shows it: one line, cut short.
function excerpt(text, most = EXCERPT_LENGTH) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}

// Asks `frame` (an Electron WebFrameMain) with `run` (runInFrame in
// src/frames.js), answering SCRIPT's answer, or null when it can't be read:
// gone, not loaded, a PDF, or too slow.
async function read(frame, run) {
  if (!frame) return null
  try {
    const answer = await run(frame, WORLD, SCRIPT, false, READ_TIME)
    return answer && typeof answer === 'object' ? answer : null
  } catch {
    return null
  }
}

module.exports = { WORLD, MAX_TEXT, ABOUT, SCRIPT, tidy, cut, sent, secret, selectionOf, textOf, excerpt, read }
