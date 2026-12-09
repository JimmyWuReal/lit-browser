// What the agent sidebar (src/chat-panel.js) sends of a page the person
// adds to a message: the text they selected on it, or else the page's text
// as they see it, with what is in its fields. The agent then needn't open
// the page again, which would miss what only the person's tab has: a page
// they are signed in to, what they typed. Read in an isolated world of its
// own (see runInFrame in src/frames.js), where the page can't stand in for
// what the script calls, and never a password, a card's details or a
// one-time code.
// Plain Node, but for SCRIPT, so it is tested in test/page-text.test.js.

const WORLD = 1003
// How much is sent at most, in characters: about 8,000 tokens.
const MAX_TEXT = 30_000
// How much of a selection the sidebar shows (excerpt).
const EXCERPT_LENGTH = 80
// How long a frame gets to answer, in milliseconds: a page's text takes
// laying out, which a big page can take a while to.
const READ_TIME = 3000

// Runs in the frame. Answers { selection, text, fields }: the text selected
// (in a text field too), the page's text as drawn (Chromium's innerText,
// which leaves out what is hidden and what fields hold; nothing if the page
// isn't drawn, where it would answer its scripts' source too), and each
// field with something in it as [label, value], in open shadow roots too;
// a select only once changed from the option it starts on.
const SCRIPT = `(() => {
  const SKIPPED = /^(hidden|password|submit|button|reset|image|file|checkbox|radio|range|color)$/
  const SECRET = /cc-|one-time-code|password/i
  const flat = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim()
  const kept = (field) => !SKIPPED.test(field.type) && !SECRET.test(field.autocomplete || field.getAttribute('autocomplete') || '')
  let focused = document.activeElement
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement
  // With a field focused, the selection is the field's own (Chromium's
  // getSelection has it too), and none in a secret one.
  let selection = ''
  if (focused?.tagName === 'INPUT' || focused?.tagName === 'TEXTAREA') {
    if (kept(focused)) try { selection = focused.value.slice(focused.selectionStart ?? 0, focused.selectionEnd ?? 0) } catch {}
  } else selection = String(getSelection() ?? '')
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
    // Only fields the person can see: not hidden by display, visibility or
    // opacity, as a page can keep what it fills in for itself there.
    if (!kept(field) || (field.checkVisibility && !field.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) continue
    if (field.tagName === 'SELECT') {
      // What it starts on: the option marked so, else the first.
      const start = [...field.options].filter((option) => option.defaultSelected)
      if (!start.length && !field.multiple && field.options.length) start.push(field.options[0])
      const chosen = [...field.selectedOptions]
      if (chosen.length !== start.length || chosen.some((option) => !start.includes(option))) fields.push([labelOf(field), chosen.map((option) => flat(option.text)).join(', ')])
    } else if (field.value.trim()) fields.push([labelOf(field), field.value])
  }
  const body = document.body
  const drawn = body && (!body.checkVisibility || body.checkVisibility())
  return { selection, text: drawn ? body.innerText : '', fields }
})()`

// Text as sent: runs of spaces inside a line as one (those starting it
// kept, as code's), none at line ends, and no more than one empty line in
// a row.
const tidy = (text) => String(text ?? '').replace(/\r\n?/g, '\n').replace(/(\S)[ \t ]{2,}(?=\S)/g, '$1 ').replace(/[ \t ]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()

// `text` cut to MAX_TEXT, saying so where it was.
function cut(text, most = MAX_TEXT) {
  if (text.length <= most) return text
  const end = text.lastIndexOf('\n', most)
  return `${text.slice(0, end > most / 2 ? end : most).trimEnd()}\n[Lit cut the rest: it is longer than ${most.toLocaleString('en-US')} characters.]`
}

// The selection in an answer of SCRIPT, as sent, or '' when there is none.
const selectionOf = (answer) => cut(tidy(answer?.selection))

// The page's text in an answer of SCRIPT, as sent: its text, then what is
// in its fields. '' when there is nothing.
function textOf(answer) {
  const text = tidy(answer?.text)
  const fields = (Array.isArray(answer?.fields) ? answer.fields : [])
    .filter((field) => Array.isArray(field) && typeof field[0] === 'string' && typeof field[1] === 'string' && field[1].trim())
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

module.exports = { WORLD, MAX_TEXT, SCRIPT, tidy, cut, selectionOf, textOf, excerpt, read }
