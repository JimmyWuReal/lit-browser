const test = require('node:test')
const assert = require('node:assert/strict')
const { kindOf, sectionsOf, fills, valueFor, optionFor, monthNamed, selectedOf, insecureUrl, words } = require('../src/forms')

const kind = (text, rest = {}) => kindOf({ text, ...rest })?.kind ?? null

test('words splits names the way sites write them', () => {
  assert.equal(words('billingFirstName'), 'billing first name')
  assert.equal(words('billing_first-name[0]'), 'billing first name 0')
  assert.equal(words('address2'), 'address 2')
  assert.equal(words('MM / YY'), 'mm yy')
})

test('a site\'s own autocomplete name wins, with its section', () => {
  assert.deepEqual(kindOf({ autocomplete: 'section-a shipping address-line1', text: 'email' }), { kind: 'address-line1', token: 'section-a shipping', explicit: true })
  assert.equal(kind('', { autocomplete: 'country-name' }), 'country')
  assert.equal(kind('', { autocomplete: 'billing tel-national' }), 'tel')
  assert.equal(kind('', { autocomplete: 'cc-csc' }), 'cc-csc')
  // Named as something else: never filled.
  assert.equal(kind('email', { autocomplete: 'username' }), null)
  assert.equal(kind('city', { autocomplete: 'one-time-code' }), null)
  assert.equal(kind('name', { autocomplete: 'nickname' }), null)
  // Off says nothing about what it is.
  assert.equal(kind('city', { autocomplete: 'off' }), 'address-level2')
})

test('fields without one are told by their words', () => {
  const cases = {
    'First name': 'given-name', billing_last_name: 'family-name', 'Full name': 'name', fullName: 'name', 'Recipient': 'name',
    'Company name': 'organization', 'Street address': 'street-address', address1: 'address-line1', 'Address line 2': 'address-line2', 'Apt, suite': 'address-line2',
    City: 'address-level2', 'State / Province': 'address-level1', 'ZIP code': 'postal-code', postcode: 'postal-code', Country: 'country',
    'Phone number': 'tel', 'Email address': 'email', '收件人姓名': 'name', '電話': 'tel', '地址': 'street-address', '郵遞區號': 'postal-code',
    'Card number': 'cc-number', ccnum: 'cc-number', 'Name on card': 'cc-name', 'Cardholder name': 'cc-name', 'CVC': 'cc-csc', 'Security code': 'cc-csc',
    'MM / YY': 'cc-exp', 'Expiration date': 'cc-exp', exp_month: 'cc-exp-month', 'Expiry year': 'cc-exp-year', ccMonth: 'cc-exp-month',
    'Username': null, 'Search': null, 'Coupon code': null, 'Gift card number': null, 'Middle name': null, 'Message': null, 'Birth month': null, 'Month': null, 'MM/DD/YYYY': null,
  }
  for (const [text, expected] of Object.entries(cases)) assert.equal(kind(text), expected, text)
})

test('the type helps, and some types are never filled', () => {
  assert.equal(kind('contact', { type: 'email' }), 'email')
  assert.equal(kind('contact', { type: 'tel' }), 'tel')
  assert.equal(kind('Card number', { type: 'tel' }), 'cc-number')
  assert.equal(kind('city', { type: 'checkbox' }), null)
  assert.equal(kind('name', { type: 'password' }), null)
  assert.equal(kind('State', { tag: 'select', type: 'select-one' }), 'address-level1')
  // A month field is an expiry only when the site says so.
  assert.equal(kind('', { type: 'month', autocomplete: 'cc-exp' }), 'cc-exp')
  assert.equal(kind('Expiry', { type: 'month' }), null)
  assert.equal(kind('', { type: 'month', autocomplete: 'bday' }), null)
  assert.equal(kind('', { type: 'month', autocomplete: 'email' }), null)
  // A select for an expiry is a month or a year, never both.
  assert.equal(kind('Expiration', { tag: 'select', type: 'select-one' }), null)
})

test('sectionsOf splits a form where a kind comes again', () => {
  const f = (kind, token = '') => ({ kind, token })
  // Shipping, then billing, then a card; a newsletter checkbox in between.
  const fields = [f('name'), f('street-address'), f('postal-code'), null, f('name'), f('street-address'), f('cc-number'), f('cc-exp'), f('cc-csc')]
  assert.deepEqual(sectionsOf(fields), [0, 0, 0, null, 1, 1, 2, 2, 2])
  // A number split in boxes stays one part.
  assert.deepEqual(sectionsOf([f('cc-number'), f('cc-number'), f('cc-number'), f('cc-exp')]), [0, 0, 0, 0])
  // The site names its parts.
  assert.deepEqual(sectionsOf([f('name', 'shipping'), f('postal-code', 'shipping'), f('postal-code', 'billing')]), [0, 0, 1])
  assert.deepEqual(sectionsOf([f('name', 'shipping'), f('postal-code'), f('address-level2', 'billing')]), [0, 0, 1])
})

test('fills wants a card number, or three kinds of address field', () => {
  assert.equal(fills('card', new Set(['cc-exp', 'cc-csc']), true), false)
  assert.equal(fills('card', new Set(['cc-number']), false), true)
  assert.equal(fills('address', new Set(['name', 'email']), false), false)
  assert.equal(fills('address', new Set(['name', 'email']), true), true)
  assert.equal(fills('address', new Set(['name', 'email', 'tel']), false), true)
})

test('valueFor fits a street and an expiry to the field', () => {
  const values = { 'street-address': '1 Main St\nApt 2\nBack door', 'cc-exp-month': '04', 'cc-exp-year': '2027', name: 'Ana' }
  const input = { tag: 'input' }
  const kinds = (...list) => new Set(list)
  assert.equal(valueFor('street-address', values, { tag: 'textarea' }, kinds()), '1 Main St\nApt 2\nBack door')
  assert.equal(valueFor('street-address', values, input, kinds()), '1 Main St, Apt 2, Back door')
  assert.equal(valueFor('address-line1', values, input, kinds('address-line1')), '1 Main St, Apt 2, Back door')
  assert.equal(valueFor('address-line1', values, input, kinds('address-line1', 'address-line2')), '1 Main St')
  assert.equal(valueFor('address-line2', values, input, kinds('address-line1', 'address-line2')), 'Apt 2, Back door')
  assert.equal(valueFor('address-line2', values, input, kinds('address-line2', 'address-line3')), 'Apt 2')
  assert.equal(valueFor('cc-exp', values, input, kinds()), '04/27')
  assert.equal(valueFor('cc-exp', values, { placeholder: 'MM / YYYY' }, kinds()), '04 / 2027')
  assert.equal(valueFor('cc-exp', values, { maxLength: 4 }, kinds()), '0427')
  assert.equal(valueFor('cc-exp', values, { maxLength: 7 }, kinds()), '04/2027')
  assert.equal(valueFor('cc-exp', values, { type: 'month' }, kinds()), '2027-04')
  // The placeholder's year goes before what fits.
  assert.equal(valueFor('cc-exp', values, { maxLength: 7, placeholder: 'MM / YY' }, kinds()), '04 / 27')
  assert.equal(valueFor('cc-exp', values, { maxLength: 9, placeholder: 'MM / YYYY' }, kinds()), '04 / 2027')
  assert.equal(valueFor('cc-exp', values, { maxLength: 5 }, kinds()), '04/27')
  assert.equal(valueFor('cc-exp', values, { placeholder: 'MM-YY' }, kinds()), '04-27')
  assert.equal(valueFor('cc-exp-year', values, { maxLength: 2 }, kinds()), '27')
  assert.equal(valueFor('cc-exp-year', values, { placeholder: 'YY' }, kinds()), '27')
  assert.equal(valueFor('cc-exp-year', values, { tag: 'select', maxLength: 2 }, kinds()), '2027')
  assert.equal(valueFor('cc-csc', values, input, kinds()), '')
  assert.equal(valueFor('name', values, input, kinds()), 'Ana')
  assert.equal(valueFor('email', values, input, kinds()), '')
})

test('optionFor finds a select\'s option however it is written', () => {
  const options = (...list) => list.map((each) => (typeof each === 'string' ? { value: each, text: each } : each))
  assert.equal(optionFor(options('', '1', '2', '3', '4'), 'cc-exp-month', '04'), 4)
  assert.equal(optionFor(options('Month', 'Jan', 'Feb', 'Mar', 'Apr'), 'cc-exp-month', '04'), 4)
  assert.equal(optionFor(options({ value: 'x', text: 'Month' }, { value: 'apr', text: 'April' }), 'cc-exp-month', '04'), 1)
  assert.equal(optionFor(options('Year', '26', '27'), 'cc-exp-year', '2027'), 2)
  assert.equal(optionFor(options('Year', '2026', '2027'), 'cc-exp-year', '2027'), 2)
  assert.equal(optionFor(options({ value: '', text: 'Choose' }, { value: 'TW', text: 'Taiwan' }, { value: 'US', text: 'United States' }), 'country', 'United States'), 2)
  assert.equal(optionFor(options({ value: 'Taiwan', text: 'Taiwan' }, { value: 'United States', text: 'United States' }), 'country', 'US'), 1)
  assert.equal(optionFor(options({ value: 'tw', text: '台灣' }), 'country', 'Taiwan'), 0)
  assert.equal(optionFor(options({ value: 'CA', text: 'CA - California' }, { value: 'NY', text: 'NY - New York' }), 'address-level1', 'New York'), 1)
  assert.equal(optionFor(options({ value: '1', text: 'Québec' }), 'address-level1', 'quebec'), 0)
  assert.equal(optionFor(options('Alabama'), 'address-level1', 'Ohio'), -1)
  // Values counted from 0: the words say which month it is.
  const fromZero = [{ value: '', text: 'Month' }, ...['January', 'February', 'March', 'April', 'May'].map((text, i) => ({ value: String(i).padStart(2, '0'), text }))]
  assert.equal(optionFor(fromZero, 'cc-exp-month', '04'), 4)
  assert.equal(optionFor(options({ value: '3', text: '04 - Apr' }), 'cc-exp-month', '04'), 0)
  assert.equal(optionFor(options('1'), 'cc-exp-month', ''), -1)
  assert.equal(optionFor(options('1'), 'cc-exp-month', 'x'), -1)
})

test('a sent country or region is its option\'s text, anything else its value', () => {
  assert.equal(selectedOf('country', { value: 'TW', text: 'Taiwan' }), 'Taiwan')
  assert.equal(selectedOf('address-level1', { value: 'CA', text: 'California' }), 'California')
  assert.equal(selectedOf('cc-exp-month', { value: '03', text: 'April' }), '4')
  assert.equal(selectedOf('cc-exp-month', { value: '04', text: 'Month' }), '04')
  assert.equal(monthNamed('Sept'), 9)
  assert.equal(monthNamed('12'), 12)
  assert.equal(monthNamed('Mo'), 0)
  assert.equal(monthNamed('2027'), 0)
})

test('a form sending over plain http is insecure, but to this Mac', () => {
  assert.equal(insecureUrl('http://shop.com/pay'), true)
  for (const url of ['https://shop.com/pay', 'http://localhost:3000/pay', 'http://127.0.0.1/pay', 'javascript:void(0)', '']) assert.equal(insecureUrl(url), false, url)
})
