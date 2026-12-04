const test = require('node:test')
const assert = require('node:assert/strict')
const { createDefaultBrowser } = require('../src/default-browser')

// Electron's app as far as default browsers go: which schemes Lit has, and
// macOS's question, answered yes (`grant`) whenever it is asked.
function fakeApp({ packaged = true, has = [], grant = true } = {}) {
  return {
    isPackaged: packaged,
    has: new Set(has),
    asked: [],
    isDefaultProtocolClient(scheme) { return this.has.has(scheme) },
    setAsDefaultProtocolClient(scheme) {
      this.asked.push(scheme)
      if (grant) this.has.add(scheme)
      return true
    },
  }
}

test('run from source, or off a Mac, Lit can’t be the default browser', () => {
  const changed = () => assert.fail('nothing changed')
  assert.equal(createDefaultBrowser({ changed, app: fakeApp({ packaged: false }), platform: 'darwin' }).defaultBrowser(), 'unavailable')
  assert.equal(createDefaultBrowser({ changed, app: fakeApp(), platform: 'linux' }).defaultBrowser(), 'unavailable')
  assert.equal(createDefaultBrowser({ changed, app: fakeApp({ has: ['http'] }), platform: 'darwin' }).defaultBrowser(), 'no')
  assert.equal(createDefaultBrowser({ changed, app: fakeApp({ has: ['http', 'https'] }), platform: 'darwin' }).defaultBrowser(), 'yes')
})

test('making Lit the default asks for http, then for https once it has http', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const app = fakeApp()
  let changes = 0
  const browser = createDefaultBrowser({ changed: () => changes++, app, platform: 'darwin' })
  browser.noteDefaultBrowser()
  assert.equal(browser.makeDefaultBrowser(), undefined)
  assert.deepEqual(app.asked, ['http'])
  t.mock.timers.tick(1000)
  assert.deepEqual(app.asked, ['http', 'https'])
  // Windows hear of it once, as it changes.
  assert.equal(changes, 1)
  assert.equal(browser.defaultBrowser(), 'yes')
  // Done, it stops checking; already the default, it asks nothing more.
  t.mock.timers.tick(5000)
  assert.equal(changes, 1)
  browser.makeDefaultBrowser()
  assert.deepEqual(app.asked, ['http', 'https'])
})

test('checking again tells windows only when the answer changed', () => {
  const app = fakeApp()
  let changes = 0
  const browser = createDefaultBrowser({ changed: () => changes++, app, platform: 'darwin' })
  browser.noteDefaultBrowser()
  browser.checkDefaultBrowser()
  assert.equal(changes, 0)
  app.has.add('http').add('https')
  browser.checkDefaultBrowser()
  browser.checkDefaultBrowser()
  assert.equal(changes, 1)
})

test('a refused question says where to go instead, and checking stops after a minute', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const refused = fakeApp()
  refused.setAsDefaultProtocolClient = () => false
  assert.match(createDefaultBrowser({ changed: () => {}, app: refused, platform: 'darwin' }).makeDefaultBrowser(), /System Settings/)
  const app = fakeApp({ grant: false })
  const browser = createDefaultBrowser({ changed: () => {}, app, platform: 'darwin' })
  browser.makeDefaultBrowser()
  t.mock.timers.tick(60_000)
  app.has.add('http')
  t.mock.timers.tick(5000)
  assert.deepEqual(app.asked, ['http'])
})
