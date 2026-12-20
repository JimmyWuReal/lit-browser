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
// src/browser-tools.js to click or type into. A field that looks like one for
// a password, a one-time code or a card's details (secret in
// src/page-text.js) says [value hidden] in place of what is in it.
// Plain Node, so it is tested in test/snapshot.test.js.

const { secret } = require('./page-text')

// How much of a snapshot is sent at most, in characters, and of one name.
const MAX_LENGTH = 40_000
const MAX_NAME = 300
// How much of a search is sent at most, in characters; how long its words
// can be; and how many lines on each side of a match come with it.
const MAX_SEARCH = 8_000
const MAX_QUERY = 200
const AROUND = 2

// Chromium's own roles (capitalized) are its layout, not the page's
// meaning, and so are elements with no role of their own: their children
// take their place. Some are left out altogether.
const SKIPPED = new Set(['InlineTextBox', 'ListMarker', 'LineBreak'])
const PLAIN = new Set(['generic', 'none', 'presentation'])
// What can be typed or picked in: by role, and inputs that never are.
const FIELD_ROLE = /^(textbox|searchbox|spinbutton|combobox|listbox)$/i
const NOT_TYPED = /^(hidden|submit|button|reset|image|file|checkbox|radio|range|color)$/i
const flattens = (role, name) => (PLAIN.has(role) && !name) || (/^[A-Z]/.test(role) && !['StaticText', 'Iframe', 'IframePresentational', 'Date', 'DateTime', 'InputTime'].includes(role))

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
// are the whole page's, wherever it starts. With `query`, it answers the
// lines that have those words instead (see search), from line `from` on.
// `refFor(backendDOMNodeId)` names each element (src/browser-tools.js keeps
// an element's ref from one snapshot to the next); by default they count up
// from e1.
function snapshot(nodes, { links, fields } = {}, from = 1, query = '', refFor = null) {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const root = nodes.find((node) => !node.parentId) ?? nodes[0]
  const refs = new Map()
  const refOf = refFor ?? (() => `e${refs.size + 1}`)

  // The fields whose values are kept back: by what their markup says, their
  // name here (their label's words), or any box of the code they are part of.
  const editorOf = (node) => property(node, 'editable') && !property(byId.get(node.parentId) ?? {}, 'editable')
  const secrets = new Set(nodes.filter((node) => {
    const field = fields?.get(node.backendDOMNodeId)
    return secret(field) || ((field || editorOf(node) || FIELD_ROLE.test(node.role?.value)) && secret({ type: field?.type, tag: field?.tag, text: node.name?.value }))
  }))
  const codeOf = (node) => fields?.get(node.backendDOMNodeId)?.code
  const codes = new Set([...secrets].map(codeOf).filter((code) => code !== undefined))
  for (const node of nodes) if (codes.has(codeOf(node))) secrets.add(node)
  // Chromium names a button, a table's cell or a checkbox by all that is in
  // it or its label, values of fields too, so those are taken out of names:
  // a short one, or an option picked, only from what it is in and as a word
  // of its own (as Chromium writes it), as it may be anyone's word.
  const inside = new Map()
  const anywhere = []
  for (const node of secrets) {
    const value = squash(node.value?.value).trim()
    if (!value) continue
    const picked = node.role?.value === 'combobox' && fields?.get(node.backendDOMNodeId)?.tag !== 'input'
    if (value.length > 2 && !picked) anywhere.push(value)
    // What is picked can be in its own name too, as sites label a select of
    // their own by its words and what it shows.
    else for (let up = picked ? node : byId.get(node.parentId); up; up = byId.get(up.parentId)) inside.set(up, [...inside.get(up) ?? [], value])
  }
  const spaced = (text) => ` ${text.replaceAll(' ', '  ')} `
  function nameOf(node) {
    let name = squash(node.name?.value).trim()
    for (const value of anywhere) name = name.replaceAll(value, ' ')
    for (const value of inside.get(node) ?? []) name = squash(spaced(name).replaceAll(spaced(value), ' ')).trim()
    return squash(name).trim()
  }

  // A node as items: { text } for the page's words, or { node, children }.
  function itemsOf(node) {
    if (!node) return []
    const role = node.role?.value ?? 'none'
    const name = role === 'StaticText' ? squash(node.name?.value).trim() : nameOf(node)
    if (SKIPPED.has(role)) return []
    const children = () => (node.childIds ?? []).flatMap((id) => itemsOf(byId.get(id)))
    if (node === root) return children()
    // Nothing inside a field kept back either, as Chromium repeats its value
    // there: only the options to pick from, as any field with no value has.
    if (secrets.has(node)) {
      if (node.ignored) return []
      const filled = Boolean(node.value?.value)
      const options = filled ? [] : optionsOf(node)
      return [{ node, role: PLAIN.has(role) ? 'textbox' : role, name, value: '', children: options, hidden: filled || options.some((each) => property(each.node, 'selected')) }]
    }
    if (node.ignored) return children()
    if (role === 'StaticText') return name ? [{ text: name }] : []
    // An editor of the page's own (contenteditable) with no role is still a
    // field, even empty: where its editing starts, as what is in it is
    // editable too.
    if (editorOf(node) && PLAIN.has(role)) return [{ node, role: 'textbox', name, value: '', children: merged(children()) }]
    if (flattens(role, name)) return children()
    // A field's value stands for what is inside it: Chromium's own editor.
    const value = node.value?.value
    const hasValue = value !== undefined && value !== '' && role !== 'link'
    return [{ node, role, name, value: hasValue ? squash(value) : '', children: hasValue ? [] : merged(children()) }]
  }

  // The options in a list, not saying which is picked.
  const optionsOf = (node) => (node.childIds ?? []).map((id) => byId.get(id)).filter(Boolean)
    .flatMap((child) => (child.role?.value === 'option' ? itemsOf(child).map((item) => ({ ...item, anonymous: true })) : optionsOf(child)))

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
  const wanted = squash(query).trim()
  // Escape every metacharacter. Unicode case folding keeps the offsets in
  // the original string, even when changing case would change its length.
  const literal = wanted && new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const matches = []
  const parents = []
  function add(line, parent, hit) {
    if (literal) {
      parents.push(parent)
      if (hit && lines.length + 1 >= from) matches.push(lines.length)
    }
    lines.push(line)
  }
  // Show the part that matched even in a long label or field.
  function excerpt(text) {
    if (!literal || text.length <= MAX_NAME) return clip(text, MAX_NAME)
    const at = text.search(literal)
    const start = Math.max(0, at - 40)
    return (start ? '…' : '') + clip(text.slice(start), MAX_NAME)
  }
  function write(items, depth, parent) {
    // In a search, capped so that indentation alone can't use up its room.
    const indent = '  '.repeat(literal ? Math.min(depth, 40) : depth)
    for (const item of items) {
      if (item.text !== undefined) {
        let offset = 0
        for (const piece of pieces(item.text, MAX_NAME)) {
          // Look across wrapping, including hard breaks within a word.
          // Count a match only on the line where it starts.
          const end = offset + piece.length
          const hit = literal && literal.test(item.text.slice(offset, end + wanted.length - 1))
          add(`${indent}- text: ${yamlValue(piece)}`, parent, hit)
          offset = end + (item.text[end] === ' ' ? 1 : 0)
        }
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
        ref = refOf(node.backendDOMNodeId)
        refs.set(ref, node.backendDOMNodeId)
      }
      const states = attributes(node).filter((each) => !item.anonymous || each !== '[selected]')
      const head = [role, name && JSON.stringify(excerpt(name)), ...states, item.hidden && '[value hidden]', ref && `[ref=${ref}]`].filter(Boolean).join(' ')
      const nested = children.length > 0 || Boolean(href)
      const here = lines.length
      const hit = literal && [role, name, ...states, inline].some((part) => literal.test(part))
      add(`${indent}- ${head}${inline ? `: ${yamlValue(excerpt(inline))}` : nested ? ':' : ''}`, parent, hit)
      if (href && !inline) add(`${indent}  - /url: ${yamlValue(excerpt(href))}`, here, literal && literal.test(href))
      write(children, depth + 1, here)
    }
  }
  write(merged(itemsOf(root)), 0)

  if (!lines.length) return { text: '# The page has nothing to show yet.', refs }
  if (literal) return { text: search(lines, parents, matches, from), refs }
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

// The lines that match, marked *, each with AROUND lines on either side and
// the ancestors of them all, in page order, under their line numbers in the
// whole snapshot. `matches` are indexes into `lines`, and `parents` holds
// the index of each line's parent. At MAX_SEARCH it stops between matches,
// so each comes with all of its context, saying where to search on `from`;
// a match left for then may show as context, unmarked, so each is marked
// once. Only a first match too deep to fit is cut, farthest context first.
function search(lines, parents, matches, from) {
  if (!matches.length) return `# No matches from line ${from} onward (${lines.length} lines).`
  const shown = new Map()
  // Reserve space for the heading and continuation hint.
  let left = MAX_SEARCH - 200
  let next
  const hits = new Set()
  for (const match of matches) {
    const group = new Set([match])
    for (let distance = 1; distance <= AROUND; distance += 1) {
      if (match >= distance) group.add(match - distance)
      if (match + distance < lines.length) group.add(match + distance)
    }
    for (const index of group) {
      const parent = parents[index]
      if (parent !== undefined && !shown.has(parent)) group.add(parent)
    }
    const added = [...group].filter((index) => !shown.has(index)).map((index) => [index, `${index + 1} ${lines[index]}`])
    // Each line is sent with its mark, a space and a line break.
    const length = added.reduce((sum, [, line]) => sum + line.length + 3, 0)
    if (shown.size && length > left) { next = match + 1; break }
    hits.add(match)
    for (const [index, line] of added) {
      if (line.length + 3 > left) break
      shown.set(index, line)
      left -= line.length + 3
    }
  }
  const out = [`# Matching lines from ${from}: ${matches.length} (* marks a match)`]
  for (const index of [...shown.keys()].sort((a, b) => a - b)) {
    out.push(`${hits.has(index) ? '*' : ' '} ${shown.get(index)}`)
  }
  if (next) out.push(`# More matches. Repeat the same query with from: ${next}.`)
  return out.join('\n')
}

// What the page's markup says of its links and fields, by backendDOMNodeId,
// from the DevTools protocol's DOM.getDocument (with depth -1, and pierce for
// what is in shadow roots). Answers { links, fields }: `links` each link's
// address, the href as the page resolved it, read from `a` and `area`
// elements' attributes against `base`; `fields` what secret in
// src/page-text.js reads of each field ({ type, autocomplete, tag, text }),
// and `code`, a number the boxes of one split code share: those of one
// character each, one after another.
function metadataOf(root, base) {
  const fields = new Map()
  const links = new Map()
  let codes = 0
  let inCode = false
  const visit = (node) => {
    if (!node) return
    const tag = node.nodeName?.toLowerCase()
    const attributes = node.attributes ?? []
    const said = Object.create(null)
    for (let at = 0; at < attributes.length; at += 2) said[attributes[at]] = attributes[at + 1]
    const typed = tag === 'select' || tag === 'textarea' || (tag === 'input' && !NOT_TYPED.test(said.type))
    if (typed || said.contenteditable !== undefined || FIELD_ROLE.test(said.role)) {
      const single = typed && Number(said.maxlength) === 1
      if (single && !inCode) codes++
      inCode = single
      fields.set(node.backendNodeId, {
        type: said.type, autocomplete: said.autocomplete, tag, code: single ? codes : undefined,
        text: [said.name, said.id, said.placeholder, said.title, said['aria-label']].filter(Boolean).join(' '),
      })
    }
    if (/^(a|area)$/i.test(node.nodeName ?? '') && node.attributes) {
      const at = node.attributes.indexOf('href')
      const href = at >= 0 && at % 2 === 0 ? node.attributes[at + 1] : null
      if (href && URL.canParse(href, base)) {
        const url = new URL(href, base)
        // A script in a link says nothing an agent can use.
        if (url.protocol !== 'javascript:') links.set(node.backendNodeId, url.href)
      }
    }
    for (const child of node.children ?? []) visit(child)
    for (const child of node.shadowRoots ?? []) visit(child)
  }
  visit(root)
  return { links, fields }
}

module.exports = { snapshot, metadataOf, MAX_LENGTH, MAX_SEARCH, MAX_QUERY }
