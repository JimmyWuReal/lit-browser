const test = require('node:test')
const assert = require('node:assert/strict')
const { createSuggestionList, SUGGESTION_ROW, SUGGESTIONS_PAD, SUGGESTIONS_FADE } = require('../src/suggestion-list')
const { fakeWindow, fakeOverlays } = require('./fake-window')

// `answer` is what the search engine says to a suggestions request (or a
// function of the request's URL), as fetched through the session.
function listOf({ tabs = [], isPrivate = false, settings = {}, popup = null, answer = '[]' } = {}) {
  const win = fakeWindow()
  const { views, overlay } = fakeOverlays()
  const profile = {
    settings: { quickSearch: true, quickSearchPrefix: '!', addressSuggestions: true, tabSuggestions: true, searchSuggestions: true, searchEngine: 'google', ...settings },
    bookmarks: [{ id: 'b', title: 'Apples', url: 'https://apples.com/' }],
    visited: [{ url: 'https://apricots.com/', title: 'Apricots', time: 1 }],
  }
  const did = []
  const fetched = []
  const ses = {
    fetch: async (url, options) => {
      fetched.push({ url, options })
      return { ok: true, text: async () => (typeof answer === 'function' ? answer(url) : answer) }
    },
  }
  const list = createSuggestionList({
    win, ses, profile, isPrivate, overlay,
    popupOpen: () => popup,
    otherTabs: () => tabs,
    activate: (id) => did.push(['activate', id]),
    active: () => ({ id: 1 }),
    show: (tab) => did.push(['show', tab.id]),
    navigate: (url) => did.push(['navigate', url]),
    search: (text) => did.push(['search', text]),
  })
  return { list, win, views, did, fetched }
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

test('open tabs come first, replace duplicate pages and switch by id on click', () => {
  const tab = { id: 7, title: 'Apricots', url: 'https://apricots.com/' }
  const tabs = [tab, { ...tab, id: 8 }, { id: 9, title: 'Fruit', url: 'https://apples.com/' }]
  const { list, views, did } = listOf({ tabs })
  assert.deepEqual(list.suggest('ap', at), [{ ...tab, kind: 'tab' }, { ...tabs[2], kind: 'tab' }])
  list.pickSuggestion(0, views.suggestions.webContents.last('suggestions-show')[0].generation)
  assert.deepEqual(did, [['activate', 7]])
  assert.equal(list.suggest('apples', at)[0].id, 9)
})

test('tabs work without history, including in private windows, and can be turned off', () => {
  const tabs = [{ id: 3, url: 'https://fruit.test/', title: 'Apple' }]
  const items = listOf({ tabs, isPrivate: true }).list.suggest('ap', at)
  assert.deepEqual(items.map((item) => item.title), ['Apple', 'Apples'])
  assert.deepEqual(listOf({ tabs, settings: { addressSuggestions: false } }).list.suggest('ap', at), [items[0]])
  assert.deepEqual(listOf({ tabs, settings: { tabSuggestions: false } }).list.suggest('fruit', at), [])
})

test('a private window omits history, and nothing shows while a popup is open', () => {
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

// Lets the engine's answer arrive.
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('the engine’s searches are added after the pages, without cookies, and searched when picked', async () => {
  const { list, win, views, did, fetched } = listOf({ answer: '["ap", ["ap", "apple pie", "Apple Pie", "apricot jam"]]' })
  list.suggest('ap', at)
  const { generation } = views.suggestions.webContents.last('suggestions-show')[0]
  assert.equal(fetched.length, 1)
  assert.equal(fetched[0].options.credentials, 'omit')
  await settle()
  const shown = views.suggestions.webContents.last('suggestions-show')[0]
  assert.deepEqual(shown.items.slice(2), [{ kind: 'search', text: 'apple pie' }, { kind: 'search', text: 'apricot jam' }])
  // The same list, grown: a click on it still counts.
  assert.equal(shown.generation, generation)
  assert.equal(win.webContents.last('suggestions-grown')[0].items.length, 4)
  list.pickSuggestion(2, generation)
  assert.deepEqual(did, [['search', 'apple pie']])
})

test('no searches are asked for in a private window, for an address, or with the setting off', () => {
  for (const [options, text] of [[{ isPrivate: true }, 'ap'], [{}, 'example.com/a'], [{ settings: { searchSuggestions: false } }, 'ap']]) {
    const { list, fetched } = listOf(options)
    list.suggest(text, at)
    assert.deepEqual(fetched, [], text)
  }
})

test('an answer for text since changed, or a list since closed, is dropped', async () => {
  const { list, views, fetched } = listOf({ answer: (url) => `["", ["${decodeURIComponent(url.split('q=')[1].split('&')[0])} pie"]]` })
  list.suggest('ap', at)
  list.suggest('apr', at)
  assert.equal(fetched[0].options.signal.aborted, true)
  await settle()
  assert.deepEqual(views.suggestions.webContents.last('suggestions-show')[0].items.at(-1), { kind: 'search', text: 'apr pie' })
  list.suggest('apri', at)
  list.hideSuggestions()
  await settle()
  // The list for apri, sent before it closed, never grows.
  assert.deepEqual(views.suggestions.webContents.last('suggestions-show')[0].items.map((item) => item.url), ['https://apricots.com/'])
})
