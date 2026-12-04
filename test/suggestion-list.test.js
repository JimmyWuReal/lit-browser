const test = require('node:test')
const assert = require('node:assert/strict')
const { createSuggestionList, SUGGESTION_ROW, SUGGESTIONS_PAD, SUGGESTIONS_FADE } = require('../src/suggestion-list')
const { fakeWindow, fakeOverlays } = require('./fake-window')

function listOf({ isPrivate = false, settings = {}, popup = null } = {}) {
  const win = fakeWindow()
  const { views, overlay } = fakeOverlays()
  const profile = {
    settings: { quickSearch: true, quickSearchPrefix: '!', addressSuggestions: true, ...settings },
    bookmarks: [{ id: 'b', title: 'Apples', url: 'https://apples.com/' }],
    visited: [{ url: 'https://apricots.com/', title: 'Apricots', time: 1 }],
  }
  const did = []
  const list = createSuggestionList({
    win, profile, isPrivate, overlay,
    popupOpen: () => popup,
    active: () => ({ id: 1 }),
    show: (tab) => did.push(['show', tab.id]),
    navigate: (url) => did.push(['navigate', url]),
  })
  return { list, win, views, did }
}
const at = { x: 100, y: 40, width: 400 }

test('typing lists bookmarks and history, in a view sized to them', () => {
  const { list, win, views } = listOf()
  const items = list.suggest('ap', at)
  assert.deepEqual(items.map((item) => item.url), ['https://apples.com/', 'https://apricots.com/'])
  const view = views.suggestions
  assert.deepEqual(view.bounds, { x: 100, y: 40, width: 400, height: 2 * SUGGESTION_ROW + 2 * SUGGESTIONS_PAD })
  assert.equal(view.visible, true)
  assert.deepEqual(win.added, [view])
  assert.equal(view.webContents.last('suggestions-show')[0].text, 'ap')
})

test('a private window suggests bookmarks only, and nothing shows while a popup is open', () => {
  assert.deepEqual(listOf({ isPrivate: true }).list.suggest('ap', at).map((item) => item.url), ['https://apples.com/'])
  assert.deepEqual(listOf({ popup: 'settings' }).list.suggest('ap', at), [])
  assert.deepEqual(listOf({ settings: { addressSuggestions: false } }).list.suggest('ap', at), [])
  assert.deepEqual(listOf().list.suggest('ap', { x: 'left' }), [])
})

test('a half-typed quick search shortcut lists its sites, and picking one makes it a chip', () => {
  const { list, win, views, did } = listOf()
  const items = list.suggest('!yt', at)
  assert.equal(items[0].kind, 'site')
  assert.equal(items[0].shortcut, '!yt')
  const { generation } = views.suggestions.webContents.last('suggestions-show')[0]
  list.pickSuggestion(0, generation)
  assert.deepEqual(did, [])
  assert.deepEqual(win.webContents.last('quick-search-pick'), [{ id: 'youtube', alias: 'yt' }])
})

test('a click counts only on the list it was on, even as the list fades', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { list, views, did } = listOf()
  list.suggest('ap', at)
  const { generation } = views.suggestions.webContents.last('suggestions-show')[0]
  list.suggest('apr', at)
  // A click on the list as it was.
  list.pickSuggestion(0, generation)
  assert.deepEqual(did, [])
  // The address field losing focus to the click: the list fades, and the
  // click still counts.
  const now = views.suggestions.webContents.last('suggestions-show')[0].generation
  list.hideSuggestions(true)
  list.pickSuggestion(0, now)
  assert.deepEqual(did, [['navigate', 'https://apricots.com/']])
  t.mock.timers.tick(SUGGESTIONS_FADE)
  assert.equal(views.suggestions.visible, false)
})

test('a list closed otherwise takes no more clicks, and gives back focus it took', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { list, views, did } = listOf()
  list.suggest('ap', at)
  const { generation } = views.suggestions.webContents.last('suggestions-show')[0]
  views.suggestions.webContents.focused = true
  list.hideSuggestions()
  list.pickSuggestion(0, generation)
  t.mock.timers.tick(SUGGESTIONS_FADE)
  assert.deepEqual(did, [['show', 1]])
  list.closeSuggestions()
  assert.equal(views.suggestions.webContents.closed, true)
})
