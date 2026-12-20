const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const permissions = require('../src/permissions')
const { Tab } = require('../src/tab')
const { HTMLVideoElement, FakeDocument, fakeFrame } = require('./fake-dom')

// Stand-ins for Electron's WebContents and the tab's window: just what a tab
// uses, with a back/forward list that pages commit to as Chromium's would.

class FakeList {
  constructor() {
    this.entries = []
    this.index = -1
    this.restored = null
  }

  length() { return this.entries.length }
  getActiveIndex() { return this.index }
  getEntryAtIndex(index) { return this.entries[index] }
  getAllEntries() { return this.entries.map((entry) => ({ ...entry })) }
  canGoBack() { return this.index > 0 }
  canGoForward() { return this.index < this.entries.length - 1 }
  restore(history) {
    this.restored = history
    return this.failRestore ? Promise.reject(new Error('Failed')) : Promise.resolve()
  }
}

class FakePage extends EventEmitter {
  constructor() {
    super()
    this.navigationHistory = new FakeList()
    this.url = ''
    this.loading = false
    this.destroyed = false
    this.muted = false
    this.loads = []
    this.finds = []
    this.closed = null
    // Its frames, the top one first (see fakeFrame in fake-dom.js).
    this.mainFrame = { frames: [], framesInSubtree: [] }
    // What a script run in the page answers, by its code.
    this.answer = () => undefined
  }

  isDestroyed() { return this.destroyed }
  getURL() { return this.url }
  loadURL(url) { this.loads.push(url); return Promise.resolve() }
  isLoading() { return this.loading }
  isLoadingMainFrame() { return this.loading }
  stop() { this.loading = false }
  reload() { this.loads.push(this.url) }
  setZoomMode() {}
  setZoomFactor(factor) { this.zoomFactor = factor }
  setAudioMuted(muted) { this.muted = muted }
  isAudioMuted() { return this.muted }
  isBeingCaptured() { return false }
  isCurrentlyAudible() { return false }
  isDevToolsOpened() { return false }
  setWindowOpenHandler() {}
  close(options) { this.closed = options ?? {} }
  findInPage(text, options) { this.finds.push({ text, ...options }); return this.finds.length }
  stopFindInPage(action) { this.findStopped = action }
  executeJavaScriptInIsolatedWorld(_world, [{ code }]) { return Promise.resolve(this.answer(code)) }

  // The page is gone, as Electron says once it closes.
  destroy() {
    this.destroyed = true
    this.emit('destroyed')
  }

  // A new page starts, commits and finishes loading, as a link or the
  // address bar would have it: a new entry after the current one.
  visit(url, title = '', { status = 200, initiator } = {}) {
    this.loading = true
    this.emit('did-start-loading')
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false, initiator })
    this.commit(url, title, status)
    this.finish()
  }

  commit(url, title = '', status = 200) {
    const list = this.navigationHistory
    list.entries = [...list.entries.slice(0, list.index + 1), { url, title }]
    list.index = list.entries.length - 1
    this.url = url
    this.emit('did-navigate', {}, url, status)
    if (title) {
      list.entries[list.index].title = title
      this.emit('page-title-updated', {}, title)
    }
  }

  finish() {
    this.loading = false
    this.emit('did-stop-loading')
  }
}

// A window with `tabs`, the first opened active. Records what tabs ask of it.
function fakeHost({ settings = {}, isPrivate = false } = {}) {
  const host = {
    profile: {
      settings: { defaultZoom: 1, saveHistory: true, savePasswords: true, tabAudio: true, fullAddress: false, blockAds: false, switchToNewTabs: false, ...settings },
      passwords: { logins: [], never: [] },
      autofill: { addresses: [], cards: [] },
    },
    isPrivate,
    permissionStore: {
      sites: new Map(),
      choose(site, kinds, choice) { this.sites = permissions.choose(this.sites, site, kinds, choice); return true },
    },
    mediaPages: new WeakSet(),
    tabs: [],
    active: null,
    pages: [],
    visits: [],
    takenBack: [],
    shown: [],
    syncs: 0,
    removed: [],
    has: (tab) => host.tabs.includes(tab),
    isActive: (tab) => host.active === tab,
    isShown: (tab) => host.active === tab,
    inSight: (tab) => host.active === tab,
    runInFrame: (frame, _world, code, gesture) => frame.executeJavaScript(code, gesture),
    indexOf: (tab) => host.tabs.indexOf(tab),
    addTab: (options) => ({ ...options, page: new FakePage() }),
    removeTab: (tab) => { host.tabs.splice(host.tabs.indexOf(tab), 1); host.removed.push(tab) },
    sync: () => { host.syncs++ },
    show: (tab, focus = true) => host.shown.push({ tab, focus }),
    reveal: () => {},
    mayTakeFocus: () => true,
    focusToolbar: () => {},
    newView(webContents) {
      const page = webContents ?? new FakePage()
      page.navigationHistory.failRestore = host.failRestore
      host.pages.push(page)
      let visible = false
      return { webContents: page, setVisible: (on) => { visible = on }, getVisible: () => visible }
    },
    addView: () => {},
    removeView: () => {},
    pagePressed: () => {},
    pageReleased: () => {},
    contextMenu: () => {},
    popup: () => {},
    fillListKey: () => false,
    hideFillListOf: () => {},
    pageEnteredFullScreen: () => {},
    pageLeftFullScreen: () => {},
    closePopup: () => {},
    asksToShare: () => false,
    zoomOf: () => host.profile.settings.defaultZoom,
    ownZoom: () => false,
    changeZoom: () => {},
    recordVisit(url, title) {
      const visit = { url, title, time: Date.now() + host.visits.length }
      host.visits.push(visit)
      return visit
    },
    takeBack: (visit) => host.takenBack.push(visit),
    retitle: () => {},
    addIcons: () => {},
    savesPasswords: () => host.profile.settings.savePasswords && !isPrivate,
    encrypt: (password) => `secret:${password}`,
    decrypt: (secret) => secret.slice('secret:'.length),
    setPasswords(next) { host.profile.passwords = next; return true },
    savesAutofill: () => ({ address: !isPrivate, card: !isPrivate }),
    setAutofill(next) { host.profile.autofill = next; return true },
    warn: () => {},
    leave: true,
    confirmLeave: () => host.leave,
    quitCancelled: false,
    cancelQuit: () => { host.quitCancelled = true },
  }
  return host
}

// A tab in `host`, opened as addTab would, the active one if it is the first.
function openTab(host, options = {}) {
  const tab = new Tab(host, { started: Boolean(options.url || options.webContents || options.history), newTabPage: options.newTabPage })
  host.tabs.push(tab)
  host.active ??= tab
  tab.open(options)
  return tab
}

// Lets the page's answers (executeJavaScript) arrive.
const settled = () => new Promise((resolve) => setImmediate(resolve))

test('a page that commits and loads is a visit, with its title', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://example.com/' })
  const [page] = host.pages
  assert.deepEqual(page.loads, ['https://example.com/'])
  page.visit('https://example.com/', 'Example')
  assert.equal(tab.url, 'https://example.com/')
  assert.equal(tab.title, 'Example')
  assert.deepEqual(host.visits.map(({ url, title }) => ({ url, title })), [{ url: 'https://example.com/', title: 'Example' }])
  assert.equal(tab.visit, host.visits[0])
})

test('a new tab stays one through its page\'s own redirects, until the person leaves its page', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://start.test', newTabPage: true })
  const [page] = host.pages
  // Replacing its entry, as location.replace() does.
  const replace = (url) => { page.navigationHistory.index--; page.commit(url) }
  page.visit('https://start.test/', 'Start')
  replace('https://start.test/home')
  // Or adding an entry of its own, as a page routing itself as it starts does.
  page.visit('https://start.test/home#feed', 'Home', { initiator: {} })
  assert.equal(tab.newTabPage, true)
  // A click, then a page that replaces it: the person went somewhere.
  page.emit('input-event', {}, { type: 'mouseDown' })
  replace('https://example.com/')
  assert.equal(tab.newTabPage, false)
})

test('a private window records no visits', () => {
  const host = fakeHost({ isPrivate: true })
  openTab(host, { url: 'https://example.com/' })
  host.pages[0].visit('https://example.com/', 'Example')
  assert.deepEqual(host.visits, [])
})

test('a page that redirects by itself takes back the visit it replaced', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://example.com/' })
  const [page] = host.pages
  page.visit('https://example.com/', 'Example')
  // The page moves on with no click: a redirect, which replaces it in History.
  page.visit('https://example.com/next', 'Next', { initiator: {} })
  assert.deepEqual(host.takenBack.map((visit) => visit.url), ['https://example.com/'])
  assert.equal(tab.visit.url, 'https://example.com/next')
})

test('a restored tab is not a visit, and loads its page if restoring fails', async () => {
  const host = fakeHost()
  const history = { entries: [{ url: 'https://a.test/', title: 'A' }, { url: 'https://b.test/', title: 'B' }], index: 1 }
  const tab = openTab(host, { history })
  const [page] = host.pages
  assert.equal(page.navigationHistory.restored, history)
  // Shown before it loads.
  assert.equal(tab.url, 'https://b.test/')
  assert.equal(tab.title, 'B')
  page.commit('https://b.test/', 'B')
  page.finish()
  assert.deepEqual(host.visits, [])

  const failing = fakeHost()
  failing.failRestore = true
  openTab(failing, { history })
  await settled()
  assert.deepEqual(failing.pages[0].loads, ['https://b.test/'])
})

test('a page that can\'t load shows why, and refuses what it asked', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://example.com/' })
  const [page] = host.pages
  page.visit('https://example.com/', 'Example')
  const answers = []
  tab.askPermission('https://example.com', ['notifications'], (allowed) => answers.push(allowed))
  assert.equal(tab.forToolbar().prompt.kinds[0], 'notifications')
  // A load stopped is no failure.
  page.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'https://example.com/other', true)
  assert.equal(tab.error, null)
  page.emit('did-fail-provisional-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://nowhere.test/', true)
  assert.deepEqual(tab.error, { kind: 'load', name: 'ERR_NAME_NOT_RESOLVED' })
  assert.equal(tab.url, 'https://nowhere.test/')
  assert.deepEqual(answers, [false])
  assert.equal(tab.forToolbar().error.action, 'Try again')
  assert.equal(host.shown.at(-1).tab, tab)
  // The next page clears it.
  page.visit('https://example.com/', 'Example')
  assert.equal(tab.error, null)
})

test('a crash shows the crash page; a clean exit doesn\'t', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://example.com/' })
  const [page] = host.pages
  page.visit('https://example.com/', 'Example')
  page.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
  assert.equal(tab.error, null)
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 })
  assert.equal(tab.error.kind, 'crash')
  assert.equal(tab.forToolbar().error.action, 'Reload')
})

test('an empty HTTP error page shows as an error', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://example.com/missing' })
  const [page] = host.pages
  page.answer = (code) => code.includes('decodedBodySize')
  page.visit('https://example.com/missing', '', { status: 404 })
  await settled()
  assert.deepEqual(tab.error, { kind: 'http', status: 404 })
})

test('stopping before the first page goes back to the search box', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://slow.test/' })
  const [page] = host.pages
  page.emit('did-start-loading')
  page.emit('did-start-navigation', { url: 'https://slow.test/', isMainFrame: true, isSameDocument: false })
  tab.stop()
  assert.equal(tab.started, false)
  assert.equal(tab.pendingUrl, undefined)
})

test('a tab closed before its first page commits keeps the address it was opening', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://slow.test/' })
  host.pages[0].emit('did-start-navigation', { url: 'https://slow.test/', isMainFrame: true, isSameDocument: false })
  assert.deepEqual(tab.saveHistory(), { entries: [{ url: 'https://slow.test/', title: '' }], index: 0 })
})

test('with Save history off, a tab is reopened next launch only on its page', () => {
  const host = fakeHost({ settings: { saveHistory: false } })
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  page.visit('https://b.test/', 'B')
  assert.equal(tab.saveHistory(), null)
  assert.deepEqual(tab.sessionHistory(), { entries: [{ url: 'https://b.test/', title: 'B' }], index: 0 })
})

test('a tab falls asleep with its history and muting, and wakes on the same page', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  page.visit('https://b.test/', 'B')
  page.muted = true
  await tab.sleep()
  assert.deepEqual(page.closed, { waitForBeforeUnload: true })
  page.destroy()
  assert.deepEqual(host.removed, [])
  assert.equal(tab.asleep.history.index, 1)
  const drawn = tab.forToolbar()
  assert.equal(drawn.asleep, true)
  assert.equal(drawn.canGoBack, true)
  assert.equal(drawn.audio, 'muted')
  tab.wake()
  const woken = host.pages[1]
  assert.equal(tab.page, woken)
  assert.equal(woken.muted, true)
  assert.deepEqual(woken.navigationHistory.restored.entries.map((entry) => entry.url), ['https://a.test/', 'https://b.test/'])
  // Waking is not a visit.
  woken.commit('https://b.test/', 'B')
  woken.finish()
  assert.equal(host.visits.length, 2)
})

test('a page that objects to being left stays awake, without asking', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  host.confirmLeave = () => assert.fail('asked')
  await tab.sleep()
  let prevented = false
  page.emit('will-prevent-unload', { preventDefault: () => { prevented = true } })
  assert.equal(prevented, false)
  assert.equal(tab.sleeping, null)
  assert.equal(tab.keepAwake, true)
})

// A page whose frames show `documents`, one per frame, sharing `screen`'s
// picture in picture window.
function withVideos(page, screen, ...elementsOfFrames) {
  page.mainFrame.framesInSubtree = elementsOfFrames.map((elements) => fakeFrame(new FakeDocument(screen, elements)))
  return page.mainFrame.framesInSubtree
}

test('a page with a video in picture in picture stays awake', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const screen = {}
  withVideos(page, screen, [new HTMLVideoElement({ playing: true })])
  assert.equal(await tab.togglePictureInPicture(), true)
  await tab.sleep()
  assert.equal(page.closed, null)
  assert.equal(tab.sleeping, undefined)
  screen.pip = null
  await tab.sleep()
  assert.deepEqual(page.closed, { waitForBeforeUnload: true })
})

test('Picture in Picture takes the best video of any frame in, with a click, and back out', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const screen = {}
  const playing = new HTMLVideoElement({ playing: true, width: 320, height: 180 })
  const [top, frame] = withVideos(page, screen, [new HTMLVideoElement({ width: 1280, height: 720 })], [playing])
  assert.equal(await tab.togglePictureInPicture(), true)
  assert.equal(screen.pip, playing)
  // Only entering counts as a click on the page.
  assert.deepEqual(frame.gestures, [false, false, true])
  assert.deepEqual(top.gestures, [false, false])
  assert.equal(await tab.togglePictureInPicture(), true)
  assert.equal(screen.pip, null)
  // A page with no video does nothing.
  withVideos(page, screen, [])
  assert.equal(await tab.togglePictureInPicture(), false)
})

test('a video that won\'t go in passes to the next best, in its frame or another', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const screen = {}
  const refused = new HTMLVideoElement({ playing: true })
  refused.requestPictureInPicture = () => Promise.reject(new Error('NotAllowedError'))
  const second = new HTMLVideoElement({ width: 320, height: 180 })
  const [top] = withVideos(page, screen, [refused, second], [new HTMLVideoElement({ width: 100, height: 50 })])
  assert.equal(await tab.togglePictureInPicture(), true)
  assert.equal(screen.pip, second)
  // A frame turned off is passed over altogether.
  screen.pip = null
  top.document.refuses = true
  assert.equal(await tab.togglePictureInPicture(), true)
  assert.equal(screen.pip.width, 100)
  // An empty about:blank frame runs no preload, so isn't asked.
  page.mainFrame.framesInSubtree = [fakeFrame(new FakeDocument(screen, [new HTMLVideoElement()]), 'about:blank')]
  page.mainFrame.framesInSubtree[0].executeJavaScript = () => assert.fail('asked')
  screen.pip = null
  assert.equal(await tab.togglePictureInPicture(), false)
})

// A tab playing a video in `host`, then left for another.
async function leaveVideo(host, video = new HTMLVideoElement({ playing: true })) {
  const tab = openTab(host, { url: 'https://a.test/' })
  const page = host.pages.at(-1)
  page.visit('https://a.test/', 'A')
  const screen = {}
  withVideos(page, screen, [video])
  page.emit('audio-state-changed', { audible: true })
  host.active = openTab(host, { url: 'https://b.test/' })
  await tab.leftSight()
  return { tab, page, screen, video }
}

test('a video playing with sound goes into picture in picture as its tab is left, and back on return', async () => {
  const host = fakeHost({ settings: { autoPictureInPicture: true } })
  const { tab, screen, video } = await leaveVideo(host)
  assert.equal(screen.pip, video)
  host.active = tab
  tab.cameIntoSight()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(screen.pip, null)
})

test('a tab shown again while its video goes in takes it back out', async () => {
  const host = fakeHost({ settings: { autoPictureInPicture: true } })
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const screen = {}
  withVideos(page, screen, [new HTMLVideoElement({ playing: true })])
  page.emit('audio-state-changed', { audible: true })
  host.active = openTab(host, { url: 'https://b.test/' })
  const leaving = tab.leftSight()
  host.active = tab
  tab.cameIntoSight()
  await leaving
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(screen.pip, null)
})

test('leaving a tab leaves its video alone unless Settings says, it plays with sound, and is not in already', async () => {
  const off = await leaveVideo(fakeHost({ settings: { autoPictureInPicture: false } }))
  assert.equal(off.screen.pip, undefined)
  const muted = await leaveVideo(fakeHost({ settings: { autoPictureInPicture: true } }), new HTMLVideoElement({ playing: true, muted: true }))
  assert.equal(muted.screen.pip, undefined)
  const paused = await leaveVideo(fakeHost({ settings: { autoPictureInPicture: true } }), new HTMLVideoElement())
  assert.equal(paused.screen.pip, undefined)

  // Put in by hand, it stays when the tab is shown again.
  const host = fakeHost({ settings: { autoPictureInPicture: true } })
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const screen = {}
  const [video] = withVideos(page, screen, [new HTMLVideoElement({ playing: true })])[0].document.elements
  page.emit('audio-state-changed', { audible: true })
  await tab.togglePictureInPicture()
  host.active = openTab(host, { url: 'https://b.test/' })
  await tab.leftSight()
  host.active = tab
  tab.cameIntoSight()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(screen.pip, video)
})

test('staying on a page that objects to closing cancels the close and the quit', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  host.leave = false
  tab.close()
  assert.equal(tab.closedByUser, true)
  page.emit('will-prevent-unload', { preventDefault: () => assert.fail('left') })
  assert.equal(tab.closedByUser, undefined)
  assert.equal(host.quitCancelled, true)
  // Leaving closes it, and only then is it removed.
  host.leave = true
  tab.close()
  page.destroy()
  assert.deepEqual(host.removed, [tab])
})

test('a step asked for before Find\'s first answer goes once it comes', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  tab.openFind()
  tab.findText('needle')
  tab.findAgain(true)
  assert.equal(page.finds.length, 1)
  assert.equal(tab.find.queued, true)
  page.emit('found-in-page', {}, { requestId: 1, matches: 3, activeMatchOrdinal: 1 })
  assert.deepEqual(page.finds.map(({ text, findNext }) => ({ text, findNext })), [{ text: 'needle', findNext: true }, { text: 'needle', findNext: false }])
  assert.deepEqual(tab.forToolbar().find, { text: 'needle', active: 1, matches: 3 })
  // Closing keeps the text for next time.
  tab.closeFind()
  assert.equal(tab.find, null)
  tab.openFind()
  assert.equal(tab.find.text, 'needle')
})

test('a page asking to sign in shows its address, and leaving refuses it', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  const [page] = host.pages
  page.visit('https://a.test/', 'A')
  const answers = []
  page.emit('did-start-navigation', { url: 'https://b.test/private', isMainFrame: true, isSameDocument: false })
  // A request from the page being left is refused at once.
  tab.askSignIn({ key: 'a', main: false, url: 'https://a.test/x', name: 'a.test' }, (...credentials) => answers.push(['old', ...credentials]))
  assert.deepEqual(answers, [['old']])
  tab.askSignIn({ key: 'b', main: true, url: 'https://b.test/private', name: 'b.test' }, (...credentials) => answers.push(['new', ...credentials]))
  const drawn = tab.forToolbar()
  assert.equal(drawn.url, 'https://b.test/private')
  assert.equal(drawn.title, '')
  assert.equal(drawn.signIn.main, true)
  tab.answerSignIn(drawn.signIn.id, { username: 'me', password: 'pw' })
  assert.deepEqual(answers, [['old'], ['new', 'me', 'pw']])
  assert.equal(tab.signInPage(), undefined)
})

test('a sign-in that worked is offered to be saved, and saving keeps it encrypted', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://site.test/login' })
  const [page] = host.pages
  page.visit('https://site.test/login', 'Sign in')
  tab.loginMessage('submitted', 'https://site.test', { username: 'me', password: 'pw', old: '' })
  // The page goes on to one with no password field, so it worked.
  page.answer = (code) => (code.includes('password') ? false : undefined)
  page.visit('https://site.test/home', 'Home', { initiator: {} })
  await settled()
  const { prompt } = tab.forToolbar()
  assert.equal(prompt.allow.text, 'Save')
  tab.answerPrompt(prompt.id, undefined, 'allow')
  assert.equal(tab.offer, null)
  assert.deepEqual(host.profile.passwords.logins.map(({ site, username, secret }) => ({ site, username, secret })), [{ site: 'https://site.test', username: 'me', secret: 'secret:pw' }])
})

test('a sign-in whose next page still asks for a password is not offered', async () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://site.test/login' })
  const [page] = host.pages
  page.visit('https://site.test/login', 'Sign in')
  tab.loginMessage('submitted', 'https://site.test', { username: 'me', password: 'wrong', old: '' })
  page.answer = (code) => code.includes('password')
  page.visit('https://site.test/login?failed', 'Sign in', { initiator: {} })
  await settled()
  assert.equal(tab.offer, null)
  assert.equal(tab.submitted, null)
})

test('a form sent with a new card is offered to be saved, its number encrypted', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://shop.test/pay' })
  host.pages[0].visit('https://shop.test/pay', 'Pay')
  const sent = { addresses: [{ name: 'Ana', 'street-address': '1 Main St', 'postal-code': '12345' }], card: { 'cc-number': '4242424242424242', 'cc-exp': '04/27' } }
  tab.autofillSubmitted('https://shop.test', sent)
  let { prompt } = tab.forToolbar()
  assert.equal(prompt.says, '— save card Visa •••• 4242?')
  assert.equal(prompt.block, null)
  tab.answerPrompt(prompt.id, undefined, 'allow')
  assert.deepEqual(host.profile.autofill.cards.map(({ last4, month, year, secret }) => [last4, month, year, secret]), [['4242', '04', '2027', 'secret:4242424242424242']])
  // The form's address comes next.
  ;({ prompt } = tab.forToolbar())
  assert.equal(prompt.says, '— save address 1 Main St?')
  // Dismissed, nothing is saved.
  tab.answerPrompt(prompt.id, undefined, null)
  assert.equal(tab.fillOffer, null)
  assert.equal(host.profile.autofill.addresses.length, 0)
})

test('a card sent from an insecure page is never offered, but its address is', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'http://shop.test/pay' })
  host.pages[0].visit('http://shop.test/pay', 'Pay')
  tab.autofillSubmitted('http://shop.test', { addresses: [{ 'street-address': '1 Main St', 'postal-code': '12345' }], card: { 'cc-number': '4242424242424242', 'cc-exp': '04/27' } })
  assert.equal(tab.fillOffer.kind, 'address')
  // Dismissing a card still offers the address after it.
  tab.autofillSubmitted('https://shop.test', { addresses: [{ 'street-address': '1 Main St', 'postal-code': '12345' }], card: { 'cc-number': '4242424242424242', 'cc-exp': '04/27' } })
  assert.equal(tab.fillOffer.kind, 'card')
  tab.answerPrompt(tab.fillOffer.id, undefined, null)
  assert.equal(tab.fillOffer.kind, 'address')
  assert.equal(host.profile.autofill.cards.length, 0)
})

test('an address offer saved meanwhile elsewhere is not saved twice', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://shop.test/' })
  host.pages[0].visit('https://shop.test/', 'Shop')
  const sent = { addresses: [{ 'street-address': '1 Main St', 'address-level2': 'Springfield' }], card: null }
  tab.autofillSubmitted('https://shop.test', sent)
  const { prompt } = tab.forToolbar()
  host.profile.autofill = { addresses: [{ id: 'x', name: '', organization: '', street: '1 Main St', city: 'Springfield', region: '', postal: '', country: '', phone: '', email: '' }], cards: [] }
  tab.answerPrompt(prompt.id, undefined, 'allow')
  assert.equal(host.profile.autofill.addresses.length, 1)
})

test('saving an address saves the one offered, never another sent with it', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://shop.test/' })
  host.pages[0].visit('https://shop.test/', 'Shop')
  tab.autofillSubmitted('https://shop.test', { addresses: [{ 'street-address': '1 Main St', 'postal-code': '1' }, { 'street-address': '2 Elm Rd', 'postal-code': '2' }], card: null })
  const { prompt } = tab.forToolbar()
  assert.equal(prompt.says, '— save address 1 Main St?')
  // Saved elsewhere meanwhile.
  host.profile.autofill = { addresses: [{ id: 'x', name: '', organization: '', street: '1 Main St', city: '', region: '', postal: '1', country: '', phone: '', email: '' }], cards: [] }
  tab.answerPrompt(prompt.id, undefined, 'allow')
  assert.deepEqual(host.profile.autofill.addresses.map((each) => each.street), ['1 Main St'])
})

test('nothing is offered when saving is off, and turning it off drops an offer', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://shop.test/' })
  host.pages[0].visit('https://shop.test/', 'Shop')
  const sent = { addresses: [], card: { 'cc-number': '4242424242424242', 'cc-exp': '04/27' } }
  tab.autofillSubmitted('https://shop.test', sent)
  assert.equal(tab.fillOffer.kind, 'card')
  tab.forgetAutofill({ address: true, card: false })
  assert.equal(tab.fillOffer, null)
  host.savesAutofill = () => ({ address: true, card: false })
  tab.autofillSubmitted('https://shop.test', sent)
  assert.equal(tab.fillOffer, null)
})

test('Allow saves a site\'s choice, which answers its waiting requests', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://site.test/' })
  host.pages[0].visit('https://site.test/', 'Site')
  const answers = []
  tab.askPermission('https://site.test', ['notifications'], (allowed) => answers.push(allowed))
  tab.askPermission('https://site.test', ['notifications'], (allowed) => answers.push(allowed))
  const { prompt } = tab.forToolbar()
  // An answer to what the row no longer shows is ignored.
  tab.answerPrompt(prompt.id, ['camera'], 'allow')
  assert.deepEqual(answers, [])
  tab.answerPrompt(prompt.id, prompt.kinds, 'allow')
  tab.settlePrompts()
  assert.deepEqual(answers, [true, true])
  assert.equal(tab.forToolbar().prompt, undefined)
})

test('a tab only sleeps once out of sight long enough, and not while asking', () => {
  const host = fakeHost()
  const tab = openTab(host, { url: 'https://a.test/' })
  host.pages[0].visit('https://a.test/', 'A')
  const later = tab.seen + 31 * 60_000
  assert.equal(tab.maySleep(later, 30, true), false)
  assert.equal(tab.maySleep(tab.seen + 60_000, 30, false), false)
  assert.equal(tab.maySleep(later, 30, false), true)
  tab.askPermission('https://a.test', ['notifications'], () => {})
  assert.equal(tab.maySleep(later, 30, false), false)
})

test('cleaning up after an agent closes its tab, unless the person may miss it', () => {
  const agent = { name: 'Claude Code', inputPage: null }
  const temporary = (prepare = () => {}) => {
    const host = fakeHost()
    const tab = openTab(host, { url: 'https://a.test/' })
    const [page] = host.pages
    tab.agent = agent
    page.visit('https://a.test/', 'A')
    prepare(tab, page, host)
    tab.agent = null
    tab.closeTemporary()
    return { tab, page, host }
  }
  const { tab, page, host } = temporary((_tab, page) => {
    // The agent's own click and key are not the person's.
    agent.inputPage = page
    page.emit('input-event', {}, { type: 'mouseDown' })
    page.emit('input-event', {}, { type: 'keyDown' })
    agent.inputPage = null
  })
  assert.deepEqual(page.closed, { waitForBeforeUnload: true })
  assert.ok(!tab.closedByUser, 'Not one to reopen')
  // Objecting, it stays, with nothing asked.
  host.confirmLeave = () => assert.fail('asked')
  page.emit('will-prevent-unload', { preventDefault: () => assert.fail('closed') })
  page.closed = null
  tab.closeTemporary()
  assert.equal(page.closed, null)
  // Typed in by the agent and sent, the next page holds nothing.
  assert.ok(temporary((tab, page) => { tab.edited = true; page.visit('https://a.test/next') }).page.closed)
  for (const [why, prepare] of Object.entries({
    clicked: (_tab, page) => page.emit('input-event', {}, { type: 'mouseDown' }),
    scrolled: (_tab, page) => page.emit('input-event', {}, { type: 'mouseWheel' }),
    'used, then on another page': (_tab, page) => { page.emit('input-event', {}, { type: 'keyDown' }); page.visit('https://a.test/next') },
    pinned: (tab) => { tab.pinned = true },
    edited: (tab) => { tab.edited = true },
    'editing a field': (tab) => { tab.preparingField = true },
    asking: (tab) => tab.askPermission('https://a.test', ['camera'], () => {}),
    audible: (_tab, page) => { page.isCurrentlyAudible = () => true },
    'full screen': (tab) => { tab.fullScreen = 'on' },
  })) assert.equal(temporary(prepare).page.closed, null, why)
})

test('zoom steps through the site\'s zoom, and a PDF zooms in its viewer', () => {
  const host = fakeHost()
  const changes = []
  host.changeZoom = (url, factor) => changes.push([url, factor])
  const tab = openTab(host, { url: 'https://a.test/' })
  host.pages[0].visit('https://a.test/', 'A')
  tab.zoomBy(1)
  tab.zoomBy(0)
  assert.equal(changes.length, 2)
  assert.ok(changes[0][1] > 1)
  assert.deepEqual(changes[1], ['https://a.test/', 1])
  tab.pdf = true
  tab.zoomBy(1)
  assert.equal(changes.length, 2)
})
