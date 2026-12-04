const test = require('node:test')
const assert = require('node:assert/strict')
const passwords = require('../src/passwords')
const autofill = require('../src/autofill')
const { createFillList } = require('../src/fill-list')
const { SUGGESTIONS_FADE } = require('../src/suggestion-list')
const { fakeWindow, fakeOverlays } = require('./fake-window')

const SITE = 'https://a.com'

// A window's fill list, with a login and an address saved, and its active
// tab (id 1) on SITE, its pages starting 82 down.
function listOf({ popup = null, settings = {} } = {}) {
  const win = fakeWindow({ width: 1000, height: 700 })
  const { views, overlay } = fakeOverlays()
  let logins = passwords.put({ logins: [], never: [] }, { site: SITE, username: 'me', secret: 'kept' })
  logins = passwords.put(logins, { site: 'https://b.com', username: 'other', secret: 'kept' })
  const { store } = autofill.putAddress({ addresses: [], cards: [] }, autofill.cleanAddress({ name: 'Ada Lovelace', street: '1 Main St', city: 'London' }))
  const profile = { passwords: logins, autofill: store, settings: { fillPasswords: true, autofillAddresses: true, autofillCards: true, ...settings } }
  const frame = { origin: SITE, sent: [], isDestroyed: () => false, send(...args) { this.sent.push(args) } }
  const page = { mainFrame: frame, focused: false, isDestroyed: () => false, focus() { this.focused = true } }
  const tab = { id: 1, zoom: 1, page, error: null, view: { getBounds: () => ({ x: 6, y: 82, width: 988, height: 612 }) } }
  const did = []
  const list = createFillList({
    win, profile, overlay,
    activeId: () => 1,
    popupOpen: () => popup,
    pageTop: () => 82,
    active: () => tab,
    show: (each) => did.push(['show', each.id]),
    openPopup: (...args) => did.push(['openPopup', ...args]),
  })
  return { list, win, views, tab, frame, did, profile }
}
const field = { request: 1, x: 100, top: 200, y: 230, width: 300 }

test('a login field lists the site’s logins, then Manage…, under the field', () => {
  const { list, views, tab, frame } = listOf()
  list.showFillList('login', tab, frame, SITE, field)
  const view = views.fill
  const [{ kind, items, header }] = view.webContents.last('fill-show')
  assert.equal(kind, 'login')
  assert.equal(header, passwords.label(SITE))
  assert.deepEqual(items.map((item) => item.title), ['me', 'Manage passwords…'])
  // At the page's left edge plus the field's, just under it.
  assert.deepEqual([view.bounds.x, view.bounds.y], [106, 82 + 230 + 4])
  assert.equal(view.visible, true)
})

test('a field near the bottom gets its list above it', () => {
  const { list, views, tab, frame } = listOf()
  list.showFillList('login', tab, frame, SITE, { ...field, top: 560, y: 590 })
  const { y, height } = views.fill.bounds
  assert.equal(y + height, 82 + 560 - 4)
})

test('no list for a tab not on show, under a popup, or with nothing to list', () => {
  const popupOpen = listOf({ popup: 'settings' })
  popupOpen.list.showFillList('login', popupOpen.tab, popupOpen.frame, SITE, field)
  assert.equal(popupOpen.views.fill, undefined)
  const off = listOf({ settings: { fillPasswords: false } })
  off.list.showFillList('login', off.tab, off.frame, SITE, field)
  assert.equal(off.views.fill, undefined)
  const other = listOf()
  other.list.showFillList('login', { ...other.tab, id: 2 }, other.frame, SITE, field)
  assert.equal(other.views.fill, undefined)
})

test('arrow keys and Enter pick a login, filled only into the page that asked', () => {
  const { list, tab, frame } = listOf()
  assert.equal(list.fillListKey('ArrowDown'), false)
  list.showFillList('login', tab, frame, SITE, field)
  assert.equal(list.fillListKey('Enter'), false)
  assert.equal(list.fillListKey('ArrowDown'), true)
  assert.equal(list.fillListKey('Enter'), true)
  // A name-only field gets the name alone.
  assert.deepEqual(frame.sent, [['login-fill', { request: 1, site: SITE, username: 'me', password: null }]])
  assert.equal(tab.page.focused, true)
})

test('Manage… opens Settings, and a pick from an old list fills nothing', () => {
  const { list, tab, frame, views, did } = listOf()
  list.showFillList('login', tab, frame, SITE, field)
  const { generation } = views.fill.webContents.last('fill-show')[0]
  list.showFillList('address', tab, frame, SITE, { ...field, x: 300, top: 300 })
  list.pickFill('manage', generation)
  assert.deepEqual(did, [])
  const now = views.fill.webContents.last('fill-show')[0].generation
  list.pickFill('manage', now)
  assert.deepEqual(did, [['openPopup', 'settings', 'autofill']])
})

test('an address fills the form it was asked for', () => {
  const { list, tab, frame, views, profile } = listOf()
  list.showFillList('address', tab, frame, SITE, field)
  const [{ items, header }] = views.fill.webContents.last('fill-show')
  assert.equal(header, 'Addresses')
  list.pickFill(items[0].id, views.fill.webContents.last('fill-show')[0].generation)
  assert.deepEqual(frame.sent, [['autofill-fill', { request: 1, site: SITE, values: autofill.addressValues(profile.autofill.addresses[0]) }]])
})

test('cards are listed only on a secure page', () => {
  const { list, tab, views } = listOf()
  const insecure = { origin: 'http://a.com', isDestroyed: () => false }
  list.showFillList('card', tab, insecure, 'http://a.com', field)
  assert.equal(views.fill, undefined)
})

test('a field losing focus fades only its own kind of list, which takes a click until it has faded', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { list, tab, frame, views } = listOf()
  list.showFillList('login', tab, frame, SITE, field)
  list.fieldLeft(tab, false)
  assert.equal(views.fill.webContents.last('fill-hide'), undefined)
  list.fieldLeft(tab, true)
  assert.deepEqual(views.fill.webContents.last('fill-hide'), [])
  const [{ items, generation }] = views.fill.webContents.last('fill-show')
  list.pickFill(items[0].id, generation)
  assert.equal(frame.sent.length, 1)
  t.mock.timers.tick(SUGGESTIONS_FADE)
  assert.equal(views.fill.visible, false)
})

test('a list left with nothing to fill goes when settings change', () => {
  const { list, tab, frame, views, profile } = listOf()
  list.showFillList('login', tab, frame, SITE, field)
  list.fillSettingsChanged()
  assert.equal(views.fill.webContents.last('fill-hide'), undefined)
  profile.settings.fillPasswords = false
  list.fillSettingsChanged()
  assert.deepEqual(views.fill.webContents.last('fill-hide'), [])
})
