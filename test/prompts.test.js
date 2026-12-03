const test = require('node:test')
const assert = require('node:assert/strict')
const { ask, settle, shown, askSignIn } = require('../src/prompts')

const site = 'https://example.com'
const app = 'app:zoommtg'
const callback = (name) => Object.assign(() => {}, { label: name })

test('a request waits behind the ones before it', () => {
  const first = ask([], { id: 1, site, kinds: ['camera'] }, callback('a'))
  const second = ask(first.prompts, { id: 2, site, kinds: ['geolocation'] }, callback('b'))
  assert.deepEqual(second.prompts.map((prompt) => prompt.id), [1, 2])
  assert.deepEqual(second.refused, [])
})

test('the same request asked again joins the one waiting', () => {
  const a = callback('a')
  const b = callback('b')
  const first = ask([], { id: 1, site, kinds: ['camera', 'microphone'] }, a)
  const again = ask(first.prompts, { id: 2, site, kinds: ['camera', 'microphone'] }, b)
  assert.equal(again.prompts.length, 1)
  assert.equal(again.prompts[0].id, 1)
  assert.deepEqual(again.prompts[0].callbacks, [a, b])
  assert.deepEqual(again.refused, [])
  // The queue it was given is left as it was.
  assert.deepEqual(first.prompts[0].callbacks, [a])
})

test('another site asking for the same is a request of its own', () => {
  const first = ask([], { id: 1, site, kinds: ['camera'] }, callback('a'))
  assert.equal(ask(first.prompts, { id: 2, site: 'https://other.com', kinds: ['camera'] }, callback('b')).prompts.length, 2)
})

test('a tab asks to open one app at a time and refuses others meanwhile', () => {
  const first = ask([], { id: 1, site, kinds: [app] }, callback('a'))
  const b = callback('b')
  const other = ask(first.prompts, { id: 2, site, kinds: ['app:slack'] }, b)
  assert.equal(other.prompts, first.prompts)
  assert.deepEqual(other.refused, [b])
})

test('the same app asked again takes the waiting link’s place', () => {
  const a = callback('a')
  const b = callback('b')
  const first = ask([], { id: 1, site, kinds: [app] }, a)
  const again = ask(first.prompts, { id: 2, site, kinds: [app] }, b)
  assert.deepEqual(again.prompts[0].callbacks, [b])
  assert.deepEqual(again.refused, [a])
})

test('an app waits beside other requests', () => {
  const first = ask([], { id: 1, site, kinds: ['camera'] }, callback('a'))
  assert.equal(ask(first.prompts, { id: 2, site, kinds: [app] }, callback('b')).prompts.length, 2)
})

test('settling answers what the saved choices decide and keeps the rest', () => {
  const a = callback('a')
  const b = callback('b')
  const c = callback('c')
  const waiting = [
    { id: 1, site, kinds: ['camera'], callbacks: [a] },
    { id: 2, site, kinds: ['geolocation'], callbacks: [b] },
    { id: 3, site, kinds: ['notifications'], callbacks: [c] },
  ]
  const choices = { camera: 'allow', geolocation: 'ask', notifications: 'block' }
  const { prompts, answers } = settle(waiting, (prompt) => choices[prompt.kinds[0]])
  assert.deepEqual(prompts.map((prompt) => prompt.id), [2])
  assert.deepEqual(answers, [[[a], true], [[c], false]])
})

test('Allow opens an app only for the prompt it was clicked on', () => {
  const a = callback('a')
  const b = callback('b')
  const waiting = [
    { id: 1, site, kinds: [app], callbacks: [a], answered: true },
    { id: 2, site, kinds: [app], callbacks: [b] },
  ]
  assert.deepEqual(settle(waiting, () => 'allow').answers, [[[a], true], [[b], false]])
})

test('the toolbar shows the oldest request, asking only what is undecided', () => {
  const waiting = [{ id: 1, site, kinds: ['camera', 'microphone'] }, { id: 2, site, kinds: ['geolocation'] }]
  const prompt = shown({ prompts: waiting, offer: null }, () => ['microphone'])
  assert.equal(prompt.id, 1)
  assert.equal(prompt.site, 'example.com')
  assert.deepEqual(prompt.kinds, ['microphone'])
  assert.equal(prompt.says, 'wants to use your microphone')
  assert.equal(prompt.allow.label, 'Allow example.com to use your microphone')
  assert.equal(prompt.block.label, 'Block example.com from being able to use your microphone')
})

test('the toolbar shows an offer to save a password once nothing is asked', () => {
  const offer = { id: 7, site: 'http://example.com', action: 'save', username: 'ana' }
  const prompt = shown({ prompts: [], offer }, () => [])
  assert.equal(prompt.site, 'http://example.com')
  assert.equal(prompt.says, '— save password for ana?')
  assert.deepEqual(prompt.allow, { text: 'Save', label: 'Save password for ana on http://example.com' })
  assert.equal(prompt.block.text, 'Never')
})

test('updating a password can’t be refused for good', () => {
  const prompt = shown({ prompts: [], offer: { id: 7, site, action: 'update', username: '' } }, () => [])
  assert.equal(prompt.says, '— update password?')
  assert.equal(prompt.block, null)
})

test('a request goes before an offer, and nothing shows without either', () => {
  const offer = { id: 7, site, action: 'save', username: '' }
  assert.equal(shown({ prompts: [{ id: 1, site, kinds: ['camera'] }], offer }, () => ['camera']).id, 1)
  assert.equal(shown({ prompts: [], offer: null }, () => []), undefined)
})

test('an offer to save an address or card shows after a password\'s, with no Never', () => {
  const fillOffer = { id: 8, site, kind: 'card', action: 'save', card: { number: '5555555555554444' } }
  const card = shown({ prompts: [], offer: null, fillOffer }, () => [])
  assert.equal(card.says, '— save card Mastercard •••• 4444?')
  assert.deepEqual(card.kinds, ['card'])
  assert.equal(card.block, null)
  assert.equal(shown({ prompts: [], offer: null, fillOffer: { ...fillOffer, action: 'update' } }, () => []).allow.text, 'Update')
  const address = shown({ prompts: [], offer: null, fillOffer: { id: 9, site, kind: 'address', action: 'save', address: { street: '1 Main St\nApt 2' } } }, () => [])
  assert.equal(address.says, '— save address 1 Main St?')
  assert.equal(address.allow.label, 'Save address 1 Main St')
  assert.equal(shown({ prompts: [], offer: { id: 7, site, action: 'save', username: '' }, fillOffer }, () => []).id, 7)
})

test('a sign-in the same answer fits joins the one waiting', () => {
  const a = callback('a')
  const b = callback('b')
  const first = askSignIn([], { id: 1, key: 'proxy', retry: false }, a)
  const again = askSignIn(first, { id: 2, key: 'proxy', retry: true }, b)
  assert.equal(again.length, 1)
  assert.equal(again[0].id, 1)
  assert.equal(again[0].retry, true)
  assert.deepEqual(again[0].callbacks, [a, b])
  assert.equal(first[0].retry, false)
  assert.equal(askSignIn(again, { id: 3, key: 'site', retry: false }, callback('c')).length, 2)
})
