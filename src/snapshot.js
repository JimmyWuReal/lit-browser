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
// src/browser-tools.js to click or type into. Text is the page's own words;
// a password field's value is only ever Chromium's bullets. A search answers
// only the lines with some words in them, each with where it sits (its
// ancestors) and what is next to it, so a long page's far end is in reach.
// Plain Node, so it is tested in test/snapshot.test.js.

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

// `nodes` as getFullAXTree answers them; `links` maps a link's
// backendDOMNodeId to its address (see linksOf). Answers { text, refs },
// `refs` mapping each ref to its element's backendDOMNodeId. A long page is
// cut at MAX_LENGTH, saying where to go on `from` (a line number); refs
// are the whole page's, wherever it starts. With `query`, it answers the
// lines that have those words instead (see search), from line `from` on.
// `refFor(backendDOMNodeId)` names each element (src/browser-tools.js keeps
// an element's ref from one snapshot to the next); by default they count up
// from e1.
function snapshot(nodes, links = new Map(), from = 1, query = '', refFor = null) {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const root = nodes.find((node) => !node.parentId) ?? nodes[0]
  const refs = new Map()
  const refOf = refFor ?? (() => `e${refs.size + 1}`)

  // A node as items: { text } for the page's words, or { node, children }.
  function itemsOf(node) {
    if (!node) return []
    const role = node.role?.value ?? 'none'
    const name = squash(node.name?.value).trim()
    if (SKIPPED.has(role)) return []
    const children = () => (node.childIds ?? []).flatMap((id) => itemsOf(byId.get(id)))
    if (node.ignored || node === root) return children()
    if (role === 'StaticText') return name ? [{ text: name }] : []
    // An editor of the page's own (contenteditable) with no role is still a
    // field, even empty: where its editing starts, as what is in it is
    // editable too.
    const editor = property(node, 'editable') && !property(byId.get(node.parentId) ?? {}, 'editable')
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
      const href = links.get(node.backendDOMNodeId)
      let ref = ''
      if (node.backendDOMNodeId !== undefined) {
        ref = refOf(node.backendDOMNodeId)
        refs.set(ref, node.backendDOMNodeId)
      }
      const states = attributes(node)
      const head = [role, name && JSON.stringify(excerpt(name)), ...states, ref && `[ref=${ref}]`].filter(Boolean).join(' ')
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

// Each link's address, by backendDOMNodeId, from the DevTools protocol's
// DOM.getDocument (with depth -1): the href as the page resolved it, read
// from `a` and `area` elements' attributes against `base`.
function linksOf(root, base) {
  const links = new Map()
  const visit = (node) => {
    if (!node) return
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
  return links
}

module.exports = { snapshot, linksOf, MAX_LENGTH, MAX_SEARCH, MAX_QUERY }
