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

test('a card’s details and secrets never go, however the site names the field', () => {
  const field = (text, extra = {}) => ({ autocomplete: '', type: 'text', tag: 'input', text, ...extra })
  for (const secret of [field('Card number'), field('cvv'), field('ccnum'), field('Name on card'), field('x', { autocomplete: 'cc-exp' }), field('Expiry month', { tag: 'select' }), field('Your PIN'), field('One-time password'), field('otp')]) {
    assert.equal(pageText.secret(secret), true, secret.text)
  }
  for (const plain of [field('Comment', { tag: 'textarea' }), field('Email'), field('Size', { tag: 'select' }), field('Street address'), null, 'junk']) {
    assert.equal(pageText.secret(plain), false, String(plain?.text ?? plain))
  }
  const answer = { text: 'Checkout', fields: [['Comment', 'Ship fast', field('Comment')], ['Card number', '4111111111111111', field('Card number')], ['CVV', '123', field('cvv')]] }
  assert.equal(pageText.textOf(answer), 'Checkout\n\nIn its fields:\nComment: Ship fast')
  assert.equal(pageText.selectionOf({ selection: '4111', selectedIn: field('card number') }), '')
  assert.equal(pageText.selectionOf({ selection: 'Ship', selectedIn: field('Comment') }), 'Ship')
})

test('tidying takes as long as the text is long, however it is spaced', () => {
  const started = performance.now()
  const sent = pageText.textOf({ text: `${' '.repeat(200_000)}x\n${'a'.padEnd(200_000, ' ')}b`, fields: [] })
  assert.ok(performance.now() - started < 500, 'quick')
  // Past what is read at all, it still says it was cut.
  assert.match(sent, /\[Lit cut the rest: it is longer than 30,000 characters\.\]$/)
  assert.equal(pageText.sent(`a${'  '.repeat(10)}b   \n\n\n\nc`), 'a b\n\nc')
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
  // Its patterns keep their backslashes through the template.
  assert.ok(pageText.SCRIPT.includes(".split(/\\s+/)"))
  assert.ok(pageText.SCRIPT.includes(".replace(/\\s+/g, ' ')"))
})

test('field and selection filtering recognizes markup and normalized code labels independently', () => {
  for (const about of [
    { type: 'password' }, { autocomplete: 'section-a CURRENT-PASSWORD' },
    { autocomplete: 'one-time-code' }, { autocomplete: 'billing cc-type' },
    { text: '2FA' }, { text: 'login verification code' }, { text: '驗證碼' },
    { text: 'Card number', autocomplete: 'tel' },
  ]) {
    assert.equal(pageText.textOf({ fields: [['Entry', 'private', about]] }), '')
    assert.equal(pageText.selectionOf({ selection: 'private', selectedIn: about }), '')
  }
})

test('ordinary dates and picks stay, and a code split in boxes goes whole', () => {
  for (const about of [
    { type: 'date', text: 'Expiration date' }, { type: 'select-one', tag: 'select', text: 'Expires' },
    { text: 'Promo code' }, { text: 'Postal code' }, { text: 'Country code' }, { text: 'Shipping' },
  ]) assert.equal(pageText.secret(about), false, about.text)
  const code = [{ text: 'Verification code', code: 0 }, { text: 'Digit 2', code: 0 }]
  const answer = { text: '', fields: [['Digit 2', '7', code[1]], ['Initial', 'J', { text: 'Initial', code: 1 }]], codes: [code, [{ text: 'Initial' }]] }
  assert.equal(pageText.textOf(answer), 'In its fields:\nInitial: J')
  assert.equal(pageText.selectionOf({ ...answer, selection: '7', selectedIn: code[1] }), '')
})
