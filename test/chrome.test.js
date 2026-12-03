const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const chrome = require('../src/chrome')
const share = require('../src/import')

const EPOCH = 11644473600000
const toChrome = (ms) => (ms + EPOCH) * 1000
const NOW = Date.UTC(2026, 10, 28)
const DAY = 24 * 60 * 60 * 1000

function fakeChrome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-chrome-test-'))
  test.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function makeHistory(folder, rows) {
  const db = new DatabaseSync(path.join(folder, 'History'))
  db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, visit_count INTEGER DEFAULT 0, typed_count INTEGER DEFAULT 0, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0)')
  const insert = db.prepare('INSERT INTO urls (url, title, last_visit_time, hidden) VALUES (?, ?, ?, ?)')
  for (const { url, title = '', time, hidden = 0 } of rows) insert.run(url, title, BigInt(toChrome(time)), hidden)
  db.close()
}

const SECRET = 'chrome-safe-storage-password'
const KEY = chrome.deriveKey(SECRET)
function encrypt(password) {
  const cipher = crypto.createCipheriv('aes-128-cbc', KEY, Buffer.alloc(16, ' '))
  return Buffer.concat([Buffer.from('v10'), cipher.update(password, 'utf8'), cipher.final()])
}

function makeLogins(folder, file, rows) {
  const db = new DatabaseSync(path.join(folder, file))
  db.exec('CREATE TABLE logins (origin_url VARCHAR NOT NULL, username_value VARCHAR, password_value BLOB, blacklisted_by_user INTEGER NOT NULL, scheme INTEGER NOT NULL)')
  const insert = db.prepare('INSERT INTO logins VALUES (?, ?, ?, ?, ?)')
  for (const { url, username = '', password = null, never = 0, scheme = 0 } of rows) insert.run(url, username, password, never, scheme)
  db.close()
}

test('profiles: Chrome’s own folders with data, named from Local State', () => {
  const root = fakeChrome()
  for (const id of ['Default', 'Profile 10', 'Profile 2', 'Empty', 'System Profile', 'Profile 3']) fs.mkdirSync(path.join(root, id))
  for (const id of ['Default', 'Profile 10', 'Profile 2', 'System Profile']) fs.writeFileSync(path.join(root, id, 'Bookmarks'), '{}')
  fs.writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Me' }, 'Profile 2': { name: '  Work ' }, 'Profile 10': { name: '' } } } }))
  assert.deepEqual(chrome.profiles(root), [
    { id: 'Default', name: 'Me' },
    { id: 'Profile 2', name: 'Work' },
    { id: 'Profile 10', name: 'Profile 10' },
  ])
})

test('profiles: names two profiles share get their folders', () => {
  const root = fakeChrome()
  for (const id of ['Default', 'Profile 1', 'Profile 2']) {
    fs.mkdirSync(path.join(root, id))
    fs.writeFileSync(path.join(root, id, 'Bookmarks'), '{}')
  }
  fs.writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Me' }, 'Profile 1': { name: 'Me' }, 'Profile 2': { name: 'Work' } } } }))
  assert.deepEqual(chrome.profiles(root).map((profile) => profile.name), ['Me (Default)', 'Me (Profile 1)', 'Work'])
})

test('profiles: none without Chrome, folder names without Local State', () => {
  assert.deepEqual(chrome.profiles(path.join(os.tmpdir(), 'no-such-chrome')), [])
  const root = fakeChrome()
  fs.mkdirSync(path.join(root, 'Default'))
  fs.writeFileSync(path.join(root, 'Default', 'History'), '')
  assert.deepEqual(chrome.profiles(root), [{ id: 'Default', name: 'Default' }])
})

test('profiles: Chromium’s name for a profile no one named is its folder', () => {
  const root = fakeChrome()
  for (const id of ['Default', 'Profile 1']) {
    fs.mkdirSync(path.join(root, id))
    fs.writeFileSync(path.join(root, id, 'History'), '')
  }
  fs.writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Your Chromium' }, 'Profile 1': { name: 'Person 1' } } } }))
  assert.deepEqual(chrome.profiles(root).map((profile) => profile.name), ['Default', 'Profile 1'])
})

test('profiles: older Opera’s profile in the root itself, unless a Default folder has data', () => {
  const root = fakeChrome()
  fs.writeFileSync(path.join(root, 'History'), '')
  fs.mkdirSync(path.join(root, 'Profile 2'))
  fs.writeFileSync(path.join(root, 'Profile 2', 'Bookmarks'), '{}')
  assert.deepEqual(chrome.profiles(root), [{ id: '', name: 'Default' }, { id: 'Profile 2', name: 'Profile 2' }])
  fs.mkdirSync(path.join(root, 'Default'))
  fs.writeFileSync(path.join(root, 'Default', 'History'), '')
  assert.deepEqual(chrome.profiles(root).map((profile) => profile.id), ['Default', 'Profile 2'])
})

test('isProfileId refuses anything but Chrome’s profile folders', () => {
  for (const id of ['Default', 'Profile 1', 'Profile 23']) assert.ok(chrome.isProfileId(id), id)
  for (const id of ['../Default', 'Profile 1/..', 'Guest Profile', '', null]) assert.ok(!chrome.isProfileId(id), String(id))
})

test('readBookmarks flattens folders into Lit’s one level', () => {
  const folder = fakeChrome()
  const url = (name, address) => ({ type: 'url', name, url: address })
  const dir = (name, children) => ({ type: 'folder', name, children })
  fs.writeFileSync(path.join(folder, 'Bookmarks'), JSON.stringify({
    roots: {
      bookmark_bar: dir('Bookmarks bar', [
        url('A', 'https://a.com/'),
        dir('Work', [url('B', 'https://b.com'), dir('Deep', [url('C', 'https://c.com/x')]), url('Script', 'javascript:alert(1)')]),
        dir('Empty', [dir('Also empty', [])]),
        url('Settings', 'chrome://settings'),
      ]),
      other: dir('Other bookmarks', [url('D', 'https://d.com/')]),
      synced: dir('Mobile bookmarks', []),
    },
  }))
  assert.deepEqual(chrome.readBookmarks(folder), [
    { title: 'A', url: 'https://a.com/' },
    { title: 'Work', items: [{ title: 'B', url: 'https://b.com/' }, { title: 'C', url: 'https://c.com/x' }] },
    { title: 'Other bookmarks', items: [{ title: 'D', url: 'https://d.com/' }] },
  ])
  assert.equal(share.countBookmarks(chrome.readBookmarks(folder)), 4)
})

test('readBookmarks reads the Google account’s bookmarks first, and counts each once', () => {
  const folder = fakeChrome()
  const roots = (bar, other = []) => JSON.stringify({ roots: { bookmark_bar: { type: 'folder', children: bar }, other: { type: 'folder', children: other } } })
  fs.writeFileSync(path.join(folder, 'AccountBookmarks'), roots([{ type: 'url', name: 'Account', url: 'https://account.com/' }, { type: 'url', name: 'Both', url: 'https://both.com/' }]))
  fs.writeFileSync(path.join(folder, 'Bookmarks'), roots([{ type: 'url', name: 'Both', url: 'https://both.com/' }], [{ type: 'url', name: 'Local', url: 'https://local.com/' }]))
  const items = chrome.readBookmarks(folder)
  assert.deepEqual(items.map((item) => item.url || item.title), ['https://account.com/', 'https://both.com/', 'https://both.com/', 'Other bookmarks'])
  assert.equal(share.countBookmarks(items), 3)
})

test('readBookmarks: none without a file, throws on a broken one', () => {
  const folder = fakeChrome()
  assert.deepEqual(chrome.readBookmarks(folder), [])
  fs.writeFileSync(path.join(folder, 'Bookmarks'), '{ not json')
  assert.throws(() => chrome.readBookmarks(folder))
})

test('readHistory reads pages since a time, newest first, from a copy', () => {
  const folder = fakeChrome()
  makeHistory(folder, [
    { url: 'https://old.com/', title: 'Old', time: NOW - 40 * DAY },
    { url: 'https://new.com/', title: 'New', time: NOW - DAY },
    { url: 'https://mid.com/', title: null, time: NOW - 10 * DAY },
    { url: 'https://frame.com/', time: NOW - DAY, hidden: 1 },
    { url: 'chrome://history/', time: NOW - DAY },
    { url: 'about:blank', time: NOW - DAY },
  ])
  assert.deepEqual(chrome.readHistory(folder, share.since('month', NOW)), [
    { url: 'https://new.com/', title: 'New', time: NOW - DAY },
    { url: 'https://mid.com/', title: '', time: NOW - 10 * DAY },
  ])
  assert.equal(chrome.readHistory(folder).length, 3)
  assert.deepEqual(chrome.countHistory(folder, NOW), { week: 1, month: 2, quarter: 3, all: 3 })
  // Nothing left behind.
  assert.ok(!fs.readdirSync(os.tmpdir()).some((name) => name.startsWith('lit-import-') && fs.existsSync(path.join(os.tmpdir(), name, 'db'))))
})

test('readHistory reads a copy while Chrome holds the file locked', () => {
  const folder = fakeChrome()
  makeHistory(folder, [{ url: 'https://a.com/', title: 'A', time: NOW - DAY }])
  // As a running Chrome does: an exclusive lock, kept after a write.
  const chromeOpen = new DatabaseSync(path.join(folder, 'History'))
  chromeOpen.exec('PRAGMA locking_mode = EXCLUSIVE; UPDATE urls SET title = title')
  try {
    assert.throws(() => new DatabaseSync(path.join(folder, 'History'), { readOnly: true }).prepare('SELECT 1 FROM urls').get(), /locked/)
    assert.deepEqual(chrome.readHistory(folder).map((entry) => entry.url), ['https://a.com/'])
  } finally {
    chromeOpen.close()
  }
})

test('readHistory and countHistory: nothing without a History file', () => {
  const folder = fakeChrome()
  assert.deepEqual(chrome.readHistory(folder), [])
  assert.deepEqual(chrome.countHistory(folder, NOW), { week: 0, month: 0, quarter: 0, all: 0 })
})

test('decrypt reads Chrome’s v10 passwords with its key', () => {
  assert.equal(chrome.decrypt(encrypt('hunter2 ✓'), KEY), 'hunter2 ✓')
  assert.equal(chrome.decrypt(encrypt('hunter2'), chrome.deriveKey('wrong')), null)
  assert.equal(chrome.decrypt(Buffer.from('v11whatever'), KEY), null)
})

test('readLogins reads both stores, the account’s first, without duplicates', () => {
  const folder = fakeChrome()
  makeLogins(folder, 'Login Data For Account', [
    { url: 'https://a.com/login', username: 'me', password: encrypt('account') },
  ])
  makeLogins(folder, 'Login Data', [
    { url: 'https://a.com/other', username: 'me', password: encrypt('local') },
    { url: 'https://a.com/', username: '', password: encrypt('nameless') },
    { url: 'http://b.com:8080/x', username: 'b', password: encrypt('b') },
    { url: 'https://basic.com/', username: 'x', password: encrypt('x'), scheme: 1 },
    { url: 'android://hash@com.app/', username: 'x', password: encrypt('x') },
    { url: 'https://federated.com/', username: 'x', password: null },
    { url: 'https://never.com/', never: 1 },
  ])
  const { logins, never } = chrome.readLogins(folder)
  assert.deepEqual(logins.map(({ site, username, copies }) => [site, username, ...copies.map((copy) => chrome.decrypt(copy, KEY))]), [
    ['https://a.com', 'me', 'account', 'local'],
    ['https://a.com', '', 'nameless'],
    ['http://b.com:8080', 'b', 'b'],
  ])
  assert.deepEqual(never, ['https://never.com'])
  assert.deepEqual(share.countLogins(chrome.readLogins(folder)), { logins: 3, never: 1 })
  assert.deepEqual(chrome.readLogins(fakeChrome()), { logins: [], never: [] })
})

test('mergeLogins re-encrypts new logins from a copy that reads, and keeps Lit’s own', () => {
  const hide = (text) => `lit:${text}`
  const store = { logins: [{ id: 'x', site: 'https://a.com', username: 'me', secret: hide('mine') }], never: [] }
  const imported = {
    logins: [
      { site: 'https://a.com', username: 'me', copies: [encrypt('theirs')] },
      { site: 'https://a.com', username: 'other', copies: [encrypt('other')] },
      { site: 'https://b.com', username: 'b', copies: [Buffer.from('v10garbage'), encrypt('local copy')] },
      { site: 'https://c.com', username: '', copies: [Buffer.from('v10garbage')] },
    ],
    never: ['https://never.com'],
  }
  const result = share.mergeLogins(store, imported, (copy) => chrome.decrypt(copy, KEY), hide)
  assert.equal(result.added, 2)
  assert.equal(result.unreadable, 1)
  assert.deepEqual(result.store.logins.map(({ site, username, secret }) => [site, username, secret]), [
    ['https://a.com', 'me', 'lit:mine'],
    ['https://a.com', 'other', 'lit:other'],
    ['https://b.com', 'b', 'lit:local copy'],
  ])
  assert.deepEqual(result.store.never, ['https://never.com'])
  // Only new logins need the key; never-save sites import without one.
  assert.deepEqual(share.newLogins(store, imported.logins).map(({ site, username }) => `${username}@${site}`), ['other@https://a.com', 'b@https://b.com', '@https://c.com'])
  assert.deepEqual(share.mergeLogins(store, { logins: [], never: imported.never }, null, hide), { store: { ...store, never: ['https://never.com'] }, added: 0, unreadable: 0 })
  assert.deepEqual(share.mergeLogins(store, imported, (copy) => chrome.decrypt(copy, KEY), () => null), { error: 'Couldn’t encrypt passwords with the Keychain.' })
})

// Arc's sidebar: [id, item…] lists, spaces and favorites owned by a profile.
function arcSidebar(items, spaces, favorites) {
  const file = path.join(fakeChrome(), 'StorableSidebar.json')
  fs.writeFileSync(file, JSON.stringify({
    sidebar: {
      containers: [{ global: {} }, {
        items: items.flatMap((item) => [item.id, item]),
        spaces: spaces.flatMap((space) => [space.id, space]),
        topAppsContainerIDs: favorites.flatMap(([owner, id]) => [owner, id]),
      }],
    },
  }))
  return file
}
const mine = { custom: { _0: { directoryBasename: 'Profile 3', machineID: 'M' } } }
// A pinned tab: its own title if it was renamed, else the page's (`saved`).
const tab = (id, title, url, saved = 'Page title') => ({ id, title, childrenIds: [], data: { tab: { savedURL: url, savedTitle: saved } } })
const list = (id, title, children, data = { list: {} }) => ({ id, title, childrenIds: children, data })

test('arcBookmarks: a profile’s favorites go on the bar, each of its spaces’ pinned tabs into a folder', () => {
  const file = arcSidebar([
    list('favs', null, ['f1', 'f2'], { itemContainer: { containerType: { topApps: { _0: mine } } } }),
    tab('f1', 'Mail', 'https://mail.com/'),
    tab('f2', null, 'https://cal.com/', 'Calendar'),
    list('pinned', null, ['t1', 'folder', 'loop'], { itemContainer: { containerType: { spaceItems: { _0: 'space' } } } }),
    tab('t1', 'Docs', 'https://docs.com/'),
    list('folder', 'Reading', ['t2', 'inner']),
    tab('t2', 'Blog', 'https://blog.com/'),
    list('inner', 'Deeper', ['t3']),
    tab('t3', 'Deep', 'https://deep.com/'),
    // A list that holds itself is read once.
    list('loop', 'Loop', ['loop', 't1']),
    list('unpinned', null, ['t4']),
    tab('t4', 'Open tab', 'https://open.com/'),
    list('otherFavs', null, ['o1']),
    tab('o1', 'Theirs', 'https://theirs.com/'),
    list('otherPinned', null, ['o2']),
    tab('o2', 'Other', 'https://other.com/'),
  ], [
    { id: 'space', title: 'Work', containerIDs: ['pinned', 'pinned', 'unpinned', 'unpinned'], profile: mine },
    { id: 'blank', title: '  ', containerIDs: ['unpinned', 'unpinned'], profile: mine },
    // Newer Arc names the containers with objects, in any order.
    { id: 'theirs', title: 'Home', newContainerIDs: [{ unpinned: { _0: { shared: {} } } }, 'x', { pinned: {} }, 'otherPinned'], profile: { default: true } },
  ], [[{ default: {} }, 'otherFavs'], [mine, 'favs']])
  assert.deepEqual(chrome.arcBookmarks(file, 'Profile 3'), [
    { title: 'Mail', url: 'https://mail.com/' },
    { title: 'Calendar', url: 'https://cal.com/' },
    { title: 'Work', items: [{ title: 'Docs', url: 'https://docs.com/' }, { title: 'Blog', url: 'https://blog.com/' }, { title: 'Deep', url: 'https://deep.com/' }] },
  ])
  assert.deepEqual(chrome.arcBookmarks(file, 'Default'), [
    { title: 'Theirs', url: 'https://theirs.com/' },
    { title: 'Home', items: [{ title: 'Other', url: 'https://other.com/' }] },
  ])
  assert.deepEqual(chrome.arcBookmarks(file, 'Profile 9'), [])
})

test('arcBookmarks: none without the file, throws on a broken one', () => {
  const file = path.join(fakeChrome(), 'StorableSidebar.json')
  assert.deepEqual(chrome.arcBookmarks(file, 'Default'), [])
  fs.writeFileSync(file, '{ nope')
  assert.throws(() => chrome.arcBookmarks(file, 'Default'))
  fs.writeFileSync(file, JSON.stringify({ sidebar: { containers: 'odd' } }))
  assert.deepEqual(chrome.arcBookmarks(file, 'Default'), [])
})

test('BROWSERS: each built on Chromium, with its own Keychain item', () => {
  assert.deepEqual(chrome.BROWSERS.map((browser) => browser.id), ['chrome', 'arc', 'brave', 'edge', 'opera', 'vivaldi', 'chromium'])
  for (const browser of chrome.BROWSERS) assert.equal(browser.keychain, true, browser.id)
  assert.deepEqual(Object.fromEntries(chrome.BROWSERS.map((browser) => [browser.id, browser.services])), {
    chrome: ['Chrome Safe Storage'],
    arc: ['Arc Safe Storage'],
    brave: ['Brave Safe Storage', 'Brave Browser Safe Storage'],
    edge: ['Microsoft Edge Safe Storage'],
    opera: ['Opera Safe Storage'],
    vivaldi: ['Vivaldi Safe Storage'],
    chromium: ['Chromium Safe Storage'],
  })
})

test('firstKey takes the first Keychain item that gives a key', async () => {
  const tried = []
  const read = async (service) => {
    tried.push(service)
    if (service === 'B') return 'key'
    throw new Error(`No ${service}.`)
  }
  assert.equal(await chrome.firstKey(['A', 'B', 'C'], read), 'key')
  assert.deepEqual(tried, ['A', 'B'])
  await assert.rejects(chrome.firstKey(['A', 'C'], read), /No C/)
})
