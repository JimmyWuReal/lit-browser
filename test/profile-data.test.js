const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const bookmarkStore = require('../src/bookmarks')
const historyStore = require('../src/history')
const { createProfileData } = require('../src/profile-data')

// A profile as openProfile makes one, with only what its data needs: files in
// a folder of its own, or, with `failing`, under a file, so every save fails.
function fakeProfile({ failing = false, saveHistory = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-profile-data-'))
  let dir = folder
  if (failing) {
    dir = path.join(folder, 'blocked')
    fs.writeFileSync(dir, '')
  }
  const files = Object.fromEntries(['history', 'bookmarks', 'tiles', 'passwords', 'autofill'].map((name) => [name, path.join(dir, `${name}.json`)]))
  const events = []
  return {
    files,
    settings: { saveHistory },
    visited: [],
    historySave: null,
    bookmarks: [],
    tiles: [],
    passwords: { logins: [], never: [] },
    autofill: { addresses: [], cards: [] },
    deleted: false,
    events,
    extensions: { ctx: { router: { sendEvent: (_extension, name, ...args) => events.push([name, ...args]) } } },
  }
}

// Each of the profile's windows counts what it was told.
function dataOf(profile) {
  const told = { history: 0, bookmarks: 0, tiles: 0, settings: 0 }
  const window = {
    historyChanged: () => told.history++,
    bookmarksChanged: () => told.bookmarks++,
    tilesChanged: () => told.tiles++,
    settingsChanged: () => told.settings++,
  }
  const data = createProfileData({ windowsOf: (each) => (each === profile ? [window] : []) })
  return { data, told }
}

test('a visit is recorded, sent to extensions, and saved a moment later', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const profile = fakeProfile()
  const { data, told } = dataOf(profile)
  const visit = data.recordVisit(profile, 'https://a.com/', 'A')
  assert.equal(visit.url, 'https://a.com/')
  assert.equal(visit.previous, null)
  assert.equal(profile.visited[0].url, 'https://a.com/')
  assert.equal(told.history, 1)
  assert.deepEqual(profile.events.map(([name]) => name), ['history.onVisited'])
  assert.equal(fs.existsSync(profile.files.history), false)
  t.mock.timers.tick(1000)
  assert.deepEqual(historyStore.load(profile.files.history).map((entry) => entry.url), ['https://a.com/'])
  assert.equal(profile.historySave, null)
})

test('each visit gets a time of its own, and nothing is recorded with history off', () => {
  const profile = fakeProfile()
  const { data } = dataOf(profile)
  const first = data.recordVisit(profile, 'https://a.com/', 'A')
  const second = data.recordVisit(profile, 'https://b.com/', 'B')
  assert.ok(second.time > first.time)
  assert.equal(data.recordVisit(profile, 'about:blank', ''), null)
  const off = fakeProfile({ saveHistory: false })
  assert.equal(dataOf(off).data.recordVisit(off, 'https://a.com/', 'A'), null)
  assert.deepEqual(off.visited, [])
  clearTimeout(profile.historySave)
})

test('a visit taken back brings back the one before it, past visits taken back since', () => {
  const profile = fakeProfile()
  const { data } = dataOf(profile)
  const first = data.recordVisit(profile, 'https://a.com/', 'A')
  const second = data.recordVisit(profile, 'https://a.com/', 'A')
  const third = data.recordVisit(profile, 'https://a.com/', 'A')
  // The second was visited again since (the third), so taking it back
  // changes nothing now; taking back the third then skips past it.
  data.takeBack(profile, second)
  assert.equal(profile.visited[0].time, third.time)
  data.takeBack(profile, third)
  assert.equal(profile.visited[0].time, first.time)
  clearTimeout(profile.historySave)
})

test('removing history saves at once, keeps the old list if that fails, and tells extensions', () => {
  const profile = fakeProfile()
  const { data } = dataOf(profile)
  data.recordVisit(profile, 'https://a.com/', 'A')
  data.recordVisit(profile, 'https://b.com/', 'B')
  profile.events.length = 0
  assert.equal(data.setVisited(profile, historyStore.remove(profile.visited, 'https://a.com/'), { now: true }), true)
  assert.deepEqual(historyStore.load(profile.files.history).map((entry) => entry.url), ['https://b.com/'])
  assert.deepEqual(profile.events, [['history.onVisitRemoved', { allHistory: false, urls: ['https://a.com/'] }]])

  const failing = fakeProfile({ failing: true })
  const { data: unsaved, told } = dataOf(failing)
  unsaved.recordVisit(failing, 'https://a.com/', 'A')
  clearTimeout(failing.historySave)
  const before = failing.visited
  told.history = 0
  assert.equal(unsaved.setVisited(failing, [], { now: true }), false)
  assert.equal(failing.visited, before)
  assert.equal(told.history, 0)
})

test('a deleted profile keeps nothing', () => {
  const profile = fakeProfile()
  profile.deleted = true
  const { data, told } = dataOf(profile)
  assert.equal(data.setVisited(profile, [{ url: 'https://a.com/', title: '', time: 1 }]), false)
  assert.equal(data.setBookmarks(profile, [bookmarkStore.page({ title: 'A', url: 'https://a.com/' })]), false)
  assert.equal(data.setTiles(profile, [bookmarkStore.page({ title: 'A', url: 'https://a.com/' })]), false)
  assert.equal(data.setPasswords(profile, { logins: [], never: ['https://a.com'] }), false)
  assert.equal(data.setAutofill(profile, { addresses: [], cards: [] }), false)
  assert.deepEqual(told, { history: 0, bookmarks: 0, tiles: 0, settings: 0 })
})

test('bookmarks are saved first, so a failed write keeps the old list', () => {
  const profile = fakeProfile()
  const { data, told } = dataOf(profile)
  const item = bookmarkStore.page({ title: 'A', url: 'https://a.com/' })
  assert.equal(data.setBookmarks(profile, [item]), true)
  assert.deepEqual(bookmarkStore.load(profile.files.bookmarks).map((each) => each.url), ['https://a.com/'])
  assert.equal(told.bookmarks, 1)
  assert.deepEqual(profile.events.map(([name]) => name), ['bookmarks.onCreated'])
  // The same list changes nothing.
  assert.equal(data.setBookmarks(profile, profile.bookmarks), true)
  assert.equal(told.bookmarks, 1)

  const failing = fakeProfile({ failing: true })
  const { data: unsaved, told: toldFailing } = dataOf(failing)
  assert.equal(unsaved.setBookmarks(failing, [item]), false)
  assert.deepEqual(failing.bookmarks, [])
  assert.equal(toldFailing.bookmarks, 0)
  assert.equal(unsaved.setTiles(failing, [item]), false)
  assert.deepEqual(failing.tiles, [])
})

test('shortcuts, passwords and addresses are saved and reach the profile’s windows', () => {
  const profile = fakeProfile()
  const { data, told } = dataOf(profile)
  assert.equal(data.setTiles(profile, [bookmarkStore.page({ title: 'A', url: 'https://a.com/' })]), true)
  assert.equal(told.tiles, 1)
  const logins = { logins: [], never: ['https://a.com'] }
  assert.equal(data.setPasswords(profile, logins), true)
  assert.equal(profile.passwords, logins)
  assert.deepEqual(JSON.parse(fs.readFileSync(profile.files.passwords, 'utf8')), logins)
  const autofill = { addresses: [], cards: [] }
  assert.equal(data.setAutofill(profile, autofill), true)
  assert.equal(profile.autofill, autofill)
  assert.equal(told.settings, 2)
})
