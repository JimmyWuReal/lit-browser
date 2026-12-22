// Chrome extensions, each profile's own. They install from the Chrome Web
// Store (electron-chrome-web-store) into the profile's Extensions folder,
// and run with the chrome.* APIs electron-chrome-extensions adds to
// Electron's own: tabs and windows (Lit's), the toolbar button and its
// popup, and right-click menu items. Main sets both up in each profile's
// session and ties them to its tabs. This is the plain part: what Settings
// lists of each, which icon it shows, and what Lit says an extension may do
// before it is added; and which folders were loaded unpacked. Tested in
// test/extensions.test.js.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { globMatches } = require('./patterns')

const STORE_URL = 'https://chromewebstore.google.com/'
// The profile's folder holds its extensions here, one folder per extension
// id, each holding a folder per version.
const FOLDER = 'Extensions'
// How often Lit asks the Web Store for newer versions, as Chrome does.
const UPDATE_EVERY = 5 * 60 * 60 * 1000

// Unpacked extensions: folders loaded where they are, as with Chrome's Load
// unpacked, for people making one. The profile keeps their paths in this
// file (a JSON list), and loads them again at launch.
const UNPACKED_FILE = 'unpacked-extensions'

// The saved folders: absolute paths, each once; none if the file is missing
// or broken.
function loadUnpacked(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(list) ? [...new Set(list.filter((each) => typeof each === 'string' && path.isAbsolute(each)))] : []
  } catch {
    return []
  }
}

// Whether `file` is in `folder` (and not the folder itself).
function isInside(file, folder) {
  const relative = path.relative(folder, file)
  return Boolean(relative) && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative)
}

// The id Chromium gives an extension whose manifest has this `key` (its
// public key, base64): the first 32 hex digits of the key's SHA-256, written
// a–p. Without a key, Chromium takes the id from the folder's path instead.
function idOfKey(key) {
  if (typeof key !== 'string' || !key) return null
  const digest = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
  return [...digest].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('')
}

// Why a folder's manifest (as parsed) can't be loaded unpacked, or null.
// Lit runs Manifest V3 extensions only, as Chrome now does.
function unpackedProblem(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return 'Its manifest.json isn’t a manifest.'
  if (manifest.manifest_version !== 3) return `Lit runs Manifest V3 extensions only, and this one is ${Number.isInteger(manifest.manifest_version) ? `Manifest V${manifest.manifest_version}` : 'missing its manifest_version'}.`
  return null
}

// A manifest string still naming a message (__MSG_name__) is no use to show.
const shown = (text) => (typeof text === 'string' && !/^__MSG_\w+__$/.test(text) ? text.trim() : '')

// The extension's options page, as an address, or null if it has none.
function optionsUrl({ id, manifest }) {
  const page = manifest.options_ui?.page || manifest.options_page
  return typeof page === 'string' && page ? `chrome-extension://${id}/${page.replace(/^\//, '')}` : null
}

// What Settings lists of a loaded extension (Electron's Extension).
function describe(extension) {
  const { id, name, version, manifest } = extension
  return {
    id,
    name: shown(name) || shown(manifest.name) || id,
    version: version || manifest.version || '',
    description: shown(manifest.description),
    options: optionsUrl(extension) !== null,
  }
}

// The file of the manifest's icon closest to `size` pixels: the smallest at
// least that big, else the biggest; null if it has none.
function iconFile(manifest, size) {
  const icons = Object.entries(manifest?.icons || {})
    .map(([key, file]) => [Number(key), file])
    .filter(([pixels, file]) => pixels > 0 && typeof file === 'string' && file)
    .sort(([a], [b]) => a - b)
  if (!icons.length) return null
  return (icons.find(([pixels]) => pixels >= size) || icons.at(-1))[1].replace(/^\//, '')
}

// Host patterns that reach every site.
const ALL_SITES = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*', '*://*/', 'http://*/', 'https://*/'])
// A pattern's host, for the warning (`*.example.com` says example.com), or
// null for one that is no site, such as a file:// pattern.
function hostOf(pattern) {
  const match = /^(?:\*|https?|wss?|ftp):\/\/([^/]+)/.exec(pattern)
  if (!match || match[1] === '*') return null
  return match[1].replace(/^\*\./, '').replace(/:\d+$/, '')
}

// Chrome's wording for the permissions that get one, in its order. Lit also
// words `cookies`, which Chrome doesn't: with a site, it reads the site's
// sign-ins, so adding it (or an update adding it) should say so.
const PERMISSIONS = [
  [['cookies'], 'Read and change your cookies on the sites it can reach'],
  [['history'], 'Read and change your browsing history'],
  [['tabs', 'webNavigation'], 'Read your browsing history'],
  [['bookmarks'], 'Read and change your bookmarks'],
  [['topSites'], 'Read a list of your most frequently visited websites'],
  [['declarativeNetRequest', 'declarativeNetRequestWithHostAccess'], 'Block content on any page'],
  [['clipboardRead'], 'Read data you copy and paste'],
  [['clipboardWrite'], 'Modify data you copy and paste'],
  [['downloads'], 'Manage your downloads'],
  [['notifications'], 'Display notifications'],
  [['geolocation'], 'Detect your physical location'],
  [['desktopCapture'], 'Capture content of your screen'],
  [['privacy'], 'Change your privacy-related settings'],
  [['management'], 'Manage your apps, extensions, and themes'],
  [['nativeMessaging'], 'Communicate with cooperating native applications'],
  [['debugger'], 'Access the page debugger backend'],
  [['proxy'], 'Change your proxy settings'],
]

// What an extension may do, as Chrome words it, for the question before it
// is added or given more permissions. `asked` is { permissions, origins }:
// the permissions it asks for and the sites it would reach (its host
// permissions and where its content scripts run).
function warnings({ permissions = [], origins = [] }) {
  const lines = []
  const patterns = origins.filter((pattern) => typeof pattern === 'string')
  if (patterns.some((pattern) => ALL_SITES.has(pattern))) lines.push('Read and change all your data on all websites')
  else {
    const hosts = [...new Set(patterns.map(hostOf).filter(Boolean))].sort()
    if (hosts.length === 1) lines.push(`Read and change your data on ${hosts[0]}`)
    else if (hosts.length === 2) lines.push(`Read and change your data on ${hosts[0]} and ${hosts[1]}`)
    else if (hosts.length === 3) lines.push(`Read and change your data on ${hosts[0]}, ${hosts[1]} and ${hosts[2]}`)
    else if (hosts.length > 3) lines.push('Read and change your data on a number of websites')
  }
  const asked = new Set(permissions)
  for (const [names, line] of PERMISSIONS) if (names.some((name) => asked.has(name))) lines.push(line)
  return lines
}

// What a manifest asks for, as `warnings` takes it.
function asks(manifest) {
  const scripts = Array.isArray(manifest?.content_scripts) ? manifest.content_scripts : []
  return {
    permissions: Array.isArray(manifest?.permissions) ? manifest.permissions : [],
    origins: [
      ...(Array.isArray(manifest?.host_permissions) ? manifest.host_permissions : []),
      // Manifest V2 lists sites among its permissions.
      ...(manifest?.manifest_version === 2 && Array.isArray(manifest.permissions) ? manifest.permissions : []),
      ...scripts.flatMap((script) => (Array.isArray(script?.matches) ? script.matches : [])),
    ],
  }
}

// Whether one host pattern reaches everything another does: the same, or
// wider in scheme, host and path.
const PATTERN = /^(\*|https?|wss?|ftp|file):\/\/([^/]*)(\/.*)$/
function covers(wide, narrow) {
  if (wide === narrow || wide === '<all_urls>') return true
  const a = PATTERN.exec(wide)
  const b = PATTERN.exec(narrow)
  if (!a || !b) return false
  const [, scheme, host, path] = a
  const [, theirScheme, theirHost, theirPath] = b
  if (scheme !== theirScheme && !(scheme === '*' && ['http', 'https', 'ws', 'wss', '*'].includes(theirScheme))) return false
  if (host !== '*' && host !== theirHost) {
    if (!host.startsWith('*.')) return false
    const base = host.slice(2)
    const named = theirHost.replace(/^\*\./, '')
    if (named !== base && !named.endsWith(`.${base}`)) return false
  }
  return path === '/*' || path === theirPath
}

// What a newer version would warn of that the one before didn't: the
// permissions it adds, and the sites none of the ones before reach (a fifth
// site words the same as four). Host permissions give more than a content
// script on the same site (its cookies, its tabs), so a site only scripted
// before still asks when it becomes a host permission. An update that asks
// for more is asked about before it loads.
function addedWarnings(before, after) {
  const had = asks(before)
  const wants = asks(after)
  const hosts = (manifest) => asks({ ...manifest, content_scripts: [] }).origins
  const hadHosts = hosts(before)
  const isPattern = (pattern) => PATTERN.test(pattern) || pattern === '<all_urls>'
  const reachedBy = (wides, pattern) => wides.some((wide) => covers(wide, pattern))
  const warned = new Set(warnings({ permissions: had.permissions }))
  const permissions = warnings({ permissions: wants.permissions.filter((name) => !had.permissions.includes(name)) }).filter((line) => !warned.has(line))
  // A script's site is reached before by a host before, or by a script
  // before that ran there narrowed no less: without exclusions or globs, or
  // with the same ones (dropping an exclusion widens it).
  const scripts = (manifest) => (Array.isArray(manifest?.content_scripts) ? manifest.content_scripts : []).filter((script) => script && typeof script === 'object')
  const NARROWING = ['exclude_matches', 'include_globs', 'exclude_globs']
  const narrowing = (script) => JSON.stringify(NARROWING.map((key) => (Array.isArray(script[key]) ? [...script[key]].sort() : [])))
  const UNNARROWED = narrowing({})
  const scriptReached = (script, pattern) => reachedBy(hadHosts, pattern) || scripts(before).some((old) =>
    (Array.isArray(old.matches) ? old.matches : []).some((wide) => covers(wide, pattern)) && [UNNARROWED, narrowing(script)].includes(narrowing(old)))
  // A new host is new unless a host before reached it.
  const origins = [
    ...hosts(after).filter((pattern) => isPattern(pattern) && !reachedBy(hadHosts, pattern)),
    ...scripts(after).flatMap((script) => (Array.isArray(script.matches) ? script.matches : [])
      .filter((pattern) => isPattern(pattern) && !scriptReached(script, pattern))),
  ]
  return [...warnings({ origins }), ...permissions]
}

// Whether a host permission's match pattern (https://*.example.com/*,
// <all_urls>) covers `url`, as Chrome matches them.
function matches(pattern, url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const scheme = parsed.protocol.slice(0, -1)
  if (pattern === '<all_urls>') return ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(scheme)
  const match = /^(\*|https?|wss?|ftp|file):\/\/([^/]*)(\/.*)$/.exec(pattern)
  if (!match) return false
  const [, wanted, host, path] = match
  if (wanted === '*' ? !['http', 'https', 'ws', 'wss'].includes(scheme) : wanted !== scheme) return false
  const name = host.replace(/:(\d+|\*)$/, '')
  if (wanted !== 'file' && name !== '*') {
    if (name.startsWith('*.')) {
      const base = name.slice(2)
      if (parsed.hostname !== base && !parsed.hostname.endsWith(`.${base}`)) return false
    } else if (parsed.hostname !== name) return false
  }
  return globMatches(path, parsed.pathname + parsed.search)
}

// What an extension was granted, { permissions, origins }: whether it may
// reach a site, and see a tab's address and title (its `tabs` permission,
// or the site).
const reaches = (granted, url) => typeof url === 'string' && granted.origins.some((pattern) => matches(pattern, url))
const sees = (granted, url) => granted.permissions.includes('tabs') || reaches(granted, url)
const TAB_PRIVATE = ['url', 'pendingUrl', 'title', 'favIconUrl']
// Where Chrome's new tab page is, which extensions know to leave alone.
const NEW_TAB_URL = 'chrome://newtab/'
// Whether an extension reaches a cookie's site: a Secure cookie by https
// only, any other by either.
function reachesCookie(granted, { domain = '', path, secure } = {}) {
  const where = `${domain.replace(/^\./, '')}${path || '/'}`
  return reaches(granted, `https://${where}`) || (!secure && reaches(granted, `http://${where}`))
}

// electron-chrome-extensions answers every extension alike: any one could
// read every cookie (sign-ins too), every tab's address and title, and every
// navigation, whatever it asked for when it was added. This puts Chrome's
// checks around the library's handlers and events, in `router` (its
// ExtensionRouter: `handlers` by API name, each { callback(event, ...args) }
// with event.extension; `listeners` by event name; `sendEvent`). Tabs it
// describes get their place among their window's tabs from `indexOf(tabId)`
// (-1 if not known), as the library's go stale as tabs move, and whether
// they are active from `isActive(tabId)` (undefined if not known), as the
// library keeps one active tab across all windows. `currentWindowId()` is
// the window chrome.tabs.query's currentWindow and lastFocusedWindow mean,
// which the library ignores. A window's tabs are its tabs now, not the
// library's copy from when it opened. `urlOf(tabId)` is the address its page
// is on now, `isNewTab(tabId)` whether it is still Lit's new tab page (a
// page that loaded nothing, so its address is empty; extensions see
// Chrome's, NEW_TAB_URL, and some, like AdBlock, fail on none), and `closeTab(tabId)` closes it as Lit does (the page may ask
// to stay; the library hears it went once it has). `extensionOf(id)` is the
// loaded extension. Throws if the library no longer
// has a handler it guards, so an update to it can't drop a check unseen.
// What an extension was granted, as electron-chrome-extensions keeps it (its
// router's permissions.getAll): { permissions, origins }.
function rightsOf(router) {
  const permissionsOf = router.handlers.get('permissions.getAll')?.callback
  return (extension) => {
    const own = extension && permissionsOf?.({ extension })
    return {
      permissions: own?.permissions ?? extension?.manifest?.permissions ?? [],
      origins: own?.origins ?? extension?.manifest?.host_permissions ?? [],
    }
  }
}

// Events only extensions with a permission hear, by API.
const EVENT_PERMISSIONS = { webNavigation: 'webNavigation', bookmarks: 'bookmarks', history: 'history', downloads: 'downloads', sessions: 'sessions' }

function guard(router, { extensionOf, indexOf, isActive = () => undefined, isPinned = () => undefined, currentWindowId = () => undefined, urlOf = () => undefined, isNewTab = () => false, closeTab = () => {}, hasActiveTab = () => false }) {
  const permissionsOf = router.handlers.get('permissions.getAll')?.callback
  const rightsFor = rightsOf(router)
  // Its rights, and the extension's id, for the tabs it was given.
  const granted = (extension) => ({ ...rightsFor(extension), id: extension?.id })
  // Whether it may see a tab's address: by its rights, or as a tab the
  // person gave it (activeTab).
  const given = (rights, tabId) => rights.permissions.includes('activeTab') && Number.isInteger(tabId) && hasActiveTab(rights.id, tabId)
  const seesTab = (rights, tab) => sees(rights, tab?.url) || given(rights, tab?.id)
  // A tab on Lit's new tab page, at Chrome's.
  const newTabAt = (tab) => (tab && typeof tab === 'object' && !tab.url && isNewTab(tab.id) ? { ...tab, url: NEW_TAB_URL, title: tab.title || 'New Tab' } : tab)
  const shownTab = (rights, tab) => {
    if (!tab || typeof tab !== 'object') return tab
    const shown = { ...newTabAt(tab) }
    const index = indexOf(tab.id)
    if (index >= 0) shown.index = index
    const pinned = isPinned(tab.id)
    if (typeof pinned === 'boolean') shown.pinned = pinned
    const active = isActive(tab.id)
    if (typeof active === 'boolean') shown.active = active
    if (!seesTab(rights, shown)) for (const key of TAB_PRIVATE) delete shown[key]
    return shown
  }
  const clickedTab = (rights, tab) => shownTab(rights.permissions.includes('activeTab') ? { ...rights, permissions: [...rights.permissions, 'tabs'] } : rights, tab)
  // A window without its tabs, as events and calls without `populate` give it.
  const bareWindow = (win) => {
    if (!win || typeof win !== 'object') return win
    const { tabs, ...rest } = win
    return rest
  }
  const refuse = (name) => { throw new Error(`${name} needs a permission this extension doesn't have.`) }
  const handlerOf = (name) => {
    const handler = router.handlers.get(name)
    if (!handler) throw new Error(`electron-chrome-extensions has no ${name} to guard.`)
    return handler
  }
  const wrap = (name, around) => {
    const handler = handlerOf(name)
    const original = handler.callback
    handler.callback = (event, ...args) => around(granted(event.extension), (...again) => original(event, ...again), args, event)
  }

  for (const name of ['cookies.get', 'cookies.set', 'cookies.remove']) {
    wrap(name, async (rights, run, [details]) => {
      if (!rights.permissions.includes('cookies') || !reaches(rights, details?.url)) refuse(name)
      // A cookie set for a domain reaches all of it, so the extension must too.
      if (name === 'cookies.set' && details.domain && !reachesCookie(rights, { domain: details.domain, path: details.path, secure: details.secure })) refuse(name)
      const result = await run(details)
      // The library answers set with the first cookie of that name the page
      // gets, which may be another, its whole domain's.
      return name === 'cookies.set' && result && !reachesCookie(rights, result) ? null : result
    })
  }
  // Removing takes every cookie of that name the page gets, some maybe its
  // whole domain's, which the extension must reach too.
  const findCookies = handlerOf('cookies.getAll').callback
  const remove = handlerOf('cookies.remove')
  const checkedRemove = remove.callback
  remove.callback = async (event, details, ...rest) => {
    const named = await findCookies(event, { url: details?.url, name: details?.name })
    if (Array.isArray(named) && named.some((cookie) => !reachesCookie(granted(event.extension), cookie))) refuse('cookies.remove')
    return checkedRemove(event, details, ...rest)
  }
  // The cookie found for a page may be its whole domain's (a sign-in shared
  // with other sites), which the extension must reach too, as in getAll.
  const getCookie = handlerOf('cookies.get')
  const checkedGet = getCookie.callback
  getCookie.callback = async (event, ...args) => {
    const cookie = await checkedGet(event, ...args)
    return cookie && !reachesCookie(granted(event.extension), cookie) ? null : cookie
  }
  wrap('cookies.getAll', async (rights, run, [details]) => {
    if (!rights.permissions.includes('cookies')) refuse('cookies.getAll')
    const cookies = await run(details)
    return Array.isArray(cookies) ? cookies.filter((cookie) => reachesCookie(rights, cookie)) : cookies
  })
  const queryTabs = handlerOf('tabs.query').callback
  const byPlace = (a, b) => a.windowId - b.windowId || a.index - b.index
  // CSS can read a page (by its selectors), so only on sites it reaches: the
  // page as it is now, not as the library last heard, inserted right away.
  wrap('tabs.insertCSS', (rights, run, [tabId, details]) => (reaches(rights, urlOf(tabId)) || given(rights, tabId) ? run(tabId, details) : refuse('tabs.insertCSS')))
  // The library forgets a tab as it is asked to close, though its page may
  // ask to stay; Lit closes it, and the library hears it went once it has.
  wrap('tabs.remove', (rights, run, [ids]) => {
    for (const id of [ids].flat()) if (Number.isInteger(id)) closeTab(id)
  })
  for (const name of ['tabs.get', 'tabs.getCurrent', 'tabs.create', 'tabs.update']) {
    wrap(name, async (rights, run, args) => shownTab(rights, await run(...args)))
  }
  for (const name of ['tabs.query', 'tabs.getAllInWindow']) {
    wrap(name, async (rights, run, args) => {
      const asked = name === 'tabs.query' ? args[0] || {} : {}
      // Lit answers these itself (see isActive and currentWindowId), and
      // matches addresses as Chrome does (any port, *.site), which the
      // library doesn't, and titles without backtracking (see
      // src/patterns.js), which the library's regular expressions do.
      const { active, pinned, currentWindow, lastFocusedWindow, url, title, ...rest } = asked
      const current = currentWindowId()
      if (rest.windowId === -2 && current !== undefined) rest.windowId = current
      let tabs = await (name === 'tabs.query' ? run(rest) : run(...args))
      if (!Array.isArray(tabs)) return tabs
      tabs = tabs.map(newTabAt)
      // Asking by address or title tells what a tab shows, so only those it may see answer.
      if (asked.url !== undefined || asked.title !== undefined) tabs = tabs.filter((tab) => seesTab(rights, tab))
      if (url !== undefined) tabs = tabs.filter((tab) => typeof tab.url === 'string' && [url].flat().some((pattern) => matches(pattern, tab.url)))
      if (typeof title === 'string') tabs = tabs.filter((tab) => typeof tab.title !== 'string' || globMatches(title, tab.title))
      tabs = tabs.map((tab) => shownTab(rights, tab)).sort(byPlace)
      if (pinned !== undefined) tabs = tabs.filter((tab) => tab.pinned === pinned)
      if (active !== undefined) tabs = tabs.filter((tab) => tab.active === active)
      for (const inCurrent of [currentWindow, lastFocusedWindow]) {
        if (typeof inCurrent === 'boolean') tabs = tabs.filter((tab) => (tab.windowId === current) === inCurrent)
      }
      return tabs
    })
  }
  // With `populate` (always, for a new window), its tabs as they are now.
  const shownWindow = async (rights, win, event, populate) => {
    const bare = bareWindow(win)
    if (!populate || !bare || typeof bare !== 'object') return bare
    const tabs = await queryTabs(event, { windowId: bare.id })
    return { ...bare, tabs: (Array.isArray(tabs) ? tabs : []).map((tab) => shownTab(rights, tab)).sort(byPlace) }
  }
  // Where each call has its getInfo (populate), if it takes one.
  const INFO = { 'windows.get': 1, 'windows.getCurrent': 0, 'windows.getLastFocused': 0 }
  // The current window is Lit's (see currentWindowId), as for tabs.query.
  const getWindow = handlerOf('windows.get').callback
  const CURRENT = { 'windows.getCurrent': true, 'windows.getLastFocused': true }
  for (const name of ['windows.get', 'windows.getCurrent', 'windows.getLastFocused', 'windows.create', 'windows.update']) {
    wrap(name, async (rights, run, args, event) => {
      const current = currentWindowId()
      const win = current !== undefined && (CURRENT[name] || (name === 'windows.get' && args[0] === -2))
        ? await getWindow(event, current, args[INFO[name]])
        : await run(...args)
      return shownWindow(rights, win, event, name === 'windows.create' || args[INFO[name]]?.populate === true)
    })
  }
  wrap('windows.getAll', async (rights, run, args, event) => {
    const windows = await run(...args)
    return Array.isArray(windows) ? Promise.all(windows.map((win) => shownWindow(rights, win, event, args[0]?.populate === true))) : windows
  })
  // The library adds any site asked for, and never takes one away.
  const ownPermissions = (extension) => (extension && permissionsOf?.({ extension })) || null
  wrap('permissions.request', (rights, run, [asked = {}], event) => {
    const manifest = event.extension?.manifest || {}
    const declared = [...(manifest.host_permissions || []), ...(manifest.optional_host_permissions || [])]
    if ((asked.origins || []).some((origin) => !declared.some((pattern) => covers(pattern, origin)))) {
      throw new Error('Permissions request includes an undeclared site.')
    }
    // What it has already needs no asking, as in Chrome.
    const has = (asked.permissions || []).every((name) => rights.permissions.includes(name))
      && (asked.origins || []).every((origin) => rights.origins.some((pattern) => covers(pattern, origin)))
    return has ? true : run(asked)
  })
  wrap('permissions.remove', (rights, run, [asked = {}], event) => {
    const manifest = event.extension?.manifest || {}
    const required = new Set([...(manifest.permissions || []), ...(manifest.host_permissions || [])])
    const names = [...(asked.permissions || []), ...(asked.origins || [])]
    if (names.some((name) => required.has(name))) throw new Error('Required permissions can’t be removed.')
    const own = ownPermissions(event.extension)
    if (own) {
      own.permissions = own.permissions.filter((name) => !names.includes(name))
      own.origins = own.origins.filter((name) => !names.includes(name))
    }
    return true
  })
  for (const name of ['webNavigation.getFrame', 'webNavigation.getAllFrames']) {
    wrap(name, (rights, run, args) => (rights.permissions.includes('webNavigation') ? run(...args) : refuse(name)))
  }

  // Each event goes to each extension as it may see it, or not at all.
  const eventFor = (rights, name, args) => {
    switch (name) {
      case 'tabs.onCreated': return [shownTab(rights, args[0])]
      case 'tabs.onUpdated': {
        const [tabId, change = {}, tab] = args
        const shown = seesTab(rights, newTabAt(tab)) ? change : Object.fromEntries(Object.entries(change).filter(([key]) => !TAB_PRIVATE.includes(key)))
        return Object.keys(shown).length ? [tabId, shown, shownTab(rights, tab)] : null
      }
      case 'windows.onCreated':
      case 'windows.onBoundsChanged': return [bareWindow(args[0])]
      case 'cookies.onChanged': return rights.permissions.includes('cookies') && reachesCookie(rights, args[0]?.cookie) ? args : null
      // A click on its button or its right-click item grants activeTab, as
      // in Chrome; without that, the tab goes as any other.
      case 'browserAction.onClicked': return [clickedTab(rights, args[0])]
      case 'contextMenus.onClicked': return [args[0], clickedTab(rights, args[1])]
      default: {
        const needed = EVENT_PERMISSIONS[name.split('.')[0]]
        return needed && !rights.permissions.includes(needed) ? null : args
      }
    }
  }
  const send = router.sendEvent.bind(router)
  // The library says a tab closed by chrome.tabs.remove is removed twice: as
  // it is asked, and as its page goes.
  const removedTabs = new Set()
  router.sendEvent = (target, name, ...args) => {
    if (name === 'tabs.onRemoved' && !target) {
      if (removedTabs.has(args[0])) return
      removedTabs.add(args[0])
    }
    const ids = target ? [target] : [...new Set((router.listeners.get(name) || []).map((listener) => listener.extensionId))]
    for (const id of ids) {
      const shown = eventFor(granted(extensionOf(id)), name, args)
      if (shown) send(id, name, ...shown)
    }
  }
}

module.exports = { STORE_URL, NEW_TAB_URL, FOLDER, UPDATE_EVERY, UNPACKED_FILE, loadUnpacked, isInside, idOfKey, unpackedProblem, describe, optionsUrl, iconFile, warnings, asks, addedWarnings, matches, reaches, rightsOf, guard }
