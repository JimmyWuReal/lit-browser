// A page as an agent reads it: Chromium's accessibility tree, from the
// DevTools protocol's Accessibility.getFullAXTree, written as a YAML outline
// in the style of Playwright MCP's snapshots:
//
//   - heading "Sign in" [level=1] [ref=e3]
//   - textbox "Email" [ref=e5]: ada@example.com
//   - link "Forgot password?" [ref=e7]:
//     - /url: https://example.com/forgot
//   - button "Continue" [ref=e8]
//
// Each element gets a ref, which names its DOM node (backendDOMNodeId) for
// src/browser-tools.js to click or type into. Fields recognized by their
// markup or accessible name keep their refs but omit sensitive values.
// Plain Node, so it is tested in test/snapshot.test.js.

const { secret } = require('./page-text')

// How much of a snapshot is sent at most, in characters, and of one name.
const MAX_LENGTH = 40_000
const MAX_NAME = 300

// Chromium's own roles (capitalized) are its layout, not the page's
// meaning, and so are elements with no role of their own: their children
// take their place. Some are left out altogether.
const SKIPPED = new Set(['InlineTextBox', 'ListMarker', 'LineBreak'])
const FIELD_ROLE = /^(textbox|searchbox|spinbutton|combobox|listbox)$/i
const PLAIN = new Set(['generic', 'none', 'presentation'])
const flattens = (role, name) => (PLAIN.has(role) && !name) || (/^[A-Z]/.test(role) && !['StaticText', 'Iframe', 'IframePresentational'].includes(role))

const clip = (text, most) => (text.length > most ? `${text.slice(0, most)}…` : text)
// A long run of text in pieces of at most `most` characters, broken
// between words where it can be, so every word of it can be read.
function pieces(text, most) {
  const out = []
  let rest = text
  while (rest.length > most) {
    const space = rest.lastIndexOf(' ', most)
    const end = space > most / 2 ? space : most
    out.push(rest.slice(0, end))
    rest = rest.slice(end).trimStart()
  }
  return [...out, rest]
}
// Whitespace as a page shows it: runs of it as one space.
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ')

// A value in YAML, quoted only where it would otherwise read as something else.
const plainOk = (text) => text !== '' && !/^[\s\-?:,[\]{}#&*!|>'"%@`]|[:#]\s|\s$|^(true|false|null|~|[-+.\d][\d.eE+-]*)$/i.test(text)
const yamlValue = (text) => (plainOk(text) ? text : JSON.stringify(text))

const property = (node, name) => node.properties?.find((each) => each.name === name)?.value?.value

// What follows the role and name: [checked], [level=2] and the like.
function attributes(node) {
  const out = []
  const checked = property(node, 'checked')
  if (checked === 'true' || checked === true) out.push('[checked]')
  else if (checked === 'mixed') out.push('[checked=mixed]')
  if (property(node, 'disabled') === true) out.push('[disabled]')
  if (property(node, 'expanded') === true) out.push('[expanded]')
  const level = property(node, 'level')
  if (Number.isInteger(level) && node.role?.value !== 'listitem') out.push(`[level=${level}]`)
  const pressed = property(node, 'pressed')
  if (pressed === 'true' || pressed === true) out.push('[pressed]')
  else if (pressed === 'mixed') out.push('[pressed=mixed]')
  if (property(node, 'selected') === true) out.push('[selected]')
  if (property(node, 'focused') === true) out.push('[active]')
  return out
}

// `nodes` as getFullAXTree answers them, with links and fields from the
// DOM by backendDOMNodeId (see metadataOf). Answers { text, refs },
// `refs` mapping each ref to its element's backendDOMNodeId. A long page is
// cut at MAX_LENGTH, saying where to go on `from` (a line number); refs
// are the whole page's, wherever it starts.
function snapshot(nodes, { links, fields } = {}, from = 1) {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const root = nodes.find((node) => !node.parentId) ?? nodes[0]
  const refs = new Map()

  // A node as items: { text } for the page's words, or { node, children }.
  function itemsOf(node) {
    if (!node) return []
    const role = node.role?.value ?? 'none'
    const name = squash(node.name?.value).trim()
    if (SKIPPED.has(role)) return []
    const children = () => (node.childIds ?? []).flatMap((id) => itemsOf(byId.get(id)))
    if (node === root) return children()
    // Chromium can repeat a value in StaticText descendants, even when
    // the control itself has no AX value. Stop before walking its subtree.
    const field = fields?.get(node.backendDOMNodeId)
    const editor = property(node, 'editable') && !property(byId.get(node.parentId) ?? {}, 'editable')
    if (secret(field) || ((field || editor || FIELD_ROLE.test(role)) && secret({ text: name }))) {
      if (node.ignored) return []
      return [{ node, role: PLAIN.has(role) ? 'textbox' : role, name, value: '', children: [] }]
    }
    if (node.ignored) return children()
    if (role === 'StaticText') return name ? [{ text: name }] : []
    // An editor of the page's own (contenteditable) with no role is still a
    // field, even empty: where its editing starts, as what is in it is
    // editable too.
    if (editor && PLAIN.has(role)) return [{ node, role: 'textbox', name, value: '', children: merged(children()) }]
    if (flattens(role, name)) return children()
    // A field's value stands for what is inside it: Chromium's own editor.
    const value = node.value?.value
    const hasValue = value !== undefined && value !== '' && role !== 'link'
    return [{ node, role, name, value: hasValue ? squash(value) : '', children: hasValue ? [] : merged(children()) }]
  }

  // Words next to each other read as one run of text.
  function merged(items) {
    const out = []
    for (const item of items) {
      const last = out.at(-1)
      if (item.text !== undefined && last?.text !== undefined) last.text = squash(`${last.text} ${item.text}`).trim()
      else out.push(item.text !== undefined ? { text: item.text.trim() } : item)
    }
    return out.filter((item) => item.text !== '')
  }

  const lines = []
  function write(items, depth) {
    const indent = '  '.repeat(depth)
    for (const item of items) {
      if (item.text !== undefined) {
        for (const piece of pieces(item.text, MAX_NAME)) lines.push(`${indent}- text: ${yamlValue(piece)}`)
        continue
      }
      const { node, name } = item
      const role = item.role.startsWith('Iframe') ? 'iframe' : item.role
      let { children } = item
      // Text that only repeats the name, or names an element that has none.
      let inline = item.value
      if (children.length && children.every((child) => child.text !== undefined)) {
        const words = children.map((child) => child.text).join(' ')
        if (words === name) children = []
        // Too long for one line, it is written as text, in pieces.
        else if (!name && !inline && words.length <= MAX_NAME) { inline = words; children = [] }
      }
      const href = links?.get(node.backendDOMNodeId)
      let ref = ''
      if (node.backendDOMNodeId !== undefined) {
        ref = `e${refs.size + 1}`
        refs.set(ref, node.backendDOMNodeId)
      }
      const head = [role, name && JSON.stringify(clip(name, MAX_NAME)), ...attributes(node), ref && `[ref=${ref}]`].filter(Boolean).join(' ')
      const nested = children.length > 0 || Boolean(href)
      lines.push(`${indent}- ${head}${inline ? `: ${yamlValue(clip(inline, MAX_NAME))}` : nested ? ':' : ''}`)
      if (href && !inline) lines.push(`${indent}  - /url: ${yamlValue(href)}`)
      write(children, depth + 1)
    }
  }
  write(merged(itemsOf(root)), 0)

  if (!lines.length) return { text: '# The page has nothing to show yet.', refs }
  const start = Math.min(Math.max(from, 1), lines.length)
  const shown = []
  let length = 0
  for (const line of lines.slice(start - 1)) {
    if (shown.length && length + line.length > MAX_LENGTH) break
    shown.push(line)
    length += line.length + 1
  }
  const next = start + shown.length
  if (start > 1) shown.unshift(`# Lines ${start} to ${next - 1} of ${lines.length}.`)
  if (next <= lines.length) shown.push(`# … ${lines.length - next + 1} more lines cut. Take a snapshot with from: ${next} for the rest.`)
  return { text: shown.join('\n'), refs }
}

// Field hints and each link's address, by backendDOMNodeId, from the DevTools protocol's
// DOM.getDocument (with depth -1): the href as the page resolved it, read
// from `a` and `area` elements' attributes against `base`.
function metadataOf(root, base) {
  const fields = new Map()
  const links = new Map()
  const visit = (node) => {
    if (!node) return
    const tag = node.nodeName?.toLowerCase()
    const attrs = node.attributes ?? []
    const control = /^(input|select|textarea)$/.test(tag)
    if (control || attrs.includes('contenteditable') || attrs.includes('role')) {
      const hints = Object.create(null)
      for (let i = 0; i < attrs.length; i += 2) hints[attrs[i]] = attrs[i + 1]
      const { type, autocomplete, name, id, placeholder, title } = hints
      if (control || hints.contenteditable !== undefined || FIELD_ROLE.test(hints.role)) {
        fields.set(node.backendNodeId, { type, autocomplete, single: hints.maxlength === '1', text: [name, id, placeholder, title, hints['aria-label']].join(' ') })
      }
    }
    if (/^(a|area)$/i.test(node.nodeName ?? '') && node.attributes) {
      const at = node.attributes.indexOf('href')
      const href = at >= 0 && at % 2 === 0 ? node.attributes[at + 1] : null
      if (href && URL.canParse(href, base)) {
        const url = new URL(href, base)
        // A script in a link says nothing an agent can use.
        if (url.protocol !== 'javascript:') links.set(node.backendNodeId, clip(url.href, MAX_NAME))
      }
    }
    // Split codes often mark only the first digit for autofill.
    const digits = []
    for (const child of node.children ?? []) {
      visit(child)
      const field = fields.get(child.backendNodeId)
      if (field?.single) digits.push(field)
    }
    if (digits.some(secret)) for (const digit of digits) digit.splitCode = true
    for (const child of node.shadowRoots ?? []) visit(child)
  }
  visit(root)
  return { links, fields }
}

module.exports = { snapshot, metadataOf, MAX_LENGTH }
