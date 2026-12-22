const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describe, optionsUrl, iconFile, warnings, asks, addedWarnings, matches, guard, loadUnpacked, isInside, idOfKey, unpackedProblem } = require('../src/extensions')

const extension = (manifest, extra = {}) => ({ id: 'abc', name: manifest.name, version: manifest.version, manifest, ...extra })

test('describe gives what Settings lists, without unresolved message names', () => {
  assert.deepEqual(describe(extension({ name: 'Dark Reader', version: '4.9.1', description: 'Dark mode for every website.', options_ui: { page: 'ui/options.html' } })), {
    id: 'abc', name: 'Dark Reader', version: '4.9.1', description: 'Dark mode for every website.', options: true,
  })
  assert.deepEqual(describe(extension({ name: '__MSG_appName__', description: '__MSG_appDesc__' }, { version: '1.0' })), {
    id: 'abc', name: 'abc', version: '1.0', description: '', options: false,
  })
})

test('optionsUrl is the extension\'s options page, either way the manifest names it', () => {
  assert.equal(optionsUrl(extension({ options_ui: { page: 'options.html' } })), 'chrome-extension://abc/options.html')
  assert.equal(optionsUrl(extension({ options_page: '/settings/index.html' })), 'chrome-extension://abc/settings/index.html')
  assert.equal(optionsUrl(extension({})), null)
})

test('iconFile picks the smallest icon at least that big, else the biggest', () => {
  const manifest = { icons: { 16: 'icons/16.png', 48: 'icons/48.png', 128: '/icons/128.png' } }
  assert.equal(iconFile(manifest, 32), 'icons/48.png')
  assert.equal(iconFile(manifest, 16), 'icons/16.png')
  assert.equal(iconFile(manifest, 256), 'icons/128.png')
  assert.equal(iconFile({}, 32), null)
  assert.equal(iconFile({ icons: { big: 'x.png', 0: 'y.png' } }, 32), null)
})

test('warnings word what an extension may do, every site before the rest', () => {
  assert.deepEqual(warnings({ permissions: ['storage', 'tabs', 'contextMenus'], origins: ['<all_urls>'] }), [
    'Read and change all your data on all websites',
    'Read your browsing history',
  ])
  assert.deepEqual(warnings({ permissions: ['notifications', 'clipboardWrite'] }), ['Modify data you copy and paste', 'Display notifications'])
  assert.deepEqual(warnings({}), [])
})

test('warnings name up to three sites, then say a number of them', () => {
  assert.deepEqual(warnings({ origins: ['https://*.github.com/*', 'https://github.com/*'] }), ['Read and change your data on github.com'])
  assert.deepEqual(warnings({ origins: ['https://b.com/*', 'https://a.com:8080/*'] }), ['Read and change your data on a.com and b.com'])
  assert.deepEqual(warnings({ origins: ['https://a.com/*', 'https://b.com/*', 'https://c.com/*'] }), ['Read and change your data on a.com, b.com and c.com'])
  assert.deepEqual(warnings({ origins: ['https://a.com/*', 'https://b.com/*', 'https://c.com/*', 'https://d.com/*'] }), ['Read and change your data on a number of websites'])
  // Files are no site; every host of a scheme is every site.
  assert.deepEqual(warnings({ origins: ['file:///*'] }), [])
  assert.deepEqual(warnings({ origins: ['https://*/*'] }), ['Read and change all your data on all websites'])
})

test('asks counts host permissions and content scripts as sites, and Manifest V2 sites among permissions', () => {
  assert.deepEqual(asks({
    manifest_version: 3,
    permissions: ['storage'],
    host_permissions: ['https://a.com/*'],
    content_scripts: [{ matches: ['https://b.com/*'] }, {}],
  }), { permissions: ['storage'], origins: ['https://a.com/*', 'https://b.com/*'] })
  assert.deepEqual(asks({ manifest_version: 2, permissions: ['tabs', 'http://*/*'] }), { permissions: ['tabs', 'http://*/*'], origins: ['tabs', 'http://*/*'] })
  assert.deepEqual(asks({}), { permissions: [], origins: [] })
})

test('addedWarnings is what a newer version would warn of that the one before didn\'t', () => {
  const before = { permissions: ['storage'], host_permissions: ['https://a.com/*'] }
  assert.deepEqual(addedWarnings(before, { ...before, permissions: ['storage', 'tabs'] }), ['Read your browsing history'])
  assert.deepEqual(addedWarnings(before, { ...before, content_scripts: [{ matches: ['<all_urls>'] }] }), ['Read and change all your data on all websites'])
  assert.deepEqual(addedWarnings(before, { ...before, version: '2' }), [])
})

test('matches follows Chrome\'s match patterns', () => {
  assert.ok(matches('<all_urls>', 'https://a.com/x'))
  assert.ok(!matches('<all_urls>', 'chrome://settings'))
  assert.ok(matches('*://*.example.com/*', 'http://mail.example.com/inbox?x=1'))
  assert.ok(matches('*://*.example.com/*', 'https://example.com/'))
  assert.ok(!matches('*://*.example.com/*', 'https://notexample.com/'))
  assert.ok(matches('https://a.com/docs/*', 'https://a.com/docs/1'))
  assert.ok(!matches('https://a.com/docs/*', 'https://a.com/other'))
  assert.ok(!matches('https://a.com/*', 'http://a.com/'))
  assert.ok(matches('http://127.0.0.1/*', 'http://127.0.0.1:8080/page'))
  assert.ok(!matches('not a pattern', 'https://a.com/'))
})

// A stand-in for electron-chrome-extensions' router, with one extension of
// each kind of access. `newTab` adds tab 4, on Lit's new tab page, which
// the library knows only by its empty address.
function fakeRouter({ newTab = false, isPinned } = {}) {
  const sent = []
  const handlers = new Map()
  const tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://a.com/', title: 'A', favIconUrl: 'https://a.com/i.png' }, { id: 2, windowId: 1, index: 0, url: 'https://b.com/', title: 'B' }, { id: 3, windowId: 2, index: 0, url: 'https://c.com/', title: 'C' }]
  if (newTab) tabs.push({ id: 4, windowId: 1, index: 0, url: '', title: '' })
  const cookies = [{ name: 'a', domain: '.a.com', path: '/', secure: true }, { name: 'b', domain: 'b.com', path: '/' }]
  const handle = (name, callback) => handlers.set(name, { callback })
  const extensions = {
    none: { id: 'none', manifest: {} },
    tabs: { id: 'tabs', manifest: { permissions: ['tabs'] } },
    site: { id: 'site', manifest: { permissions: ['cookies', 'webNavigation'], host_permissions: ['https://*.a.com/*'], optional_host_permissions: ['https://c.com/*'] } },
    sub: { id: 'sub', manifest: { permissions: ['cookies'], host_permissions: ['https://mail.a.com/*'] } },
    active: { id: 'active', manifest: { permissions: ['activeTab'] } },
  }
  // What each was granted, as the library keeps it, changed in place.
  const granted = new Map(Object.values(extensions).map(({ id, manifest }) => [id, { permissions: [...(manifest.permissions || [])], origins: [...(manifest.host_permissions || [])] }]))
  handle('permissions.getAll', ({ extension }) => granted.get(extension.id))
  handle('permissions.request', ({ extension }, asked) => { granted.get(extension.id).origins.push(...(asked.origins || [])); return true })
  handle('permissions.remove', () => true)
  handle('cookies.remove', (_event, details) => ({ name: 'cookies.remove', details }))
  // Set answers with the first cookie of that name the page gets: for
  // 'shared', the whole domain's.
  handle('cookies.set', (_event, details) => (details.name === 'shared' ? { name: 'shared', domain: '.a.com', path: '/', secure: true } : { name: 'cookies.set', domain: details.domain || new URL(details.url).hostname, path: '/', secure: true }))
  handle('cookies.get', (_event, { name }) => ({ name, domain: '.a.com', path: '/', secure: true }))
  handle('cookies.getAll', (_event, { name } = {}) => cookies.filter((cookie) => name === undefined || cookie.name === name))
  handle('tabs.get', (_event, id) => tabs.find((tab) => tab.id === id))
  handle('tabs.insertCSS', () => 'inserted')
  handle('tabs.remove', () => { throw new Error('the library\'s remove') })
  for (const name of ['tabs.getCurrent', 'tabs.create', 'tabs.update']) handle(name, () => tabs[0])
  // The library's query, by window only.
  for (const name of ['tabs.query', 'tabs.getAllInWindow']) handle(name, (_event, asked = {}) => tabs.filter((tab) => asked.windowId === undefined || tab.windowId === asked.windowId))
  // Its windows keep the tabs they had when they opened: none.
  // The library's idea of the current window is long gone: none.
  handle('windows.get', (_event, id) => (id === -2 ? null : { id, tabs: [] }))
  for (const name of ['windows.getCurrent', 'windows.getLastFocused']) handle(name, () => null)
  for (const name of ['windows.create', 'windows.update']) handle(name, () => ({ id: 1, tabs: [] }))
  handle('windows.getAll', () => [{ id: 1, tabs: [] }])
  for (const name of ['webNavigation.getFrame', 'webNavigation.getAllFrames']) handle(name, () => 'frames')
  const router = {
    handlers,
    listeners: new Map([['tabs.onUpdated', [{ extensionId: 'none' }, { extensionId: 'tabs' }]], ['cookies.onChanged', [{ extensionId: 'none' }, { extensionId: 'site' }]]]),
    sendEvent: (target, name, ...args) => sent.push({ target, name, args }),
  }
  const closed = []
  guard(router, {
    // `active` was given tab 3 with a click.
    hasActiveTab: (id, tabId) => id === 'active' && tabId === 3,
    extensionOf: (id) => extensions[id], indexOf: (id) => (id === 2 ? 1 : -1), isActive: (id) => id === 2 || id === 3 || id === 4, currentWindowId: () => 1,
    isPinned,
    isNewTab: (id) => id === 4,
    // Tab 1 has moved on to b.com since the library last heard.
    urlOf: (id) => (id === 1 ? 'https://b.com/' : tabs.find((tab) => tab.id === id)?.url),
    closeTab: (id) => closed.push(id),
  })
  const call = (who, name, ...args) => Promise.resolve().then(() => handlers.get(name).callback({ extension: extensions[who] }, ...args))
  return { router, sent, call, closed }
}

test('guard lets only extensions with the cookies permission and the site reach cookies', async () => {
  const { call } = fakeRouter()
  await assert.rejects(call('none', 'cookies.get', { url: 'https://a.com/' }), /permission/)
  await assert.rejects(call('tabs', 'cookies.getAll', {}), /permission/)
  await assert.rejects(call('site', 'cookies.set', { url: 'https://b.com/' }), /permission/)
  assert.equal((await call('site', 'cookies.remove', { url: 'https://www.a.com/', name: 'a' })).name, 'cookies.remove')
  // Nor does setting one answer with another the extension can't reach.
  assert.equal(await call('sub', 'cookies.set', { url: 'https://mail.a.com/', name: 'shared' }), null)
  // Removing a cookie of the whole domain needs the whole domain.
  await assert.rejects(call('sub', 'cookies.remove', { url: 'https://mail.a.com/', name: 'a' }), /permission/)
  assert.deepEqual((await call('site', 'cookies.getAll', {})).map((cookie) => cookie.name), ['a'])
  // A cookie for the whole domain needs the whole domain, to read or set.
  assert.equal(await call('sub', 'cookies.get', { url: 'https://mail.a.com/', name: 'shared' }), null)
  assert.equal(await call('site', 'cookies.get', { url: 'https://mail.a.com/', name: 'shared' }).then((cookie) => cookie.name), 'shared')
  await assert.rejects(call('sub', 'cookies.set', { url: 'https://mail.a.com/', domain: '.a.com' }), /permission/)
  assert.equal((await call('site', 'cookies.set', { url: 'https://mail.a.com/', domain: '.a.com' })).name, 'cookies.set')
})

test('guard grants only declared optional sites, and takes back the ones given up', async () => {
  const { call } = fakeRouter()
  await assert.rejects(call('site', 'permissions.request', { origins: ['https://evil.com/*'] }), /undeclared/)
  await call('site', 'permissions.request', { origins: ['https://c.com/*'] })
  assert.ok((await call('site', 'cookies.set', { url: 'https://c.com/' })))
  await assert.rejects(call('site', 'permissions.remove', { permissions: ['cookies'] }), /Required/)
  assert.equal(await call('site', 'permissions.remove', { origins: ['https://c.com/*'] }), true)
  await assert.rejects(call('site', 'cookies.set', { url: 'https://c.com/' }), /permission/)
})

test('guard shows a tab the person gave an extension (activeTab), and only that one', async () => {
  const { call } = fakeRouter()
  assert.equal((await call('active', 'tabs.get', 3)).url, 'https://c.com/')
  assert.equal((await call('active', 'tabs.get', 2)).url, undefined)
  assert.equal(await call('active', 'tabs.insertCSS', 3, { code: 'a{}' }), 'inserted')
  await assert.rejects(call('active', 'tabs.insertCSS', 2, { code: 'a{}' }), /permission/)
})

test('guard asks nothing for what an extension already has', async () => {
  const { call } = fakeRouter()
  // The fake library would add the site again if asked; it isn't.
  assert.equal(await call('site', 'permissions.request', { origins: ['https://mail.a.com/*'], permissions: ['cookies'] }), true)
  assert.deepEqual((await call('site', 'permissions.getAll')).origins, ['https://*.a.com/*'])
  await call('site', 'permissions.request', { origins: ['https://c.com/*'] })
  assert.deepEqual((await call('site', 'permissions.getAll')).origins, ['https://*.a.com/*', 'https://c.com/*'])
})

test('extensions query the current pins in Lit', async () => {
  const { call } = fakeRouter({ isPinned: (id) => id === 1 })
  assert.deepEqual((await call('none', 'tabs.query', { pinned: true })).map(tab => tab.id), [1])
  assert.deepEqual((await call('none', 'tabs.query', { pinned: false })).map(tab => tab.id), [2, 3])
})

test('guard matches tabs by address as Chrome does: any port, *. sites', async () => {
  const { call } = fakeRouter()
  assert.deepEqual((await call('tabs', 'tabs.query', { url: 'https://*.com/*' })).map((tab) => tab.id), [1, 2, 3])
  assert.deepEqual((await call('tabs', 'tabs.query', { url: ['https://a.com/*', 'https://c.com/*'] })).map((tab) => tab.id), [1, 3])
  assert.deepEqual((await call('tabs', 'tabs.query', { url: 'http://a.com/*' })).map((tab) => tab.id), [])
})

test('guard matches tabs by title with * itself, only those the extension may see', async () => {
  const { call } = fakeRouter()
  assert.deepEqual((await call('tabs', 'tabs.query', { title: 'B*' })).map((tab) => tab.id), [2])
  assert.deepEqual((await call('tabs', 'tabs.query', { title: '*' })).map((tab) => tab.id), [1, 2, 3])
  assert.deepEqual((await call('tabs', 'tabs.query', { title: 'b' })).map((tab) => tab.id), [])
  assert.deepEqual((await call('none', 'tabs.query', { title: '*' })), [])
})

test('guard shows a tab on the new tab page at Chrome\'s, to those that may see it', async () => {
  const { call, router, sent } = fakeRouter({ newTab: true })
  // AdBlock's popup asks for the active tab and fails on one with no address.
  assert.deepEqual((await call('tabs', 'tabs.query', { active: true, lastFocusedWindow: true })).map(({ id, url, title }) => ({ id, url, title })),
    [{ id: 4, url: 'chrome://newtab/', title: 'New Tab' }, { id: 2, url: 'https://b.com/', title: 'B' }])
  assert.equal((await call('tabs', 'tabs.get', 4)).url, 'chrome://newtab/')
  // No site reaches it, so an extension without tabs sees no address.
  assert.equal((await call('site', 'tabs.get', 4)).url, undefined)
  router.listeners.set('tabs.onCreated', [{ extensionId: 'tabs' }])
  router.sendEvent(undefined, 'tabs.onCreated', { id: 4, url: '', title: '' })
  router.sendEvent(undefined, 'tabs.onUpdated', 4, { status: 'complete' }, { id: 4, url: '', title: '' })
  assert.deepEqual(sent.filter(({ target }) => target === 'tabs').map(({ name, args }) => [name, name === 'tabs.onCreated' ? args[0].url : args[2].url]),
    [['tabs.onCreated', 'chrome://newtab/'], ['tabs.onUpdated', 'chrome://newtab/']])
})

test('guard answers which tabs are active by each window, not the library\'s one active tab', async () => {
  const { call } = fakeRouter()
  assert.deepEqual((await call('tabs', 'tabs.query', { active: true })).map((tab) => tab.id), [2, 3])
  assert.deepEqual((await call('tabs', 'tabs.query', { active: false })).map((tab) => tab.id), [1])
  // The current window is Lit's window used last.
  assert.deepEqual((await call('tabs', 'tabs.query', { active: true, currentWindow: true })).map((tab) => tab.id), [2])
  assert.deepEqual((await call('tabs', 'tabs.query', { active: true, lastFocusedWindow: false })).map((tab) => tab.id), [3])
  assert.deepEqual((await call('tabs', 'tabs.query', { windowId: -2 })).map((tab) => tab.id), [1, 2])
  assert.equal((await call('tabs', 'windows.getCurrent')).id, 1)
  assert.equal((await call('tabs', 'windows.getLastFocused', { populate: true })).tabs.length, 2)
  assert.equal((await call('tabs', 'windows.get', -2)).id, 1)
})

test('guard hides tabs\' addresses and titles from extensions without tabs or the site, and gives their place', async () => {
  const { call } = fakeRouter()
  assert.deepEqual(await call('none', 'tabs.get', 2), { id: 2, windowId: 1, index: 1, active: true })
  assert.equal((await call('tabs', 'tabs.get', 2)).url, 'https://b.com/')
  const seen = await call('site', 'tabs.query', {})
  assert.deepEqual(seen.map((tab) => tab.title), ['A', undefined, undefined])
  // Asking by address only finds tabs it may see.
  assert.deepEqual((await call('none', 'tabs.query', { url: 'https://b.com/*' })), [])
  assert.deepEqual(await call('none', 'windows.getAll'), [{ id: 1 }])
  assert.deepEqual((await call('none', 'windows.getAll', { populate: true })).map((win) => win.tabs.map((tab) => [tab.id, tab.url])), [[[1, undefined], [2, undefined]]])
  assert.deepEqual((await call('tabs', 'windows.get', 1, { populate: true })).tabs.map((tab) => tab.url), ['https://a.com/', 'https://b.com/'])
  assert.deepEqual((await call('tabs', 'windows.create', {})).tabs.length, 2)
  await assert.rejects(call('none', 'tabs.insertCSS', 3, { code: 'a{}' }), /permission/)
  assert.equal(await call('tabs', 'tabs.insertCSS', 3, { code: 'a{}' }).catch(() => 'refused'), 'refused')
  // Checked against the page as it is now: tab 1 left a.com.
  await assert.rejects(call('site', 'tabs.insertCSS', 1, { code: 'a{}' }), /permission/)
  await call('site', 'permissions.request', { origins: ['https://c.com/*'] })
  assert.equal(await call('site', 'tabs.insertCSS', 3, { code: 'a{}' }), 'inserted')
  await assert.rejects(call('none', 'webNavigation.getAllFrames', { tabId: 1 }), /permission/)
  assert.equal(await call('site', 'webNavigation.getAllFrames', { tabId: 1 }), 'frames')
})

test('guard sends each extension events as it may see them', () => {
  const { router, sent } = fakeRouter()
  router.sendEvent(undefined, 'tabs.onUpdated', 2, { url: 'https://b.com/', status: 'loading' }, { id: 2, url: 'https://b.com/', title: 'B' })
  assert.deepEqual(sent.map(({ target, args }) => [target, args[1]]), [['none', { status: 'loading' }], ['tabs', { url: 'https://b.com/', status: 'loading' }]])
  sent.length = 0
  // Nothing left to say about a change it may not see.
  router.sendEvent(undefined, 'tabs.onUpdated', 2, { title: 'B' }, { id: 2, url: 'https://b.com/', title: 'B' })
  assert.deepEqual(sent.map(({ target }) => target), ['tabs'])
  sent.length = 0
  // Removed once, however often the library says so.
  router.listeners.set('tabs.onRemoved', [{ extensionId: 'none' }])
  router.sendEvent(undefined, 'tabs.onRemoved', 7, {})
  router.sendEvent(undefined, 'tabs.onRemoved', 7, {})
  assert.equal(sent.length, 1)
  sent.length = 0
  router.sendEvent(undefined, 'cookies.onChanged', { cookie: { domain: '.a.com', path: '/', secure: true } })
  router.sendEvent(undefined, 'cookies.onChanged', { cookie: { domain: 'b.com', path: '/' } })
  assert.deepEqual(sent.map(({ target }) => target), ['site'])
  sent.length = 0
  // Bookmarks, history and downloads go only to those with the permission.
  for (const name of ['bookmarks.onCreated', 'history.onVisited', 'downloads.onCreated', 'commands.onCommand']) router.listeners.set(name, [{ extensionId: 'none' }])
  for (const name of ['bookmarks.onCreated', 'history.onVisited', 'downloads.onCreated', 'commands.onCommand']) router.sendEvent(undefined, name, {})
  assert.deepEqual(sent.map(({ name }) => name), ['commands.onCommand'])
})

test('guard fails loudly when the library lacks a handler it guards', () => {
  assert.throws(() => guard({ handlers: new Map(), listeners: new Map(), sendEvent() {} }, { extensionOf() {}, indexOf: () => -1 }), /no cookies.get/)
})

test('addedWarnings asks about a site none before reached, even when the wording stays the same', () => {
  const four = { host_permissions: ['https://a.com/*', 'https://b.com/*', 'https://c.com/*', 'https://d.com/*'] }
  assert.deepEqual(addedWarnings(four, { host_permissions: [...four.host_permissions, 'https://e.com/*'] }), ['Read and change your data on e.com'])
  // Sites the ones before already reach ask nothing.
  assert.deepEqual(addedWarnings({ host_permissions: ['https://*.a.com/*'] }, { host_permissions: ['https://mail.a.com/inbox/*'] }), [])
  assert.deepEqual(addedWarnings({ host_permissions: ['<all_urls>'] }, { host_permissions: ['*://*/*'] }), [])
  assert.deepEqual(addedWarnings({ host_permissions: ['https://a.com/*'] }, { host_permissions: ['*://a.com/*'] }), ['Read and change your data on a.com'])
  // A site only scripted before asks when it becomes a host permission, but
  // not as a script where a host permission was.
  assert.deepEqual(addedWarnings({ content_scripts: [{ matches: ['https://a.com/*'] }] }, { content_scripts: [{ matches: ['https://a.com/*'] }], host_permissions: ['https://a.com/*'] }), ['Read and change your data on a.com'])
  assert.deepEqual(addedWarnings({ host_permissions: ['https://a.com/*'] }, { host_permissions: ['https://a.com/*'], content_scripts: [{ matches: ['https://a.com/*'] }] }), [])
  // A script that drops an exclusion, or gains a site, asks; one that only
  // narrows doesn't.
  const narrowed = { content_scripts: [{ matches: ['https://*/*'], exclude_matches: ['https://bank.com/*'] }] }
  assert.deepEqual(addedWarnings(narrowed, { content_scripts: [{ matches: ['https://*/*'] }] }), ['Read and change all your data on all websites'])
  assert.deepEqual(addedWarnings(narrowed, narrowed), [])
  assert.deepEqual(addedWarnings({ content_scripts: [{ matches: ['https://*/*'] }] }, narrowed), [])
  // Cookies, which Chrome doesn't word, ask too.
  assert.deepEqual(addedWarnings({ host_permissions: ['https://a.com/*'] }, { host_permissions: ['https://a.com/*'], permissions: ['cookies'] }), ['Read and change your cookies on the sites it can reach'])
  // A permission worded as one already had asks nothing.
  assert.deepEqual(addedWarnings({ permissions: ['tabs'] }, { permissions: ['tabs', 'webNavigation'] }), [])
})

test('guard counts an https grant for cookies that aren\'t Secure, and an activeTab click shows the tab', () => {
  const sent = []
  const handlers = new Map()
  for (const name of ['permissions.getAll', 'permissions.request', 'permissions.remove', 'cookies.get', 'cookies.set', 'cookies.remove', 'cookies.getAll', 'tabs.get', 'tabs.insertCSS', 'tabs.remove', 'tabs.getCurrent', 'tabs.create', 'tabs.update', 'tabs.query', 'tabs.getAllInWindow',
    'windows.get', 'windows.getCurrent', 'windows.getLastFocused', 'windows.create', 'windows.update', 'windows.getAll', 'webNavigation.getFrame', 'webNavigation.getAllFrames']) handlers.set(name, { callback: () => undefined })
  const extensions = {
    https: { id: 'https', manifest: { permissions: ['cookies'], host_permissions: ['https://a.com/*'] } },
    active: { id: 'active', manifest: { permissions: ['activeTab', 'contextMenus'] } },
    plain: { id: 'plain', manifest: {} },
  }
  const router = { handlers, listeners: new Map([['cookies.onChanged', [{ extensionId: 'https' }]]]), sendEvent: (target, name, ...args) => sent.push({ target, name, args }) }
  guard(router, { extensionOf: (id) => extensions[id], indexOf: () => -1 })
  router.sendEvent(undefined, 'cookies.onChanged', { cookie: { domain: 'a.com', path: '/', secure: false } })
  assert.equal(sent.length, 1)
  const tab = { id: 1, url: 'https://x.com/', title: 'X' }
  router.sendEvent('active', 'browserAction.onClicked', tab)
  router.sendEvent('plain', 'browserAction.onClicked', tab)
  router.sendEvent('plain', 'contextMenus.onClicked', { menuItemId: 'm' }, tab)
  assert.deepEqual(sent.slice(1).map(({ args }) => args.at(-1).url ?? null), ['https://x.com/', null, null])
})

test('guard closes tabs through Lit, not the library', async () => {
  const { call, closed } = fakeRouter()
  await call('none', 'tabs.remove', [1, 2])
  await call('none', 'tabs.remove', 3)
  assert.deepEqual(closed, [1, 2, 3])
})

test('loadUnpacked reads the saved folders, each once, and nothing from a bad file', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-unpacked-'))
  const file = path.join(folder, 'unpacked-extensions.json')
  try {
    assert.deepEqual(loadUnpacked(file), [])
    fs.writeFileSync(file, JSON.stringify(['/a/one', 'relative/two', '/a/one', 3, '/b/three']))
    assert.deepEqual(loadUnpacked(file), ['/a/one', '/b/three'])
    fs.writeFileSync(file, '{ not json')
    assert.deepEqual(loadUnpacked(file), [])
    fs.writeFileSync(file, JSON.stringify({ folders: ['/a'] }))
    assert.deepEqual(loadUnpacked(file), [])
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('isInside tells a folder\'s contents from the folder itself and its neighbors', () => {
  assert.equal(isInside('/p/Extensions/abc/1.0_0', '/p/Extensions'), true)
  assert.equal(isInside('/p/Extensions', '/p/Extensions'), false)
  assert.equal(isInside('/p/Extensions-mine/x', '/p/Extensions'), false)
  assert.equal(isInside('/p/Extensions/../mine', '/p/Extensions'), false)
  assert.equal(isInside('/elsewhere/..folder', '/elsewhere'), true)
})

test('idOfKey gives the id Chromium takes from a manifest key', () => {
  // As Electron gave for an extension with this key.
  assert.equal(idOfKey('MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBALomv7sWDQ8NijVpFG9YCN7yRx2JGUj96Jyvf5uQsmBLn3umb5DCm8jxecD1g2vmL9AuukkRHTBgXjL6+TEm4tsCAwEAAQ=='), 'hcocfhkkcdpnnikodinicnoadjphijom')
  assert.equal(idOfKey(undefined), null)
  assert.equal(idOfKey(''), null)
})

test('unpackedProblem refuses all but Manifest V3', () => {
  assert.equal(unpackedProblem({ manifest_version: 3, name: 'Mine', version: '1' }), null)
  assert.match(unpackedProblem({ manifest_version: 2, name: 'Old' }), /Manifest V3 extensions only, and this one is Manifest V2/)
  assert.match(unpackedProblem({ name: 'No version' }), /missing its manifest_version/)
  assert.match(unpackedProblem([]), /isn’t a manifest/)
  assert.match(unpackedProblem(null), /isn’t a manifest/)
})
