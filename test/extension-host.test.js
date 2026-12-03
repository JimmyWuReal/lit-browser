const test = require('node:test')
const assert = require('node:assert/strict')
const { acceleratorOf, commandsOf, assignShortcuts, bookmarkTree, bookmarkEvents, searchHistory, DOWNLOAD_REGEXES, downloadItem, downloadsMatching, menuShowsAt, senderExtension } = require('../src/extension-host')

test('suggested keys read as Chrome reads them on a Mac', () => {
  assert.equal(acceleratorOf('Ctrl+Shift+Y'), 'Shift+CmdOrCtrl+Y')
  assert.equal(acceleratorOf('Command+Shift+X'), 'Shift+CmdOrCtrl+X')
  assert.equal(acceleratorOf('MacCtrl+Shift+Down', false), 'Ctrl+Shift+Down')
  assert.equal(acceleratorOf('Alt+Shift+D'), 'Alt+Shift+D')
  assert.equal(acceleratorOf('Ctrl+Comma'), 'CmdOrCtrl+,')
  // Lit's fixed ones, and keys no accelerator names, aren't taken.
  assert.equal(acceleratorOf('Ctrl+Q'), null)
  assert.equal(acceleratorOf('Ctrl+Shift+MediaNextTrack'), null)
  assert.equal(acceleratorOf('Shift+Y'), null)
  assert.equal(acceleratorOf(''), null)
})

test('commandsOf takes the Mac key when there is one, else the default', () => {
  const manifest = {
    commands: {
      _execute_action: { suggested_key: { default: 'Alt+Up', mac: 'MacCtrl+Shift+Up' } },
      lock: { suggested_key: { default: 'Ctrl+Shift+L' }, description: 'Lock' },
      plain: { description: 'No key' },
    },
  }
  assert.deepEqual(commandsOf(manifest), [
    { name: '_execute_action', description: '', suggested: 'Ctrl+Shift+Up' },
    { name: 'lock', description: 'Lock', suggested: 'Shift+CmdOrCtrl+L' },
    { name: 'plain', description: 'No key', suggested: '' },
  ])
  assert.deepEqual(commandsOf({}), [])
})

test('a suggestion Lit or an earlier extension uses goes unused; a choice wins', () => {
  const a = { id: 'a', manifest: { commands: { one: { suggested_key: { default: 'Ctrl+Shift+Y' } }, two: { suggested_key: { default: 'Ctrl+Shift+T' } } } } }
  const b = { id: 'b', manifest: { commands: { three: { suggested_key: { default: 'Ctrl+Shift+Y' } }, four: {} } } }
  const keys = (all) => all.map(({ extension, commands }) => [extension.id, commands.map((each) => each.accelerator)])
  assert.deepEqual(keys(assignShortcuts([a, b], {}, new Set(['Shift+CmdOrCtrl+T']))), [['a', ['Shift+CmdOrCtrl+Y', '']], ['b', ['', '']]])
  // Chosen in Settings: b's three takes ⇧⌘Y from a's suggestion, and a's
  // one is turned off; four gets a key it never suggested.
  assert.deepEqual(keys(assignShortcuts([a, b], { b: { three: 'Shift+CmdOrCtrl+Y', four: 'Alt+CmdOrCtrl+K' }, a: { two: '' } })), [['a', ['', '']], ['b', ['Shift+CmdOrCtrl+Y', 'Alt+CmdOrCtrl+K']]])
})

test('bookmarks become Chrome\'s tree: the bar holds Lit\'s, folders one deep', () => {
  const list = [
    { id: 'p1', title: 'Lit', url: 'https://lit.example/', icon: '' },
    { id: 'f1', title: 'News', items: [{ id: 'p2', title: 'Paper', url: 'https://paper.example/', icon: '' }] },
  ]
  const tree = bookmarkTree(list)
  assert.equal(tree.id, '0')
  assert.deepEqual(tree.children.map(({ id, title }) => [id, title]), [['1', 'Bookmarks bar'], ['2', 'Other bookmarks']])
  assert.deepEqual(tree.children[0].children.map(({ id, parentId, index, url }) => ({ id, parentId, index, url })), [
    { id: 'p1', parentId: '1', index: 0, url: 'https://lit.example/' },
    { id: 'f1', parentId: '1', index: 1, url: undefined },
  ])
  assert.deepEqual(tree.children[0].children[1].children[0], { id: 'p2', parentId: 'f1', index: 0, title: 'Paper', url: 'https://paper.example/', dateAdded: 0 })
})

test('bookmarkEvents says what changed from one list to the next', () => {
  const before = [{ id: 'p1', title: 'A', url: 'https://a.example/' }, { id: 'p2', title: 'B', url: 'https://b.example/' }]
  const after = [{ id: 'p2', title: 'B2', url: 'https://b.example/' }, { id: 'p3', title: 'C', url: 'https://c.example/' }]
  const events = bookmarkEvents(before, after)
  assert.deepEqual(events.map(([name, id]) => [name, id]), [['bookmarks.onRemoved', 'p1'], ['bookmarks.onChanged', 'p2'], ['bookmarks.onMoved', 'p2'], ['bookmarks.onCreated', 'p3']])
  assert.deepEqual(events[1][2], { title: 'B2', url: 'https://b.example/' })
  assert.deepEqual(bookmarkEvents(before, before), [])
})

test('searchHistory finds entries by words and time, newest first', () => {
  const now = Date.now()
  const entries = [
    { url: 'https://news.example/today', title: 'Today’s news', time: now - 1000 },
    { url: 'https://shop.example/', title: 'Shop', time: now - 2000 },
    { url: 'https://news.example/old', title: 'Old news', time: now - 3 * 24 * 60 * 60 * 1000 },
  ]
  assert.deepEqual(searchHistory(entries, { text: 'news' }).map(({ url }) => url), ['https://news.example/today'])
  assert.deepEqual(searchHistory(entries, { text: 'news', startTime: 0 }).map(({ url }) => url), ['https://news.example/today', 'https://news.example/old'])
  assert.deepEqual(searchHistory(entries, { text: '', maxResults: 1 }).map(({ url }) => url), ['https://news.example/today'])
})

test('downloads read as Chrome\'s DownloadItems and match its queries', () => {
  const done = downloadItem({ id: 4, path: '/Users/me/Downloads/a.zip', state: 'completed', received: 10, total: 10, url: 'https://a.example/a.zip', startTime: 0, endTime: 1 })
  assert.equal(done.state, 'complete')
  assert.equal(done.fileSize, 10)
  assert.equal(done.filename, '/Users/me/Downloads/a.zip')
  const failed = downloadItem({ id: 5, path: '/x', state: 'failed', received: 3, total: 10, url: 'https://b.example/x' })
  assert.equal(failed.state, 'interrupted')
  assert.equal(failed.error, 'NETWORK_FAILED')
  const ids = (query) => downloadsMatching([done, failed], query).map(({ id }) => id)
  assert.deepEqual(ids({ state: 'complete', filenameRegex: 'zip$' }), [4])
  assert.deepEqual(ids({ urlRegex: '^https://[ab]\\.example/' }), [4, 5])
  assert.deepEqual(ids({ query: ['a.zip', '-b.example'] }), [4])
  assert.deepEqual(ids({ id: 5 }), [5])
  assert.deepEqual(ids({}), [4, 5])
})

test('downloads are searched with RE2, so no pattern stalls Lit, and one it refuses is an error', () => {
  const long = downloadItem({ id: 1, path: `/Users/me/Downloads/${'a'.repeat(5000)}`, state: 'completed', url: 'https://a.example/' })
  const started = Date.now()
  assert.deepEqual(downloadsMatching([long], { filenameRegex: '(a+)+$' }), [long])
  assert.deepEqual(downloadsMatching([long], { filenameRegex: '(a+)+b$' }), [])
  assert.ok(Date.now() - started < 1000)
  assert.throws(() => downloadsMatching([long], { filenameRegex: '(a)\\1' }), /Invalid filenameRegex/)
  assert.throws(() => downloadsMatching([long], { filenameRegex: 'a', urlRegex: '(' }), /Invalid urlRegex/)
  // Asked again, as it is kept.
  assert.throws(() => downloadsMatching([long], { filenameRegex: '(a)\\1' }), /Invalid filenameRegex/)
})

test('download queries\' regular expressions are kept to use again, and still match once let go', () => {
  const item = downloadItem({ id: 1, path: '/Users/me/Downloads/a.zip', state: 'completed', url: 'https://a.example/' })
  for (let round = 0; round < 2; round++) {
    for (let n = 0; n <= DOWNLOAD_REGEXES; n++) {
      assert.deepEqual(downloadsMatching([item], { filenameRegex: `a\\.zip$|${n}` }), [item])
      assert.deepEqual(downloadsMatching([item], { filenameRegex: `b\\.zip$|${n}` }), [])
    }
  }
})

test('a right-click item shows where its address patterns match the page and what was clicked', () => {
  const page = { pageURL: 'https://a.example/news', frameURL: '' }
  assert.equal(menuShowsAt({}, page), true)
  assert.equal(menuShowsAt({ documentUrlPatterns: [] }, page), true)
  assert.equal(menuShowsAt({ documentUrlPatterns: ['https://a.example/*'] }, page), true)
  assert.equal(menuShowsAt({ documentUrlPatterns: ['https://b.example/*', '<all_urls>'] }, page), true)
  assert.equal(menuShowsAt({ documentUrlPatterns: ['https://b.example/*'] }, page), false)
  // A frame's own address, not its page's.
  assert.equal(menuShowsAt({ documentUrlPatterns: ['https://a.example/*'] }, { ...page, frameURL: 'https://ads.example/f' }), false)
  // What was clicked: an image before a link; nothing clicked is no condition.
  const link = { ...page, linkURL: 'https://c.example/a.zip', srcURL: '' }
  assert.equal(menuShowsAt({ targetUrlPatterns: ['*.zip'] }, link), true)
  assert.equal(menuShowsAt({ targetUrlPatterns: ['*.zip'] }, { ...link, srcURL: 'https://c.example/a.png' }), false)
  assert.equal(menuShowsAt({ targetUrlPatterns: ['*.zip'] }, page), true)
  // Matched without backtracking, however many *s.
  const started = Date.now()
  assert.equal(menuShowsAt({ documentUrlPatterns: ['*a*a*a*a*a*a*a*a*a*b'] }, { pageURL: `https://a.example/${'a'.repeat(20000)}` }), false)
  assert.ok(Date.now() - started < 1000)
})

test('a message comes from the extension whose page or worker sent it', () => {
  assert.equal(senderExtension({ type: 'frame', senderFrame: { url: 'chrome-extension://abc/popup.html' } }), 'abc')
  assert.equal(senderExtension({ type: 'service-worker', serviceWorker: { scope: 'chrome-extension://xyz/' } }), 'xyz')
  assert.equal(senderExtension({ type: 'frame', senderFrame: { url: 'https://abc.example/' } }), null)
  assert.equal(senderExtension({ type: 'frame' }), null)
})
