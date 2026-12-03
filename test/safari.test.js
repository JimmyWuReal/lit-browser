const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const safari = require('../src/safari')
const share = require('../src/import')

const NOW = Date.UTC(2026, 10, 28)
const DAY = 24 * 60 * 60 * 1000
// Apple's time: seconds since 2001.
const toApple = (ms) => ms / 1000 - 978307200

function fakeFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-safari-test-'))
  test.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  return folder
}

// A value as XML property list text.
function xml(value) {
  const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  if (value === true || value === false) return `<${value}/>`
  if (typeof value === 'number') return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`
  if (typeof value === 'string') return `<string>${escape(value)}</string>`
  if (value instanceof Date) return `<date>${value.toISOString().replace(/\.\d+Z$/, 'Z')}</date>`
  if (Buffer.isBuffer(value)) return `<data>${value.toString('base64')}</data>`
  if (Array.isArray(value)) return `<array>${value.map(xml).join('')}</array>`
  return `<dict>${Object.entries(value).map(([key, item]) => `<key>${escape(key)}</key>${xml(item)}`).join('')}</dict>`
}
// Writes `value` as a binary property list, as Safari keeps its bookmarks.
function writePlist(file, value) {
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${xml(value)}</plist>`)
  execFileSync('plutil', ['-convert', 'binary1', file])
}

test('parsePlist reads what plutil writes', () => {
  const file = path.join(fakeFolder(), 'value.plist')
  const value = {
    ascii: 'plain',
    unicode: 'Taiwan 台灣 ✓',
    long: 'x'.repeat(300),
    small: 7,
    big: 70000,
    huge: 2 ** 40,
    negative: -5,
    real: 1.5,
    yes: true,
    no: false,
    when: new Date('2026-11-28T00:00:00Z'),
    data: Buffer.from([1, 2, 3]),
    list: Array.from({ length: 20 }, (_, i) => ({ i })),
    empty: {},
  }
  writePlist(file, value)
  assert.deepEqual(safari.parsePlist(fs.readFileSync(file)), value)
})

test('parsePlist refuses what isn’t a binary property list', () => {
  assert.throws(() => safari.parsePlist(Buffer.from('<?xml version="1.0"?><plist></plist>')))
  assert.throws(() => safari.parsePlist(Buffer.from('bplist00')))
  // An array holding itself: object 0 is an array whose one item is object 0.
  const offsets = Buffer.from([8])
  const object = Buffer.from([0xa1, 0x00])
  const trailer = Buffer.alloc(32)
  trailer[6] = 1
  trailer[7] = 1
  trailer.writeBigUInt64BE(1n, 8)
  trailer.writeBigUInt64BE(0n, 16)
  trailer.writeBigUInt64BE(10n, 24)
  assert.throws(() => safari.parsePlist(Buffer.concat([Buffer.from('bplist00'), object, offsets, trailer])), /Bad property list/)
})

const leaf = (title, url) => ({ WebBookmarkType: 'WebBookmarkTypeLeaf', URLString: url, URIDictionary: { title }, WebBookmarkUUID: 'x' })
const list = (Title, Children) => ({ WebBookmarkType: 'WebBookmarkTypeList', Title, Children })

test('readBookmarks: Favorites on the bar, the menu, other folders and the Reading List as folders', () => {
  const folder = fakeFolder()
  writePlist(path.join(folder, 'Bookmarks.plist'), list('', [
    { WebBookmarkType: 'WebBookmarkTypeProxy', Title: 'History' },
    list('BookmarksBar', [leaf('A', 'https://a.com'), list('Work', [leaf('B', 'https://b.com/'), list('Deep', [leaf('C', 'https://c.com/')])])]),
    list('BookmarksMenu', [leaf('Menu', 'https://menu.com/'), leaf('Script', 'javascript:void(0)')]),
    list('Recipes', [leaf('Soup', 'https://soup.com/')]),
    leaf('Loose', 'https://loose.com/'),
    { ...list('com.apple.ReadingList', [{ ...leaf('Later', 'https://later.com/'), ReadingList: { DateAdded: new Date(NOW) } }]), ShouldOmitFromUI: true },
  ]))
  assert.deepEqual(safari.readBookmarks(folder), [
    { title: 'A', url: 'https://a.com/' },
    { title: 'Work', items: [{ title: 'B', url: 'https://b.com/' }, { title: 'C', url: 'https://c.com/' }] },
    { title: 'Bookmarks Menu', items: [{ title: 'Menu', url: 'https://menu.com/' }] },
    { title: 'Recipes', items: [{ title: 'Soup', url: 'https://soup.com/' }] },
    { title: 'Other bookmarks', items: [{ title: 'Loose', url: 'https://loose.com/' }] },
    { title: 'Reading List', items: [{ title: 'Later', url: 'https://later.com/' }] },
  ])
  assert.deepEqual(safari.readBookmarks(fakeFolder()), [])
})

// Safari's History.db, with only the columns Lit reads.
function makeHistory(folder, visits) {
  const db = new DatabaseSync(path.join(folder, 'History.db'))
  db.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT UNIQUE);
    CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER, visit_time REAL, title TEXT, load_successful BOOLEAN DEFAULT 1, redirect_destination INTEGER)`)
  const item = db.prepare('INSERT OR IGNORE INTO history_items (url) VALUES (?)')
  const idOf = db.prepare('SELECT id FROM history_items WHERE url = ?')
  const visit = db.prepare('INSERT INTO history_visits (history_item, visit_time, title, load_successful, redirect_destination) VALUES (?, ?, ?, ?, ?)')
  for (const { url, time, title = null, failed = false, redirected = false } of visits) {
    item.run(url)
    visit.run(idOf.get(url).id, toApple(time), title, failed ? 0 : 1, redirected ? 1 : null)
  }
  db.close()
}

test('readHistory and countHistory: each page’s latest visit that loaded and stayed', () => {
  const folder = fakeFolder()
  makeHistory(folder, [
    { url: 'https://a.com/', time: NOW - 20 * DAY, title: 'A then' },
    { url: 'https://a.com/', time: NOW - DAY, title: 'A now' },
    { url: 'https://b.com/', time: NOW - 10 * DAY },
    { url: 'https://b.com/', time: NOW - 2 * DAY, failed: true },
    { url: 'http://redirect.com/', time: NOW - DAY, redirected: true },
    { url: 'https://old.com/', time: NOW - 100 * DAY, title: 'Old' },
    { url: 'about:blank', time: NOW - DAY },
  ])
  assert.deepEqual(safari.readHistory(folder, share.since('month', NOW)), [
    { url: 'https://a.com/', title: 'A now', time: NOW - DAY },
    { url: 'https://b.com/', title: '', time: NOW - 10 * DAY },
  ])
  assert.deepEqual(safari.readHistory(folder).map((entry) => entry.url), ['https://a.com/', 'https://b.com/', 'https://old.com/'])
  assert.deepEqual(safari.countHistory(folder, NOW), { week: 1, month: 2, quarter: 2, all: 3 })
  assert.deepEqual(safari.countHistory(fakeFolder(), NOW), { week: 0, month: 0, quarter: 0, all: 0 })
})

test('profiles: Safari once it has anything, denied when macOS keeps Lit out', () => {
  const folder = fakeFolder()
  assert.deepEqual(safari.profiles(folder), [])
  fs.writeFileSync(path.join(folder, 'History.db'), '')
  assert.deepEqual(safari.profiles(folder), [{ id: 'Default', name: 'Safari' }])
  assert.deepEqual(safari.profiles(path.join(folder, 'missing')), [])
  fs.chmodSync(folder, 0o000)
  try {
    assert.deepEqual(safari.profiles(folder), [{ id: 'Default', name: 'Safari', denied: true }])
  } finally {
    fs.chmodSync(folder, 0o755)
  }
})
