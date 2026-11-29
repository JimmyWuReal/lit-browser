const test = require('node:test')
const assert = require('node:assert/strict')
const { requests } = require('../src/requests')

// A session whose webRequest keeps the one listener per event Electron allows.
function fakeSession() {
  const listeners = {}
  const webRequest = new Proxy({}, { get: (_, event) => (listener) => { listeners[event] = listener } })
  return { webRequest, listeners }
}
const call = (listener, details) => new Promise((resolve) => listener(details, resolve))

test('handlers run in order, and the first to cancel or redirect decides', async () => {
  const ses = fakeSession()
  const hub = requests(ses)
  const asked = []
  hub.set('late', 'onBeforeRequest', (details) => { asked.push('late'); return { cancel: details.url.includes('ads') } }, { order: 5 })
  hub.set('early', 'onBeforeRequest', async (details) => { asked.push('early'); return details.url.includes('old') ? { redirectURL: 'https://new.example/' } : undefined })
  assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://old.example/ads' }), { redirectURL: 'https://new.example/' })
  assert.deepEqual(asked, ['early'])
  assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://a.example/ads' }), { cancel: true })
  assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://a.example/' }), {})
  // Setting a name again replaces it; null takes it away, and with nothing
  // left Electron stops asking.
  hub.set('late', 'onBeforeRequest', null)
  hub.set('early', 'onBeforeRequest', null)
  assert.equal(ses.listeners.onBeforeRequest, null)
})

test('header handlers each see the headers the ones before left', async () => {
  const ses = fakeSession()
  const hub = requests(ses)
  hub.set('dnt', 'onBeforeSendHeaders', ({ requestHeaders }) => ({ requestHeaders: { ...requestHeaders, DNT: '1' } }))
  hub.set('ext', 'onBeforeSendHeaders', ({ requestHeaders }) => ({ requestHeaders: { ...requestHeaders, Seen: String(requestHeaders.DNT) } }), { order: 1 })
  assert.deepEqual(await call(ses.listeners.onBeforeSendHeaders, { requestHeaders: { A: 'b' } }), { requestHeaders: { A: 'b', DNT: '1', Seen: '1' } })
  hub.set('csp', 'onHeadersReceived', () => undefined)
  assert.deepEqual(await call(ses.listeners.onHeadersReceived, { responseHeaders: { X: ['1'] }, statusLine: 'HTTP/1.1 200' }), {})
  hub.set('csp', 'onHeadersReceived', ({ responseHeaders }) => ({ responseHeaders: { ...responseHeaders, Y: ['2'] } }))
  assert.deepEqual(await call(ses.listeners.onHeadersReceived, { responseHeaders: { X: ['1'] }, statusLine: 'HTTP/1.1 200' }), { responseHeaders: { X: ['1'], Y: ['2'] } })
})

test('a handler that throws is skipped, and clear takes every one away', async () => {
  const ses = fakeSession()
  const hub = requests(ses)
  const error = console.error
  console.error = () => {}
  try {
    hub.set('bad', 'onBeforeRequest', () => { throw new Error('no') })
    hub.set('good', 'onBeforeRequest', () => ({ cancel: true }), { order: 1 })
    assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://a.example/' }), { cancel: true })
  } finally {
    console.error = error
  }
  const heard = []
  hub.set('log', 'onCompleted', (details) => heard.push(details.url))
  ses.listeners.onCompleted({ url: 'https://a.example/' })
  assert.deepEqual(heard, ['https://a.example/'])
  hub.clear()
  assert.equal(ses.listeners.onBeforeRequest, null)
  assert.equal(ses.listeners.onCompleted, null)
})

test('a handler told of every request still hears of one another decided', async () => {
  const ses = fakeSession()
  const hub = requests(ses)
  const heard = []
  hub.set('lit', 'onBeforeRequest', () => ({ cancel: true }))
  hub.set('extensions', 'onBeforeRequest', (details) => { heard.push(details.decided === true); return { redirectURL: 'https://x.example/' } }, { order: 1, always: true })
  hub.set('later', 'onBeforeRequest', () => { heard.push('later') }, { order: 2 })
  assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://a.example/' }), { cancel: true })
  assert.deepEqual(heard, [true])
})
