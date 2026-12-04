const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const a = require('../src/autofill')

const empty = { addresses: [], cards: [] }
// Secrets are their number reversed.
const hide = (text) => [...text].reverse().join('')
const VISA = '4242424242424242'
const home = { name: 'Ana Lima', street: '1 Main St\nApt 2', city: 'Springfield', postal: '12345', country: 'United States' }

test('cleanAddress trims every field and keeps a street\'s lines', () => {
  const address = a.cleanAddress({ name: '  Ana   Lima ', street: ' 1 Main St \n\n Apt 2 ', city: 'Springfield', extra: 'x' })
  assert.equal(address.name, 'Ana Lima')
  assert.equal(address.street, '1 Main St\nApt 2')
  assert.equal(address.organization, '')
  assert.equal('extra' in address, false)
  assert.equal(a.cleanAddress({ name: ' ', street: 3 }), null)
  assert.equal(a.cleanAddress(null), null)
})

test('cards need a number that passes the Luhn check, and an expiry', () => {
  assert.equal(a.luhn(VISA), true)
  assert.equal(a.luhn('4242424242424241'), false)
  assert.equal(a.luhn('42'), false)
  assert.deepEqual(a.cleanCard({ name: ' Ana ', number: '4242 4242-4242 4242', month: '4', year: '27' }), { name: 'Ana', number: VISA, month: '04', year: '2027' })
  assert.match(a.cleanCard({ number: '1234', month: '4', year: '2027' }).error, /number/)
  assert.match(a.cleanCard({ number: VISA, month: '13', year: '2027' }).error, /expires/)
  assert.match(a.cleanCard({ number: VISA, month: '1', year: '1999' }).error, /expires/)
  // Changing a saved card may leave its number as it is.
  assert.deepEqual(a.cleanCard({ number: '', month: '1', year: '2030' }, true), { name: '', number: '', month: '01', year: '2030' })
})

test('secureSite trusts only secure pages, or this Mac', () => {
  for (const site of ['https://shop.com', 'http://localhost:8080', 'http://127.0.0.1:3000', 'http://app.localhost', 'http://[::1]']) assert.equal(a.secureSite(site), true, site)
  for (const site of ['http://shop.com', 'http://127.0.0.1.evil.com', 'file:///a', 'null', undefined]) assert.equal(a.secureSite(site), false, String(site))
})

test('brandOf tells cards apart by their first digits', () => {
  assert.equal(a.brandOf(VISA), 'Visa')
  assert.equal(a.brandOf('5555555555554444'), 'Mastercard')
  assert.equal(a.brandOf('2223003122003222'), 'Mastercard')
  assert.equal(a.brandOf('378282246310005'), 'American Express')
  assert.equal(a.brandOf('6011111111111117'), 'Discover')
  assert.equal(a.brandOf('3530111333300000'), 'JCB')
  assert.equal(a.brandOf('9999999999999995'), 'Card')
})

test('putAddress and putCard add, or change the one with an id', () => {
  let { store, id } = a.putAddress(empty, a.cleanAddress(home))
  assert.equal(store.addresses.length, 1)
  ;({ store } = a.putAddress(store, a.cleanAddress({ ...home, city: 'Shelbyville' }), id))
  assert.deepEqual(store.addresses.map((each) => [each.id, each.city]), [[id, 'Shelbyville']])
  const added = a.putCard(store, { name: 'Ana', number: VISA, month: '04', year: '2027', secret: hide(VISA) })
  store = added.store
  assert.deepEqual(store.cards, [{ id: added.id, name: 'Ana', month: '04', year: '2027', brand: 'Visa', last4: '4242', secret: hide(VISA) }])
  // Without a new number, the old one stays.
  store = a.putCard(store, { name: 'A L', number: '', month: '05', year: '2028' }, added.id).store
  assert.deepEqual(store.cards.map(({ name, month, last4, secret }) => [name, month, last4, secret]), [['A L', '05', '4242', hide(VISA)]])
  store = a.remove(store, id)
  assert.equal(store.addresses.length, 0)
  assert.equal(a.remove(store, added.id).cards.length, 0)
})

test('addressFrom and cardFrom read a form by autocomplete name', () => {
  assert.deepEqual(a.addressFrom({ 'given-name': 'Ana', 'family-name': 'Lima', 'address-line1': '1 Main St', 'address-line2': 'Apt 2', 'postal-code': '12345', tel: '555' }), {
    name: 'Ana Lima', organization: '', street: '1 Main St\nApt 2', city: '', region: '', postal: '12345', country: '', phone: '555', email: '',
  })
  // Not enough to be an address.
  assert.equal(a.addressFrom({ name: 'Ana', email: 'a@b.c' }), null)
  assert.equal(a.addressFrom({ 'street-address': '1 Main St' }), null)
  assert.deepEqual(a.cardFrom({ 'cc-number': VISA, 'cc-exp': '04 / 27', 'cc-name': 'Ana' }), { name: 'Ana', number: VISA, month: '04', year: '2027' })
  assert.deepEqual(a.cardFrom({ 'cc-number': VISA, 'cc-exp-month': '4', 'cc-exp-year': '2027' }), { name: '', number: VISA, month: '04', year: '2027' })
  assert.equal(a.cardFrom({ 'cc-number': VISA, 'cc-exp': '0427' }).month, '04')
  assert.deepEqual(a.cardFrom({ 'cc-number': VISA, 'cc-exp': '2027-04' }), { name: '', number: VISA, month: '04', year: '2027' })
  assert.equal(a.cardFrom({ 'cc-number': '4242', 'cc-exp': '04/27' }), null)
  assert.equal(a.cardFrom({ 'cc-number': VISA }), null)
})

test('readSent keeps only text for kinds a form may send, never a security code', () => {
  assert.deepEqual(a.readSent({ addresses: [{ name: 'Ana', 'cc-csc': '123', bogus: 'x', tel: 5 }], card: { 'cc-number': VISA, 'cc-csc': '123' } }), {
    addresses: [{ name: 'Ana' }], card: { 'cc-number': VISA },
  })
  assert.deepEqual(a.readSent({ addresses: [{ name: 'Ana' }], card: { 'cc-name': 'Ana' } }), { addresses: [{ name: 'Ana' }], card: null })
  assert.equal(a.readSent({ addresses: [{}], card: null }), null)
  assert.equal(a.readSent('x'), null)
  assert.equal(a.readSent({ addresses: [{ name: 'x'.repeat(601) }] }), null)
})

test('offerFor offers what is new: a card first, then an address', () => {
  const card = { 'cc-number': VISA, 'cc-exp': '04/27', 'cc-name': 'Ana' }
  const address = { name: 'Ana Lima', 'street-address': '1 Main St', 'postal-code': '12345' }
  const offer = a.offerFor(empty, { addresses: [address], card }, hide)
  assert.equal(offer.kind, 'card')
  assert.equal(offer.action, 'save')
  assert.equal(a.offerFor(empty, { addresses: [address], card }, hide, { address: true, card: false }).kind, 'address')
  assert.equal(a.offerFor(empty, { addresses: [address], card }, hide, { address: false, card: false }), null)
  let store = a.putCard(empty, { ...offer.card, secret: hide(VISA) }).store
  assert.equal(a.offerFor(store, { addresses: [], card }, hide), null)
  // The same card, with a new expiry: offered to be updated.
  const renewed = a.offerFor(store, { addresses: [], card: { ...card, 'cc-exp': '05/30' } }, hide)
  assert.deepEqual([renewed.action, renewed.id, renewed.card.year], ['update', store.cards[0].id, '2030'])
  // A card with the same last digits but another number is new.
  assert.equal(a.offerFor(store, { card: { ...card, 'cc-number': '4000056655665556' } }, hide).action, 'save')
  store = a.putAddress(store, a.addressFrom(address)).store
  // The same place, typed another way, is not new.
  assert.equal(a.offerFor(store, { addresses: [{ ...address, 'street-address': '1 main st.', 'postal-code': '12345 ' }] }, hide), null)
  assert.equal(a.offerFor(store, { addresses: [{ ...address, 'street-address': '2 Main St' }] }, hide).address.street, '2 Main St')
  // Another flat in the building is another address.
  assert.equal(a.offerFor(store, { addresses: [{ ...address, 'street-address': '1 Main St\nApt 3' }] }, hide).address.street, '1 Main St\nApt 3')
  // Someone else's at the same place is theirs.
  assert.equal(a.offerFor(store, { addresses: [{ ...address, name: 'Bo Lima' }] }, hide).address.name, 'Bo Lima')
  // As is the same street in another city, and one whose postal code differs.
  store = a.putAddress(empty, a.addressFrom({ 'street-address': '1 Main St', 'address-level2': 'Springfield' })).store
  assert.equal(a.offerFor(store, { addresses: [{ 'street-address': '1 Main St', 'address-level2': 'Shelbyville' }] }, hide).kind, 'address')
  assert.equal(a.offerFor(store, { addresses: [{ 'street-address': '1 Main St', 'address-level2': 'Springfield', 'postal-code': '1' }] }, hide), null)
  store = a.putAddress(empty, a.addressFrom({ 'street-address': '1 Main St', 'address-level2': 'Springfield', 'postal-code': '2' })).store
  assert.equal(a.offerFor(store, { addresses: [{ 'street-address': '1 Main St', 'address-level2': 'Springfield', 'postal-code': '1' }] }, hide).kind, 'address')
})

test('describe names addresses and cards for lists', () => {
  assert.deepEqual(a.describeAddress(a.cleanAddress(home)), { title: 'Ana Lima', detail: '1 Main St, Springfield' })
  assert.deepEqual(a.describeAddress(a.cleanAddress({ street: '1 Main St', postal: '12345' })), { title: '1 Main St', detail: '12345' })
  const card = { name: 'Ana', brand: 'Visa', last4: '4242', month: '04', year: '2027' }
  assert.deepEqual(a.describeCard(card, new Date(2027, 3, 30)), { title: 'Visa •••• 4242', detail: 'Ana · Expires 04/27' })
  assert.equal(a.describeCard(card, new Date(2027, 4, 1)).detail, 'Ana · Expired 04/27')
})

test('values fill a form by autocomplete name, splitting the name', () => {
  const values = a.addressValues(a.cleanAddress(home))
  assert.equal(values['given-name'], 'Ana')
  assert.equal(values['family-name'], 'Lima')
  assert.equal(values['street-address'], '1 Main St\nApt 2')
  assert.equal(values.tel, '')
  assert.equal(a.addressValues(a.cleanAddress({ name: 'Cher', street: 'x' }))['given-name'], 'Cher')
  assert.deepEqual(a.cardValues({ name: 'Ana Maria Lima', month: '04', year: '2027' }, VISA), {
    'cc-name': 'Ana Maria Lima', 'cc-given-name': 'Ana Maria', 'cc-family-name': 'Lima', 'cc-number': VISA, 'cc-exp-month': '04', 'cc-exp-year': '2027',
  })
})

test('list shows cards without their number', () => {
  const store = a.putCard(empty, { name: 'Ana', number: VISA, month: '04', year: '2027', secret: hide(VISA) }).store
  const [card] = a.list(store, new Date(2026, 0, 1)).cards
  assert.equal('secret' in card, false)
  assert.equal(card.title, 'Visa •••• 4242')
  assert.equal(a.list(store).fields.length, 9)
})

test('save and load round-trip, dropping what makes no sense', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-autofill-'))
  const file = path.join(folder, 'autofill.json')
  assert.deepEqual(a.load(file), empty)
  let store = a.putAddress(empty, a.cleanAddress(home)).store
  store = a.putCard(store, { name: 'Ana', number: VISA, month: '04', year: '2027', secret: hide(VISA) }).store
  a.save(file, store)
  assert.deepEqual(a.load(file), store)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  fs.writeFileSync(file, JSON.stringify({ addresses: [null, { name: ' ' }, { city: 'X' }], cards: [{ secret: 's', last4: '12', month: '1', year: '2027' }, { secret: 's', last4: '1234', month: '1', year: '2027' }] }))
  const loaded = a.load(file)
  assert.deepEqual(loaded.addresses.map((each) => each.city), ['X'])
  assert.deepEqual(loaded.cards.map(({ last4, month, brand }) => [last4, month, brand]), [['1234', '01', 'Card']])
  fs.writeFileSync(file, 'not json')
  assert.deepEqual(a.load(file), empty)
  assert.equal(fs.existsSync(`${file}.bad`), true)
})
