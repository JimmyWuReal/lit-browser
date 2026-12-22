const test = require('node:test')
const assert = require('node:assert/strict')
const { pageMenu, tabMenu, navigationMenu, bookmarkMenu, tileMenu, adsMenu, extensionMenu } = require('../src/menus')

const labels = (items) => items.map((item) => item.label || '—')
const commands = (items) => items.filter((item) => item.command).map((item) => item.command)

test('a right-click on nothing offers back, forward, reload, print and inspect', () => {
  const items = pageMenu({}, { canGoBack: true, keys: { reload: 'CmdOrCtrl+R', print: 'CmdOrCtrl+P' } })
  assert.deepEqual(labels(items), ['Back', 'Forward', 'Reload', '—', 'Print…', '—', 'Inspect Element'])
  assert.equal(items[0].enabled, true)
  assert.equal(items[1].enabled, false)
  assert.equal(items[2].accelerator, 'CmdOrCtrl+R')
  assert.equal(items[4].command, 'print')
  assert.equal(items[4].accelerator, 'CmdOrCtrl+P')
})

test('extensions\' items go above Inspect Element, and only on pages', () => {
  const item = { label: 'Translate' }
  const items = pageMenu({}, { extensionItems: [item] })
  assert.deepEqual(items.slice(-4).map((each) => each.menuItem?.label || each.label || '—'), ['—', 'Translate', '—', 'Inspect Element'])
  assert.equal(items.at(-3).menuItem, item)
  assert.equal(pageMenu({}, { extensionItems: [item], isPrivate: true }).at(-1).menuItem, item)
  assert.ok(!pageMenu({ isEditable: true, editFlags: { canPaste: true } }, { isPage: false, extensionItems: [item] }).some((each) => each.menuItem))
})

test('a web link can be opened, saved and copied', () => {
  const items = pageMenu({ linkURL: 'https://example.com/' })
  assert.deepEqual(labels(items), ['Open Link in New Tab', 'Save Link As…', 'Copy Link Address', '—', 'Inspect Element'])
  assert.ok(items.slice(0, 3).every((item) => item.arg === 'https://example.com/'))
})

test('selected link text can still be copied and searched', () => {
  const items = pageMenu({ linkURL: 'https://example.com/', linkText: 'Example', selectionText: 'Example' })
  assert.deepEqual(commands(items), ['openInNewTab', 'download', 'copyText', 'copy', 'search', 'inspect'])
})

test('other links can only be copied', () => {
  for (const linkURL of ['javascript:void(0)', 'mailto:a@b.c', 'file:///etc/passwd']) {
    assert.deepEqual(labels(pageMenu({ linkURL })), ['Copy Link Address', '—', 'Inspect Element'])
  }
})

test('save labels follow the Downloads setting', () => {
  const items = pageMenu({ linkURL: 'https://example.com/a.zip' }, { askWhereToSave: false })
  assert.equal(items[1].label, 'Download Linked File')
})

test('an image inside a link gets both groups', () => {
  const items = pageMenu({ linkURL: 'https://example.com/', mediaType: 'image', srcURL: 'https://example.com/a.png', hasImageContents: true })
  assert.deepEqual(labels(items), [
    'Open Link in New Tab', 'Save Link As…', 'Copy Link Address', '—',
    'Open Image in New Tab', 'Save Image As…', 'Copy Image', 'Copy Image Address', '—',
    'Inspect Element',
  ])
})

test('only web media opens in a new tab, and images copy by their pixels', () => {
  assert.deepEqual(labels(pageMenu({ mediaType: 'image', srcURL: 'data:image/png;base64,AA', hasImageContents: true })),
    ['Save Image As…', 'Copy Image', 'Copy Image Address', '—', 'Inspect Element'])
  assert.deepEqual(labels(pageMenu({ mediaType: 'video', srcURL: 'blob:https://a.b/1', mediaFlags: { canSave: true } })),
    ['Save Video As…', 'Copy Video Address', '—', 'Inspect Element'])
  assert.deepEqual(labels(pageMenu({ mediaType: 'video' })), ['Back', 'Forward', 'Reload', '—', 'Print…', '—', 'Inspect Element'])
  assert.deepEqual(labels(pageMenu({ mediaType: 'image', srcURL: 'https://example.com/broken.png' })).slice(0, 3),
    ['Open Image in New Tab', 'Save Image As…', 'Copy Image Address'])
  assert.deepEqual(labels(pageMenu({ mediaType: 'video', srcURL: 'https://example.com/a.mp4', mediaFlags: { canSave: true } })).slice(0, 3),
    ['Open Video in New Tab', 'Save Video As…', 'Copy Video Address'])
})

test('a video goes into picture in picture and out from its menu, when Chromium says it can', () => {
  const video = { mediaType: 'video', srcURL: 'blob:https://a.b/1' }
  const item = (flags) => pageMenu({ ...video, mediaFlags: flags }, { keys: { pictureInPicture: 'Alt+CmdOrCtrl+P' } }).find((each) => /Picture/.test(each.label || ''))
  assert.deepEqual(item({ canShowPictureInPicture: true }), { label: 'Picture in Picture', command: 'pictureInPicture', accelerator: 'Alt+CmdOrCtrl+P' })
  assert.deepEqual(item({ canShowPictureInPicture: true, isShowingPictureInPicture: true }), { label: 'Exit Picture in Picture', command: 'leavePictureInPicture' })
  assert.equal(item({}), undefined)
  assert.deepEqual(labels(pageMenu({ ...video, mediaFlags: { canShowPictureInPicture: true } })),
    ['Copy Video Address', '—', 'Picture in Picture', '—', 'Inspect Element'])
  // Not for audio, which has no picture.
  assert.equal(pageMenu({ mediaType: 'audio', mediaFlags: { canShowPictureInPicture: true } }).some((each) => /Picture/.test(each.label || '')), false)
})

test('file: media cannot be saved or opened', () => {
  assert.deepEqual(labels(pageMenu({ mediaType: 'image', srcURL: 'file:///etc/a.png' })), ['Copy Image Address', '—', 'Inspect Element'])
})

test('streams cannot be saved, and iframe images cannot be copied', () => {
  assert.deepEqual(labels(pageMenu({ mediaType: 'video', srcURL: 'blob:https://a.b/stream', mediaFlags: { canSave: false } })),
    ['Copy Video Address', '—', 'Inspect Element'])
  const image = { mediaType: 'image', srcURL: 'https://a.b/c.png', hasImageContents: true }
  assert.ok(commands(pageMenu(image)).includes('copyImage'))
  assert.ok(!commands(pageMenu(image, { inSubframe: true })).includes('copyImage'))
})

test('selected text can be copied and searched with the chosen engine', () => {
  const items = pageMenu({ selectionText: '  hello\n  world  ' }, { engineName: 'DuckDuckGo' })
  assert.deepEqual(labels(items), ['Copy', '—', 'Search DuckDuckGo for “hello world”', '—', 'Inspect Element'])
  assert.equal(items[2].arg, 'hello\n  world')
})

test('long selections are cut short in the search label only', () => {
  const text = 'a'.repeat(50)
  const search = pageMenu({ selectionText: text }).find((item) => item.command === 'search')
  assert.equal(search.label, `Search Google for “${'a'.repeat(29)}…”`)
  assert.equal(search.arg, text)
})

test('text fields get editing items enabled by their flags', () => {
  const items = pageMenu({ isEditable: true, editFlags: { canPaste: true, canSelectAll: true } })
  assert.deepEqual(labels(items), ['Undo', 'Redo', '—', 'Cut', 'Copy', 'Paste', 'Select All', '—', 'Inspect Element'])
  assert.deepEqual(items.filter((item) => item.enabled === false).map((item) => item.label), ['Undo', 'Redo', 'Cut', 'Copy'])
})

test('a misspelled word offers its suggestions first', () => {
  const items = pageMenu({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'tech'] })
  assert.deepEqual(labels(items).slice(0, 4), ['the', 'tech', 'Add to Dictionary', '—'])
  assert.deepEqual(items.slice(0, 3).map((item) => item.arg), ['the', 'tech', 'teh'])
  const none = pageMenu({ isEditable: true, misspelledWord: 'qzx' })
  assert.deepEqual(labels(none).slice(0, 2), ['No Guesses Found', 'Add to Dictionary'])
  assert.equal(none[0].enabled, false)
})

test("Lit's own fields get only editing items, and nothing elsewhere", () => {
  assert.deepEqual(commands(pageMenu({ isEditable: true, selectionText: 'x', linkURL: 'https://a.b/' }, { isPage: false })),
    ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
  assert.deepEqual(labels(pageMenu({ selectionText: 'x' }, { isPage: false })), ['Copy'])
  assert.deepEqual(pageMenu({}, { isPage: false }), [])
})

test('tab menu enables what fits the tab', () => {
  const only = tabMenu({ index: 0, count: 1, started: false })
  assert.deepEqual(labels(only), ['Reload', 'Duplicate', 'Mute Tab', 'Pin Tab', 'Snooze Tab…', '—', 'Open in Split View', '—', 'Close Tab', 'Close Other Tabs', 'Close Tabs to the Right'])
  assert.deepEqual(only.filter((item) => item.enabled === false).map((item) => item.label), ['Reload', 'Snooze Tab…', 'Close Other Tabs', 'Close Tabs to the Right'])
  const middle = tabMenu({ index: 1, count: 3, started: true })
  assert.ok(middle.every((item) => item.enabled !== false))
  assert.equal(tabMenu({ index: 2, count: 3, started: true }).at(-1).enabled, false)
  assert.equal(tabMenu({ index: 0, count: 1, started: true, muted: true })[2].label, 'Unmute Tab')
  const keys = { reload: 'R', duplicateTab: 'D', muteTab: 'M', pinTab: 'P', snoozeTab: 'Z', splitView: 'S', closeTab: 'W', closeOtherTabs: 'O', closeTabsToRight: 'T' }
  assert.deepEqual(tabMenu({ index: 0, count: 1, started: true, active: true, keys }).map((item) => item.accelerator), ['R', 'D', 'M', 'P', 'Z', undefined, 'S', undefined, 'W', 'O', 'T'])
})

test('a tab opens in split view, or leaves or closes the split it is in', () => {
  const splitItems = (options) => tabMenu({ index: 0, count: 2, started: true, keys: { splitView: 'S' }, ...options }).slice(6, -4)
  assert.deepEqual(splitItems({}), [{ label: 'Open in Split View', command: 'split', enabled: true, accelerator: undefined }])
  assert.equal(splitItems({ full: true })[0].enabled, false)
  assert.deepEqual(splitItems({ split: 2, active: true }), [{ label: 'Close Split View', command: 'unsplit', accelerator: 'S' }])
  assert.deepEqual(splitItems({ split: 3 }).map((item) => item.command), ['leaveSplit', 'unsplit'])
  assert.deepEqual(splitItems({ split: 3, active: true, keys: { splitView: 'S', leaveSplit: 'L' } }).map((item) => item.accelerator), ['L', 'S'])
})

test('a web page asks the agent about the selection, beside Search, or else the page', () => {
  const context = { agentName: 'Claude Code', keys: { askAgent: 'Alt+Shift+CmdOrCtrl+A' } }
  const selected = pageMenu({ pageURL: 'https://example.com/', selectionText: '  the new\n flag ' }, context)
  assert.deepEqual(labels(selected), ['Copy', '—', 'Search Google for “the new flag”', 'Ask Claude Code About “the new flag”', '—', 'Inspect Element'])
  assert.deepEqual([selected[3].command, selected[3].arg, selected[3].accelerator], ['askAgent', 'the new\n flag', 'Alt+Shift+CmdOrCtrl+A'])
  // Without one, the page, after what fits the spot.
  const page = pageMenu({ pageURL: 'https://example.com/' }, context)
  assert.deepEqual(labels(page), ['Back', 'Forward', 'Reload', '—', 'Translate Page…', 'Print…', '—', 'Ask Claude Code About This Page', '—', 'Inspect Element'])
  assert.equal(page[7].arg, '')
  assert.deepEqual(labels(pageMenu({ pageURL: 'https://example.com/', linkURL: 'https://example.com/b' }, context)).slice(-3), ['Ask Claude Code About This Page', '—', 'Inspect Element'])
  // Not off the web, in a private window, without an agent, or in Lit's own fields.
  assert.ok(!commands(pageMenu({ pageURL: 'file:///tmp/a.html' }, context)).includes('askAgent'))
  assert.ok(!commands(pageMenu({ pageURL: 'https://example.com/' }, { ...context, isPrivate: true })).includes('askAgent'))
  assert.ok(!commands(pageMenu({ pageURL: 'https://example.com/', selectionText: 'a' })).includes('askAgent'))
  assert.ok(!commands(pageMenu({ pageURL: 'https://example.com/', selectionText: 'a', isEditable: true }, { ...context, isPage: false })).includes('askAgent'))
})

test('a private window offers no Add to Dictionary or Inspect Element', () => {
  const params = { isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'] }
  assert.ok(commands(pageMenu(params)).includes('addToDictionary'))
  const items = commands(pageMenu(params, { isPrivate: true }))
  assert.ok(!items.includes('addToDictionary') && !items.includes('inspect'))
  assert.equal(items[0], 'replaceMisspelling')
  assert.deepEqual(labels(pageMenu({}, { isPrivate: true })), ['Back', 'Forward', 'Reload', '—', 'Print…'])
})

test('the bookmark menu fits what was clicked', () => {
  const commands = (options) => bookmarkMenu(options).map((item) => item.command || '-').join(' ')
  assert.equal(commands({ kind: 'page' }), 'openInNewTab openInNewWindow openInPrivateWindow - copyAddress - edit delete - addPage addFolder - hideBar')
  assert.equal(commands({ kind: 'folder', count: 2 }), 'openAll - edit delete - addPage addFolder - hideBar')
  assert.equal(bookmarkMenu({ kind: 'folder' })[0].enabled, false)
  assert.equal(commands(), 'addPage addFolder - hideBar')
})

test('a new tab shortcut can be opened elsewhere, copied, edited, removed, or all hidden', () => {
  assert.equal(tileMenu().map((item) => item.command || '-').join(' '), 'openInNewTab openInNewWindow openInPrivateWindow - copyAddress - edit delete - hide')
})

test('the back and forward menus list the pages that way, nearest first', () => {
  const page = (name) => ({ title: name, url: `https://${name}.test/` })
  const history = { entries: ['a', 'b', 'c', 'd', 'e'].map(page), index: 2 }
  const items = (direction) => navigationMenu(history, direction).map(({ label, arg }) => [label, arg])
  assert.deepEqual(items(-1), [['b', 1], ['a', 0]])
  assert.deepEqual(items(1), [['d', 3], ['e', 4]])
  assert.deepEqual(navigationMenu({ entries: [], index: -1 }, -1), [])
  assert.deepEqual(navigationMenu({ entries: [], index: -1 }, 1), [])
  // A page without a title shows its address; a long title is cut.
  const named = navigationMenu({ entries: [{ title: '', url: 'https://x.test/' }, { title: `${'long '.repeat(40)}`, url: 'https://y.test/' }, page('z')], index: 2 }, -1)
  assert.equal(named[0].label.length <= 60 && named[0].label.endsWith('…'), true)
  assert.equal(named[1].label, 'https://x.test/')
  const many = { entries: Array.from({ length: 40 }, (_, i) => page(`p${i}`)), index: 39 }
  assert.deepEqual([navigationMenu(many, -1).length, navigationMenu(many, -1)[0].arg], [15, 38])
})

test('the ad blocking menu stops blocking on a site, for good or once, and starts it again', () => {
  const blocking = adsMenu({ ads: 'block', label: 'example.com' })
  assert.deepEqual(labels(blocking), ['Blocking ads on example.com', '—', 'Stop on This Site', 'Stop on This Site Once', '—', 'Ad Blocking Settings…'])
  assert.equal(blocking[0].enabled, false)
  assert.deepEqual(commands(blocking), ['stopSite', 'stopOnce', 'settings'])
  const stopped = adsMenu({ ads: 'site', label: 'example.com' })
  assert.deepEqual(labels(stopped), ['Not blocking ads on example.com', '—', 'Block Ads on This Site', '—', 'Ad Blocking Settings…'])
  assert.deepEqual(commands(stopped), ['resume', 'settings'])
  // Once can still become for good.
  const once = adsMenu({ ads: 'once', label: 'example.com' })
  assert.equal(once[0].label, 'Not blocking ads on example.com until you leave it')
  assert.deepEqual(commands(once), ['stopSite', 'resume', 'settings'])
})

test('an extension\'s button menu goes to its store page, options, Settings, or removes it', () => {
  const items = extensionMenu({ name: 'Dark Reader', options: false })
  assert.deepEqual(labels(items), ['Dark Reader', '—', 'Options', 'Manage Extensions…', '—', 'Remove from Lit…'])
  assert.deepEqual(commands(items), ['store', 'options', 'manage', 'remove'])
  assert.equal(items[2].enabled, false)
  assert.equal(extensionMenu({ name: 'x', options: true })[2].enabled, true)
  // One with a side panel opens or closes it.
  assert.deepEqual(commands(extensionMenu({ name: 'x', options: true, sidePanel: 'open' })), ['store', 'sidePanel', 'options', 'manage', 'remove'])
  assert.equal(extensionMenu({ name: 'x', options: true, sidePanel: 'close' })[2].label, 'Close Side Panel')
  // One loaded unpacked has no store page to go to.
  assert.equal(extensionMenu({ name: 'x', options: true })[0].enabled, true)
  assert.equal(extensionMenu({ name: 'x', options: true, unpacked: true })[0].enabled, false)
})

test('bulk close commands skip pins', () => {
  const menu = (index, count) => tabMenu({ index, count, pinnedCount: 2 })
  assert.ok(labels(menu(0, 2)).includes('Unpin Tab'))
  assert.deepEqual(menu(0, 2).slice(-2).map(item => item.enabled), [false, false])
  assert.deepEqual(menu(0, 3).slice(-2).map(item => item.enabled), [true, true])
  assert.deepEqual(menu(2, 3).slice(-2).map(item => item.enabled), [false, false])
})
