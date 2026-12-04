// Main's side of the chrome.* APIs Lit answers itself (src/extension-apis.js
// asks), each through electron-chrome-extensions' router: those the library
// leaves out or only pretends to answer, made from Lit's own tabs,
// bookmarks, history, downloads and toolbar. `setUpHost` takes what it needs
// of Lit as callbacks (`lit`, see setUpExtensions in src/profile-extensions.js); the rest
// here is plain and tested in test/extension-host.test.js. The network APIs
// are src/extension-requests.js's.
const shortcuts = require('./shortcuts')
const bookmarkStore = require('./bookmarks')
const { matches } = require('./extensions')
const { globMatches, regexOf, free } = require('./patterns')

// Keyboard shortcuts (chrome.commands). A manifest's suggested key, in
// Chrome's words ("Ctrl+Shift+Y", "Command+Shift+X", "MacCtrl+Comma"), as a
// Lit accelerator (see src/shortcuts.js), or null if it names none Lit can
// use. Chrome on a Mac reads Ctrl as ⌘ unless the key is for the Mac.
const CHROME_KEYS = { Comma: ',', Period: '.', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Space: 'Space', Insert: 'Insert', Delete: 'Delete', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right' }
function acceleratorOf(chromeKey, forMac = true) {
  if (typeof chromeKey !== 'string' || !chromeKey) return null
  const parts = chromeKey.split('+').map((part) => part.trim())
  const key = parts.pop()
  const held = new Set()
  for (const part of parts) {
    if (part === 'Ctrl') held.add(forMac ? 'CmdOrCtrl' : 'Ctrl')
    else if (part === 'Command') held.add('CmdOrCtrl')
    else if (part === 'MacCtrl') held.add('Ctrl')
    else if (part === 'Alt') held.add('Alt')
    else if (part === 'Shift') held.add('Shift')
    else return null
  }
  const name = /^[A-Za-z0-9]$/.test(key) ? key.toUpperCase() : /^F([1-9]|1[0-2])$/.test(key) ? key : CHROME_KEYS[key]
  if (!name) return null
  const accelerator = [...['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl'].filter((modifier) => held.has(modifier)), name].join('+')
  return shortcuts.problem(accelerator) ? null : accelerator
}
// The commands of a manifest, each { name, description, suggested } (the
// accelerator it suggests for the Mac, or '').
function commandsOf(manifest) {
  const listed = manifest?.commands && typeof manifest.commands === 'object' ? manifest.commands : {}
  return Object.entries(listed).filter(([, details]) => details && typeof details === 'object').map(([name, details]) => {
    const suggested = typeof details.suggested_key === 'string' ? details.suggested_key : details.suggested_key?.mac || details.suggested_key?.default
    const forMac = typeof details.suggested_key === 'object' && Boolean(details.suggested_key?.mac)
    const description = typeof details.description === 'string' ? details.description : ''
    return { name, description, suggested: acceleratorOf(suggested, !forMac) || '' }
  })
}
// Every extension's shortcut, given the extensions (each { id, manifest }),
// what people chose (`chosen[id][command]`, '' for none) and the
// accelerators Lit's own commands use (`taken`, a Set): each extension's
// commands, each with the `accelerator` it has. A suggested key Lit or an
// earlier extension already uses goes unused, as in Chrome; one chosen
// always wins over a suggestion.
function assignShortcuts(extensions, chosen = {}, taken = new Set()) {
  const used = new Set(taken)
  const all = extensions.map((extension) => ({ extension, commands: commandsOf(extension.manifest).map((command) => ({ ...command, accelerator: '' })) }))
  const pick = (command, accelerator) => {
    if (!accelerator || used.has(accelerator)) return
    command.accelerator = accelerator
    used.add(accelerator)
  }
  for (const { extension, commands } of all) {
    for (const command of commands) {
      const own = chosen[extension.id]?.[command.name]
      if (typeof own === 'string' && own && !shortcuts.problem(own)) pick(command, own)
    }
  }
  for (const { extension, commands } of all) {
    for (const command of commands) {
      if (typeof chosen[extension.id]?.[command.name] !== 'string') pick(command, command.suggested)
    }
  }
  return all
}

// Bookmarks (chrome.bookmarks), as Chrome's tree: its root ('0') holds the
// Bookmarks bar ('1', Lit's bookmarks) and Other bookmarks ('2', always
// empty, as Lit has no such place). Lit's folders are one deep.
const ROOT = '0'
const BAR = '1'
const OTHER = '2'
function bookmarkTree(list) {
  const node = (item, parentId, index) => (bookmarkStore.isFolder(item)
    ? { id: item.id, parentId, index, title: item.title, dateAdded: 0, dateGroupModified: 0, children: item.items.map((child, i) => node(child, item.id, i)) }
    : { id: item.id, parentId, index, title: item.title, url: item.url, dateAdded: 0 })
  return {
    id: ROOT,
    title: '',
    dateAdded: 0,
    children: [
      { id: BAR, parentId: ROOT, index: 0, title: 'Bookmarks bar', dateAdded: 0, dateGroupModified: 0, folderType: 'bookmarks-bar', children: list.map((item, i) => node(item, BAR, i)) },
      { id: OTHER, parentId: ROOT, index: 1, title: 'Other bookmarks', dateAdded: 0, dateGroupModified: 0, folderType: 'other', children: [] },
    ],
  }
}
// Every node of a tree, the root first.
const nodesOf = (tree) => [tree, ...(tree.children || []).flatMap(nodesOf)]
// A node without its children, as most calls answer.
const bare = ({ children, ...rest }) => rest
// A node's ids as bookmark calls take them: an id, or a list of them.
const idList = (ids) => [ids].flat().map(String)

// The changes (chrome.bookmarks events) from one list of bookmarks to the
// next: [name, ...args] for each.
function bookmarkEvents(before, after) {
  const was = new Map(nodesOf(bookmarkTree(before)).map((node) => [node.id, node]))
  const now = new Map(nodesOf(bookmarkTree(after)).map((node) => [node.id, node]))
  const events = []
  for (const [id, node] of was) if (!now.has(id)) events.push(['bookmarks.onRemoved', id, { parentId: node.parentId, index: node.index, node }])
  for (const [id, node] of now) {
    const old = was.get(id)
    if (!old) events.push(['bookmarks.onCreated', id, bare(node)])
    else {
      if (old.title !== node.title || old.url !== node.url) events.push(['bookmarks.onChanged', id, { title: node.title, ...(node.url !== undefined && { url: node.url }) }])
      if (old.parentId !== node.parentId || old.index !== node.index) events.push(['bookmarks.onMoved', id, { parentId: node.parentId, index: node.index, oldParentId: old.parentId, oldIndex: old.index }])
    }
  }
  return events
}

// History (chrome.history) from Lit's entries ({ url, title, time }, newest
// first, one per address): HistoryItems, and searches over them.
const historyItem = (entry) => ({ id: entry.url, url: entry.url, title: entry.title, lastVisitTime: entry.time, visitCount: 1, typedCount: 0 })
function searchHistory(entries, { text = '', startTime, endTime, maxResults = 100 } = {}) {
  const words = String(text).toLowerCase().split(/\s+/).filter(Boolean)
  // As Chrome: the last day when no start is given.
  const from = typeof startTime === 'number' ? startTime : Date.now() - 24 * 60 * 60 * 1000
  const to = typeof endTime === 'number' ? endTime : Infinity
  const found = entries.filter((entry) => entry.time >= from && entry.time < to && words.every((word) => `${entry.url} ${entry.title}`.toLowerCase().includes(word)))
  return (maxResults > 0 ? found.slice(0, maxResults) : found).map(historyItem)
}

// Downloads (chrome.downloads), from Lit's ({ id, item, path, state,
// received, total, url, startTime }), as DownloadItems.
const DOWNLOAD_STATE = { progressing: 'in_progress', interrupted: 'in_progress', completed: 'complete', cancelled: 'interrupted', failed: 'interrupted' }
function downloadItem(download, exists = true) {
  const state = DOWNLOAD_STATE[download.state] || 'in_progress'
  const item = download.item
  return {
    id: download.id,
    url: download.url || item?.getURL?.() || '',
    finalUrl: download.finalUrl || item?.getURLChain?.().at(-1) || download.url || '',
    referrer: '',
    filename: download.path || '',
    incognito: false,
    danger: 'safe',
    mime: download.mime || item?.getMimeType?.() || '',
    startTime: new Date(download.startTime || Date.now()).toISOString(),
    ...(state !== 'in_progress' && { endTime: new Date(download.endTime || Date.now()).toISOString() }),
    state,
    paused: Boolean(item?.isPaused?.()),
    canResume: Boolean(item?.canResume?.()),
    ...(download.state === 'cancelled' && { error: 'USER_CANCELED' }),
    ...(download.state === 'failed' && { error: 'NETWORK_FAILED' }),
    bytesReceived: download.received || 0,
    totalBytes: download.total || -1,
    fileSize: state === 'complete' ? download.received || 0 : -1,
    exists: state === 'complete' ? exists : true,
    byExtensionId: download.extensionId,
  }
}
// The regular expressions of downloads queries, by source, the one used least
// lately first; null for one RE2 refuses. Compiling one keeps a little of RE2's
// memory that is never let go (all of it for one refused), so each is kept to
// use again: an extension asking the same query again and again, as one
// following its downloads does, compiles it once. Up to DOWNLOAD_REGEXES,
// letting go of the one used least lately.
const DOWNLOAD_REGEXES = 32
const downloadRegexes = new Map()
function downloadRegex(source) {
  const regex = downloadRegexes.has(source) ? downloadRegexes.get(source) : (() => {
    try {
      return regexOf(source)
    } catch {
      return null
    }
  })()
  downloadRegexes.delete(source)
  downloadRegexes.set(source, regex)
  if (downloadRegexes.size > DOWNLOAD_REGEXES) {
    const [oldest, gone] = downloadRegexes.entries().next().value
    downloadRegexes.delete(oldest)
    free(gone)
  }
  return regex
}
// The DownloadItems that pass a downloads.search query. Its regular
// expressions match with RE2, as in Chrome (see src/patterns.js), so no query
// can stall Lit; one RE2 refuses is an error.
function downloadsMatching(items, query = {}) {
  const compile = (key) => {
    if (!query[key]) return null
    const regex = downloadRegex(String(query[key]))
    if (!regex) throw new Error(`Invalid ${key}.`)
    return regex
  }
  const regexes = { filename: compile('filenameRegex'), url: compile('urlRegex') }
  return items.filter((item) => downloadMatches(item, query, regexes))
}
function downloadMatches(item, query, regexes) {
  for (const key of ['id', 'url', 'finalUrl', 'filename', 'state', 'danger', 'mime', 'paused', 'exists', 'error', 'bytesReceived', 'totalBytes', 'fileSize']) {
    if (query[key] !== undefined && item[key] !== query[key]) return false
  }
  if (regexes.filename && !regexes.filename.test(item.filename)) return false
  if (regexes.url && !regexes.url.test(item.url)) return false
  if (query.startedAfter && item.startTime <= new Date(query.startedAfter).toISOString()) return false
  if (query.startedBefore && item.startTime >= new Date(query.startedBefore).toISOString()) return false
  const terms = Array.isArray(query.query) ? query.query : []
  for (const term of terms) {
    const negated = term.startsWith('-')
    const word = (negated ? term.slice(1) : term).toLowerCase()
    const has = `${item.filename} ${item.url}`.toLowerCase().includes(word)
    if (has === negated) return false
  }
  return true
}

// Whether an extension's right-click item (chrome.contextMenus) shows for
// the page and what was clicked (Electron's context-menu `params`), by its
// address patterns, as electron-chrome-extensions matches them: each a
// whole-address glob with *, or <all_urls>.
function menuShowsAt(props, params) {
  const fits = (patterns, url) => !Array.isArray(patterns) || !patterns.length || !url || patterns.some((pattern) => pattern === '<all_urls>' || globMatches(pattern, url))
  return fits(props.targetUrlPatterns, params.srcURL || params.linkURL) && fits(props.documentUrlPatterns, params.frameURL || params.pageURL)
}

// The extension a message to the router came from: the id of the
// chrome-extension:// page or service worker that sent it, or null.
function senderExtension(event) {
  try {
    const parsed = new URL(event.type === 'service-worker' ? event.serviceWorker?.scope : event.senderFrame?.url)
    return parsed.protocol === 'chrome-extension:' ? parsed.host : null
  } catch {
    return null
  }
}
// electron-chrome-extensions takes the extension id a message names on
// trust, and its pages' bridge to main stays where any of their code can
// reach it, so one extension could call or listen as another. Every
// message (crx-msg) and listener (crx-add-listener and -remove-listener)
// must come from the extension it names. Its routing is shared by every
// session, so this is done once, before any extension loads.
let checkingSenders = false
function checkSenders(router) {
  if (checkingSenders) return
  checkingSenders = true
  const { ipcMain } = require('electron')
  const delegate = router.delegate
  const own = (event, extensionId) => Boolean(extensionId) && senderExtension(event) === extensionId
  const original = { message: delegate.onRouterMessage, add: delegate.onAddListener, remove: delegate.onRemoveListener }
  delegate.onRouterMessage = (event, extensionId, ...rest) => {
    if (!own(event, extensionId)) throw new Error('An extension can only call as itself.')
    return original.message(event, extensionId, ...rest)
  }
  // Events go to a page's top frame, so only a top frame listens: an
  // extension's page framed in another's would have the outer one hear them.
  const topFrame = (event) => event.type !== 'frame' || event.senderFrame === event.sender.mainFrame
  delegate.onAddListener = (event, extensionId, ...rest) => (own(event, extensionId) && topFrame(event) ? original.add(event, extensionId, ...rest) : undefined)
  delegate.onRemoveListener = (event, extensionId, ...rest) => (own(event, extensionId) ? original.remove(event, extensionId, ...rest) : undefined)
  // Workers get the delegate's handlers as they start; pages' were set at once.
  ipcMain.removeHandler('crx-msg')
  ipcMain.handle('crx-msg', delegate.onRouterMessage)
  ipcMain.removeListener('crx-add-listener', original.add)
  ipcMain.on('crx-add-listener', delegate.onAddListener)
  ipcMain.removeListener('crx-remove-listener', original.remove)
  ipcMain.on('crx-remove-listener', delegate.onRemoveListener)
}

// Registers the handlers for a profile's extensions. `router` is the
// library's, `api` its APIs (browserAction, contextMenus), and `lit` what
// main lends (see setUpExtensions in src/profile-extensions.js).
function setUpHost({ router, api, ses, lit }) {
  checkSenders(router)
  // A page's event listeners go when another page loads in its place, which
  // the library only does when it closes: the next page, maybe another
  // extension's, would hear the first one's events.
  const addListener = router.addListener.bind(router)
  const watched = new WeakSet()
  router.addListener = (listener, ...rest) => {
    addListener(listener, ...rest)
    const host = listener.type === 'frame' ? listener.host : null
    if (!host || watched.has(host)) return
    watched.add(host)
    host.on('did-start-navigation', (navigation) => {
      if (navigation.isMainFrame && !navigation.isSameDocument) router.filterListeners((each) => each.type !== 'frame' || each.host !== host)
    })
  }
  const { browserAction, contextMenus } = api
  const handle = (name, callback, opts) => router.handle(name, callback, opts)
  // What the extension was granted: what it asked for when added, and the
  // optional permissions the person has allowed since.
  const has = (extension, permission) => Boolean(extension && lit.rights(extension).permissions.includes(permission))
  const needs = (extension, permission) => {
    if (!has(extension, permission)) throw new Error(`This extension doesn't have the "${permission}" permission.`)
  }
  const tabDetails = (event, page) => router.handlers.get('tabs.get').callback(event, page.id)

  // contextMenus.update, which the library leaves out.
  handle('contextMenus.update', ({ extension }, id, changes = {}) => {
    const item = contextMenus.menus.get(extension.id)?.get(id)
    if (!item) throw new Error(`Cannot find menu item with id ${id}`)
    const { id: _id, onclick: _onclick, ...rest } = changes || {}
    Object.assign(item, rest)
  })
  // An item's documentUrlPatterns and targetUrlPatterns are matched here,
  // without backtracking (see menuShowsAt), and the library's own matching,
  // a regular expression per pattern, gets the items without them.
  const buildForPage = contextMenus.buildMenuItemsForParams.bind(contextMenus)
  contextMenus.buildMenuItemsForParams = (page, params) => {
    const all = contextMenus.menus
    contextMenus.menus = new Map([...all].map(([id, items]) => [id, new Map([...items]
      .filter(([, props]) => menuShowsAt(props, params))
      .map(([key, { documentUrlPatterns, targetUrlPatterns, ...props }]) => [key, props]))]))
    try {
      return buildForPage(page, params)
    } finally {
      contextMenus.menus = all
    }
  }

  // The toolbar button, off or on (action.enable and disable), and its badge's
  // text color: what the library keeps of the button holds them too, and the
  // toolbar draws them (see drawExtensionActions in src/index.html).
  const setAction = (extensionId, tabId, values) => {
    const action = browserAction.getAction(extensionId)
    Object.assign(Number.isInteger(tabId) ? (action.tabs[tabId] ||= {}) : action, values)
    browserAction.onUpdate()
  }
  const actionValue = (extensionId, tabId, key, fallback) => {
    const action = browserAction.getAction(extensionId)
    return (Number.isInteger(tabId) ? action.tabs[tabId]?.[key] : undefined) ?? action[key] ?? fallback
  }
  const enabled = (extensionId, tabId) => actionValue(extensionId, tabId, 'enabled', true) !== false
  handle('browserAction.enable', ({ extension }, tabId) => setAction(extension.id, tabId, { enabled: true }))
  handle('browserAction.disable', ({ extension }, tabId) => setAction(extension.id, tabId, { enabled: false }))
  handle('browserAction.isEnabled', ({ extension }, tabId) => enabled(extension.id, tabId))
  handle('browserAction.setBadgeTextColor', ({ extension }, { tabId, color } = {}) => setAction(extension.id, tabId, { textColor: color }))
  handle('browserAction.getBadgeTextColor', ({ extension }, { tabId } = {}) => actionValue(extension.id, tabId, 'textColor', [255, 255, 255, 255]))
  // A turned off button opens nothing; one whose extension opens its side
  // panel on a click (sidePanel.setPanelBehavior) opens or closes that.
  const activate = router.handlers.get('browserAction.activate')
  const activateClick = activate.callback
  activate.callback = (event, details = {}) => {
    // Only a Lit toolbar clicks buttons; an extension can't, even its own.
    if (event.extension || !lit.isToolbar(event.sender)) throw new Error('Only the toolbar can activate an extension.')
    if (details.eventType !== 'click') return activateClick(event, details)
    if (!enabled(details.extensionId, details.tabId)) return undefined
    // A click the extension asked for itself (action.openPopup) gives it no tab.
    if (!openedByItself.delete(details.extensionId)) lit.grantActiveTab(details.extensionId, details.tabId)
    if (panels.get(details.extensionId)?.openOnClick) return lit.toggleSidePanel(details.extensionId, details.tabId)
    return activateClick(event, details)
  }
  // action.openPopup, and the _execute_action shortcut: the toolbar clicks the
  // button, so the popup hangs from it.
  const openedByItself = new Set()
  handle('browserAction.openPopup', ({ extension }, options = {}) => {
    openedByItself.add(extension.id)
    // A button the toolbar doesn't show is never clicked.
    setTimeout(() => openedByItself.delete(extension.id), 2000)
    lit.clickAction(extension.id, options?.windowId)
  })

  // Keyboard shortcuts: commands.getAll says each command's, in Chrome's
  // words, and a shortcut pressed (see buildMenu in src/app-menu.js) runs one.
  handle('commands.getAll', ({ extension }) => lit.commands(extension.id).map(({ name, description, accelerator }) => ({ name, description, shortcut: accelerator ? shortcuts.label(accelerator) : '' })))

  // Tabs: what the library leaves out.
  const pageOf = (tabId) => {
    const tab = lit.tabOf(tabId)
    if (!tab) throw new Error(`No tab with id: ${tabId}.`)
    return tab
  }
  handle('tabs.duplicate', async (event, tabId) => {
    const page = await lit.duplicate(pageOf(tabId))
    return page ? tabDetails(event, page) : undefined
  })
  handle('tabs.move', async (event, tabIds, { index, windowId } = {}) => {
    const tabs = [tabIds].flat().map(pageOf)
    const target = Number.isInteger(windowId) ? windowId : tabs[0].windowId
    if (tabs.some((tab) => tab.windowId !== target)) throw new Error('Lit can’t move a tab to another window.')
    lit.move(tabs, index)
    const moved = await Promise.all(tabs.map((tab) => tabDetails(event, tab.page)))
    return Array.isArray(tabIds) ? moved : moved[0]
  })
  // Tabs by their place in the window (the current one unless named);
  // Lit selects one tab at a time, so the first named comes to the front.
  handle('tabs.highlight', (event, { tabs: wanted, windowId } = {}) => {
    const first = lit.tabAt(Number.isInteger(windowId) ? windowId : undefined, [wanted].flat()[0])
    if (!first) throw new Error(`No tab at index: ${[wanted].flat()[0]}.`)
    lit.select(first)
    return router.handlers.get('windows.get').callback(event, first.windowId, { populate: true })
  })
  handle('tabs.captureVisibleTab', async ({ extension }, windowId, options = {}) => {
    if (windowId && typeof windowId === 'object') [windowId, options] = [undefined, windowId]
    const tab = lit.activeTab(Number.isInteger(windowId) ? windowId : undefined)
    if (!tab) throw new Error('No window to capture.')
    // As in Chrome: every site, or this tab given by the person (activeTab).
    const given = has(extension, 'activeTab') && lit.hasActiveTab(extension.id, tab.page.id)
    if (!given && !lit.rights(extension).origins.includes('<all_urls>')) {
      throw new Error('Either the \'<all_urls>\' or \'activeTab\' permission is required.')
    }
    const image = await tab.page.capturePage()
    return options?.format === 'png' ? image.toDataURL() : `data:image/jpeg;base64,${image.toJPEG(Math.max(0, Math.min(100, options?.quality ?? 92))).toString('base64')}`
  })
  handle('tabs.detectLanguage', async (_event, tabId) => {
    const tab = Number.isInteger(tabId) ? pageOf(tabId) : lit.activeTab()
    if (!tab) return 'und'
    const lang = await tab.page.executeJavaScriptInIsolatedWorld(999, [{ code: 'document.documentElement.lang' }]).catch(() => '')
    return (typeof lang === 'string' && lang.trim()) || 'und'
  })
  // Lit decides itself when a tab sleeps, so none is discarded on request.
  handle('tabs.discard', () => undefined)
  handle('tabs.group', () => { throw new Error('Lit has no tab groups.') })
  handle('tabs.ungroup', () => undefined)

  // Bookmarks, from the profile's (see bookmarkTree), and its events as they change.
  const tree = () => bookmarkTree(lit.bookmarks())
  const nodes = () => nodesOf(tree())
  const nodeOf = (id) => {
    const node = nodes().find((each) => each.id === String(id))
    if (!node) throw new Error('Can\'t find bookmark for id.')
    return node
  }
  const changeBookmarks = (next) => {
    if (!lit.setBookmarks(next)) throw new Error('Couldn’t save the bookmarks.')
  }
  const bookmarks = (name, callback) => handle(`bookmarks.${name}`, (event, ...args) => {
    needs(event.extension, 'bookmarks')
    return callback(...args)
  })
  bookmarks('getTree', () => [tree()])
  bookmarks('getSubTree', (id) => [nodeOf(id)])
  bookmarks('get', (ids) => idList(ids).map((id) => bare(nodeOf(id))))
  bookmarks('getChildren', (id) => (nodeOf(id).children || []).map(bare))
  bookmarks('getRecent', (count) => nodes().filter((node) => node.url).slice(-Math.max(1, count)).reverse().map(bare))
  bookmarks('search', (query) => {
    const asked = typeof query === 'string' ? { query } : query || {}
    const words = String(asked.query || '').toLowerCase().split(/\s+/).filter(Boolean)
    return nodes().filter((node) => node.id !== ROOT && node.id !== BAR && node.id !== OTHER
      && (asked.url === undefined || node.url === asked.url)
      && (asked.title === undefined || node.title === asked.title)
      && words.every((word) => `${node.title} ${node.url || ''}`.toLowerCase().includes(word))).map(bare)
  })
  // Where a new or moved bookmark goes: the bar ('1', or '2' and the root,
  // which Lit has no place for), or one of its folders; at `index`.
  const placeIn = (list, parentId = BAR, index) => {
    const folderId = parentId === BAR || parentId === OTHER || parentId === ROOT ? null : String(parentId)
    const folder = folderId && list.find((item) => item.id === folderId && bookmarkStore.isFolder(item))
    if (folderId && !folder) throw new Error('Can\'t find parent bookmark for id.')
    const siblings = folder ? folder.items : list
    const beforeId = Number.isInteger(index) && index >= 0 && index < siblings.length ? siblings[index].id : null
    return { folderId: folder ? folder.id : null, beforeId }
  }
  bookmarks('create', ({ parentId, index, title = '', url } = {}) => {
    const list = lit.bookmarks()
    const { folderId, beforeId } = placeIn(list, parentId, index)
    let item
    if (url === undefined) {
      if (folderId) throw new Error('Lit’s folders can’t hold folders.')
      item = bookmarkStore.folder(String(title))
    } else {
      const address = bookmarkStore.address(url)
      if (!address) throw new Error('Invalid URL.')
      item = bookmarkStore.page({ title: String(title), url: address })
    }
    const next = bookmarkStore.add(list, item, folderId, beforeId)
    changeBookmarks(next)
    return bare(nodesOf(bookmarkTree(next)).find((node) => node.id === item.id))
  })
  bookmarks('update', (id, { title, url } = {}) => {
    const node = nodeOf(id)
    const changes = {}
    if (title !== undefined) changes.title = String(title)
    if (url !== undefined && node.url !== undefined) {
      const address = bookmarkStore.address(url)
      if (!address) throw new Error('Invalid URL.')
      changes.url = address
    }
    const next = bookmarkStore.update(lit.bookmarks(), node.id, changes)
    changeBookmarks(next)
    return bare(nodesOf(bookmarkTree(next)).find((each) => each.id === node.id))
  })
  bookmarks('move', (id, { parentId, index } = {}) => {
    const node = nodeOf(id)
    const list = lit.bookmarks()
    const { folderId, beforeId } = placeIn(list, parentId ?? node.parentId, index)
    const next = bookmarkStore.move(list, node.id, folderId, beforeId)
    if (next === list && (folderId || beforeId)) throw new Error('Lit can’t move that bookmark there.')
    changeBookmarks(next)
    return bare(nodesOf(bookmarkTree(next)).find((each) => each.id === node.id))
  })
  const removeBookmark = (id, whole) => {
    const node = nodeOf(id)
    if ([ROOT, BAR, OTHER].includes(node.id)) throw new Error('Can\'t modify the root bookmark folders.')
    if (!whole && node.children?.length) throw new Error('Can\'t remove non-empty folder (use recursive to force).')
    changeBookmarks(bookmarkStore.remove(lit.bookmarks(), node.id))
  }
  bookmarks('remove', (id) => removeBookmark(id, false))
  bookmarks('removeTree', (id) => removeBookmark(id, true))

  // History, from the profile's.
  const history = (name, callback) => handle(`history.${name}`, (event, ...args) => {
    needs(event.extension, 'history')
    return callback(...args)
  })
  history('search', (query) => searchHistory(lit.visited(), query))
  history('getVisits', ({ url } = {}) => lit.visited().filter((entry) => entry.url === url).map((entry) => ({ id: entry.url, visitId: String(entry.time), visitTime: entry.time, referringVisitId: '0', transition: 'link', isLocal: true })))
  history('addUrl', ({ url } = {}) => lit.visit(url))
  history('deleteUrl', ({ url } = {}) => lit.unvisit((entry) => entry.url === url))
  history('deleteRange', ({ startTime, endTime } = {}) => lit.unvisit((entry) => entry.time >= startTime && entry.time < endTime))
  history('deleteAll', () => lit.unvisit(() => true))

  // Recently closed tabs and windows (chrome.sessions), most recent first.
  const sessions = (name, callback) => handle(`sessions.${name}`, (event, ...args) => {
    needs(event.extension, 'sessions')
    return callback(...args)
  })
  // Their tabs show an address and title only to an extension that may
  // see them: with the tabs permission, or the site.
  const shownSession = (extension, session) => {
    const rights = lit.rights(extension)
    const shownTab = (tab) => {
      if (rights.permissions.includes('tabs') || rights.origins.some((pattern) => matches(pattern, tab.url))) return tab
      const { url, title, favIconUrl, ...rest } = tab
      return rest
    }
    return session.tab ? { ...session, tab: shownTab(session.tab) } : { ...session, window: { ...session.window, tabs: session.window.tabs.map(shownTab) } }
  }
  handle('sessions.getRecentlyClosed', ({ extension }, { maxResults = 25 } = {}) => {
    needs(extension, 'sessions')
    return lit.recentlyClosed().slice(0, maxResults).map((session) => shownSession(extension, session))
  })
  handle('sessions.restore', ({ extension }, sessionId) => {
    needs(extension, 'sessions')
    return shownSession(extension, lit.restoreClosed(sessionId))
  })
  sessions('getDevices', () => [])

  // search.query, with the profile's search engine.
  handle('search.query', ({ extension }, { text, disposition, tabId } = {}) => {
    needs(extension, 'search')
    if (typeof text !== 'string' || !text) throw new Error('Empty text parameter.')
    if (Number.isInteger(tabId) && disposition) throw new Error('Cannot set both tabId and disposition.')
    // In the tab named, else as `disposition` says (the tab on show by default).
    const where = disposition || 'CURRENT_TAB'
    const tab = Number.isInteger(tabId) ? pageOf(tabId) : where === 'CURRENT_TAB' ? lit.activeTab() : null
    lit.search(text, Number.isInteger(tabId) ? 'CURRENT_TAB' : where, tab)
  })
  // topSites.get: the profile's most visited, as far as Lit counts.
  handle('topSites.get', ({ extension }) => {
    needs(extension, 'topSites')
    return lit.visited().slice(0, 10).map(({ url, title }) => ({ url, title }))
  })

  // Downloads, from the profile's (see trackDownload in src/download-list.js).
  const downloads = (name, callback) => handle(`downloads.${name}`, (event, ...args) => {
    needs(event.extension, 'downloads')
    return callback(event.extension, ...args)
  })
  const downloadOf = (id) => {
    const download = lit.downloads().find((each) => each.id === id)
    if (!download) throw new Error('Invalid download id.')
    return download
  }
  downloads('download', (extension, options = {}) => {
    if (typeof options.url !== 'string' || !/^(https?|data|blob|ftp):/i.test(options.url)) throw new Error('Invalid URL.')
    // Electron downloads with GET only; better said than sent wrong.
    if ((options.method && String(options.method).toUpperCase() !== 'GET') || options.body !== undefined) throw new Error('Lit can only download with GET.')
    // A path inside Downloads, its parts plain names, ending in a file's.
    if (options.filename !== undefined) {
      const parts = typeof options.filename === 'string' ? options.filename.split(/[\\/]+/) : []
      if (!parts.length || /^[\\/]/.test(options.filename) || parts.some((part, i) => (part === '' && i < parts.length - 1 && i > 0) || part === '.' || part === '..') || !parts.at(-1)) throw new Error('Invalid filename.')
    }
    return lit.download(extension, options)
  })
  downloads('search', (_extension, query = {}) => {
    let items = downloadsMatching(lit.downloads().map((download) => downloadItem(download, lit.fileExists(download.path))), query)
    const order = Array.isArray(query.orderBy) ? query.orderBy : ['-startTime']
    for (const key of [...order].reverse()) {
      const field = key.replace(/^-/, '')
      const sign = key.startsWith('-') ? -1 : 1
      items = items.sort((a, b) => (a[field] > b[field] ? sign : a[field] < b[field] ? -sign : 0))
    }
    return query.limit === 0 ? items : items.slice(0, query.limit ?? 1000)
  })
  downloads('pause', (_extension, id) => downloadOf(id).item?.pause())
  downloads('resume', (_extension, id) => downloadOf(id).item?.resume())
  downloads('cancel', (_extension, id) => downloadOf(id).item?.cancel())
  downloads('erase', (_extension, query = {}) => {
    const erased = downloadsMatching(lit.downloads().map((download) => downloadItem(download, lit.fileExists(download.path))), query).map((item) => item.id)
    lit.eraseDownloads(erased)
    return erased
  })
  // Opening a file needs its own permission, and, as Lit can't tell a
  // person asked for it, the person's yes.
  downloads('open', (extension, id) => {
    needs(extension, 'downloads.open')
    return lit.openDownload(extension, downloadOf(id))
  })
  downloads('show', (_extension, id) => lit.showDownload(downloadOf(id)))
  downloads('showDefaultFolder', () => lit.showDownload(null))
  downloads('removeFile', (_extension, id) => lit.removeDownloadFile(downloadOf(id)))
  downloads('getFileIcon', () => undefined)
  downloads('setUiOptions', () => undefined)
  downloads('acceptDanger', () => undefined)

  // Side panels (chrome.sidePanel): each extension's options, for all tabs
  // and per tab ({ path, enabled }), and whether a click on its button opens
  // it. Main shows one panel at a time per window, at the pages' right (see
  // setSidePanel there), for the tab on show.
  const panels = new Map()
  const panelOf = (extension) => {
    if (!panels.has(extension.id)) {
      const path = typeof extension.manifest.side_panel?.default_path === 'string' ? extension.manifest.side_panel.default_path : undefined
      panels.set(extension.id, { path, enabled: true, tabs: new Map(), openOnClick: false })
    }
    return panels.get(extension.id)
  }
  const sidePanel = (name, callback) => handle(`sidePanel.${name}`, (event, ...args) => {
    needs(event.extension, 'sidePanel')
    return callback(event.extension, ...args)
  })
  const optionsFor = (panel, tabId) => ({ path: panel.path, enabled: panel.enabled, ...(Number.isInteger(tabId) && panel.tabs.get(tabId)) })
  sidePanel('setOptions', (extension, { tabId, path, enabled } = {}) => {
    const panel = panelOf(extension)
    const target = Number.isInteger(tabId) ? panel.tabs.get(tabId) || {} : panel
    if (typeof path === 'string') target.path = path
    if (typeof enabled === 'boolean') target.enabled = enabled
    if (Number.isInteger(tabId)) panel.tabs.set(tabId, target)
    lit.sidePanelChanged(extension.id)
  })
  sidePanel('getOptions', (extension, { tabId } = {}) => optionsFor(panelOf(extension), tabId))
  sidePanel('setPanelBehavior', (extension, { openPanelOnActionClick } = {}) => {
    if (typeof openPanelOnActionClick === 'boolean') panelOf(extension).openOnClick = openPanelOnActionClick
  })
  sidePanel('getPanelBehavior', (extension) => ({ openPanelOnActionClick: panelOf(extension).openOnClick }))
  sidePanel('getLayout', () => ({ side: 'right' }))
  sidePanel('open', (extension, { windowId, tabId } = {}) => {
    if (!sidePanelUrl(extension.id, Number.isInteger(tabId) ? tabId : lit.activeTab(windowId)?.page.id)) throw new Error('No active side panel for the tab.')
    lit.openSidePanel(extension.id, windowId, tabId)
  })
  sidePanel('close', (extension, { windowId, tabId } = {}) => lit.closeSidePanel(extension.id, windowId, tabId))
  // The page an extension's side panel shows for a tab, or null if none.
  function sidePanelUrl(extensionId, tabId) {
    const extension = ses.extensions.getExtension(extensionId)
    if (!extension || !has(extension, 'sidePanel')) return null
    const { path, enabled: on } = optionsFor(panelOf(extension), tabId)
    return on && typeof path === 'string' && path ? `chrome-extension://${extension.id}/${path.replace(/^\//, '')}` : null
  }
  ses.extensions.on('extension-unloaded', (_event, extension) => panels.delete(extension.id))

  // identity: a sign-in in a window of its own, which ends at the
  // extension's own address (https://<id>.chromiumapp.org/).
  handle('identity.launchWebAuthFlow', ({ extension }, { url, interactive } = {}) => {
    needs(extension, 'identity')
    if (typeof url !== 'string' || !/^https?:/i.test(url)) throw new Error('Invalid URL.')
    return lit.signIn(url, `https://${extension.id}.chromiumapp.org/`, interactive !== false)
  })

  return {
    sidePanelUrl,
    // Whether an extension has a side panel to open from its button's menu.
    hasSidePanel: (extensionId) => {
      const extension = ses.extensions.getExtension(extensionId)
      return Boolean(extension && has(extension, 'sidePanel') && (panels.has(extensionId) || extension.manifest.side_panel?.default_path))
    },
  }
}

// Bookmark events to send for a change of the profile's list, by name.
module.exports = { acceleratorOf, commandsOf, assignShortcuts, bookmarkTree, bookmarkEvents, searchHistory, DOWNLOAD_REGEXES, downloadItem, downloadsMatching, menuShowsAt, senderExtension, setUpHost }
