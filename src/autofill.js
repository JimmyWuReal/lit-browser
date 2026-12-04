// Saved addresses and cards, per profile, kept in autofill.json, for filling
// forms on any site (src/forms.js finds the fields and fills them). A card's
// number is encrypted before it gets here (main uses Electron's safeStorage,
// as for passwords); the rest is not. A card's security code is never kept.
// Plain Node, so it is tested in test/autofill.test.js.
//
// A store is { addresses: [address], cards: [card] }:
//   address  { id, name, organization, street, city, region, postal,
//            country, phone, email }, `street` holding one line or several.
//   card     { id, name, brand, last4, month, year, secret }, `month` '01' to
//            '12', `year` four digits, `secret` the encrypted number in base64.
// Changes make a new store.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

// What an address holds, in the order Settings shows it.
const ADDRESS_FIELDS = [
  { key: 'name', label: 'Name', autocomplete: 'name' },
  { key: 'organization', label: 'Organization', autocomplete: 'organization' },
  { key: 'street', label: 'Street address', autocomplete: 'street-address', lines: true },
  { key: 'city', label: 'City', autocomplete: 'address-level2' },
  { key: 'region', label: 'State or region', autocomplete: 'address-level1' },
  { key: 'postal', label: 'Postal code', autocomplete: 'postal-code' },
  { key: 'country', label: 'Country', autocomplete: 'country-name' },
  { key: 'phone', label: 'Phone', autocomplete: 'tel' },
  { key: 'email', label: 'Email', autocomplete: 'email' },
]
const ADDRESS_KEYS = ADDRESS_FIELDS.map((field) => field.key)
// Longer than any real part of an address; a street gets a few lines' worth.
const MAX_TEXT = 200
const MAX_STREET = 600

const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
// A street's lines, without empty ones.
const lines = (street) => street.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

// An address as typed, cleaned; null when it holds nothing.
function cleanAddress(values) {
  const address = Object.fromEntries(ADDRESS_KEYS.map((key) => [key, key === 'street' ? lines(text(values?.street, MAX_STREET)).join('\n') : text(values?.[key]).replace(/\s+/g, ' ')]))
  return ADDRESS_KEYS.some((key) => address[key]) ? address : null
}

// Cards. The number's digits pass the Luhn check, and its first ones say
// whose it is.
const digits = (value) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : '')
function luhn(number) {
  if (!/^\d{12,19}$/.test(number)) return false
  let sum = 0
  for (let i = 0; i < number.length; i++) {
    let digit = Number(number[number.length - 1 - i])
    if (i % 2) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2
    sum += digit
  }
  return sum % 10 === 0
}
const BRANDS = [
  ['Visa', /^4/],
  ['Mastercard', /^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/],
  ['American Express', /^3[47]/],
  ['Discover', /^(6011|65|64[4-9])/],
  ['JCB', /^35(2[89]|[3-8])/],
  ['Diners Club', /^3(0[0-5]|[689])/],
  ['UnionPay', /^62/],
]
const brandOf = (number) => BRANDS.find(([, pattern]) => pattern.test(number))?.[0] || 'Card'

// A month as '01'–'12', or ''.
function monthOf(value) {
  const number = Number(String(value ?? '').trim())
  return Number.isInteger(number) && number >= 1 && number <= 12 ? String(number).padStart(2, '0') : ''
}
// A year as four digits, from two or four, or ''.
function yearOf(value) {
  const year = String(value ?? '').trim()
  if (/^\d{2}$/.test(year)) return `20${year}`
  return /^20\d{2}$/.test(year) ? year : ''
}

// A card as typed: { name, number, month, year }, all text. Answers it
// cleaned, the number as digits, or { error } saying what is wrong. `number`
// may be left empty when `keep` (editing a saved card keeps its number).
function cleanCard(values, keep = false) {
  const number = digits(values?.number)
  if (!(keep && !number) && !luhn(number)) return { error: 'That card number isn’t valid.' }
  const month = monthOf(values?.month)
  const year = yearOf(values?.year)
  if (!month || !year) return { error: 'Enter the month and year the card expires.' }
  return { name: text(values?.name).replace(/\s+/g, ' '), number, month, year }
}

// Saves an address, over the one with `id` if there is one. Answers the
// store and the address's id.
function putAddress(store, address, id = null) {
  const old = id && store.addresses.find((each) => each.id === id)
  if (old) return { store: { ...store, addresses: store.addresses.map((each) => (each === old ? { ...address, id } : each)) }, id }
  const added = { ...address, id: randomUUID() }
  return { store: { ...store, addresses: [...store.addresses, added] }, id: added.id }
}

// Saves a card, { name, month, year } and, for a new number, `number` and
// `secret` (its encrypted copy), over the one with `id` if there is one.
function putCard(store, { name, number, month, year, secret }, id = null) {
  const old = id && store.cards.find((each) => each.id === id)
  const own = secret ? { brand: brandOf(number), last4: number.slice(-4), secret } : null
  if (old) return { store: { ...store, cards: store.cards.map((each) => (each === old ? { ...old, name, month, year, ...own } : each)) }, id }
  const added = { id: randomUUID(), name, month, year, ...own }
  return { store: { ...store, cards: [...store.cards, added] }, id: added.id }
}

const remove = (store, id) => ({ addresses: store.addresses.filter((each) => each.id !== id), cards: store.cards.filter((each) => each.id !== id) })

// Whether a site's pages can be trusted with a card number: only over a
// secure connection, which no one on the network can change or read, or on
// this Mac itself.
function secureSite(site) {
  try {
    const { protocol, hostname } = new URL(site)
    return protocol === 'https:' || (protocol === 'http:' && (hostname === 'localhost' || hostname.endsWith('.localhost') || /^127(\.\d+){3}$/.test(hostname) || hostname === '[::1]'))
  } catch {
    return false
  }
}

// What a form sent, by autocomplete name (see src/forms.js), as an address or
// a card, or null when there is not enough of one to be worth saving.
function addressFrom(values) {
  const name = values.name || [values['given-name'], values['family-name']].filter(Boolean).join(' ')
  const street = values['street-address'] || [values['address-line1'], values['address-line2'], values['address-line3']].filter(Boolean).join('\n')
  const address = cleanAddress({
    name, street,
    organization: values.organization,
    city: values['address-level2'],
    region: values['address-level1'],
    postal: values['postal-code'],
    country: values.country,
    phone: values.tel,
    email: values.email,
  })
  return address?.street && (address.city || address.postal) ? address : null
}
// An expiry typed in one field: 04/27, 04 / 2027, 0427, or a month field's
// 2027-04.
function expiryOf(value) {
  const text = String(value ?? '')
  const field = text.match(/^(\d{4})-(\d{2})$/)
  if (field) return { month: monthOf(field[2]), year: yearOf(field[1]) }
  const match = text.match(/^\s*(\d{1,2})\s*[/\-.]?\s*(\d{2}|\d{4})\s*$/)
  return match ? { month: monthOf(match[1]), year: yearOf(match[2]) } : { month: '', year: '' }
}
function cardFrom(values) {
  const expiry = values['cc-exp'] ? expiryOf(values['cc-exp']) : { month: values['cc-exp-month'], year: values['cc-exp-year'] }
  const name = values['cc-name'] || [values['cc-given-name'], values['cc-family-name']].filter(Boolean).join(' ')
  const card = cleanCard({ name, number: values['cc-number'], month: expiry.month, year: expiry.year })
  return card.error ? null : card
}

// What src/forms.js says a form sent, { addresses: [values], card: values },
// each by autocomplete name, checked: only text for kinds it may send, never a
// card's security code. Null when nothing is left.
const SENT_KINDS = new Set(['name', 'given-name', 'family-name', 'organization', 'street-address', 'address-line1', 'address-line2', 'address-line3',
  'address-level2', 'address-level1', 'postal-code', 'country', 'tel', 'email',
  'cc-name', 'cc-given-name', 'cc-family-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year'])
function readSent(value) {
  const read = (values) => (values && typeof values === 'object' && !Array.isArray(values)
    ? Object.fromEntries(Object.entries(values).filter(([kind, each]) => SENT_KINDS.has(kind) && typeof each === 'string' && each.length <= MAX_STREET))
    : null)
  if (!value || typeof value !== 'object') return null
  const addresses = (Array.isArray(value.addresses) ? value.addresses.slice(0, 3) : []).map(read).filter((each) => each && Object.keys(each).length)
  const card = read(value.card)
  return addresses.length || card?.['cc-number'] ? { addresses, card: card?.['cc-number'] ? card : null } : null
}

// Whether two addresses are the same, however they were typed: the same
// street, every line of it, and a postal code or city the same in both, with
// neither differing; and not for two people by name.
const loose = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
function sameAddress(a, b) {
  if (loose(a.street) !== loose(b.street)) return false
  // 1 the same, -1 different, 0 missing from either.
  const agree = (key) => (loose(a[key]) && loose(b[key]) ? (loose(a[key]) === loose(b[key]) ? 1 : -1) : 0)
  const postal = agree('postal')
  const city = agree('city')
  return postal >= 0 && city >= 0 && postal + city > 0 && agree('name') >= 0
}

// What to offer to save from a form just sent, { addresses, card } as
// src/forms.js sends them (by autocomplete name): the first of them not saved
// yet, in an offer { kind, action, ... }, or null. A saved card with a new
// expiry date or name is offered to be updated. `decrypt` answers a card's
// number, or null when it can't be read. `asks` says which kinds to offer.
function offerFor(store, { addresses = [], card = null }, decrypt, asks = { address: true, card: true }) {
  const typed = asks.card && card && cardFrom(card)
  if (typed) {
    const saved = store.cards.find((each) => each.last4 === typed.number.slice(-4) && decrypt(each.secret) === typed.number)
    if (!saved) return { kind: 'card', action: 'save', card: typed }
    if (saved.month !== typed.month || saved.year !== typed.year || (typed.name && saved.name !== typed.name)) return { kind: 'card', action: 'update', id: saved.id, card: { ...typed, name: typed.name || saved.name } }
  }
  if (!asks.address) return null
  for (const values of addresses) {
    const address = addressFrom(values)
    if (address && !store.addresses.some((each) => sameAddress(each, address))) return { kind: 'address', action: 'save', address }
  }
  return null
}

// How each is named in lists: its main line and what tells it apart.
const expiry = (card) => `${card.month}/${card.year.slice(2)}`
function describeAddress(address) {
  const [first = ''] = lines(address.street)
  const title = address.name || first || address.organization || address.email || address.phone || 'Address'
  const detail = [address.name ? first : '', address.city || address.postal].filter(Boolean).join(', ')
  return { title, detail }
}
function describeCard(card, now = new Date()) {
  const expired = Number(card.year) * 12 + Number(card.month) < now.getFullYear() * 12 + now.getMonth() + 1
  return { title: `${card.brand} •••• ${card.last4}`, detail: [card.name, `${expired ? 'Expired' : 'Expires'} ${expiry(card)}`].filter(Boolean).join(' · ') }
}

// What a form is filled with, by autocomplete name, for main to send to the
// page once one is picked: an address's, or a card's with its `number`.
function addressValues(address) {
  const words = address.name.split(' ')
  return {
    name: address.name,
    'given-name': words.length > 1 ? words.slice(0, -1).join(' ') : address.name,
    'family-name': words.length > 1 ? words.at(-1) : '',
    organization: address.organization,
    'street-address': address.street,
    'address-level2': address.city,
    'address-level1': address.region,
    'postal-code': address.postal,
    country: address.country,
    tel: address.phone,
    email: address.email,
  }
}
function cardValues(card, number) {
  const words = card.name.split(' ')
  return {
    'cc-name': card.name,
    'cc-given-name': words.length > 1 ? words.slice(0, -1).join(' ') : card.name,
    'cc-family-name': words.length > 1 ? words.at(-1) : '',
    'cc-number': number,
    'cc-exp-month': card.month,
    'cc-exp-year': card.year,
  }
}

// What Settings lists: the fields an address has, every address in full,
// and each card without its number.
function list(store, now = new Date()) {
  return {
    fields: ADDRESS_FIELDS,
    addresses: store.addresses.map((address) => ({ ...address, ...describeAddress(address) })),
    cards: store.cards.map(({ id, name, brand, last4, month, year }) => ({ id, name, brand, last4, month, year, ...describeCard({ name, brand, last4, month, year }, now) })),
  }
}

// A file Lit can't read is kept as autofill.json.bad, since the next save
// replaces it. Entries that make no sense are dropped.
function load(file) {
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!saved || typeof saved !== 'object') throw new Error('Not a store.')
  } catch (error) {
    if (error.code !== 'ENOENT') try { fs.renameSync(file, `${file}.bad`) } catch {}
    return { addresses: [], cards: [] }
  }
  const id = (value) => (typeof value === 'string' && value ? value : randomUUID())
  const addresses = (Array.isArray(saved.addresses) ? saved.addresses : [])
    .map((each) => { const address = each && typeof each === 'object' && cleanAddress(each); return address && { ...address, id: id(each.id) } })
    .filter(Boolean)
  const cards = (Array.isArray(saved.cards) ? saved.cards : [])
    .filter((each) => each && typeof each.secret === 'string' && /^\d{4}$/.test(each.last4) && monthOf(each.month) && yearOf(each.year))
    .map((each) => ({ id: id(each.id), name: text(each.name), brand: text(each.brand) || 'Card', last4: each.last4, month: monthOf(each.month), year: yearOf(each.year), secret: each.secret }))
  return { addresses, cards }
}

// Writes a sibling file and renames it over the old one, readable only by
// this user.
function save(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

module.exports = {
  ADDRESS_FIELDS, cleanAddress, cleanCard, luhn, brandOf, secureSite, putAddress, putCard, remove,
  addressFrom, cardFrom, readSent, sameAddress, offerFor, describeAddress, describeCard, addressValues, cardValues, list, load, save,
}
