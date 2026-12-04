const test = require('node:test')
const assert = require('node:assert/strict')
const { createBrowserImport } = require('../src/browser-import')
const { RANGES } = require('../src/import')
const historyStore = require('../src/history')

// A browser as src/chrome.js and the rest describe one, with one profile
// that has a bookmark, two pages of history and a login.
function fakeBrowser({ id = 'chrome', name = 'Chrome', used = 1, denied = false, broken = false } = {}) {
  return {
    id,
    name,
    keychain: true,
    profiles: () => [{ id: 'Default', name: 'Person 1', denied }],
    used: () => used,
    bookmarks: () => {
      if (broken) throw new Error('Unreadable')
      return [{ title: 'A', url: 'https://a.com/' }]
    },
    countHistory: () => ({ week: 1, month: 2, quarter: 2, all: 2 }),
    history: () => [{ url: 'https://a.com/', title: 'A', time: 2 }, { url: 'https://b.com/', title: 'B', time: 1 }],
    logins: () => ({ logins: [{ site: 'https://a.com', username: 'me', copies: ['secret'] }], never: [], locked: 0, unreadable: 0 }),
    unlock: async () => (copy) => copy,
  }
}

function importer(browsers) {
  const profile = { settings: { saveHistory: true }, visited: [], bookmarks: [], passwords: { logins: [], never: [] }, deleted: false }
  const saved = []
  const imports = createBrowserImport({
    browsers,
    settingsState: (_profile, error) => ({ settings: true, ...(error && { error }) }),
    setPasswords: (each, next) => { saved.push('passwords'); each.passwords = next; return true },
    setBookmarks: (each, next) => { saved.push('bookmarks'); each.bookmarks = next; return true },
    setVisited: (each, next) => { saved.push('history'); each.visited = next; return true },
  })
  return { imports, profile, saved }
}

test('the sources list each browser profile’s counts, the most recent picked', () => {
  const older = fakeBrowser({ id: 'edge', name: 'Edge', used: 1 })
  const newer = fakeBrowser({ id: 'brave', name: 'Brave', used: 5, broken: true })
  const { imports, profile } = importer([older, newer])
  const { sources, picked, room, limit, ranges } = imports.importSources(profile)
  assert.deepEqual(sources.map((source) => source.id), ['brave/Default', 'edge/Default'])
  assert.equal(picked, 0)
  assert.equal(limit, historyStore.LIMIT)
  assert.equal(room, historyStore.LIMIT)
  assert.deepEqual(ranges.map((range) => range.value), RANGES.map((range) => range.value))
  // What can't be read counts null.
  assert.equal(sources[0].bookmarks, null)
  assert.equal(sources[1].bookmarks, 1)
  assert.deepEqual(sources[1].passwords, { logins: 1, never: 0, locked: 0, unreadable: 0 })
  assert.deepEqual(importer([]).imports.importSources(profile), { error: 'No other browser on this Mac has anything to import.' })
})

test('importing brings bookmarks and history, and says what failed', async () => {
  const { imports, profile, saved } = importer([fakeBrowser()])
  const result = await imports.importFrom(profile, { source: 'chrome/Default', bookmarks: true, history: 'all', passwords: true })
  assert.deepEqual(profile.bookmarks.map((item) => item.url), ['https://a.com/'])
  assert.deepEqual(profile.visited.map((entry) => entry.url), ['https://a.com/', 'https://b.com/'])
  assert.deepEqual(result.imported, { bookmarks: 1, history: 2 })
  // Run from Node, there is no Keychain to keep the passwords with; the
  // rest import anyway.
  assert.equal(result.error, 'Couldn’t encrypt passwords with the Keychain.')
  assert.deepEqual(saved, ['bookmarks', 'history'])
})

test('history imports only while it is saved, and only what was asked for imports', async () => {
  const { imports, profile, saved } = importer([fakeBrowser()])
  profile.settings.saveHistory = false
  const result = await imports.importFrom(profile, { source: 'chrome/Default', bookmarks: false, history: 'all' })
  assert.deepEqual(result.imported, {})
  assert.deepEqual(saved, [])
  // A range that isn't one imports no history.
  profile.settings.saveHistory = true
  await imports.importFrom(profile, { source: 'chrome/Default', history: 'forever' })
  assert.deepEqual(saved, [])
})

test('a profile gone, or an import already running, imports nothing', async () => {
  const { imports, profile } = importer([fakeBrowser({ denied: true })])
  assert.equal((await imports.importFrom(profile, { source: 'chrome/Default', bookmarks: true })).error, 'That browser’s profile is gone.')
  assert.equal((await imports.importFrom(profile, { source: 'safari/Default', bookmarks: true })).error, 'That browser’s profile is gone.')
  const slow = fakeBrowser()
  let unlock
  slow.unlock = () => new Promise((resolve) => { unlock = resolve })
  const running = importer([slow])
  const first = running.imports.importFrom(running.profile, { source: 'chrome/Default', passwords: true })
  assert.equal((await running.imports.importFrom(running.profile, { source: 'chrome/Default', bookmarks: true })).error, 'Already importing.')
  unlock((copy) => copy)
  await first
  assert.equal((await running.imports.importFrom(running.profile, { source: 'chrome/Default', bookmarks: true })).error, undefined)
})
