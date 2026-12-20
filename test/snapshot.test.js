const test = require('node:test')
const assert = require('node:assert/strict')
const { snapshot, metadataOf, MAX_LENGTH, MAX_SEARCH } = require('../src/snapshot')

// Accessibility nodes as getFullAXTree answers them, from a short outline:
// [role, name, { value, props, ignored, backend }, ...children]. Each gets
// the next id, and its backendDOMNodeId is that id unless given.
function tree(outline) {
  const nodes = []
  let next = 1
  const add = ([role, name, extra = {}, ...children], parentId) => {
    const nodeId = String(next++)
    const node = {
      nodeId,
      ...(parentId && { parentId }),
      ignored: Boolean(extra.ignored),
      role: { type: 'role', value: role },
      ...(name !== null && { name: { type: 'computedString', value: name } }),
      ...(extra.value !== undefined && { value: { type: 'string', value: extra.value } }),
      properties: Object.entries(extra.props ?? {}).map(([key, value]) => ({ name: key, value: { type: 'x', value } })),
      ...(extra.backend !== null && { backendDOMNodeId: extra.backend ?? Number(nodeId) }),
      childIds: [],
    }
    nodes.push(node)
    node.childIds = children.map((child) => add(child, nodeId))
    return nodeId
  }
  add(outline)
  return nodes
}

test('a page reads as an outline of roles, names and refs', () => {
  const nodes = tree(['RootWebArea', 'Home', {},
    ['none', null, { ignored: true },
      ['heading', 'Welcome', { props: { level: 1 } }, ['StaticText', 'Welcome', {}, ['InlineTextBox', 'Welcome', { backend: null }]]],
      ['paragraph', '', {}, ['StaticText', 'Some '], ['StaticText', 'bold'], ['StaticText', ' text.']],
      ['generic', '', {}, ['button', 'Go', {}, ['StaticText', 'Go']]],
      ['LabelText', '', {}, ['StaticText', 'Email '], ['textbox', 'Email', { value: 'ada@example.com' }, ['generic', '', {}, ['StaticText', 'ada@example.com']]]],
      ['checkbox', 'Remember me', { props: { checked: 'true', focused: true } }],
      ['list', '', {}, ['listitem', '', { props: { level: 1 } }, ['ListMarker', '• '], ['StaticText', 'One']]],
    ],
  ])
  const { text, refs } = snapshot(nodes)
  assert.equal(text, [
    '- heading "Welcome" [level=1] [ref=e1]',
    '- paragraph [ref=e2]: Some bold text.',
    '- button "Go" [ref=e3]',
    '- text: Email',
    '- textbox "Email" [ref=e4]: ada@example.com',
    '- checkbox "Remember me" [checked] [active] [ref=e5]',
    '- list [ref=e6]:',
    '  - listitem [ref=e7]: One',
  ].join('\n'))
  // Each ref names its element's DOM node.
  const idOf = (role, name) => nodes.find((node) => node.role.value === role && node.name?.value === name).backendDOMNodeId
  assert.equal(refs.get('e1'), idOf('heading', 'Welcome'))
  assert.equal(refs.get('e3'), idOf('button', 'Go'))
  assert.equal(refs.size, 7)
})

test('links show where they go, and select boxes their options', () => {
  const nodes = tree(['RootWebArea', 'Shop', {},
    ['link', 'Pricing', {}, ['StaticText', 'Pricing']],
    ['combobox', 'Size', { value: 'M', props: { expanded: true, disabled: true } }, ['MenuListPopup', '', {}, ['option', 'S'], ['option', 'M', { props: { selected: true } }]]],
    ['button', 'Bold', { props: { pressed: 'mixed' } }],
  ])
  const pricing = nodes.find((node) => node.name?.value === 'Pricing').backendDOMNodeId
  const { text } = snapshot(nodes, { links: new Map([[pricing, 'https://shop.example/pricing']]) })
  assert.equal(text, [
    '- link "Pricing" [ref=e1]:',
    '  - /url: https://shop.example/pricing',
    '- combobox "Size" [disabled] [expanded] [ref=e2]: M',
    '- button "Bold" [pressed=mixed] [ref=e3]',
  ].join('\n'))
})

test('a select with no value lists its options', () => {
  const { text } = snapshot(tree(['RootWebArea', '', {},
    ['listbox', 'Size', {}, ['option', 'S'], ['option', 'M', { props: { selected: true } }]],
  ]))
  assert.equal(text, '- listbox "Size" [ref=e1]:\n  - option "S" [ref=e2]\n  - option "M" [selected] [ref=e3]')
})

test('text that could read as YAML is quoted, and names are escaped', () => {
  const { text } = snapshot(tree(['RootWebArea', '', {},
    ['paragraph', '', {}, ['StaticText', 'Count: 0']],
    ['paragraph', '', {}, ['StaticText', '- not a list']],
    ['paragraph', '', {}, ['StaticText', 'true']],
    ['button', 'Say "hi"\nnow'],
  ]))
  assert.equal(text, [
    '- paragraph [ref=e1]: "Count: 0"',
    '- paragraph [ref=e2]: "- not a list"',
    '- paragraph [ref=e3]: "true"',
    '- button "Say \\"hi\\" now" [ref=e4]',
  ].join('\n'))
})

test('hidden and ignored nodes leave nothing but their shown children', () => {
  const { text } = snapshot(tree(['RootWebArea', '', {},
    ['generic', '', { ignored: true }, ['StaticText', 'Shown']],
    ['generic', 'Labelled', {}, ['StaticText', 'Labelled']],
    ['LineBreak', '\n'],
  ]))
  assert.equal(text, '- text: Shown\n- generic "Labelled" [ref=e1]')
})

test('a long run of text is written in pieces, every word of it kept', () => {
  const words = Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ')
  const { text } = snapshot(tree(['RootWebArea', '', {}, ['paragraph', '', {}, ['StaticText', words]]]))
  const lines = text.split('\n')
  assert.equal(lines[0], '- paragraph [ref=e1]:')
  assert.ok(lines.length > 3)
  assert.ok(lines.slice(1).every((line) => line.startsWith('  - text: ') && line.length <= 312))
  assert.equal(lines.slice(1).map((line) => line.slice('  - text: '.length)).join(' '), words)
  // A short one still reads inline.
  assert.equal(snapshot(tree(['RootWebArea', '', {}, ['paragraph', '', {}, ['StaticText', 'Short']]])).text, '- paragraph [ref=e1]: Short')
})

test('an editor of the page’s own is a field, even with no role or name, or empty', () => {
  const { text } = snapshot(tree(['RootWebArea', '', {},
    ['generic', '', { props: { editable: 'richtext' } }],
    ['generic', '', { props: { editable: 'richtext' } }, ['paragraph', '', { props: { editable: 'richtext' } }, ['StaticText', 'Draft']]],
    ['textbox', 'Name', { value: 'Ada', props: { editable: 'plaintext' } }],
  ]))
  assert.equal(text, [
    '- textbox [ref=e1]',
    '- textbox [ref=e2]:',
    '  - paragraph [ref=e3]: Draft',
    '- textbox "Name" [ref=e4]: Ada',
  ].join('\n'))
})

test('an empty page says so, and a long one is cut', () => {
  assert.equal(snapshot(tree(['RootWebArea', ''])).text, '# The page has nothing to show yet.')
  const rows = Array.from({ length: 3000 }, (_, index) => ['button', `Button number ${index}`])
  const { text, refs } = snapshot(tree(['RootWebArea', '', {}, ...rows]))
  assert.ok(text.length <= MAX_LENGTH + 100)
  const [, next] = text.match(/# … \d+ more lines cut\. Take a snapshot with from: (\d+) for the rest\.$/)
  // Every ref still names its element, even past the cut.
  assert.equal(refs.size, 3000)
  // Read on from there, refs the same; the last part says nothing is cut.
  const rest = snapshot(tree(['RootWebArea', '', {}, ...rows]), {}, Number(next))
  assert.match(rest.text, new RegExp(`^# Lines ${next} to \\d+ of 3000\\.\n- button "Button number ${Number(next) - 1}" \\[ref=e${next}\\]`))
  assert.ok(rest.text.length <= MAX_LENGTH + 200)
  const last = snapshot(tree(['RootWebArea', '', {}, ...rows]), {}, 2999)
  assert.equal(last.text, '# Lines 2999 to 3000 of 3000.\n- button "Button number 2998" [ref=e2999]\n- button "Button number 2999" [ref=e3000]')
})

// A shop's long list of products, one of them the last in stock, then a footer.
function shop(count = 1500) {
  const items = Array.from({ length: count }, (_, index) => ['listitem', '', {},
    ['link', `Mug ${index}`, {}, ['StaticText', `Mug ${index}`]],
    ['StaticText', `$${index}`],
    ['button', index === count - 300 ? 'Add to cart (last one!)' : 'Add to cart'],
  ])
  return tree(['RootWebArea', 'Shop', {}, ['main', '', {}, ['list', 'Products', {}, ...items]], ['contentinfo', '', {}, ['StaticText', 'Contact us']]])
}

test('a search finds words far past the cut, with where they are and what is next to them', () => {
  const nodes = shop()
  const links = new Map([[nodes.find((node) => node.name?.value === 'Mug 1200').backendDOMNodeId, 'https://shop.example/mugs/1200']])
  const whole = snapshot(nodes, { links })
  assert.doesNotMatch(whole.text, /last one/)
  const { text, refs } = snapshot(nodes, { links }, 1, '  LAST   one ')
  assert.match(text, /^# Matching lines from 1: 1 /)
  assert.match(text, /list "Products"/)
  assert.match(text, /link "Mug 1200" \[ref=e3604\]/)
  assert.match(text, /\* 4807 +- button "Add to cart \(last one!\)" \[ref=e3605\]/)
  assert.deepEqual(refs, whole.refs)
  assert.match(snapshot(nodes, { links }, 4807).text, /^# Lines 4807 to \d+ of 6004\.\n +- button "Add to cart \(last one!\)"/)
})

test('a search matches roles, states, link addresses and quoted words as written, never as a pattern', () => {
  const nodes = tree(['RootWebArea', '', {},
    ['checkbox', 'Remember me', { props: { checked: 'true' } }],
    ['link', 'Docs', {}, ['StaticText', 'Docs']],
    ['button', 'Say "hi" (a.*b)'],
    ['textbox', 'Email', { value: 'ada@example.com' }],
  ])
  const docs = nodes.find((node) => node.name?.value === 'Docs').backendDOMNodeId
  const find = (query) => snapshot(nodes, { links: new Map([[docs, 'https://docs.example/start']]) }, 1, query).text
  for (const query of ['[checked]', 'docs.example', 'say "hi"', '(a.*b)', 'textbox', 'ada@']) {
    assert.match(find(query), /^# Matching lines from 1: 1 /, query)
  }
  assert.match(find('a.*z'), /^# No matches/)
  assert.match(find('ref=e1'), /^# No matches/)
})

test('a search finds words split between the pieces of a long text, once', () => {
  const words = Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ')
  const nodes = tree(['RootWebArea', '', {}, ['paragraph', '', {}, ['StaticText', words]]])
  const lines = snapshot(nodes).text.split('\n')
  // Two words either side of where the first piece ends.
  const [last] = lines[1].split(' ').slice(-1)
  const [first] = lines[2].slice('  - text: '.length).split(' ')
  const text = snapshot(nodes, {}, 1, `${last} ${first}`).text
  assert.match(text, /^# Matching lines from 1: 1 /)
  assert.ok(text.includes(lines[1]) && text.includes(lines[2]))
  const unbroken = tree(['RootWebArea', '', {}, ['StaticText', 'x'.repeat(299) + '中文']])
  assert.match(snapshot(unbroken, {}, 1, '中文').text, /\* 1 /)
  assert.match(snapshot(unbroken, {}, 1, '中 文').text, /^# No matches/)
})

test('a search shows the matching part of long fields and caps even deep context', () => {
  const long = 'x'.repeat(500)
  let item = ['textbox', long + 'label', { value: long + 'value' }]
  for (let i = 0; i < 100; i += 1) item = ['group', long, {}, item]
  const nodes = tree(['RootWebArea', '', {}, item])
  for (const query of ['label', 'value']) {
    const { text } = snapshot(nodes, {}, 1, query)
    assert.ok(text.length <= MAX_SEARCH)
    assert.ok(text.includes(query))
    assert.match(text, /\* 101 +- textbox .*\[ref=e101\]/)
  }
})

test('paging a dense search marks each match once, with its context', () => {
  const rows = Array.from({ length: 600 }, (_, i) => ['button', 'Go ' + i + 'x'.repeat(i % 90)])
  const nodes = tree(['RootWebArea', '', {}, ...rows])
  const seen = []
  let from = 1
  while (from) {
    const { text } = snapshot(nodes, {}, from, 'go')
    assert.ok(text.length <= MAX_SEARCH)
    const hits = [...text.matchAll(/^\* (\d+) /gm)].map((match) => Number(match[1]))
    assert.equal(hits[0], from)
    seen.push(...hits)
    const next = Number(text.match(/from: (\d+)/)?.[1])
    // The last match before the cut still has both lines after it, which
    // the next search marks.
    if (next) assert.match(text, new RegExp(`\\n {2}${next} - button.*\\n {2}${next + 1} - button`))
    from = next
  }
  assert.deepEqual(seen, rows.map((_, i) => i + 1))
  assert.match(snapshot(nodes, {}, 601, 'go').text, /^# No matches/)
})

test('an empty search is no search', () => {
  const nodes = tree(['RootWebArea', '', {}, ['button', 'Go']])
  assert.equal(snapshot(nodes, {}, 1, '  ').text, '- button "Go" [ref=e1]')
  assert.equal(snapshot(tree(['RootWebArea', '']), {}, 1, 'go').text, '# The page has nothing to show yet.')
})

test('metadataOf finds each link’s address, resolved against the page, in shadow roots too', () => {
  const root = {
    nodeName: '#document',
    backendNodeId: 1,
    children: [
      { nodeName: 'A', backendNodeId: 2, attributes: ['class', 'x', 'href', '/about'] },
      { nodeName: 'A', backendNodeId: 3, attributes: ['href', 'javascript:void 0'] },
      { nodeName: 'A', backendNodeId: 4, attributes: ['name', 'top'] },
      { nodeName: 'DIV', backendNodeId: 5, shadowRoots: [{ nodeName: '#document-fragment', backendNodeId: 6, children: [{ nodeName: 'AREA', backendNodeId: 7, attributes: ['href', 'https://other.example/'] }] }] },
    ],
  }
  assert.deepEqual([...metadataOf(root, 'https://site.example/a/b').links], [[2, 'https://site.example/about'], [7, 'https://other.example/']])
})

test('sensitive fields keep labels, state and refs without values or editor text', () => {
  const nodes = tree(['RootWebArea', '', {},
    ['textbox', 'Account', { value: 'revealed', props: { focused: true } }],
    ['textbox', 'Code', { value: '7' }],
    ['textbox', 'Next digit', { value: '8' }],
    ['generic', 'PIN', { value: '1234', props: { editable: 'plaintext' } }, ['StaticText', '1234']],
    ['combobox', 'Expiry month', { value: '03' }, ['option', '03', { props: { selected: true } }]],
    ['textbox', 'Number', { value: '4111111111111111' }],
    ['textbox', 'Promo code', { value: 'SAVE' }],
    ['button', 'Show password'],
  ])
  const input = (backendNodeId, ...attributes) => ({ nodeName: 'INPUT', backendNodeId, attributes })
  const metadata = metadataOf({ children: [
    input(2, 'type', 'PASSWORD'),
    input(3, 'maxlength', '1', 'autocomplete', 'section-login one-time-code'),
    input(4, 'maxlength', '1'),
    { shadowRoots: [{ children: [input(9, 'name', 'cardNumber')] }] },
    input(10, 'value', 'password'),
  ] })
  const { text, refs } = snapshot(nodes, metadata)
  assert.equal(text, [
    '- textbox "Account" [active] [value hidden] [ref=e1]',
    '- textbox "Code" [value hidden] [ref=e2]',
    '- textbox "Next digit" [value hidden] [ref=e3]',
    '- textbox "PIN" [value hidden] [ref=e4]',
    '- combobox "Expiry month" [value hidden] [ref=e5]',
    '- textbox "Number" [value hidden] [ref=e6]',
    '- textbox "Promo code" [ref=e7]: SAVE',
    '- button "Show password" [ref=e8]',
  ].join('\n'))
  assert.equal(refs.get('e6'), 9)
})

test('a value kept back is taken out of the names Chromium puts it in too', () => {
  const nodes = tree(['RootWebArea', '', {},
    ['gridcell', 'CVV 771', {}, ['textbox', 'CVV', { value: '771' }]],
    ['checkbox', 'Use code 9912 now'],
    ['textbox', 'OTP', { value: '9912' }],
    // Short ones, only where they are and as words of their own.
    ['button', 'Step 1 of 12 1 1', {}, ['textbox', 'PIN', { value: '1' }], ['textbox', 'PIN', { value: '1' }]],
    ['link', 'Step 1'],
    ['textbox', 'PIN'],
  ])
  assert.equal(snapshot(nodes).text, [
    '- gridcell "CVV" [ref=e1]:',
    '  - textbox "CVV" [value hidden] [ref=e2]',
    '- checkbox "Use code now" [ref=e3]',
    '- textbox "OTP" [value hidden] [ref=e4]',
    '- button "Step of 12" [ref=e5]:',
    '  - textbox "PIN" [value hidden] [ref=e6]',
    '  - textbox "PIN" [value hidden] [ref=e7]',
    '- link "Step 1" [ref=e8]',
    '- textbox "PIN" [ref=e9]',
  ].join('\n'))
  // An option picked is a common word, so it stays in others' names.
  const picks = tree(['RootWebArea', '', {}, ['row', 'Month January', {}, ['combobox', 'Expiry month', { value: 'January' }]], ['link', 'January sale']])
  const { text } = snapshot(picks, metadataOf({ children: [{ nodeName: 'SELECT', backendNodeId: 3 }] }))
  assert.equal(text, '- row "Month" [ref=e1]:\n  - combobox "Expiry month" [value hidden] [ref=e2]\n- link "January sale" [ref=e3]')
})

test('a list of options for a card keeps them to pick from, not saying which is', () => {
  const { text } = snapshot(tree(['RootWebArea', '', {},
    ['combobox', 'Expiry month 04', { value: '04', props: { expanded: true } }],
    ['listbox', 'Expiry month', {}, ['generic', '', {}, ['option', '03'], ['option', '04', { props: { selected: true } }]]],
  ]))
  assert.equal(text, [
    '- combobox "Expiry month" [expanded] [value hidden] [ref=e1]',
    '- listbox "Expiry month" [value hidden] [ref=e2]:',
    '  - option "03" [ref=e3]',
    '  - option "04" [ref=e4]',
  ].join('\n'))
})

test('boxes of one character after another are one code, however they are wrapped', () => {
  const box = (backendNodeId, ...attributes) => ({ nodeName: 'DIV', backendNodeId: backendNodeId + 100, children: [{ nodeName: 'INPUT', backendNodeId, attributes: ['maxlength', '1', ...attributes] }] })
  const input = (backendNodeId, ...attributes) => ({ nodeName: 'INPUT', backendNodeId, attributes })
  const nodes = tree(['RootWebArea', '', {},
    ['textbox', 'Verification code', { value: '4' }], ['textbox', 'Digit 2', { value: '5' }],
    ['textbox', 'Email', { value: 'ada@example.com' }], ['textbox', 'Initial', { value: 'J' }],
    ['textbox', 'Expiration date', { value: '2027' }],
  ])
  const metadata = metadataOf({ children: [box(2), input(90, 'type', 'hidden'), box(3), input(4), box(5), input(6, 'type', 'date')] })
  assert.equal(snapshot(nodes, metadata).text, [
    '- textbox "Verification code" [value hidden] [ref=e1]',
    '- textbox "Digit 2" [value hidden] [ref=e2]',
    '- textbox "Email" [ref=e3]: ada@example.com',
    '- textbox "Initial" [ref=e4]: J',
    '- textbox "Expiration date" [ref=e5]: "2027"',
  ].join('\n'))
})
