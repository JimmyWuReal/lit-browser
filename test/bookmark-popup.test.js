const test = require('node:test')
const assert = require('node:assert/strict')
const bookmarkStore = require('../src/bookmarks')
const tileStore = require('../src/tiles')
const { createBookmarkPopup } = require('../src/bookmark-popup')
const { fakeWindow, FakeView } = require('./fake-window')

// A window's bookmarks popup, with its profile's bookmarks and shortcuts
// saved in memory, and a tab on `url`.
function popupOf({ isPrivate = false, url = 'https://a.com/page', bookmarks = [], tiles = [] } = {}) {
  const win = fakeWindow()
  const profile = { bookmarks, tiles, settings: { switchToNewTabs: false } }
  const tab = { id: 1, started: true, url, title: 'Page A', favicon: '', signInPage: () => null }
  const tabs = [tab]
  const state = { open: null }
  const did = []
  const save = (key) => (each, next) => { each[key] = next; return true }
  // changeBookmarks and changeTiles take the window too, to warn in.
  const change = (key) => (each, _win, next) => save(key)(each, next)
  const popups = { bookmarks: new FakeView('bookmarks') }
  const bookmarkPopup = createBookmarkPopup({
    win, ses: {}, profile, isPrivate, tabs, popups,
    active: () => tab,
    popupOpen: () => state.open,
    openPopup: (name) => { state.open = name; did.push(['openPopup', name]) },
    closePopup: () => { state.open = null; did.push(['closePopup']) },
    navigate: (to) => did.push(['navigate', to]),
    addTab: (options) => { did.push(['addTab', options]); return { page: {} } },
    popup: (items, run) => { state.menu = { items, run } },
    createWindow: (options) => did.push(['createWindow', options]),
    underStar: () => ({ x: 1000, y: 82 }),
    changeSetting: (_profile, key, value) => did.push(['changeSetting', key, value]),
    toggleBookmarkBar: () => did.push(['toggleBookmarkBar']),
    setBookmarks: save('bookmarks'),
    setTiles: save('tiles'),
    changeBookmarks: change('bookmarks'),
    changeTiles: change('tiles'),
    addIcon: () => {},
    findTileIcon: async () => {},
  })
  return { popup: bookmarkPopup, profile, tab, state, did, popups }
}

test('the star bookmarks the page and opens its form; a page bookmarked opens that', () => {
  const { popup, profile, state } = popupOf()
  popup.bookmarkPage()
  assert.deepEqual(profile.bookmarks.map((item) => [item.title, item.url]), [['Page A', 'https://a.com/page']])
  assert.equal(state.open, 'bookmarks')
  const form = popup.bookmarksState()
  assert.deepEqual([form.kind, form.heading, form.at, form.id], ['form', 'Bookmark added', { x: 1000, y: 82 }, profile.bookmarks[0].id])
  popup.bookmarkPage()
  assert.equal(profile.bookmarks.length, 1)
  assert.equal(popup.bookmarksState().heading, 'Edit bookmark')
})

test('the form checks what it is given before saving', () => {
  const { popup, profile, state, did } = popupOf()
  // Nothing saves while the form isn't open.
  assert.deepEqual(popup.saveBookmark({ title: 'A', url: 'a.com' }), {})
  popup.showBookmarkMenu(null, { x: 1, y: 2 })
  state.menu.run('addFolder')
  assert.deepEqual(popup.saveBookmark({ title: '  ' }), { error: 'Give the folder a name.' })
  assert.deepEqual(popup.saveBookmark({ title: 'Reading' }), {})
  const folder = profile.bookmarks[0]
  assert.equal(bookmarkStore.isFolder(folder), true)
  assert.equal(state.open, null)
  state.menu.run('addPage')
  assert.equal(popup.bookmarksState().values.url, 'https://a.com/page')
  assert.deepEqual(popup.saveBookmark({ title: 'B', url: 'javascript:alert(1)' }), { error: 'Enter a web address.' })
  assert.deepEqual(popup.saveBookmark({ title: 'B', url: 'b.com', folderId: folder.id }), {})
  assert.deepEqual(bookmarkStore.get(profile.bookmarks, folder.id).items.map((item) => item.url), ['https://b.com/'])
  assert.deepEqual(did.filter(([name]) => name === 'closePopup').length, 2)
})

test('an edit of a bookmark removed meanwhile says so; another address drops its icon', () => {
  const kept = { ...bookmarkStore.page({ title: 'A', url: 'https://a.com/' }), icon: 'data:a' }
  const gone = bookmarkStore.page({ title: 'G', url: 'https://g.com/' })
  const { popup, profile, state } = popupOf({ bookmarks: [kept, gone] })
  popup.showBookmarkMenu(gone.id, { x: 0, y: 0 })
  state.menu.run('edit')
  profile.bookmarks = [kept]
  assert.deepEqual(popup.saveBookmark({ title: 'G', url: 'g.com' }), { error: 'This bookmark was removed.' })
  popup.showBookmarkMenu(kept.id, { x: 0, y: 0 })
  state.menu.run('edit')
  popup.saveBookmark({ title: 'A', url: 'https://a.com/' })
  assert.equal(profile.bookmarks[0].icon, 'data:a')
  state.menu.run('edit')
  popup.saveBookmark({ title: 'A', url: 'https://a.org/' })
  assert.deepEqual([profile.bookmarks[0].url, profile.bookmarks[0].icon], ['https://a.org/', ''])
})

test('a folder’s Open All opens its pages next to the tab, in order', () => {
  const folder = { ...bookmarkStore.folder('Daily'), items: [bookmarkStore.page({ title: 'A', url: 'https://a.com/' }), bookmarkStore.page({ title: 'B', url: 'https://b.com/' })] }
  const { popup, state, did } = popupOf({ bookmarks: [folder] })
  popup.showBookmarkMenu(folder.id, { x: 0, y: 0 })
  state.menu.run('openAll')
  assert.deepEqual(did.filter(([name]) => name === 'addTab').map(([, options]) => [options.url, options.index, options.background]), [['https://a.com/', 1, true], ['https://b.com/', 2, true]])
})

test('an open list follows the bookmarks, and closes when its folder goes', () => {
  const folder = { ...bookmarkStore.folder('Daily'), items: [bookmarkStore.page({ title: 'A', url: 'https://a.com/' })] }
  const { popup, profile, state, popups } = popupOf({ bookmarks: [folder] })
  popup.listBookmarks({ at: { x: 0, y: 0 }, folderId: folder.id })
  assert.equal(popup.bookmarksState().title, 'Daily')
  profile.bookmarks = [{ ...folder, title: 'Every day' }]
  popup.bookmarkListChanged()
  assert.equal(popups.bookmarks.webContents.last('bookmarks-changed')[0].title, 'Every day')
  profile.bookmarks = []
  popup.bookmarkListChanged()
  assert.equal(state.open, null)
})

test('shortcuts: one per address, as many as there is room for, and none in a private window', () => {
  const { popup, profile } = popupOf()
  popup.addTile({ x: 0, y: 0 })
  assert.deepEqual(popup.saveBookmark({ title: '', url: 'a.com' }), {})
  popup.addTile({ x: 0, y: 0 })
  assert.deepEqual(popup.saveBookmark({ title: '', url: 'https://a.com/' }), { error: 'There’s a shortcut to this address already.' })
  profile.tiles = Array.from({ length: tileStore.MAX }, (_, i) => bookmarkStore.page({ title: '', url: `https://${i}.com/` }))
  popup.addTile({ x: 0, y: 0 })
  assert.equal(popup.bookmarksState().tile, true)
  const full = popupOf({ tiles: profile.tiles })
  full.popup.addTile({ x: 0, y: 0 })
  assert.equal(full.state.open, null)
  const privately = popupOf({ isPrivate: true })
  privately.popup.addTile({ x: 0, y: 0 })
  assert.equal(privately.state.open, null)
})

test('the form’s Delete removes the shortcut it was editing', () => {
  const tile = bookmarkStore.page({ title: 'A', url: 'https://a.com/' })
  const { popup, profile, state } = popupOf({ tiles: [tile] })
  popup.showTileMenu(tile.id, { x: 0, y: 0 }, { x: 5, y: 5 })
  state.menu.run('edit')
  assert.deepEqual(popup.bookmarksState().at, { x: 5, y: 5 })
  popup.removeBookmark()
  assert.deepEqual(profile.tiles, [])
})
