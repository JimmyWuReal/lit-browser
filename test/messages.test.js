const test = require('node:test')
const assert = require('node:assert/strict')
const { registerMessages } = require('../src/messages')
const { runInFrame } = require('../src/frames')

// A window's controls that note every call, with the answers `own` gives:
// tab 1 is the active one. The first window's open popup is `state.popup`.
function fakeControls(name, own = {}) {
  const calls = []
  const base = { isActive: (id) => id === 1, failed: () => false, popupOpen: () => null, ...own }
  const controls = new Proxy(base, {
    get: (target, key) => (key in target ? target[key] : (...args) => { calls.push([key, ...args]) }),
  })
  return { controls, calls, name }
}

// Lit's messages registered on a stand-in ipcMain, with two windows: each
// has a toolbar and a bookmarks popup, and the first a settings popup.
function setUp() {
  const listeners = {}
  const ipcMain = {
    on: (name, listener) => { listeners[name] = listener },
    handle: (name, listener) => { listeners[name] = listener },
  }
  const state = { popup: null }
  const one = fakeControls('one', { profile: { visited: [{ url: 'https://a.com/' }], quickSearch: { sites: [], off: [] } }, popupOpen: () => state.popup })
  const two = fakeControls('two')
  const toolbars = { one: {}, two: {} }
  const popups = { oneBookmarks: {}, oneSettings: {}, oneHistory: {}, onePalette: {}, twoBookmarks: {} }
  const windowsByToolbar = new WeakMap([[toolbars.one, one.controls], [toolbars.two, two.controls]])
  const windowsByPopup = new WeakMap([
    [popups.oneBookmarks, { controls: one.controls, name: 'bookmarks' }],
    [popups.oneSettings, { controls: one.controls, name: 'settings' }],
    [popups.oneHistory, { controls: one.controls, name: 'history' }],
    [popups.onePalette, { controls: one.controls, name: 'palette' }],
    [popups.twoBookmarks, { controls: two.controls, name: 'bookmarks' }],
  ])
  const did = []
  const note = (name) => (...args) => { did.push([name, ...args]); return name }
  const picker = { webContents: {} }
  registerMessages({
    ipcMain,
    windowsByToolbar, windowsByPopup, openWindows: new Set([one.controls, two.controls]), windowsOf: () => [],
    profiles: () => [], picker: () => picker,
    pickerState: note('pickerState'), popupState: note('popupState'), settingsState: note('settingsState'), historyState: note('historyState'), paletteSearch: note('paletteSearch'), runCommand: note('runCommand'),
    createWindow: note('createWindow'), switchProfile: note('switchProfile'), addProfile: note('addProfile'), updateProfile: note('updateProfile'), deleteProfile: note('deleteProfile'), changeSetting: note('changeSetting'), chooseBackground: note('chooseBackground'), setBackground: note('setBackground'), choosePermission: note('choosePermission'), forgetClosed: note('forgetClosed'),
    setPasswords: note('setPasswords'), setAutofill: note('setAutofill'), setQuickSearch: note('setQuickSearch'), setVisited: note('setVisited'),
    cookiesState: note('cookiesState'), removeCookies: note('removeCookies'),
    removeExtension: note('removeExtension'), setExtensionShortcut: note('setExtensionShortcut'), openForProfile: note('openForProfile'),
    downloadsOf: () => [], downloadsState: note('downloadsState'), removeDownloads: note('removeDownloads'),
    makeDefaultBrowser: note('makeDefaultBrowser'),
    importSources: note('importSources'), importFrom: note('importFrom'), openDiskAccess: note('openDiskAccess'),
  })
  const send = (name, sender, ...args) => listeners[name]({ sender }, ...args)
  return { listeners, send, one, two, toolbars, popups, picker, did, state }
}

test('a toolbar’s messages act on its own window only', () => {
  const { send, one, two, toolbars } = setUp()
  send('new-tab', toolbars.two)
  send('new-tab', {})
  assert.deepEqual(one.calls, [])
  assert.deepEqual(two.calls, [['newTab', true]])
  send('close-tab', toolbars.one, 4)
  assert.deepEqual(one.calls, [['closeTab', 4, true]])
})

test('toolbar messages that don’t hold up are dropped', () => {
  const { send, one, toolbars } = setUp()
  send('navigate', toolbars.one, { url: 'x' })
  send('nudge-tab', toolbars.one, 1, 2)
  // Find names the tab the toolbar showed, which must still be active.
  send('find', toolbars.one, 2, 'word')
  send('find', toolbars.one, 1, 'x'.repeat(100_000))
  send('split-resize', toolbars.one, ['a'], 0, 10)
  send('split-resize', toolbars.one, [0, 0, 0, 0], 0, 10)
  send('answer-permission', toolbars.one, 1, 1, ['camera'], 'maybe')
  send('answer-sign-in', toolbars.one, 1, 1, { username: 'me' })
  send('profile-menu', toolbars.one, { x: 'left', y: 0 })
  assert.deepEqual(one.calls, [])
  send('nudge-tab', toolbars.one, 1, -1)
  send('find', toolbars.one, 1, 'word')
  send('split-resize', toolbars.one, [0], 0, null)
  send('answer-permission', toolbars.one, 1, 1, ['camera'], 'allow')
  send('answer-sign-in', toolbars.one, 1, 1, null)
  assert.deepEqual(one.calls, [['nudgeTab', 1, -1], ['findText', 'word'], ['resizeSplit', [0], 0, null], ['answerPrompt', 1, 1, ['camera'], 'allow'], ['answerSignIn', 1, 1, null]])
})

test('a popup’s messages are answered for that popup alone, in its own window', () => {
  const { send, one, two, popups, toolbars, did } = setUp()
  send('bookmarks-close', popups.twoBookmarks)
  send('bookmarks-close', popups.oneSettings)
  send('bookmarks-close', toolbars.one)
  assert.deepEqual(one.calls, [])
  assert.deepEqual(two.calls, [['closePopup']])
  assert.equal(send('settings-get', popups.oneBookmarks), undefined)
  assert.equal(send('settings-get', popups.oneSettings), 'popupState')
  assert.deepEqual(did, [['popupState', 'settings', one.controls]])
  // The bookmark bar's messages come from the toolbar or a bookmarks popup.
  send('bookmark-open', toolbars.one, 'id', true)
  send('bookmark-open', popups.twoBookmarks, 'id', false)
  send('bookmark-open', popups.oneSettings, 'id', false)
  assert.deepEqual(one.calls, [['openBookmark', 'id', true]])
  assert.deepEqual(two.calls.at(-1), ['openBookmark', 'id', false])
})

test('only the profile picker can pick a profile', () => {
  const { send, picker, toolbars, did } = setUp()
  assert.equal(send('picker-get', toolbars.one), undefined)
  assert.equal(send('picker-get', picker.webContents), 'pickerState')
  assert.deepEqual(did, [['pickerState']])
})

test('History opens only pages it has', () => {
  const { send, one, popups } = setUp()
  send('history-open-page', popups.oneHistory, 'https://elsewhere.com/', true)
  send('history-open-page', popups.oneSettings, 'https://a.com/', true)
  assert.deepEqual(one.calls, [])
  send('history-open-page', popups.oneHistory, 'https://a.com/', 1)
  assert.deepEqual(one.calls, [['openFromHistory', 'https://a.com/', false]])
})

test('a page’s messages count from its top frame only, for the site Chromium gives', () => {
  const { listeners, one, two } = setUp()
  const top = { origin: 'https://a.com', isDestroyed: () => false }
  const page = { mainFrame: top }
  const login = { username: 'me', password: 'secret' }
  listeners['login-submitted']({ sender: page, senderFrame: { ...top } }, login)
  listeners['login-submitted']({ sender: page, senderFrame: top }, { username: 'me' })
  assert.deepEqual(one.calls, [])
  listeners['login-submitted']({ sender: page, senderFrame: top }, login)
  assert.deepEqual(one.calls, [['pageMessage', page, top, 'https://a.com', 'submitted', { ...login, old: '' }]])
  assert.deepEqual(two.calls, one.calls)
  // Not a web page's: nothing.
  const file = { origin: 'file://', isDestroyed: () => false }
  listeners['login-done']({ sender: { mainFrame: file }, senderFrame: file })
  assert.equal(one.calls.length, 1)
})

test('a page asks whether its logins may be saved, and gets an answer', () => {
  const { listeners } = setUp()
  const event = { sender: {} }
  listeners['login-saves'](event)
  assert.equal(event.returnValue, false)
})

test('the palette runs a command only while it is open', () => {
  const { send, did, popups, one, state } = setUp()
  // An Enter that arrives after the palette closed, or another popup took
  // its place, runs nothing.
  send('palette-run', popups.onePalette, 'newTab')
  state.popup = 'settings'
  send('palette-run', popups.onePalette, 'newTab')
  state.popup = 'palette'
  send('palette-run', popups.onePalette, 7)
  assert.deepEqual(did, [])
  send('palette-run', popups.onePalette, 'newTab')
  assert.deepEqual(did, [['runCommand', one.controls, 'newTab']])
  // A search too long is answered with nothing.
  assert.deepEqual(send('palette-search', popups.onePalette, 'x'.repeat(201)), [])
})

test('a frame’s answer reaches the script that asked it', async () => {
  const { listeners } = setUp()
  const frame = { processId: 3, routingId: 4, send(_message, id) { this.id = id } }
  const asked = runInFrame(frame, 1, '1 + 1')
  listeners['run-isolated-answer']({ senderFrame: { processId: 3, routingId: 5 } }, frame.id, 'wrong')
  listeners['run-isolated-answer']({ senderFrame: { processId: 3, routingId: 4 } }, frame.id, 2)
  assert.equal(await asked, 2)
})

test('Settings changes quick search sites, and says why when it can’t', () => {
  const { send, popups, did, one } = setUp()
  const { profile } = one.controls
  send('quick-search-save', popups.oneSettings, null, { name: 'MDN', aliases: 'mdn', search: 'https://developer.mozilla.org/search?q=%s' })
  const [[name, saved, store], answer] = did
  assert.equal(name, 'setQuickSearch')
  assert.equal(saved, profile)
  // Saved, it answers with the state and no error.
  assert.deepEqual(answer, ['settingsState', profile, undefined])
  assert.deepEqual(store.sites.map((site) => site.name), ['MDN'])
  // A shortcut another site has saves nothing.
  did.length = 0
  send('quick-search-save', popups.oneSettings, null, { name: 'Mine', aliases: 'yt', search: 'https://a.com/?q=%s' })
  assert.deepEqual(did, [['settingsState', profile, '“yt” is already a shortcut for YouTube.']])
  did.length = 0
  send('quick-search-switch', popups.oneSettings, 'youtube', false)
  assert.deepEqual(did[0][2].off, ['youtube'])
  // An unknown site changes nothing, so nothing is saved.
  did.length = 0
  send('quick-search-switch', popups.oneSettings, 'nope', false)
  assert.deepEqual(did, [['settingsState', profile]])
  did.length = 0
  send('quick-search-remove', popups.oneSettings, 'youtube')
  assert.equal(did[0][0], 'setQuickSearch')
  // Only Settings may.
  did.length = 0
  send('quick-search-save', popups.oneBookmarks, null, { name: 'MDN', aliases: 'mdn', search: 'https://developer.mozilla.org/search?q=%s' })
  assert.deepEqual(did, [])
})
