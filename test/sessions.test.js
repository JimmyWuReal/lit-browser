const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createSessions } = require('../src/sessions')

// An Electron session, as far as Lit sets one up and clears it: its handlers,
// listeners, preloads, the one webRequest listener per event, and what
// clearing it did.
class FakeSession extends EventEmitter {
  constructor(name) {
    super()
    this.name = name
    this.handlers = {}
    this.preloads = []
    this.listeners = {}
    this.webRequest = new Proxy({}, { get: (_, event) => (listener) => { this.listeners[event] = listener } })
    this.cleared = []
  }

  setPermissionRequestHandler(handler) { this.handlers.request = handler }
  setPermissionCheckHandler(handler) { this.handlers.check = handler }
  setDisplayMediaRequestHandler(handler) { this.handlers.displayMedia = handler }
  registerPreloadScript(script) { this.preloads.push(script.filePath.split('/').pop()) }
  closeAllConnections() { this.cleared.push('connections') }
  clearData() { throw new Error('Clearing failed') }
  clearAuthCache() { this.cleared.push('sign-ins') }
  clearHostResolverCache() { this.cleared.push('host lookups') }
}
const call = (listener, details) => new Promise((resolve) => listener(details, resolve))

function sessionsOf() {
  const asked = []
  const blocking = new Map()
  const adblock = { set: (ses, on) => blocking.set(ses, on), remove: (ses) => blocking.delete(ses) }
  const sessions = createSessions({
    onPermissionRequest: (store, ...args) => asked.push(['request', store, ...args]),
    onPermissionCheck: (store) => { asked.push(['check', store]); return true },
    onDisplayMedia: () => {},
    onAppRedirect: () => {},
    trackDownload: (item, ses, profile) => asked.push(['download', item, ses.name, profile.id]),
    adblock: () => adblock,
    session: { fromPartition: (name, options) => Object.assign(new FakeSession(name), { options }) },
  })
  return { sessions, asked, blocking }
}

test('a session gets Lit’s handlers, downloads, preloads and Do Not Track', async () => {
  const { sessions, asked } = sessionsOf()
  const ses = new FakeSession('default')
  const profile = { id: 'p', settings: { doNotTrack: true } }
  sessions.setUpSession(ses, profile, 'store')
  ses.handlers.request('page', 'geolocation', () => {})
  assert.equal(ses.handlers.check('page'), true)
  ses.emit('will-download', {}, 'item', 'page')
  assert.deepEqual(asked.map((each) => each.slice(0, 2)), [['request', 'store'], ['check', 'store'], ['download', 'item']])
  assert.deepEqual(ses.preloads, ['page.js', 'forms.js', 'passkeys.js'])
  const { requestHeaders } = await call(ses.listeners.onBeforeSendHeaders, { requestHeaders: { Accept: '*/*' } })
  assert.deepEqual(requestHeaders, { Accept: '*/*', DNT: '1', 'Sec-GPC': '1' })
  // Turned off, the headers go, and with nothing else to change them
  // Electron stops asking.
  profile.settings.doNotTrack = false
  sessions.applyDoNotTrack(ses, profile)
  assert.equal(ses.listeners.onBeforeSendHeaders, null)
})

test('a private window’s session is its own, in memory, and listed with its profile', () => {
  const { sessions, blocking } = sessionsOf()
  const profile = { id: 'p', session: new FakeSession('default'), settings: { doNotTrack: false, blockAds: 'standard' } }
  const other = { id: 'q', session: new FakeSession('other'), settings: profile.settings }
  const ses = sessions.privateSession(3, profile, 'store')
  assert.equal(ses.name, 'private-3')
  assert.deepEqual(ses.options, { cache: false })
  assert.equal(blocking.get(ses), 'standard')
  assert.equal(sessions.isPrivateSession(ses), true)
  assert.equal(sessions.isPrivateSession(profile.session), false)
  assert.deepEqual(sessions.sessionsOf(profile), [profile.session, ses])
  assert.deepEqual(sessions.sessionsOf(other), [other.session])
})

test('forgetting a session refuses what its pages ask, waits for them to close, then clears it all', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sessions, blocking } = sessionsOf()
  const profile = { id: 'p', settings: { doNotTrack: false, blockAds: 'standard' } }
  const ses = sessions.privateSession(1, profile, 'store')
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const forgotten = sessions.forgetSession(ses, [page, null])
  assert.equal(sessions.isPrivateSession(ses), false)
  assert.equal(blocking.has(ses), false)
  let allowed
  ses.handlers.request('page', 'geolocation', (answer) => { allowed = answer })
  assert.equal(allowed, false)
  assert.equal(ses.handlers.check('page'), false)
  let prevented = false
  ses.emit('will-download', { preventDefault: () => { prevented = true } }, 'item', 'page')
  assert.equal(prevented, true)
  assert.deepEqual(await call(ses.listeners.onBeforeRequest, { url: 'https://a.com/' }), { cancel: true })
  // Nothing is cleared while a page is still open.
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(ses.cleared, [])
  page.emit('destroyed')
  await forgotten
  // A step that fails is logged, without what was visited, and the rest go on.
  assert.deepEqual(ses.cleared, ['connections', 'sign-ins', 'host lookups'])
  assert.match(console.error.mock.calls[0].arguments[0], /clear data/)
})
