const test = require('node:test')
const assert = require('node:assert/strict')
const share = require('../src/import')
const bookmarkStore = require('../src/bookmarks')
const historyStore = require('../src/history')

const NOW = Date.UTC(2026, 10, 28)
const DAY = 24 * 60 * 60 * 1000

test('flatten keeps the bar\'s pages, makes a folder of each of its folders and each other place, however deep', () => {
  const page = (title, url) => ({ title, url })
  const items = share.flatten([
    page('A', 'https://a.com'),
    { title: 'Work', children: [page('B', 'https://b.com/'), { title: 'Deep', children: [page('C', 'https://c.com/x')] }, page('Script', 'javascript:alert(1)')] },
    { title: 'Empty', children: [{ title: 'Also empty', children: [] }] },
    page(undefined, 'https://untitled.com/'),
    page('Broken', null),
  ], [
    { title: 'Other bookmarks', children: [page('D', 'https://d.com/')] },
    { title: 'Mobile bookmarks', children: [] },
    null,
  ])
  assert.deepEqual(items, [
    { title: 'A', url: 'https://a.com/' },
    { title: 'Work', items: [{ title: 'B', url: 'https://b.com/' }, { title: 'C', url: 'https://c.com/x' }] },
    { title: '', url: 'https://untitled.com/' },
    { title: 'Other bookmarks', items: [{ title: 'D', url: 'https://d.com/' }] },
  ])
})

test('listSources lists each browser\'s profiles, the browser used last first', () => {
  const browser = (id, profiles, used = {}) => ({ id, profiles: () => profiles, used: (profile) => used[profile] ?? 0 })
  const chrome = browser('chrome', [{ id: 'Default', name: 'Me' }, { id: 'Profile 1', name: 'Work' }], { Default: 10, 'Profile 1': 30 })
  const firefox = browser('firefox', [{ id: 'x.default', name: 'default' }], { 'x.default': 20 })
  const safari = browser('safari', [{ id: 'Default', name: 'Safari', denied: true }], { Default: 99 })
  const broken = { id: 'broken', profiles: () => { throw new Error('no') } }
  const none = browser('none', [])
  const found = share.listSources([firefox, safari, broken, chrome, none])
  assert.deepEqual(found.map((each) => [each.browser.id, each.id, each.used, Boolean(each.denied)]), [
    ['chrome', 'Default', 10, false],
    ['chrome', 'Profile 1', 30, false],
    ['firefox', 'x.default', 20, false],
    // Never asked when it was used: macOS keeps Lit out.
    ['safari', 'Default', 0, true],
  ])
  assert.deepEqual(share.listSources([]), [])
})

test('mergeLogins decrypts with the browser\'s function, and keeps only web sites never to save on', () => {
  const store = { logins: [], never: [] }
  const imported = { logins: [{ site: 'https://a.com', username: 'me', copies: ['bad', 'good'] }], never: ['https://n.com/path', 'about:blank'] }
  const result = share.mergeLogins(store, imported, (copy) => (copy === 'good' ? 'secret' : null), (password) => `lit:${password}`)
  assert.deepEqual(result.store.logins.map(({ site, username, secret }) => [site, username, secret]), [['https://a.com', 'me', 'lit:secret']])
  assert.deepEqual(result.store.never, ['https://n.com'])
  assert.equal(result.added, 1)
})

test('addLogin keeps one login per site and username, with each copy', () => {
  const logins = []
  share.addLogin(logins, 'https://a.com/login', 'me', 'one')
  share.addLogin(logins, 'https://a.com/other', 'me', 'two')
  share.addLogin(logins, 'https://a.com/', '', 'three')
  share.addLogin(logins, 'ftp://a.com/', 'me', 'x')
  share.addLogin(logins, 'https://b.com/', 'me', null)
  share.addLogin(logins, 'https://b.com/', 'x'.repeat(2000), 'x')
  assert.deepEqual(logins, [
    { site: 'https://a.com', username: 'me', copies: ['one', 'two'] },
    { site: 'https://a.com', username: '', copies: ['three'] },
  ])
})

test('mergeBookmarks adds to the bar and to folders by name, skipping what is there', () => {
  let list = [bookmarkStore.page({ title: 'A', url: 'https://a.com/' }), bookmarkStore.folder('Work')]
  list = bookmarkStore.add(list, bookmarkStore.page({ title: 'B', url: 'https://b.com/' }), list[1].id)
  const imported = [
    { title: 'A again', url: 'https://a.com/' },
    { title: 'E', url: 'https://e.com/' },
    { title: 'Work', items: [{ title: 'B', url: 'https://b.com/' }, { title: 'A', url: 'https://a.com/' }] },
    { title: 'Other bookmarks', items: [{ title: 'D', url: 'https://d.com/' }] },
  ]
  const { list: merged, added } = share.mergeBookmarks(list, imported)
  assert.equal(added, 3)
  const shape = (items) => items.map((item) => (item.items ? { title: item.title, items: shape(item.items) } : item.url))
  assert.deepEqual(shape(merged), [
    'https://a.com/',
    { title: 'Work', items: ['https://b.com/', 'https://a.com/'] },
    'https://e.com/',
    { title: 'Other bookmarks', items: ['https://d.com/'] },
  ])
  // Again, nothing new.
  const again = share.mergeBookmarks(merged, imported)
  assert.equal(again.added, 0)
  assert.equal(again.list, merged)
})

test('since: a range’s oldest time, 0 for all', () => {
  assert.equal(share.since('week', NOW), NOW - 7 * DAY)
  assert.equal(share.since('quarter', NOW), NOW - 90 * DAY)
  assert.equal(share.since('all', NOW), 0)
})

test('mergeHistory keeps the later visit and a title, within the limit', () => {
  const entries = [
    { url: 'https://both.com/', title: 'Lit title', time: 50 },
    { url: 'https://lit.com/', title: 'Lit', time: 40 },
    { url: 'https://untitled.com/', title: '', time: 10 },
  ]
  const imported = [
    { url: 'https://chrome.com/', title: 'Chrome', time: 60 },
    { url: 'https://both.com/', title: 'Chrome title', time: 20 },
    { url: 'https://untitled.com/', title: 'Found', time: 5 },
    { url: 'javascript:void(0)', title: '', time: 70 },
  ]
  const { entries: merged, added } = share.mergeHistory(entries, imported)
  assert.equal(added, 1)
  assert.deepEqual(merged, [
    { url: 'https://chrome.com/', title: 'Chrome', time: 60 },
    { url: 'https://both.com/', title: 'Lit title', time: 50 },
    { url: 'https://lit.com/', title: 'Lit', time: 40 },
    { url: 'https://untitled.com/', title: 'Found', time: 10 },
  ])
  // A later visit in Chrome moves Lit's entry up.
  assert.deepEqual(share.mergeHistory(entries, [{ url: 'https://lit.com/', title: '', time: 99 }]).entries[0], { url: 'https://lit.com/', title: 'Lit', time: 99 })
})

test('mergeHistory never pushes out Lit’s own pages: new ones fill only the room left', () => {
  const full = Array.from({ length: historyStore.LIMIT }, (_, i) => ({ url: `https://lit.com/${i}`, title: '', time: 1000 + i }))
  const imported = [{ url: 'https://new.com/', title: '', time: 99999 }, { url: 'https://lit.com/0', title: 'Zero', time: 99998 }]
  const { entries: merged, added } = share.mergeHistory(full, imported)
  assert.equal(added, 0)
  assert.equal(merged.length, historyStore.LIMIT)
  // A page in both still takes Chrome's later visit.
  assert.deepEqual(merged[0], { url: 'https://lit.com/0', title: 'Zero', time: 99998 })
  // Room for two: the newest two new pages come.
  const most = full.slice(2)
  const newer = [1, 2, 3].map((i) => ({ url: `https://new.com/${i}`, title: '', time: 100 * i }))
  const next = share.mergeHistory(most, newer)
  assert.equal(next.added, 2)
  assert.equal(next.entries.length, historyStore.LIMIT)
  assert.deepEqual(next.entries.filter((entry) => entry.url.startsWith('https://new.com/')).map((entry) => entry.url), ['https://new.com/3', 'https://new.com/2'])
  assert.ok(most.every((entry) => next.entries.some((each) => each.url === entry.url)))
})

