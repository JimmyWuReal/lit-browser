// Lit's main process. Each window has a toolbar on top (src/index.html,
// the window's own page) and one Chromium WebContentsView per tab below it,
// whose page src/tab.js looks after.
// Only the active tab's view is visible, or, in split view, it and the tabs
// beside it (see `split` in createWindow). The Settings, History and
// Downloads popups and the command palette (src/commands.js) are each one
// more view, transparent and over everything, shown only while open. Find in page lives in the toolbar; each tab keeps its own
// search (src/find.js). A site asking for the camera, location and the like,
// or to open another app, gets a prompt in the toolbar, below the address
// row (src/permissions.js), and so does the offer to save a password just
// used (src/passwords.js; src/page.js watches pages for them). A server or
// proxy asking for a username and password gets one there too (src/signin.js).
// The toolbar also draws the page shown in place of one that failed to load
// or crashed (src/errors.js), while that tab's view is hidden.
// A private window (⇧⌘N) browses in an in-memory session of its own and
// keeps nothing once it closes (see privateSession), except the bookmarks
// someone adds in it. Every window belongs to one profile (see openProfile).
// Each profile's Chrome extensions are set up in src/profile-extensions.js,
// sites' permission requests answered in src/permission-requests.js, and
// downloads followed in src/download-list.js.
const { app, BrowserWindow, Menu, WebContentsView, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, safeStorage, screen, session, shell, systemPreferences, webContents } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const { quiet } = require('./quiet')
const { toUrl, webAddress, searchUrl, engineOf } = require('./url')
const quickSearch = require('./quicksearch')
const { afterClose, step, byNumber, moved, nudged, remember, keepNewest, reopenIndex, onScreen, tabsPlace, sidebarToggle, SIDEBAR, sidebarWidth, sidebarNudged, sidebarShowing, SPLIT_MOST, splitIds, mapPanes, splitWithout, splitSwap, splitLayout, splitResize, splitDrop, splitDropped, splitWith, splitFull, cleanSplit } = require('./tabs')
const settingsStore = require('./settings')
const historyStore = require('./history')
const bookmarkStore = require('./bookmarks')
const tileStore = require('./tiles')
const icons = require('./icons')
const sessionStore = require('./session')
const shortcuts = require('./shortcuts')
const downloadsStore = require('./downloads')
const zoom = require('./zoom')
const permissions = require('./permissions')
const passwords = require('./passwords')
const autofill = require('./autofill')
const cookieStore = require('./cookies')
const shareStore = require('./share')
const signIn = require('./signin')
const profileStore = require('./profiles')
const findState = require('./find')
const { pageMenu, tabMenu, bookmarkMenu, tileMenu, adsMenu, extensionMenu } = require('./menus')
const commandStore = require('./commands')
const { createAdblock } = require('./adblock')
const { requests } = require('./requests')
const background = require('./background')
const importStore = require('./import')
const { BROWSERS: CHROMIUM } = require('./chrome')
const { firefox } = require('./firefox')
const { safari } = require('./safari')
const fullScreen = require('./fullscreen')
const { Tab, PAGE_PREFERENCES } = require('./tab')
const extensionStore = require('./extensions')
const extensionHost = require('./extension-host')
// Required before Lit is ready, as electron-chrome-extensions registers its
// crx: scheme (the toolbar's extension icons) then.
const { createProfileExtensions } = require('./profile-extensions')
const { createPermissionRequests, ownFrames, canCaptureScreen, openScreenPermission } = require('./permission-requests')
const { createDownloadList } = require('./download-list')
const { createWindows, PRELOAD, print } = require('./window')
const { answerFrame } = require('./frames')

// What runs in web pages.
const PAGE_PRELOAD = path.join(__dirname, 'page.js')
const FORMS_PRELOAD = path.join(__dirname, 'forms.js')
const PASSKEYS_PRELOAD = path.join(__dirname, 'passkeys.js')

// The toolbar's webContents -> its window's controls, so toolbar messages
// only ever act on their own window. Each popup's webContents ->
// { controls, name }, so a popup only gets its own messages answered.
const windowsByToolbar = new WeakMap()
const windowsByPopup = new WeakMap()
const openWindows = new Set()
// A BrowserWindow's controls, if it is one of Lit's windows.
const controlsOf = (win) => (win && !win.isDestroyed() ? windowsByToolbar.get(win.webContents) : undefined)

// Every profile, the default one first, each an object openProfile makes; and
// their saved list (src/profiles.js). `currentProfile` is the one of the
// window focused last, where a new window opens when none is.
let profiles = []
let profileList
let profilesFile
let currentProfile

// Opens a profile's session and reads its files. Everything that differs
// between profiles is on the object:
// - settings: its own values and the shared ones together (src/settings.js),
//   saved on every change.
// - siteZooms: each site's zoom, when it differs from the default (see
//   src/zoom.js), saved whenever one changes.
// - sitePermissions: each site's Allow or Block, per kind (see
//   src/permissions.js), saved whenever one changes.
// - permissionStore: where its session's permission choices live: `sites` to
//   read them, and `choose` to change one, which returns whether it was
//   saved. A private window has a store of its own (see createWindow).
// - visited: pages visited (src/history.js), newest first; historySave is
//   the timer of a save still waiting.
// - passwords: saved logins (src/passwords.js), which its private windows can
//   fill but never change.
// - autofill: saved addresses and cards (src/autofill.js), the same way.
// - bookmarks (src/bookmarks.js), which its private windows share.
// - tiles: the new tab's shortcuts (src/tiles.js).
// - closed: recently closed tabs and windows, newest last, for Reopen Closed
//   Tab (see rememberClosed).
// - folder: where its files are, its new tab background among them; and
//   background, that image as read last (see backgroundOf).
// - extensions: its Chrome extensions (see setUpExtensions), and
//   extensionsPath, the folder they are installed in.
// `deleted` is set once it is deleted, when nothing of it is saved any more.
// Its id never changes; its name and color follow the saved list.
function openProfile({ id, name, color }) {
  const folder = profileStore.folder(app.getPath('userData'), id)
  const partition = profileStore.partition(id)
  const files = Object.fromEntries(['settings', 'zoom', 'permissions', 'passwords', 'autofill', 'history', 'bookmarks', 'tiles', 'extension-shortcuts'].map((file) => [file, path.join(folder, `${file}.json`)]))
  // A profile other than the first takes the first's for settings that
  // were once shared (see load in src/settings.js).
  const own = settingsStore.load(files.settings, profiles[0]?.settings)
  const profile = {
    id, name, color, files, folder,
    session: partition ? session.fromPartition(partition) : session.defaultSession,
    // The default profile's file holds the shared settings too.
    settings: profiles.length ? settingsStore.combine(own, profiles[0].settings) : own,
    siteZooms: zoom.load(files.zoom),
    sitePermissions: permissions.load(files.permissions),
    visited: historyStore.load(files.history),
    historySave: null,
    passwords: passwords.load(files.passwords),
    autofill: autofill.load(files.autofill),
    bookmarks: bookmarkStore.load(files.bookmarks),
    tiles: tileStore.load(files.tiles),
    closed: [],
    background: null,
    deleted: false,
  }
  profile.permissionStore = {
    get sites() { return profile.sitePermissions },
    choose: (site, kinds, choice) => choosePermission(profile, site, kinds, choice),
  }
  setUpSession(profile.session, profile, profile.permissionStore)
  profiles.push(profile)
  setUpExtensions(profile)
  return profile
}

const windowsOf = (profile) => [...openWindows].filter((controls) => controls.profile === profile)
// Settings every profile shares: Keyboard Shortcuts, and those marked
// `shared` in src/settings.js.
const shared = () => profiles[0].settings

// Saves a changed list of profiles; returns whether it was saved. Names and
// colors reach every window.
function setProfileList(next) {
  try {
    profileStore.save(profilesFile, next)
  } catch {
    return false
  }
  profileList = next
  for (const profile of profiles) Object.assign(profile, next.profiles.find(({ id }) => id === profile.id))
  return true
}

function profilesChanged() {
  Menu.setApplicationMenu(buildMenu())
  for (const controls of openWindows) { controls.profileChanged(); controls.settingsChanged() }
}

// A window of `profile` came to the front. The menu shows what is its own;
// the next launch starts with it, unless the window is private.
function profileUsed(profile, isPrivate) {
  if (quitting || profile.deleted) return
  if (currentProfile !== profile) {
    currentProfile = profile
    Menu.setApplicationMenu(buildMenu())
  }
  // Unsaved, the next launch starts with the one before.
  if (!isPrivate && profileList.last !== profile.id) setProfileList({ ...profileList, last: profile.id })
}

// Brings back the profile's window used last, or opens one.
function switchProfile(profile) {
  if (profile.deleted) return
  const controls = windowsOf(profile).filter((each) => !each.isPrivate).at(-1)
  if (!controls) return createWindow({ profile })
  if (controls.win.isMinimized()) controls.win.restore()
  controls.win.focus()
  return controls
}

// The profile picker (src/picker.html), a window of its own that asks whose
// new window to open (see newWindow). One at a time; it closes as soon as
// any profile's window opens (see createWindow).
let picker = null

// A new window, at launch with nothing to reopen, on a click of the Dock
// icon with none open, or from New Window: the picker, while there is more
// than one profile to pick from and the Choose a profile for new windows
// setting is on, else a window in `profile` (the profile used last when
// none is given).
function newWindow(profile) {
  if (profiles.length < 2 || !shared().profilePicker) return createWindow({ profile })
  if (picker) return picker.focus()
  picker = new BrowserWindow({
    width: 880,
    height: 640,
    minWidth: 520,
    minHeight: 480,
    // See src/quiet.js.
    show: !quiet,
    fullscreenable: !quiet,
    title: 'Lit',
    backgroundColor: '#090909',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 12 },
    webPreferences: { preload: PRELOAD },
  })
  picker.on('closed', () => { picker = null })
  picker.loadFile(path.join(__dirname, 'picker.html'))
}

// What the picker draws: every profile with its color as CSS, and which was
// used last.
const pickerState = (error) => ({
  profiles: profileList.profiles.map(({ id, name, color }) => ({ id, name, color: profileStore.colorOf(color).value })),
  lastId: currentProfile.id,
  show: shared().profilePicker,
  ...(error && { error }),
})

// Returns why it couldn't, if so. A saved ad blocking engine is in use before
// the profile can be opened, as at launch.
async function addProfile() {
  const { state, profile } = profileStore.add(profileList)
  if (!setProfileList(state)) return 'Couldn’t save profiles.'
  const opened = openProfile(profile)
  await adblock.set(opened.session, opened.settings.blockAds)
  profilesChanged()
}

function updateProfile(id, changes) {
  const { state, error } = profileStore.update(profileList, id, changes)
  if (error) return error
  if (!setProfileList(state)) return 'Couldn’t save profiles.'
  profilesChanged()
}

// Deletes a profile and all it holds, after asking. Its windows close without
// asking their pages, its session is cleared, and what Chromium still holds
// on disk goes at the next launch (sweep in src/profiles.js). Being off the
// saved list first, it never comes back half deleted.
async function deleteProfile(win, id) {
  const profile = profiles.find((each) => each.id === id)
  if (!profile || id === profileStore.DEFAULT) return
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Delete “${profile.name}”?`,
    detail: 'Its history, bookmarks, saved passwords, addresses and cards, settings, sign-ins and site data are deleted, its windows close, and downloads on their way are cancelled. This can’t be undone.',
  })
  if (response !== 0 || profile.deleted) return
  if (!setProfileList(profileStore.remove(profileList, id))) return 'Couldn’t save profiles, so nothing was deleted.'
  profile.deleted = true
  clearTimeout(profile.historySave)
  profile.historySave = null
  profiles = profiles.filter((each) => each !== profile)
  if (currentProfile === profile) currentProfile = profiles[0]
  const windows = windowsOf(profile)
  // Lit stays in view, in another profile.
  if (windows.length === openWindows.size) switchProfile(profiles[0])
  const pages = windows.flatMap((controls) => controls.pages())
  for (const controls of windows) controls.win.destroy()
  // Its extensions stop now; their files go with its folder.
  for (const extension of profile.session.extensions.getAllExtensions()) profile.session.extensions.removeExtension(extension.id)
  dropDownloads(profile.session)
  profilesChanged()
  saveSession()
  try {
    fs.rmSync(profileStore.folder(app.getPath('userData'), id), { recursive: true, force: true })
  } catch {
    // The next launch tries again.
  }
  forgetSession(profile.session, pages)
}

// Remembers a closed tab or window, for Reopen Closed Tab.
// Only closes people make count (⌘W, the close button, closing a window),
// not a page closing itself; a blank tab has a null history and comes
// back blank. Nothing is kept while Save history is off.
// A tab: { windowKey, index, history }, back in its window if that is open.
// A window: { key, tabs: [history], activeIndex, bounds, maximized,
// fullScreen }, so tab order, the active tab and its place come back as they were.
// A history is { entries, index } from navigationHistory, so back and
// forward come back too. Kept in memory only, so Lit forgets them when it
// quits; the Closed tabs to remember setting caps how many.
// Each gets an id of its own, which chrome.sessions names it by.
let closedIds = 0
function rememberClosed(profile, entry) {
  if (!profile.settings.saveHistory) return
  entry.closedId = ++closedIds
  remember(profile.closed, entry, profile.settings.closedTabsLimit)
  refreshReopen()
}

const zoomFor = (profile, url) => profile.siteZooms.get(zoom.siteOf(url)) ?? profile.settings.defaultZoom

// Zooms every tab on `url`'s site, in the profile's windows, and remembers it;
// zooming back to the default forgets the site. A step past the last zoom,
// or a reset at the default, changes nothing.
function zoomSite(profile, url, factor) {
  const site = zoom.siteOf(url)
  if (!site) return
  const forget = zoom.same(factor, profile.settings.defaultZoom)
  const saved = profile.siteZooms.get(site)
  if (forget ? saved === undefined : saved !== undefined && zoom.same(saved, factor)) return
  const next = new Map(profile.siteZooms)
  if (forget) next.delete(site)
  else next.set(site, factor)
  profile.siteZooms = next
  try {
    zoom.save(profile.files.zoom, profile.siteZooms)
  } catch {
    // Unsaved, the zoom still holds until Lit quits.
  }
  for (const controls of windowsOf(profile)) controls.applyZoom(site)
}

// Saves `choice` ('allow', 'block', or null to forget) for the kinds, then
// answers every prompt it settles, in the profile's windows. Unsaved, a choice still
// holds until Lit quits; returns whether it was saved.
function choosePermission(profile, site, kinds, choice) {
  profile.sitePermissions = permissions.choose(profile.sitePermissions, site, kinds, choice)
  let saved = true
  try {
    permissions.save(profile.files.permissions, profile.sitePermissions)
  } catch {
    saved = false
  }
  for (const controls of windowsOf(profile)) { controls.settlePrompts(); controls.settingsChanged() }
  return saved
}

// Sites asking for the camera, location, another app, the screen and the like
// (src/permission-requests.js), answered in the windows' tabs.
const { mediaPages, onAppRedirect, onPermissionRequest, onPermissionCheck, onDisplayMedia, grantShare } = createPermissionRequests({ windows: () => openWindows })

// A server or proxy wants a username and password, for a tab. Anything else
// (a service worker, a download, Lit's own pages and requests) is refused, as
// Electron does by default. The session that asked keeps the answer, in
// memory; Lit itself keeps none.
app.on('login', (event, contents, details, authInfo, callback) => {
  const controls = contents && [...openWindows].find((each) => each.hasTab(contents))
  const request = controls && signIn.describe(details, authInfo, contents.getURL())
  if (!request) return
  event.preventDefault()
  controls.askSignIn(contents, request, callback)
})

// What every session browsing pages needs: Lit's permission prompts, Do
// Not Track, downloads followed into the Downloads list, and what runs in
// its pages.
function setUpSession(ses, profile, store) {
  ses.setPermissionRequestHandler((...args) => onPermissionRequest(store, ...args))
  ses.setPermissionCheckHandler((...args) => onPermissionCheck(store, ...args))
  ses.setDisplayMediaRequestHandler(onDisplayMedia)
  ses.on('will-download', (_event, item, contents) => trackDownload(item, ses, profile, contents))
  requests(ses).set('app-redirect', 'onBeforeRedirect', (details) => details.resourceType === 'mainFrame' && onAppRedirect(store, details))
  ses.registerPreloadScript({ type: 'frame', filePath: PAGE_PRELOAD })
  ses.registerPreloadScript({ type: 'frame', filePath: FORMS_PRELOAD })
  ses.registerPreloadScript({ type: 'frame', filePath: PASSKEYS_PRELOAD })
  applyDoNotTrack(ses, profile)
}

// Private windows' sessions, while their windows are open -> their profile.
const privateSessions = new Map()

// Each private window browses in a session of its own, in memory only (a
// partition without "persist:"), so its cookies, cache and site storage
// never reach disk, and no other window, private or not, sees them. It has
// no HTTP cache at all, so pages it loads aren't kept even in memory.
// Closing the window clears it (see forgetSession), as Electron keeps a
// session object around until Lit quits.
function privateSession(key, profile, store) {
  const ses = session.fromPartition(`private-${key}`, { cache: false })
  setUpSession(ses, profile, store)
  adblock.set(ses, profile.settings.blockAds)
  privateSessions.set(ses, profile)
  return ses
}

// Forgets a closed private window's session, or a deleted profile's.
// Refuses everything a closing window's pages still ask for, waits until
// they (`pages`, its WebContents) are gone, so none can write after the
// clearing, then clears all the session holds, one step at a time. The
// handlers stay, as Electron allows every permission without them; these
// hold nothing of the window. A failure is logged without saying what the
// window visited.
async function forgetSession(ses, pages) {
  privateSessions.delete(ses)
  adblock.remove(ses)
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.removeAllListeners('will-download')
  ses.on('will-download', (event) => event.preventDefault())
  requests(ses).clear()
  requests(ses).set('closed', 'onBeforeRequest', () => ({ cancel: true }))
  await Promise.all(pages.map((page) => !page || page.isDestroyed() || new Promise((resolve) => page.once('destroyed', resolve))))
  for (const [step, run] of [
    ['close connections', () => ses.closeAllConnections()],
    ['clear data', () => ses.clearData()],
    ['clear sign-ins', () => ses.clearAuthCache()],
    ['clear host lookups', () => ses.clearHostResolverCache()],
  ]) {
    try {
      await run()
    } catch {
      console.error(`Couldn’t ${step} of a closed private window or deleted profile.`)
    }
  }
}

// This run's downloads (src/download-list.js), which every window hears of.
const { downloadsOf, downloadsSummary, downloadsState, downloadsChanged, removeDownloads, askWhereToSave, trackDownload, downloadForExtension, dropDownloads } = createDownloadList({
  isPrivate: (ses) => privateSessions.has(ses),
  changed: () => { for (const controls of openWindows) controls.downloadsChanged() },
})

// Chrome extensions: each profile's own, in its session, and never in its
// private windows (as in Chrome, where Incognito runs none until allowed).
// See src/profile-extensions.js; each window tells electron-chrome-extensions
// of its pages and which is active (newView and sync in createWindow).
const { setUpExtensions, updateExtensions, extensionNewTab, extensionCommands, setExtensionShortcut, runExtensionCommand, extensionsOf, removeExtension, openForProfile } = createProfileExtensions({
  windows: () => openWindows,
  controlsOf,
  isToolbar: (contents) => windowsByToolbar.has(contents),
  createWindow: (options) => createWindow(options),
  setBookmarks,
  recordVisit,
  setVisited,
  reopenClosed,
  downloadsOf,
  removeDownloads,
  downloadForExtension,
  menuChanged: (profile) => { if (profile === currentProfile) Menu.setApplicationMenu(buildMenu()) },
  profileCount: () => profiles.length,
})

// History is saved a moment after a visit, so a burst of navigations writes
// once; removing pages saves right away, so they can't come back after a
// crash. Returns whether the write worked.
function saveVisited(profile) {
  clearTimeout(profile.historySave)
  profile.historySave = null
  try {
    historyStore.save(profile.files.history, profile.visited)
    return true
  } catch {
    return false
  }
}

// `now` saves right away and keeps the old list if that fails, so a page
// someone removed never comes back after a restart. Returns whether the
// change was made.
function setVisited(profile, next, { now = false } = {}) {
  if (next === profile.visited) return true
  if (profile.deleted) return false
  const before = profile.visited
  profile.visited = next
  if (now && !saveVisited(profile)) {
    profile.visited = before
    return false
  }
  // Extensions hear of pages taken out of history (chrome.history).
  const kept = new Set(next.map((entry) => entry.url))
  const gone = before.filter((entry) => !kept.has(entry.url)).map((entry) => entry.url)
  if (gone.length) profile.extensions?.ctx.router.sendEvent(undefined, 'history.onVisitRemoved', { allHistory: next.length === 0, urls: gone })
  if (!now) {
    clearTimeout(profile.historySave)
    profile.historySave = setTimeout(() => saveVisited(profile), 1000)
  }
  for (const controls of windowsOf(profile)) controls.historyChanged()
  return true
}

// Records a visit and returns what unvisit needs to take it back, or
// null when nothing was recorded (Save history is off, or not a real page).
// Which navigations count as visits is up to the tab (see committed in
// src/tab.js).
// Each visit gets its own time, so unvisit never mistakes one for another.
let lastVisitTime = 0
function recordVisit(profile, url, title) {
  if (!profile.settings.saveHistory || !historyStore.recordable(url)) return null
  const previous = profile.visited.find((entry) => entry.url === url) || null
  const time = lastVisitTime = Math.max(Date.now(), lastVisitTime + 1)
  setVisited(profile, historyStore.visit(profile.visited, { url, title, time }))
  const entry = profile.visited.find((each) => each.url === url)
  if (entry) profile.extensions?.ctx.router.sendEvent(undefined, 'history.onVisited', { id: entry.url, url: entry.url, title: entry.title, lastVisitTime: entry.time, visitCount: 1, typedCount: 0 })
  return { url, time, previous }
}

// Visits taken back after the same page was visited again (by another
// tab), by time: one taken back later must not bring them back as its
// `previous`, so it goes past them to theirs.
const takenBack = new Map()
function takeBack(profile, visit) {
  let previous = visit.previous
  while (previous && takenBack.has(previous.time)) previous = takenBack.get(previous.time).previous
  const next = historyStore.unvisit(profile.visited, { ...visit, previous })
  if (next === profile.visited) takenBack.set(visit.time, { ...visit, previous })
  else setVisited(profile, next)
}

// Saved first, so a failed write keeps the old list. Returns whether the
// change was made.
function setBookmarks(profile, next) {
  if (next === profile.bookmarks) return true
  if (profile.deleted) return false
  try {
    bookmarkStore.save(profile.files.bookmarks, next)
  } catch {
    return false
  }
  const before = profile.bookmarks
  profile.bookmarks = next
  for (const controls of windowsOf(profile)) controls.bookmarksChanged()
  // Extensions hear what changed (chrome.bookmarks).
  for (const [name, ...args] of extensionHost.bookmarkEvents(before, next)) profile.extensions?.ctx.router.sendEvent(undefined, name, ...args)
  return true
}

// The same for the new tab's shortcuts.
function setTiles(profile, next) {
  if (next === profile.tiles) return true
  if (profile.deleted) return false
  try {
    tileStore.save(profile.files.tiles, next)
  } catch {
    return false
  }
  profile.tiles = next
  for (const controls of windowsOf(profile)) controls.tilesChanged()
  return true
}

// The same for saved passwords.
function setPasswords(profile, next) {
  if (profile.deleted) return false
  try {
    passwords.save(profile.files.passwords, next)
  } catch {
    return false
  }
  profile.passwords = next
  for (const controls of windowsOf(profile)) controls.settingsChanged()
  return true
}

// The same for saved addresses and cards.
function setAutofill(profile, next) {
  if (profile.deleted) return false
  try {
    autofill.save(profile.files.autofill, next)
  } catch {
    return false
  }
  profile.autofill = next
  for (const controls of windowsOf(profile)) controls.settingsChanged()
  return true
}

// The Keychain holds the key; null when it won't give it, or the password was
// encrypted with another one. Passwords are read only as they are needed.
function encrypt(password) {
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(password).toString('base64') : null
  } catch {
    return null
  }
}
function decrypt(secret) {
  try {
    return safeStorage.decryptString(Buffer.from(secret, 'base64'))
  } catch {
    return null
  }
}

// A saved password for Settings, after Touch ID on a Mac that has it:
// { password } or { error }, or {} when Touch ID was cancelled.
async function readPassword(profile, id) {
  const find = () => profile.passwords.logins.find((login) => login.id === id)
  const login = find()
  if (!login) return {}
  if (systemPreferences.canPromptTouchID?.()) {
    try {
      await systemPreferences.promptTouchID(`show the password for ${passwords.label(login.site)}`)
    } catch {
      return {}
    }
  }
  if (profile.deleted || !find()) return {}
  const password = decrypt(find().secret)
  return password === null ? { error: 'Couldn’t read this password from the Keychain.' } : { password }
}

// The same, for changes with nowhere of their own to show a failure.
function changeBookmarks(profile, win, next) {
  if (setBookmarks(profile, next)) return true
  if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t save bookmarks', detail: 'Nothing was changed.' }).catch(() => {})
  return false
}

function changeTiles(profile, win, next) {
  if (setTiles(profile, next)) return true
  if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t save shortcuts', detail: 'Nothing was changed.' }).catch(() => {})
  return false
}

// A site's icon as a data: URL, from its address (see src/icons.js), scaled
// to `size` px when Electron can read the picture.
const fetchIcon = (url, ses, size = 32) => icons.fetchIcon(url, ses, (data) => {
  const image = nativeImage.createFromBuffer(data)
  return image.isEmpty() ? '' : image.resize({ width: size, height: size, quality: 'best' }).toDataURL()
})

// Gives `url`'s bookmarks without an icon theirs, from a page showing it.
async function addIcon(profile, url, favicon, ses) {
  const missing = () => bookmarkStore.pages(profile.bookmarks).filter((item) => item.url === url && !item.icon)
  if (!favicon || !missing().length) return
  const icon = await fetchIcon(favicon, ses)
  if (icon) setBookmarks(profile, missing().reduce((list, item) => bookmarkStore.update(list, item.id, { icon }), profile.bookmarks))
}

// The same for the shortcuts to `url`'s site, at their own size. Never from
// a private window, so browsing there changes nothing saved.
async function addTileIcon(profile, url, favicon, ses) {
  const missing = () => profile.tiles.filter((item) => !item.icon && tileStore.sameSite(item.url, url))
  if (!favicon || !missing().length) return
  const icon = await fetchIcon(favicon, ses, TILE_ICON_SIZE)
  if (icon && missing().length) setTiles(profile, missing().reduce((list, item) => bookmarkStore.update(list, item.id, { icon }), profile.tiles))
}

// A shortcut's icon shows at 24px, so it is kept sharp at twice that.
const TILE_ICON_SIZE = 48

// A new shortcut's icon, before its site is visited: from a tab showing
// the site, or else the first of the icons the site's home page names (or
// /favicon.ico) that can be had; never the saved address itself, which
// may hold more than the site. Kept only while the shortcut still has
// that address and no icon.
async function findTileIcon(profile, id, ses, tabs) {
  const tile = () => profile.tiles.find((item) => item.id === id)
  const { url, icon: had } = tile() || {}
  if (!url || had) return
  const tab = tabs.find((each) => each.favicon && tileStore.sameSite(url, each.url))
  let icon = tab ? await fetchIcon(tab.favicon, ses, TILE_ICON_SIZE) : ''
  if (!icon && /^https?:/.test(url)) {
    const home = `${new URL(url).origin}/`
    const page = await icons.fetchPageHead(home, ses)
    for (const address of tileStore.iconAddresses(page?.html ?? '', page?.url ?? home).slice(0, 4)) {
      icon = await fetchIcon(address, ses, TILE_ICON_SIZE)
      if (icon) break
    }
  }
  if (icon && tile()?.url === url && !tile().icon) setTiles(profile, bookmarkStore.update(profile.tiles, id, { icon }))
}

// The windows and tabs to reopen at the next launch (src/session.js),
// saved a moment after anything in them changes, so a crash loses little,
// and once more as Lit quits. Windows closing one by one during a quit
// change nothing: the session is what was open when the quit began.
let sessionFile
let sessionSave = null
let quitting = false

function saveSession() {
  clearTimeout(sessionSave)
  sessionSave = null
  if (!sessionFile) return
  try {
    // Only the windows of profiles that reopen theirs, and only when one of
    // them has a page: windows of nothing but new tabs aren't worth
    // reopening, so the next launch starts afresh (with the profile picker,
    // if it is on). A page in a profile that doesn't reopen its windows
    // doesn't count, as it won't be back.
    const reopening = [...openWindows].filter((controls) => controls.profile.settings.restoreSession)
    const windows = reopening.some((controls) => controls.hasPages()) ? reopening.map((controls) => controls.snapshot()).filter(Boolean) : []
    if (!windows.length) return sessionStore.forget(sessionFile)
    sessionStore.save(sessionFile, windows)
  } catch {
    // Unsaved, the session saved last reopens instead.
  }
}

function sessionChanged() {
  if (quitting || sessionSave) return
  sessionSave = setTimeout(saveSession, 1000)
}

// What the History popup draws.
// `closedTabs` counts tabs and windows Reopen Closed Tab still has, which
// Clear History also forgets.
// `error` says why the last removal didn't happen.
const historyState = (profile, error) => ({ entries: profile.visited, enabled: profile.settings.saveHistory, closedTabs: profile.closed.length, ...(error && { error }) })

function forgetClosed(profile) {
  profile.closed.length = 0
  refreshReopen()
}


// What a popup draws when it opens in the window `c`.
const popupState = (name, c) => ({
  settings: () => ({ ...settingsState(c.profile), section: c.settingsSection() }),
  history: () => historyState(c.profile),
  downloads: () => downloadsState(c.session),
  share: () => c.shareState(),
  palette: () => ({ commands: paletteSearch(c, '') }),
})[name]()

// The command palette's commands in window `c` (see src/commands.js):
// built afresh each time, so they follow the menu, tabs and settings.
const paletteCommands = (c) => commandStore.allCommands({
  menu: commandStore.menuCommands(Menu.getApplicationMenu()?.items ?? [], { skip: 'commandPalette' }),
  tabs: commandStore.tabCommands(c.otherTabs()),
  settings: commandStore.settingCommands(settingsStore.SECTIONS, c.profile.settings),
})
const paletteSearch = (c, text) => commandStore.match(paletteCommands(c), text).map(commandStore.shown)

// Runs the palette's command `id` once the palette has closed, so a
// command that opens a popup, or closes one, finds none open. A menu item
// runs as if picked from the menu with this window in front.
function runCommand(c, id) {
  const command = paletteCommands(c).find((each) => each.id === id)
  c.closePopup()
  if (!command) return
  if (command.item) return command.item.click(undefined, c.win, c.win.webContents)
  if (command.tabId) return c.activate(command.tabId)
  const error = changeSetting(c.profile, command.key, command.value)
  if (error) dialog.showMessageBox({ type: 'warning', message: error }).catch(() => {})
}

// What the Settings popup draws in a window of `profile`: the values, plus
// each shortcut as ⌘ symbols, and every profile.
function settingsState(profile, error) {
  const { settings, sitePermissions } = profile
  const labels = {}
  for (const setting of settingsStore.SETTINGS) {
    if (setting.type === 'shortcut') labels[setting.key] = settings[setting.key] ? shortcuts.label(settings[setting.key]) : ''
  }
  // Each image setting's preview (only the new tab background so far).
  const previews = { newTabBackground: backgroundOf(profile).preview }
  return { sections: settingsStore.SECTIONS, values: settings, labels, previews, sitePermissions: permissions.list(sitePermissions), passwords: passwords.list(profile.passwords), autofill: autofill.list(profile.autofill), extensions: extensionsOf(profile), quickSearchSites: quickSearch.list(), profileId: profile.id, profiles: profileList.profiles, profileColors: profileStore.COLORS, defaultBrowser: defaultBrowser(), ...(error && { error }) }
}

// Whether Lit is the Mac's default browser: 'yes', 'no', or 'unavailable' when
// run from source, where macOS would take Electron for the browser.
function defaultBrowser() {
  if (!app.isPackaged || process.platform !== 'darwin') return 'unavailable'
  return ['http', 'https'].every((scheme) => app.isDefaultProtocolClient(scheme)) ? 'yes' : 'no'
}

// The answer changes outside Lit, in macOS's question or System Settings, so
// it is read again when Lit comes to the front, and every second for a minute
// after asking.
let lastDefaultBrowser
let defaultBrowserTimer = null
function checkDefaultBrowser() {
  const now = defaultBrowser()
  if (now === lastDefaultBrowser) return
  lastDefaultBrowser = now
  for (const controls of openWindows) controls.settingsChanged()
}

// Asks macOS, which asks the person, for http and, once Lit has that, https:
// asked together, someone who says no would be asked twice. Returns why it
// couldn't, if so.
function makeDefaultBrowser() {
  if (defaultBrowser() !== 'no') return
  clearInterval(defaultBrowserTimer)
  const ask = (scheme) => app.setAsDefaultProtocolClient(scheme)
  let askedHttps = app.isDefaultProtocolClient('http')
  if (!ask(askedHttps ? 'https' : 'http')) return 'Couldn’t ask macOS. Choose Lit in System Settings › Desktop & Dock instead.'
  let left = 60
  defaultBrowserTimer = setInterval(() => {
    if (!askedHttps && app.isDefaultProtocolClient('http')) {
      askedHttps = true
      if (!app.isDefaultProtocolClient('https')) ask('https')
    }
    checkDefaultBrowser()
    if (!--left || lastDefaultBrowser === 'yes') clearInterval(defaultBrowserTimer)
  }, 1000)
}

// The browsers Settings' Import section imports from (src/import.js).
const BROWSERS = [...CHROMIUM, firefox, safari]

// Import from other browsers, for Settings' Import section. What there is:
// { sources: [{ id, browser, name, denied, keychain, bookmarks, history:
// { week, month, quarter, all }, passwords: { logins, never, locked,
// unreadable } }],
// picked, ranges, limit, room }: each of the browsers' profiles that has
// anything, its id being "<browser>/<profile>", `denied` when macOS keeps Lit
// out (Safari without Full Disk Access), `keychain` whether macOS asks before
// Lit reads its passwords, each count null when it can't be read and
// `passwords` false for a browser whose passwords Lit can't read; `picked`
// is the source used last, `ranges` the history choices, `limit` how many
// pages Lit keeps and `room` how many more `profile`'s history can take. Or
// { error }.
const sourceId = (source) => `${source.browser.id}/${source.id}`
function importSources(profile) {
  const found = importStore.listSources(BROWSERS)
  if (!found.length) return { error: 'No other browser on this Mac has anything to import.' }
  const count = (read) => {
    try {
      return read()
    } catch {
      return null
    }
  }
  const recent = found.reduce((best, source, i) => (source.used > found[best].used ? i : best), 0)
  return {
    ranges: importStore.RANGES.map(({ value, label }) => ({ value, label })),
    limit: historyStore.LIMIT,
    room: Math.max(0, historyStore.LIMIT - profile.visited.length),
    picked: recent,
    sources: found.map((source) => {
      const { browser, id, name, denied = false } = source
      const passwords = !browser.logins ? false : count(() => {
        const read = browser.logins(id)
        return { ...importStore.countLogins(read), locked: read.locked || 0, unreadable: read.unreadable || 0 }
      })
      return {
        id: sourceId(source),
        browser: browser.name,
        name,
        denied,
        keychain: browser.keychain,
        bookmarks: denied ? null : count(() => importStore.countBookmarks(browser.bookmarks(id))),
        history: denied ? null : count(() => browser.countHistory(id)),
        passwords,
      }
    }),
  }
}

// Imports what `choice` asks for, { source, bookmarks, history, passwords }
// (a source's id from importSources, true for bookmarks and passwords, a
// RANGES value or null for history), into `profile`. Passwords go first, as
// the Keychain may ask about them. Answers with the Settings state, plus
// `imported`: { bookmarks, history, passwords }, how many of each were added,
// for those asked for and imported. Each kind that fails says why in `error`;
// the rest still import.
let importing = false
async function importFrom(profile, choice) {
  const range = importStore.RANGES.some((item) => item.value === choice?.history) ? choice.history : null
  const source = importStore.listSources(BROWSERS).find((each) => sourceId(each) === choice?.source)
  if (!source || source.denied) return settingsState(profile, 'That browser’s profile is gone.')
  if (importing) return settingsState(profile, 'Already importing.')
  importing = true
  const { browser, id } = source
  const name = `${browser.name}’s`
  try {
    const imported = {}
    const errors = []
    if (choice.passwords === true && browser.logins) {
      try {
        const found = browser.logins(id)
        // Only logins Lit doesn't have yet need the key; sites never to save
        // on don't, so they come either way.
        const fresh = importStore.newLogins(profile.passwords, found.logins)
        let decrypt = null
        if (fresh.length) {
          try {
            decrypt = await browser.unlock(id)
          } catch {
            errors.push(browser.keychain
              ? `Passwords weren’t imported, as the Keychain didn’t give Lit ${name} key.`
              : `Couldn’t read ${name} passwords.`)
          }
        }
        if (!profile.deleted) {
          const result = importStore.mergeLogins(profile.passwords, { logins: decrypt ? fresh : [], never: found.never }, decrypt, encrypt)
          if (result.error) errors.push(result.error)
          else if (!setPasswords(profile, result.store)) errors.push('Couldn’t save passwords.')
          else {
            // Not counted when the logins couldn't be.
            if (decrypt || !fresh.length) imported.passwords = result.added
            if (result.unreadable) errors.push(`${result.unreadable === 1 ? 'One password' : `${result.unreadable} passwords`} couldn’t be read.`)
          }
        }
      } catch {
        errors.push(`Couldn’t read ${name} passwords.`)
      }
    }
    if (choice.bookmarks === true && !profile.deleted) {
      try {
        const { list, added } = importStore.mergeBookmarks(profile.bookmarks, browser.bookmarks(id))
        if (setBookmarks(profile, list)) imported.bookmarks = added
        else errors.push('Couldn’t save bookmarks.')
      } catch {
        errors.push(`Couldn’t read ${name} bookmarks.`)
      }
    }
    // Only while history is saved, as Settings offers it.
    if (range && profile.settings.saveHistory && !profile.deleted) {
      try {
        const { entries, added } = importStore.mergeHistory(profile.visited, browser.history(id, importStore.since(range, Date.now())))
        if (setVisited(profile, entries, { now: true })) imported.history = added
        else errors.push('Couldn’t save history.')
      } catch {
        errors.push(`Couldn’t read ${name} history.`)
      }
    }
    return { ...settingsState(profile, errors.join(' ') || undefined), imported }
  } finally {
    importing = false
  }
}

// Opens where macOS grants Full Disk Access, which reading Safari takes.
function openDiskAccess() {
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles').catch(() => {})
}

// Links and files other apps open in Lit. Those that arrive before Lit is
// ready, as when one launches it, wait in `waitingLinks`; null once ready.
let waitingLinks = []
function openExternalLink(url) {
  if (waitingLinks) return waitingLinks.push(url)
  // In the profile used last, and never in a private window.
  const controls = windowsOf(currentProfile).filter((each) => !each.isPrivate).at(-1)
  if (!controls || currentProfile.settings.externalLinks === 'window') return createWindow({ url })
  if (controls.win.isMinimized()) controls.win.restore()
  controls.win.focus()
  controls.openLink(url)
}

// Do Not Track and Global Privacy Control headers, only while turned on.
function applyDoNotTrack(ses, profile) {
  requests(ses).set('do-not-track', 'onBeforeSendHeaders', profile.settings.doNotTrack
    ? (details) => ({ requestHeaders: { ...details.requestHeaders, DNT: '1', 'Sec-GPC': '1' } })
    : null, { order: -1 })
}

// A profile's session, and those of its private windows.
const sessionsOf = (profile) => [profile.session, ...[...privateSessions].filter(([, owner]) => owner === profile).map(([ses]) => ses)]

// Unless the securityKeys setting is on, Lit has no passkeys (src/passkeys.js). Called
// once, before any page: their processes take this as they start, and tabs and
// profiles share them.
function turnAwayPasskeys() {
  // Sites that look for PublicKeyCredential find none, in any frame, and offer
  // another way to sign in.
  app.commandLine.appendSwitch('disable-blink-features', 'WebAuth')
  // A request made anyway fails at once, as if cancelled, since macOS won't
  // let Lit use its passkey sheet.
  app.configureWebAuthn({ platformPasskeys: true })
}

// Ad and tracker blocking, in private sessions too (src/adblock.js), made at
// launch and switched with each profile's Block ads and trackers setting.
// It spares the pages of sites ads were stopped on (see ads in
// src/tab.js).
let adblock
const sparesAds = (contents, url) => [...openWindows].some((controls) => controls.sparesAds(contents, url))

// After a closed list changes: the menu item is grayed out while there
// is nothing to reopen, and an open History learns what Clear would forget.
function refreshReopen() {
  const item = Menu.getApplicationMenu()?.getMenuItemById('reopenTab')
  if (item) item.enabled = currentProfile.closed.length > 0
  for (const controls of openWindows) controls.historyChanged()
}

// The last closed tab goes back where it was: its own window if still open,
// else the focused one, else a new window. A closed window reopens whole.
// Private windows remember nothing, and never take a tab from a normal
// one: from a private window, its profile's normal window in front last gets
// it. Profiles each have their own list.
function reopenClosed(focused) {
  const profile = focused?.profile ?? currentProfile
  const entry = profile.closed.pop()
  if (!entry) return
  refreshReopen()
  if (entry.tabs) return createWindow({ ...entry, profile })
  const normal = focused?.isPrivate ? windowsOf(profile).filter((c) => !c.isPrivate).at(-1) : focused
  const target = [...openWindows].find((c) => c.key === entry.windowKey) || normal
  if (!target) return createWindow({ profile, tabs: [entry.history] })
  if (target !== focused) {
    if (target.win.isMinimized()) target.win.restore()
    target.win.focus()
  }
  target.reopenTab(entry.history, entry.index)
}

// After a change: rebuild the menu for new shortcuts, and tell every window.
function applySettings() {
  Menu.setApplicationMenu(buildMenu())
  for (const profile of profiles) {
    for (const ses of sessionsOf(profile)) {
      applyDoNotTrack(ses, profile)
      adblock.set(ses, profile.settings.blockAds)
    }
    if (!profile.settings.saveHistory) {
      forgetClosed(profile)
      for (const controls of windowsOf(profile)) controls.forgetTabHistories()
    } else {
      keepNewest(profile.closed, profile.settings.closedTabsLimit)
      refreshReopen()
    }
  }
  for (const controls of openWindows) { controls.applyZoom(); controls.settingsChanged() }
  // Turning Reopen windows off forgets the saved session now; Save history
  // changes how much of each tab it keeps.
  saveSession()
}

// Changes one setting, for `profile` or, when it is a shared one, for all;
// returns why it couldn't, if so.
function changeSetting(profile, key, value) {
  const { values, error } = settingsStore.update(profile.settings, key, value)
  if (error) return error
  if (profile.deleted) return 'This profile was deleted.'
  const target = settingsStore.isProfile(key) ? profile : profiles[0]
  const next = { ...target.settings, [key]: values[key] }
  // Saved first, so a failed write leaves the old settings in use.
  try {
    settingsStore.save(target.files.settings, target === profiles[0] ? next : settingsStore.ownOf(next))
  } catch {
    return 'Couldn’t save settings.'
  }
  target.settings = next
  for (const each of profiles) each.settings = settingsStore.combine(each.settings, profiles[0].settings)
  applySettings()
}

// The profile's new tab background as { name, image, preview }: the image as
// { type, bytes } for the toolbar and a small data: URL for Settings, both
// null when there is none or its file is gone. Read once per image.
function backgroundOf(profile) {
  const name = profile.settings.newTabBackground
  if (profile.background?.name === name) return profile.background
  const image = background.read(profile.folder, name)
  let preview = null
  if (image) {
    const decoded = nativeImage.createFromBuffer(image.bytes)
    if (!decoded.isEmpty()) preview = decoded.resize({ height: 80, quality: 'good' }).toDataURL()
  }
  profile.background = { name, image, preview }
  return profile.background
}

// Sets the new tab background to a copy of the image at `source`, or none
// for null, deleting the one it replaces; returns why it couldn't, if so.
function setBackground(profile, source) {
  if (profile.deleted) return 'This profile was deleted.'
  let name = ''
  if (source) {
    const copied = background.adopt(profile.folder, source)
    if (copied.error) return copied.error
    name = copied.name
  }
  const error = changeSetting(profile, 'newTabBackground', name)
  background.sweep(profile.folder, profile.settings.newTabBackground)
  return error
}

// Settings' Choose button: asks for an image, then sets it.
async function chooseBackground(c) {
  const { canceled, filePaths } = await dialog.showOpenDialog(c.win, {
    title: 'Choose a New Tab Background',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: background.EXTENSIONS }],
  })
  return canceled || !filePaths[0] ? undefined : setBackground(c.profile, filePaths[0])
}

// Applying the settings rebuilds the menu, so its checkbox follows; after
// a failure the rebuild puts it back.
function toggleBookmarkBar(profile) {
  if (!changeSetting(profile, 'bookmarkBar', !profile.settings.bookmarkBar)) return
  Menu.setApplicationMenu(buildMenu())
  dialog.showMessageBox({ type: 'warning', message: 'Couldn’t save settings' }).catch(() => {})
}

// Show Tab Sidebar: hides the sidebar, or shows it, turning vertical tabs on
// first if need be (see sidebarToggle). The menu's checkbox follows as above.
function toggleTabSidebar(profile) {
  for (const [key, value] of sidebarToggle(profile.settings)) {
    if (!changeSetting(profile, key, value)) continue
    Menu.setApplicationMenu(buildMenu())
    dialog.showMessageBox({ type: 'warning', message: 'Couldn’t save settings' }).catch(() => {})
    return
  }
}

// Opens a window (src/window.js). `key`, `tabs`, `activeIndex`, `bounds`,
// `maximized`, `fullScreen` and `split` reopen a closed window, `url` opens
// in its first tab, `profile` is the one it browses as, and `isPrivate`
// opens a private window.
const { createWindow } = createWindows({
  windowsByToolbar, windowsByPopup, openWindows,
  profileCount: () => profiles.length,
  currentProfile: () => currentProfile,
  profileUsed,
  closePicker: () => picker?.close(),
  cancelQuit: () => { quitting = false },
  profileItems,
  settingsState, popupState, historyState, backgroundOf, changeSetting, toggleBookmarkBar,
  zoomFor, zoomSite, rememberClosed, sessionChanged,
  privateSession, forgetSession,
  recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords, setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon,
  encrypt, decrypt,
  downloadsSummary, downloadsState, dropDownloads, askWhereToSave,
  extensionNewTab, removeExtension,
  mediaPages, grantShare,
})
// Menu actions go to the focused window, which Electron passes to `click`.
const inFocused = (action) => (_item, win) => {
  const controls = controlsOf(win)
  if (controls) action(controls)
}

// The Picture in Picture command, for the window's active tab: its video
// into picture in picture or back out (see togglePictureInPicture in
// src/tab.js). A tab with no video to take puts away the one floating from
// another tab instead, so the same shortcut closes it from anywhere.
async function togglePictureInPicture(controls) {
  if (await controls.togglePictureInPicture()) return
  for (const each of openWindows) each.leavePictureInPicture()
}
// Closing a tab or window closes the profile picker when it is in front.
const orPicker = (click) => (item, win) => (win && win === picker ? picker.close() : click(item, win))

// Settings, History and the command palette open in the focused window, or
// a new one, and the same command closes them again.
const togglePopup = (name) => (_item, win) => {
  let c = controlsOf(win) || createWindow()
  // A private window has no history: its profile's normal window used last
  // shows it.
  if (name === 'history' && c.isPrivate) return switchProfile(c.profile).openPopup(name)
  if (c.popupOpen() === name) c.closePopup()
  else c.openPopup(name)
}

// Settings at its Profiles section, in the focused window or a new one; New
// Profile adds one there first, to name it.
const manageProfiles = (_item, win) => (controlsOf(win) || createWindow()).openPopup('settings', 'profiles')
async function newProfile(item, win) {
  const error = await addProfile()
  if (!error) return manageProfiles(item, win)
  dialog.showMessageBox({ type: 'warning', message: error }).catch(() => {})
}

// The profiles menu, in the menu bar and the toolbar: each profile, to switch
// to, `current` checked.
function profileItems(current) {
  const key = (command) => ({ accelerator: current.settings[`shortcuts.${command}`] || undefined })
  return [
    ...profiles.map((profile) => ({ label: profile.name, type: 'radio', checked: profile === current, click: () => switchProfile(profile) })),
    { type: 'separator' },
    { label: 'New Profile…', ...key('newProfile'), click: newProfile },
    { label: 'Manage Profiles…', ...key('profiles'), click: manageProfiles },
  ]
}

// The menu holds every shortcut, so they work whether the toolbar or a page
// has focus. Most come from Settings; hidden items still answer their
// shortcuts on macOS. Keep the fixed ones in RESERVED in src/shortcuts.js.
function buildMenu() {
  const { settings, closed } = currentProfile
  const key = (command) => settings[`shortcuts.${command}`] || undefined
  const hidden = (label, accelerator, click) => ({ label, accelerator, click, visible: false })
  const numbers = Array.from({ length: 9 }, (_, i) =>
    hidden(`Select Tab ${i + 1}`, `CmdOrCtrl+${i + 1}`, inFocused((c) => c.byNumber(i + 1))))
  const pageAction = (action) => inFocused((c) => { const page = c.page(); if (page) action(page) })

  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: key('settings'),
          click: togglePopup('settings'),
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: key('newTab'), click: (_item, win) => { const c = controlsOf(win); if (c) c.newTab(); else createWindow() } },
        { label: 'New Window', accelerator: key('newWindow'), click: (_item, win) => newWindow(controlsOf(win)?.profile) },
        { label: 'New Private Window', accelerator: key('newPrivateWindow'), click: (_item, win) => createWindow({ profile: controlsOf(win)?.profile, isPrivate: true }) },
        { type: 'separator' },
        { label: 'Duplicate Tab', accelerator: key('duplicateTab'), click: inFocused((c) => { c.closePopup(); c.duplicateTab() }) },
        { label: 'Mute or Unmute Tab', accelerator: key('muteTab'), click: inFocused((c) => c.toggleMute()) },
        { label: 'Open Location…', accelerator: key('openLocation'), click: inFocused((c) => { c.closePopup(); c.focusAddress() }) },
        { type: 'separator' },
        // With a popup open, Close Tab closes the popup instead.
        { label: 'Close Tab', accelerator: key('closeTab'), click: orPicker(inFocused((c) => (c.popupOpen() ? c.closePopup() : c.closeTab()))) },
        { label: 'Close Window', accelerator: key('closeWindow'), click: orPicker(inFocused((c) => c.win.close())) },
        { label: 'Close Other Tabs', accelerator: key('closeOtherTabs'), click: inFocused((c) => { c.closePopup(); c.closeOtherTabs() }) },
        { label: 'Close Tabs to the Right', accelerator: key('closeTabsToRight'), click: inFocused((c) => { c.closePopup(); c.closeTabsToRight() }) },
        { type: 'separator' },
        { label: 'Print…', accelerator: key('print'), click: inFocused((c) => { const page = c.page(); if (page && !c.failed()) { c.closePopup(); print(page) } }) },
      ],
    },
    {
      // Electron's Edit menu, spelled out to hold Find.
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find',
          submenu: [
            { label: 'Find…', accelerator: key('find'), click: inFocused((c) => c.openFind(true)) },
            { label: 'Find Next', accelerator: key('findNext'), click: inFocused((c) => c.findAgain(true)) },
            { label: 'Find Previous', accelerator: key('findPrevious'), click: inFocused((c) => c.findAgain(false)) },
          ],
        },
        { type: 'separator' },
        { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
      ],
    },
    {
      label: 'View',
      submenu: [
        // Lists every other command here, so it is left out of its own list.
        { id: 'commandPalette', label: 'Command Palette…', accelerator: key('commandPalette'), click: togglePopup('palette') },
        { type: 'separator' },
        // Unchecked with tabs across the top too, where it turns on vertical tabs.
        { label: 'Show Tab Sidebar', type: 'checkbox', checked: tabsPlace(settings) === 'side', accelerator: key('tabSidebar'), click: (_item, win) => toggleTabSidebar(controlsOf(win)?.profile ?? currentProfile) },
        // The active tab beside a new one, or back to one tab at a time.
        { label: 'Split View', accelerator: key('splitView'), click: inFocused((c) => { c.closePopup(); c.toggleSplit() }) },
        // The active tab out of its split, the rest staying split.
        { label: 'Remove from Split View', accelerator: key('leaveSplit'), click: inFocused((c) => { c.closePopup(); c.removeFromSplit() }) },
        { type: 'separator' },
        { label: 'Reload', accelerator: key('reload'), click: inFocused((c) => c.reload()) },
        { type: 'separator' },
        { label: 'Back', accelerator: key('back'), click: pageAction((page) => page.navigationHistory.goBack()) },
        { label: 'Forward', accelerator: key('forward'), click: pageAction((page) => page.navigationHistory.goForward()) },
        { type: 'separator' },
        // Back to the default zoom from Settings, which may not be 100%.
        { label: 'Reset Zoom', accelerator: key('resetZoom'), click: inFocused((c) => c.resetZoom()) },
        { label: 'Zoom In', accelerator: key('zoomIn'), click: inFocused((c) => c.zoomBy(1)) },
        { label: 'Zoom Out', accelerator: key('zoomOut'), click: inFocused((c) => c.zoomBy(-1)) },
        // ⌘+ (⇧⌘= on most layouts) as well as ⌘=, as in other browsers,
        // while Zoom In is on ⌘= and no command has ⇧⌘= itself.
        ...(key('zoomIn') === 'CmdOrCtrl+=' && !Object.values(settings).includes('Shift+CmdOrCtrl+=')
          ? [hidden('Zoom In', 'CmdOrCtrl+Plus', inFocused((c) => c.zoomBy(1)))]
          : []),
        { type: 'separator' },
        { label: 'Picture in Picture', accelerator: key('pictureInPicture'), click: inFocused(togglePictureInPicture) },
        { type: 'separator' },
        // Private windows have none (see newView in createWindow).
        { label: 'Developer Tools', accelerator: key('devTools'), click: inFocused((c) => { const page = c.page(); if (page && !c.isPrivate) page.toggleDevTools() }) },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'History',
      submenu: [
        { label: 'Show All History', accelerator: key('history'), click: togglePopup('history') },
        { type: 'separator' },
        { id: 'reopenTab', label: 'Reopen Closed Tab', accelerator: key('reopenTab'), enabled: closed.length > 0, click: (_item, win) => reopenClosed(controlsOf(win)) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        { label: 'Bookmark This Page…', accelerator: key('bookmarkPage'), click: inFocused((c) => c.bookmarkPage()) },
        { type: 'separator' },
        { label: 'Show Bookmark Bar', type: 'checkbox', checked: settings.bookmarkBar, accelerator: key('bookmarkBar'), click: (_item, win) => toggleBookmarkBar(controlsOf(win)?.profile ?? currentProfile) },
      ],
    },
    { label: 'Profiles', submenu: profileItems(currentProfile) },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show Next Tab', accelerator: key('nextTab'), click: inFocused((c) => c.step(1)) },
        { label: 'Show Previous Tab', accelerator: key('previousTab'), click: inFocused((c) => c.step(-1)) },
        hidden('Show Next Tab', 'Shift+CmdOrCtrl+]', inFocused((c) => c.step(1))),
        hidden('Show Previous Tab', 'Shift+CmdOrCtrl+[', inFocused((c) => c.step(-1))),
        ...numbers,
        { type: 'separator' },
        { label: 'Downloads', accelerator: key('downloads'), click: togglePopup('downloads') },
        { label: 'Extensions', accelerator: key('extensions'), click: (_item, win) => (controlsOf(win) || createWindow()).openPopup('settings', 'extensions') },
        // The extensions' own shortcuts (chrome.commands), out of sight.
        ...extensionCommands(currentProfile).flatMap(({ extension, commands }) => commands.filter((command) => command.accelerator).map((command) =>
          hidden(`${extensionStore.describe(extension).name}: ${command.description || command.name}`, command.accelerator, (_item, win) => runExtensionCommand(currentProfile, extension.id, command.name, controlsOf(win))))),
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ])
}

// Toolbar messages, each checked against the window that sent it.
const fromToolbar = (handler) => (event, ...args) => {
  const controls = windowsByToolbar.get(event.sender)
  if (controls) handler(controls, ...args)
}
ipcMain.on('navigate', fromToolbar((c, input) => typeof input === 'string' && c.navigate(input)))
// The + button, which always adds the tab at the end.
ipcMain.on('new-tab', fromToolbar((c) => c.newTab(true)))
ipcMain.on('close-tab', fromToolbar((c, id, focus) => c.closeTab(id, focus !== false)))
ipcMain.on('move-tab', fromToolbar((c, id, beforeId) => c.moveTab(id, beforeId)))
ipcMain.on('nudge-tab', fromToolbar((c, id, direction) => (direction === -1 || direction === 1) && c.nudgeTab(id, direction)))
ipcMain.on('activate-tab', fromToolbar((c, id, focus) => c.activate(id, focus !== false)))
// Find messages name the tab the toolbar showed, so a tab switch the
// toolbar has not drawn yet never sends them to another tab.
ipcMain.on('find', fromToolbar((c, tabId, text) => c.isActive(tabId) && typeof text === 'string' && text.length <= findState.MAX_TEXT && c.findText(text)))
ipcMain.on('find-again', fromToolbar((c, tabId, forward) => c.isActive(tabId) && c.findAgain(forward !== false)))
ipcMain.on('close-find', fromToolbar((c, tabId) => c.isActive(tabId) && c.closeFind()))
ipcMain.on('open-settings', fromToolbar((c) => c.openPopup('settings')))
ipcMain.on('open-downloads', fromToolbar((c) => c.openPopup('downloads')))
ipcMain.on('mute-tab', fromToolbar((c, id) => Number.isInteger(id) && c.toggleMute(id)))
ipcMain.on('tab-menu', fromToolbar((c, id) => c.showTabMenu(id)))
ipcMain.on('profile-menu', fromToolbar((c, at) => isPoint(at) && c.showProfileMenu(at)))
ipcMain.on('ads-menu', fromToolbar((c, tabId, at) => c.isActive(tabId) && isPoint(at) && c.showAdsMenu(tabId, at)))
ipcMain.on('extension-menu', fromToolbar((c, id, at) => typeof id === 'string' && isPoint(at) && c.showExtensionMenu(id, at)))
// Bookmarks, from the bar or the popup's lists, which share these.
const fromBookmarks = (handler) => (event, ...args) => {
  const popup = windowsByPopup.get(event.sender)
  const controls = windowsByToolbar.get(event.sender) || (popup?.name === 'bookmarks' ? popup.controls : null)
  if (controls) handler(controls, ...args)
}
const isPoint = (at) => Number.isFinite(at?.x) && Number.isFinite(at?.y)
const isId = (id) => typeof id === 'string'
ipcMain.on('bookmark-page', fromToolbar((c) => c.bookmarkPage()))
ipcMain.on('bookmark-move', fromBookmarks((c, id, folderId, beforeId) => isId(id) && c.moveBookmark(id, isId(folderId) ? folderId : null, isId(beforeId) ? beforeId : null)))
ipcMain.on('bookmark-open', fromBookmarks((c, id, newTab) => isId(id) && c.openBookmark(id, newTab === true)))
ipcMain.on('bookmark-menu', fromBookmarks((c, id, at) => (id === null || isId(id)) && isPoint(at) && c.showBookmarkMenu(id, { x: at.x, y: at.y })))
ipcMain.on('bookmark-list', fromBookmarks((c, what, at) => {
  if (isPoint(at)) c.listBookmarks({ at: { x: at.x, y: at.y }, ...(Array.isArray(what) ? { ids: what } : { folderId: what }) })
}))
// The new tab's shortcuts.
ipcMain.on('tile-open', fromToolbar((c, id, newTab) => isId(id) && c.openTile(id, newTab === true)))
ipcMain.on('tile-menu', fromToolbar((c, id, at, formAt) => isId(id) && isPoint(at) && isPoint(formAt) && c.showTileMenu(id, { x: at.x, y: at.y }, { x: formAt.x, y: formAt.y })))
ipcMain.on('tile-add', fromToolbar((c, at) => isPoint(at) && c.addTile({ x: at.x, y: at.y })))
ipcMain.on('tile-move', fromToolbar((c, id, beforeId) => isId(id) && c.moveTile(id, isId(beforeId) ? beforeId : null)))
// The error page's, for the tab it was on.
ipcMain.on('reload', fromToolbar((c, tabId) => c.isActive(tabId) && c.failed() && c.reload()))
ipcMain.on('go-back', fromToolbar((c, tabId) => c.isActive(tabId) && c.failed() && c.page()?.navigationHistory.goBack()))
// The toolbar's Back, Forward, Reload and Stop buttons, for the tab they showed.
const isStep = (delta) => delta === -1 || delta === 1
ipcMain.on('step', fromToolbar((c, tabId, delta, newTab) => c.isActive(tabId) && isStep(delta) && c.stepPage(delta, newTab === true)))
ipcMain.on('step-menu', fromToolbar((c, tabId, delta, at) => c.isActive(tabId) && isStep(delta) && isPoint(at) && c.showStepMenu(delta, at)))
ipcMain.on('reload-tab', fromToolbar((c, tabId, ignoreCache) => c.isActive(tabId) && c.reload(ignoreCache === true)))
ipcMain.on('stop', fromToolbar((c, tabId) => c.isActive(tabId) && c.stop()))
ipcMain.on('focus-active', fromToolbar((c) => c.focusActive()))
ipcMain.on('focus-page', fromToolbar((c, tabId) => c.isActive(tabId) && c.focusPage()))
ipcMain.on('reset-zoom', fromToolbar((c) => c.resetZoom()))
// A split view divider (its group's `path` and the pane it follows),
// dragged to `at` across the window or made even (null), and the tab picked
// for a new split view's blank pane.
const isPath = (path) => Array.isArray(path) && path.length < SPLIT_MOST && path.every((place) => Number.isInteger(place) && place >= 0)
ipcMain.on('split-resize', fromToolbar((c, path, index, at) => isPath(path) && Number.isInteger(index) && (at === null || Number.isFinite(at)) && c.resizeSplit(path, index, at)))
// A tab dragged from the strip, or null once the drag ends (see dragTab).
ipcMain.on('tab-drag', fromToolbar((c, id) => (id === null || Number.isInteger(id)) && c.dragTab(id)))
// The tab sidebar's edge, dragged to x in the window (`done` on release) or
// reset (null), or moved by ← or →.
ipcMain.on('sidebar-resize', fromToolbar((c, x, done) => (x === null || Number.isFinite(x)) && c.resizeSidebar(x, done === true)))
ipcMain.on('sidebar-nudge', fromToolbar((c, direction, big) => (direction === -1 || direction === 1) && c.nudgeSidebar(direction, big === true)))
ipcMain.on('split-pick', fromToolbar((c, blankId, id) => Number.isInteger(blankId) && Number.isInteger(id) && c.pickForSplit(blankId, id)))
// A prompt's answer: 'allow', 'block', or null to dismiss it, for the
// kinds the row showed.
ipcMain.on('answer-permission', fromToolbar((c, tabId, promptId, kinds, choice) => {
  if (choice === null || permissions.CHOICES.includes(choice)) c.answerPrompt(tabId, promptId, kinds, choice)
}))
// A sign-in prompt's answer: { username, password }, or null to cancel it.
ipcMain.on('answer-sign-in', fromToolbar((c, tabId, promptId, credentials) => {
  if (credentials === null || (typeof credentials?.username === 'string' && typeof credentials.password === 'string')) c.answerSignIn(tabId, promptId, credentials)
}))
ipcMain.handle('suggest', (event, text, rect) => windowsByToolbar.get(event.sender)?.suggest(text, rect) ?? [])
ipcMain.on('suggestions-select', fromToolbar((c, index) => Number.isInteger(index) && c.selectSuggestion(index)))
ipcMain.on('suggestions-close', fromToolbar((c, blur) => c.hideSuggestions(blur === true)))

// Popup messages, answered only for the popup `name`.
const fromPopup = (name, handler) => (event, ...args) => {
  const popup = windowsByPopup.get(event.sender)
  if (popup?.name === name) return handler(popup.controls, ...args)
}
const fromSettings = (handler) => fromPopup('settings', handler)
const fromHistory = (handler) => fromPopup('history', handler)
const fromDownloads = (handler) => fromPopup('downloads', handler)
// Where over the pages a dragged tab is, or was dropped (see dragTab).
ipcMain.handle('drop-preview', fromPopup('drop', (c, point) => c.dropPreview(point)))
ipcMain.on('drop-tab', fromPopup('drop', (c, point) => c.dropTabAt(point)))
ipcMain.handle('bookmarks-get', fromPopup('bookmarks', (c) => c.bookmarksState()))
ipcMain.handle('bookmarks-save', fromPopup('bookmarks', (c, values) => c.saveBookmark(values)))
ipcMain.on('bookmarks-remove', fromPopup('bookmarks', (c) => c.removeBookmark()))
ipcMain.on('bookmarks-close', fromPopup('bookmarks', (c) => c.closePopup()))
ipcMain.on('suggestions-pick', fromPopup('suggestions', (c, index, generation) => Number.isInteger(index) && c.pickSuggestion(index, generation)))
ipcMain.handle('settings-get', fromSettings((c) => popupState('settings', c)))
ipcMain.handle('settings-set', fromSettings((c, key, value) => settingsState(c.profile, changeSetting(c.profile, key, value))))
ipcMain.handle('background-choose', fromSettings(async (c) => settingsState(c.profile, await chooseBackground(c))))
ipcMain.handle('background-remove', fromSettings((c) => settingsState(c.profile, setBackground(c.profile, null))))
// The profile picker. Adding a profile opens its window at Settings'
// Profiles section, to name it, as New Profile does.
const fromPicker = (handler) => (event, ...args) => {
  if (picker && event.sender === picker.webContents) return handler(...args)
}
ipcMain.handle('picker-get', fromPicker(() => pickerState()))
// Picking a profile opens a new window of it, even when it has one open.
ipcMain.on('picker-open', fromPicker((id) => {
  const profile = profiles.find((each) => each.id === id)
  if (profile && !profile.deleted) createWindow({ profile })
}))
// One at a time, so a double-click adds one profile. addProfile puts the
// new one at `index` before it waits for anything.
let pickerAdding = false
ipcMain.handle('picker-add', fromPicker(async () => {
  if (pickerAdding) return
  pickerAdding = true
  try {
    const index = profiles.length
    const error = await addProfile()
    if (error) return pickerState(error)
    createWindow({ profile: profiles[index] }).openPopup('settings', 'profiles')
  } finally {
    pickerAdding = false
  }
}))
ipcMain.handle('picker-show', fromPicker((on) => pickerState(changeSetting(profiles[0], 'profilePicker', on))))
// Profiles: adding, changing and deleting answer with the state.
ipcMain.handle('profiles-add', fromSettings(async (c) => settingsState(c.profile, await addProfile())))
ipcMain.handle('profiles-update', fromSettings((c, id, changes) => settingsState(c.profile, updateProfile(id, { name: changes?.name, color: changes?.color }))))
ipcMain.handle('profiles-delete', fromSettings(async (c, id) => settingsState(c.profile, await deleteProfile(c.win, id))))
ipcMain.on('profiles-open', fromSettings((c, id) => {
  const profile = profiles.find((each) => each.id === id)
  if (!profile) return
  c.closePopup()
  switchProfile(profile)
}))
// Changes or forgets (null) one site's choice for one kind.
ipcMain.handle('permissions-set', fromSettings((c, site, kind, choice) => {
  const saved = typeof site === 'string' && permissions.isKind(kind) && c.profile.sitePermissions.get(site)?.[kind]
  if (saved && (choice === null || permissions.CHOICES.includes(choice)) && !choosePermission(c.profile, site, [kind], choice)) {
    return settingsState(c.profile, 'Couldn’t save site permissions, so this change lasts only until Lit quits.')
  }
  return settingsState(c.profile)
}))
// Saved passwords: removing one, asking about a site again, and showing or
// copying one.
ipcMain.handle('passwords-remove', fromSettings((c, id) => settingsState(c.profile, setPasswords(c.profile, passwords.remove(c.profile.passwords, id)) ? undefined : 'Couldn’t save passwords, so nothing was removed.')))
ipcMain.handle('passwords-ask-again', fromSettings((c, site) => settingsState(c.profile, setPasswords(c.profile, passwords.askAgain(c.profile.passwords, site)) ? undefined : 'Couldn’t save passwords, so nothing was changed.')))
ipcMain.handle('passwords-reveal', fromSettings((c, id) => readPassword(c.profile, id)))
// Saved addresses and cards: adding or changing one (`id` null adds), and
// removing one. Each answers with the state, with `error` if nothing changed.
// A card's number, typed only to add one or give it a new one, is encrypted
// at once; the same number typed again changes the card that has it.
ipcMain.handle('autofill-save-address', fromSettings((c, id, values) => {
  const address = autofill.cleanAddress(values)
  if (!address) return settingsState(c.profile, 'Fill in at least one field.')
  const { store } = autofill.putAddress(c.profile.autofill, address, typeof id === 'string' ? id : null)
  return settingsState(c.profile, setAutofill(c.profile, store) ? undefined : 'Couldn’t save addresses, so nothing was changed.')
}))
ipcMain.handle('autofill-save-card', fromSettings((c, id, values) => {
  const own = typeof id === 'string' && c.profile.autofill.cards.some((card) => card.id === id) ? id : null
  const card = autofill.cleanCard(values, Boolean(own))
  if (card.error) return settingsState(c.profile, card.error)
  let secret
  let into = own
  if (card.number) {
    secret = encrypt(card.number)
    if (secret === null) return settingsState(c.profile, 'Couldn’t use the Keychain to keep the card number, so nothing was saved.')
    into = c.profile.autofill.cards.find((each) => each.id !== own && each.last4 === card.number.slice(-4) && decrypt(each.secret) === card.number)?.id || own
  }
  let { store } = autofill.putCard(c.profile.autofill, { ...card, secret }, into)
  // Its number moved to the card that already had it.
  if (own && into !== own) store = autofill.remove(store, own)
  return settingsState(c.profile, setAutofill(c.profile, store) ? undefined : 'Couldn’t save cards, so nothing was changed.')
}))
ipcMain.handle('autofill-remove', fromSettings((c, id) => settingsState(c.profile, setAutofill(c.profile, autofill.remove(c.profile.autofill, id)) ? undefined : 'Couldn’t save autofill, so nothing was removed.')))
ipcMain.handle('passwords-copy', fromSettings(async (c, id) => {
  const { password, error } = await readPassword(c.profile, id)
  if (password !== undefined) clipboard.writeText(password)
  return error ? { error } : { copied: password !== undefined }
}))

// Cookies: the profile's, by domain (src/cookies.js), and removing one
// cookie, a domain's, or (null, after asking) every one. Each answers with
// { domains, error? }; removing all answers null if not confirmed. Always
// the profile's own, even from a private window, whose cookies go with it.
async function cookiesState(profile, error) {
  try {
    return { domains: cookieStore.list(await profile.session.cookies.get({})), ...(error && { error }) }
  } catch {
    return { domains: [], error: 'Couldn’t read cookies.' }
  }
}
// Removals run one at a time, so one never puts back what another took.
let cookieWork = Promise.resolve()
const oneAtATime = (run) => {
  const done = cookieWork.then(run)
  cookieWork = done.catch(() => {})
  return done
}
async function removeCookies(win, profile, target) {
  const ses = profile.session
  if (target === null) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Remove All', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: profiles.length > 1 ? `Remove every cookie in “${profile.name}”?` : 'Remove every cookie?',
      detail: 'You’ll be signed out of most sites, and they forget your preferences. This can’t be undone.',
    })
    if (response !== 0) return null
  } else if (!cookieStore.isTarget(target)) {
    return cookiesState(profile)
  }
  return oneAtATime(async () => {
    try {
      if (target === null) {
        await ses.clearStorageData({ storages: ['cookies'] })
      } else {
        const before = await ses.cookies.get({})
        const named = cookieStore.pick(before, target)
        await Promise.allSettled(named.map((cookie) => ses.cookies.remove(cookieStore.urlOf(cookie), cookie.name)))
        // Removing takes others of the same name too; they go back as they were.
        const lost = cookieStore.lost(before, named, await ses.cookies.get({}))
        await Promise.allSettled(lost.map((cookie) => ses.cookies.set(cookieStore.detailsOf(cookie))))
      }
      // What is still there was not removed, such as a cookie set again.
      const left = await ses.cookies.get({})
      const missed = target === null ? left.length : cookieStore.pick(left, target).length
      return cookiesState(profile, missed ? 'Some cookies couldn’t be removed, or a site set them again.' : undefined)
    } catch {
      return cookiesState(profile, 'Couldn’t remove cookies.')
    }
  })
}
ipcMain.handle('cookies-get', fromSettings((c) => cookiesState(c.profile)))
// Extensions: removing one (after asking) answers with the state; its
// options and the Web Store open in a tab, closing Settings.
ipcMain.handle('extensions-remove', fromSettings(async (c, id) => settingsState(c.profile, typeof id === 'string' ? await removeExtension(c.win, c.profile, id) : undefined)))
ipcMain.handle('extensions-shortcut', fromSettings((c, id, command, accelerator) => {
  if (typeof id !== 'string' || typeof command !== 'string' || typeof accelerator !== 'string') return settingsState(c.profile)
  const error = setExtensionShortcut(c.profile, id, command, accelerator)
  return settingsState(c.profile, error || undefined)
}))
ipcMain.on('extensions-options', fromSettings((c, id) => {
  const extension = typeof id === 'string' && c.profile.session.extensions.getExtension(id)
  const url = extension && extensionStore.optionsUrl(extension)
  if (!url) return
  c.closePopup()
  openForProfile(c, url)
}))
ipcMain.on('extensions-store', fromSettings((c) => {
  c.closePopup()
  openForProfile(c, extensionStore.STORE_URL)
}))
ipcMain.handle('cookies-remove', fromSettings((c, target) => removeCookies(c.win, c.profile, target ?? null)))

// From src/page.js, in web pages. The site is the sending frame's, as
// Chromium knows it, never what the message says.
const fromPage = (message, read) => (event, value) => {
  const frame = event.senderFrame
  if (!frame || frame.isDestroyed() || frame !== event.sender.mainFrame) return
  const site = passwords.siteOf(frame.origin)
  const checked = site ? read(value) : null
  if (!checked) return
  for (const controls of openWindows) controls.pageMessage(event.sender, frame, site, message, checked)
}
// Whether what is typed into a login may be sent to be saved. Always answered,
// as the page waits for it.
ipcMain.on('login-saves', (event) => {
  event.returnValue = [...openWindows].some((controls) => controls.hasTab(event.sender) && controls.savesPasswords())
})
ipcMain.on('login-submitted', fromPage('submitted', (value) => (passwords.isText(value?.username) && passwords.isText(value?.password) && value.password ? { username: value.username, password: value.password, old: passwords.isText(value.old) ? value.old : '' } : null)))
ipcMain.on('login-name', fromPage('name', (value) => (passwords.isText(value?.username) ? { username: value.username } : null)))
ipcMain.on('login-abandoned', fromPage('abandoned', () => true))
ipcMain.on('login-done', fromPage('done', () => true))
ipcMain.on('login-field', fromPage('field', (value) => (value && ['request', 'x', 'top', 'y', 'width'].every((key) => Number.isFinite(value[key])) ? value : null)))
ipcMain.on('page-edited', (event) => { for (const controls of openWindows) controls.pageEdited(event.sender) })
// Only from the frame that was asked (see runInFrame).
ipcMain.on('run-isolated-answer', (event, id, answer) => answerFrame(event.senderFrame, id, answer))
ipcMain.on('login-field-left', fromPage('left', () => true))
// From src/forms.js: an address or card field clicked or left, and what a
// form sent held, which leaves the page only while it may be saved.
ipcMain.on('autofill-saves', (event) => {
  const controls = [...openWindows].find((each) => each.hasTab(event.sender))
  const saves = controls ? controls.savesAutofill() : { address: false, card: false }
  // A card number typed into an insecure page stays there.
  event.returnValue = { ...saves, card: saves.card && autofill.secureSite(event.senderFrame?.origin) }
})
ipcMain.on('autofill-field', fromPage('autofill-field', (value) => (value && ['address', 'card'].includes(value.group) && ['request', 'x', 'top', 'y', 'width'].every((key) => Number.isFinite(value[key])) ? value : null)))
ipcMain.on('autofill-field-left', fromPage('autofill-left', () => true))
ipcMain.on('autofill-submitted', fromPage('autofill-submitted', autofill.readSent))
ipcMain.on('fill-pick', fromPopup('fill', (c, id, generation) => c.pickFill(id, generation)))
ipcMain.handle('default-browser-make', fromSettings((c) => settingsState(c.profile, makeDefaultBrowser())))
// Import from other browsers: what there is, and importing it into the
// window's profile.
ipcMain.handle('import-sources', fromSettings((c) => importSources(c.profile)))
ipcMain.handle('import-run', fromSettings((c, choice) => importFrom(c.profile, choice)))
ipcMain.on('import-disk-access', fromSettings(() => openDiskAccess()))
ipcMain.on('settings-record', fromSettings((c, on, keys) => c.setRecording(on === true, keys)))
ipcMain.on('settings-close', fromSettings((c) => c.closePopup()))

ipcMain.handle('history-get', fromHistory((c) => historyState(c.profile)))
// Only addresses already in history can be opened from it.
ipcMain.on('history-open-page', fromHistory((c, url, background) => {
  if (c.profile.visited.some((entry) => entry.url === url)) c.openFromHistory(url, background === true)
}))
// Removing and clearing answer with the state, saying so if nothing changed.
// Tabs forget their visits to what was removed, so neither taking a visit
// back nor a page finishing loading brings it back.
ipcMain.handle('history-remove', fromHistory((c, url) => {
  if (!setVisited(c.profile, historyStore.remove(c.profile.visited, url), { now: true })) return historyState(c.profile, 'Couldn’t save history, so that page wasn’t removed.')
  for (const controls of windowsOf(c.profile)) controls.forgetVisits(url)
  return historyState(c.profile)
}))
// Clearing history forgets closed tabs too.
ipcMain.handle('history-clear', fromHistory((c) => {
  if (!setVisited(c.profile, [], { now: true })) return historyState(c.profile, 'Couldn’t save history, so nothing was cleared.')
  for (const controls of windowsOf(c.profile)) controls.forgetVisits()
  forgetClosed(c.profile)
  return historyState(c.profile)
}))
ipcMain.on('history-close', fromHistory((c) => c.closePopup()))

// A window only reaches the downloads it shows.
const downloadById = (c, id) => downloadsOf(c.session).find((download) => download.id === id)
ipcMain.handle('downloads-get', fromDownloads((c) => downloadsState(c.session)))
// Only a download still on its way can be cancelled; done fires next.
ipcMain.on('downloads-cancel', fromDownloads((c, id) => downloadById(c, id)?.item?.cancel()))
ipcMain.on('downloads-show', fromDownloads((c, id) => {
  const download = downloadById(c, id)
  if (download?.state === 'completed') shell.showItemInFolder(download.path)
}))
// Clear keeps downloads still on their way. Clearing them all takes the
// toolbar button away, and the popup hanging from it closes too.
ipcMain.on('downloads-clear', fromDownloads((c) => {
  const cleared = downloadsOf(c.session).filter((download) => !downloadsStore.isActive(download))
  if (!cleared.length) return
  removeDownloads(cleared)
  if (!downloadsOf(c.session).length) c.closePopup()
}))
ipcMain.on('downloads-close', fromDownloads((c) => c.closePopup()))

ipcMain.handle('share-get', fromPopup('share', (c) => c.shareState()))
// What the picker does counts only for the request it was shown for.
const fromShare = (handler) => fromPopup('share', (c, shareId, ...args) => { if (c.isSharing(shareId)) handler(c, ...args) })
ipcMain.on('share-choose', fromShare((c, kind, id, audio, page) => c.chooseShare(kind, id, audio, page)))
ipcMain.on('share-allow', fromShare(openScreenPermission))
ipcMain.on('share-close', fromShare((c) => c.closePopup()))

const fromPalette = (handler) => fromPopup('palette', handler)
ipcMain.handle('palette-get', fromPalette((c) => popupState('palette', c)))
ipcMain.handle('palette-search', fromPalette((c, text) => (typeof text === 'string' && text.length <= 200 ? paletteSearch(c, text) : [])))
// Only from the palette still open: an Enter waiting on a search can arrive
// after it closed, or another popup took its place.
ipcMain.on('palette-run', fromPalette((c, id) => c.popupOpen() === 'palette' && typeof id === 'string' && runCommand(c, id)))
ipcMain.on('palette-close', fromPalette((c) => c.popupOpen() === 'palette' && c.closePopup()))

// Other apps opening links, and HTML and PDF files. Registered before Lit is ready,
// as macOS sends the link that launched it early.
app.on('open-url', (event, url) => {
  event.preventDefault()
  if (webAddress(url)) openExternalLink(url)
})
app.on('open-file', (event, file) => {
  event.preventDefault()
  openExternalLink(pathToFileURL(file).href)
})

// Every minute, tabs out of sight for longer than the Sleep tabs setting
// go to sleep (sleepIdle in createWindow).
function sleepIdleTabs() {
  const now = Date.now()
  for (const controls of openWindows) {
    const minutes = controls.profile.settings.sleepTabsAfter
    if (minutes) controls.sleepIdle(now, minutes)
  }
}

app.whenReady().then(async () => {
  setInterval(sleepIdleTabs, 60_000)
  setInterval(() => profiles.forEach(updateExtensions), extensionStore.UPDATE_EVERY)
  const root = app.getPath('userData')
  profilesFile = path.join(root, 'profiles.json')
  profileList = profileStore.load(profilesFile)
  // Deleted profiles' files go before any session is opened.
  const swept = profileStore.sweep(root, profileList)
  if (swept !== profileList) setProfileList(swept)
  for (const profile of profileList.profiles) openProfile(profile)
  currentProfile = profiles.find((profile) => profile.id === profileList.last)
  if (!shared().securityKeys) turnAwayPasskeys()
  adblock = createAdblock(path.join(root, 'adblock.bin'), { spares: sparesAds })
  // A saved engine is in use before any tab loads; first-time lists
  // download in the background.
  await Promise.all(profiles.map((profile) => adblock.set(profile.session, profile.settings.blockAds)))
  // The packaged app gets its icon from the bundle; in development, show it in the Dock too.
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '..', 'build', 'icon.png'))
  Menu.setApplicationMenu(buildMenu())
  sessionFile = path.join(app.getPath('userData'), 'session.json')
  // The windows open when Lit last quit, the one in front opened last.
  // Windows of a profile since deleted don't, nor those of a profile that
  // no longer reopens them.
  const restored = sessionStore.load(sessionFile)
    .map((saved) => ({ ...saved, profile: profiles.find(({ id }) => id === (saved.profile ?? profileStore.DEFAULT)) }))
    .filter(({ profile }) => profile?.settings.restoreSession)
  // A session of nothing but search-box tabs, as Lit saved before it left
  // those out (see saveSession), reopens nothing either.
  if (restored.some(({ tabs }) => tabs.some(Boolean))) for (const saved of restored) createWindow(saved)
  // A link that launched Lit opens in a window of its own, if none reopened.
  else if (!waitingLinks.length) newWindow()
  const links = waitingLinks
  waitingLinks = null
  links.forEach(openExternalLink)
  lastDefaultBrowser = defaultBrowser()
  app.on('did-become-active', checkDefaultBrowser)
  // Like other Mac browsers, Lit keeps running with no windows open;
  // clicking the Dock icon opens a fresh one, or the profile picker.
  // Registered after the first window so a launch-time activate cannot open
  // a second.
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) newWindow() })
})

// The session is saved as the quit begins, before windows start closing.
app.on('before-quit', () => {
  saveSession()
  quitting = true
  for (const controls of openWindows) controls.settleAll()
})
// A save still waiting when Lit quits is written now.
app.on('will-quit', () => { for (const profile of profiles) if (profile.historySave) saveVisited(profile) })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
