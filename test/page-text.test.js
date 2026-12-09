const test = require('node:test')
const assert = require('node:assert/strict')
const pageText = require('../src/page-text')

test('a page’s text is sent tidied, with what is in its fields after it', () => {
  const answer = { text: '  Title  \r\n\n\n\nBody  \nName     Size\n    code()', fields: [['Comment', 'Looks  odd\n\n\n\nto me '], ['Empty', '  '], ['Bad', 3], 'junk'] }
  assert.equal(pageText.textOf(answer), 'Title\n\nBody\nName Size\n    code()\n\nIn its fields:\nComment: Looks odd\n\nto me')
  assert.equal(pageText.textOf({ text: 'Only text', fields: [] }), 'Only text')
  assert.equal(pageText.textOf({ text: '', fields: [['Name', 'Ada']] }), 'In its fields:\nName: Ada')
  assert.equal(pageText.textOf(null), '')
})

test('a long text is cut, at a line end where it can be, saying so', () => {
  const line = `${'a'.repeat(99)}\n`
  const text = line.repeat(400)
  const sent = pageText.textOf({ text })
  assert.ok(sent.length < pageText.MAX_TEXT + 100)
  assert.match(sent, /a\n\[Lit cut the rest: it is longer than 30,000 characters\.\]$/)
  // One long line is cut where it must be.
  assert.equal(pageText.cut('abcdef', 4), 'abcd\n[Lit cut the rest: it is longer than 4 characters.]')
  assert.equal(pageText.cut('abc', 4), 'abc')
})

test('the selection is sent tidied, and shown as a one-line excerpt', () => {
  assert.equal(pageText.selectionOf({ selection: ' The old flag \n\n\n is gone. ' }), 'The old flag\n\n is gone.')
  assert.equal(pageText.selectionOf({ selection: '' }), '')
  assert.equal(pageText.selectionOf(null), '')
  assert.equal(pageText.excerpt(' The old\n flag '), 'The old flag')
  assert.equal(pageText.excerpt('a'.repeat(100)), `${'a'.repeat(79)}…`)
})

test('a frame is read in Lit’s own world, and one that can’t answer is null', async () => {
  const frame = {}
  let asked = null
  const answer = { selection: 'x', text: 'y', fields: [] }
  assert.deepEqual(await pageText.read(frame, async (...args) => { asked = args; return answer }), answer)
  assert.deepEqual(asked, [frame, pageText.WORLD, pageText.SCRIPT, false, 3000])
  assert.equal(await pageText.read(frame, async () => null), null)
  assert.equal(await pageText.read(frame, async () => 'text'), null)
  assert.equal(await pageText.read(frame, async () => { throw new Error('gone') }), null)
  assert.equal(await pageText.read(null, async () => answer), null)
})

test('its script is valid JavaScript, an expression to run as it is', () => {
  assert.doesNotThrow(() => new Function(`return ${pageText.SCRIPT}`))
})
