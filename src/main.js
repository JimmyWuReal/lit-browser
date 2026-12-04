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
const { app, BrowserWindow, Menu, WebContentsView, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, safeStorage, screen, session, shell, systemPreferences, webContents, webFrameMain } = require('electron')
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
const chrome = require('./chrome')
const fullScreen = require('./fullscreen')
const { Tab, PAGE_PREFERENCES } = require('./tab')
// Required before Lit is ready, as it registers its crx: scheme (the toolbar's
// extension icons) then.
const { ElectronChromeExtensions } = require('electron-chrome-extensions')
const webStore = require('electron-chrome-web-store')
const extensionStore = require('./extensions')
const { createExtensionRequests } = require('./extension-requests')
const { createUserScripts } = require('./extension-scripts')
const extensionHost = require('./extension-host')

// Keep in sync with .strip and .bar heights in index.html.
const STRIP_HEIGHT = 38
const BAR_HEIGHT = STRIP_HEIGHT + 44
// The permission prompt's row under the address row; keep in sync with
// .prompt in index.html. Pages move down by this while their tab asks.
const PROMPT_HEIGHT = 44
// The sign-in prompt's row, shown in its place; keep in sync with .sign-in in
// index.html. A note under what it asks makes it taller.
const SIGN_IN_HEIGHT = 88
const SIGN_IN_NOTE = 18
// The bookmark bar's row, above the prompt; keep in sync with .bookmarks in
// index.html.
const BOOKMARKS_HEIGHT = 34
// With Frame pages on, a page is a rounded card this far in from the
// window's sides and bottom; keep in sync with .framed .error in index.html.
const PAGE_INSET = 6
const PAGE_RADIUS = 10
// With vertical tabs, the sidebar down the window's left, which pages start
// right of while it shows, is as wide as the Tab sidebar width setting, its
// edge dragged to change it, within the limits of SIDEBAR in src/tabs.js.
// ← and → on its edge move it this far, with ⇧ further.
const SIDEBAR_STEP = 20
const SIDEBAR_BIG_STEP = 60
// Showing or hiding the sidebar slides it, and the pages with it, this long,
// easing out as --settle in index.html does (cubic-bezier(.22, 1, .36, 1)
// is the ease-out quint below). Keep the time in sync with .sliding there.
const SIDEBAR_SLIDE_MS = 260
const easeOut = (t) => 1 - (1 - t) ** 5
// Split view: the gap between its pages, where the toolbar draws the
// dividers to drag, and how narrow (`row`) or short (`column`) a page can
// be while the window has room; pages stay usable shorter than narrower.
const SPLIT_GAP = 8
const SPLIT_MIN = { row: 240, column: 120 }
const PRELOAD = path.join(__dirname, 'preload.js')
// What runs in web pages.
const PAGE_PRELOAD = path.join(__dirname, 'page.js')
const FORMS_PRELOAD = path.join(__dirname, 'forms.js')
const PASSKEYS_PRELOAD = path.join(__dirname, 'passkeys.js')
// How wide an extension's side panel is, at most half the pages' width.
const SIDE_PANEL_WIDTH = 360
// The chrome.* APIs Lit answers itself, in extensions' pages and workers.
const EXTENSION_APIS_PRELOAD = path.join(__dirname, 'extension-apis.js')
// Keep in sync with .menu padding and .row height in suggestions.html.
const SUGGESTION_ROW = 38
const SUGGESTIONS_PAD = 5
// The list under a page's field: the same rows, with a header, and Manage…
// after a gap; keep in sync with fill.html. Addresses and cards have more to
// say, so their list is wider.
const FILL_HEADER = 26
const FILL_MANAGE_GAP = 5
const FILL_WIDTH = 240
const FILL_WIDE = 320
// The most rows before it scrolls.
const FILL_ROWS = 6
// How long the suggestions list takes to fade out (its opacity transition).
const SUGGESTIONS_FADE = 160

// The toolbar's webContents -> its window's controls, so toolbar messages
// only ever act on their own window. Each popup's webContents ->
// { controls, name }, so a popup only gets its own messages answered.
const windowsByToolbar = new WeakMap()
const windowsByPopup = new WeakMap()
const openWindows = new Set()
let nextShareId = 1
// Names a window for Reopen Closed Tab; a reopened window keeps its key,
// so tabs closed from it earlier still find their way back to it.
let nextWindowKey = 1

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

// The site a request or check is for: the origin that asked, but only when
// it is the page in the address bar, so a choice always belongs to the site
// people see. A frame from another site gets null, and is refused, as is a
// page with no origin. Without a page (a service worker), the origin that
// asked stands alone. A check can also name the origin embedding the
// frame (`embedding`), even without a page; it has to match too.
function siteFor(contents, asking, embedding) {
  const site = permissions.originOf(asking)
  const page = contents && !contents.isDestroyed() ? contents.getURL() : ''
  if (!site || (page && permissions.originOf(page) !== site)) return null
  return embedding && permissions.originOf(embedding) !== site ? null : site
}

// A page's redirect to another app, `redirectURL`. Electron would ask for the
// page the link was on, so a site allowed to open an app would vouch for every
// address it links to. Lit asks itself instead, for the site that redirects
// (`url`), which could as well load and open the app from its own page. Only
// the network request knows that site, so it asks from here, and the
// navigation is stopped (will-redirect). A service worker's redirect makes no
// request, so it is only stopped.
function onAppRedirect(store, { webContents: page, url, redirectURL }) {
  if (!page || !permissions.opensApp(redirectURL)) return
  // One a frame started is refused, as its other requests are.
  if ([...openWindows].some((controls) => controls.startedByFrame(page))) return
  answerRequest(store, page, permissions.originOf(url), permissions.kindsOf('openExternal', [], redirectURL), (allowed) => {
    if (allowed) shell.openExternal(permissions.escapeAppURL(redirectURL)).catch(() => {})
  })
}

// Requests for a kind Lit asks about are answered from the saved choices,
// or by a prompt on the tab that asked, for the kinds not yet decided.
// A frame from the page's own site is treated like the page for the camera
// and microphone, whose requests carry the frame's real origin
// (`securityOrigin`). Other requests carry only the frame's address, which a
// sandboxed frame keeps without the origin, so frames are refused those.
// The prompt names the site, not the frame, so its answer stays right even
// if the frame has gone. A link to another app is always a page's: Lit
// itself loads only Chromium's own schemes (toUrl, bookmarks), and a restored
// or duplicated tab, not yet on a page, has no site. Anything not from a tab (Lit's own pages, a
// service worker) is refused too. `store` is the session's choices.
function onPermissionRequest(store, contents, permission, callback, details) {
  if (permission === 'display-capture') return onShareRequest(contents, callback, details)
  const kinds = permissions.kindsOf(permission, details.mediaTypes, details.externalURL)
  if (!kinds) return callback(true)
  const site = siteFor(contents, details.securityOrigin ?? details.requestingUrl)
  if (!details.isMainFrame && !details.securityOrigin) return callback(false)
  const usesMedia = kinds.includes('camera') || kinds.includes('microphone')
  answerRequest(store, contents, site, kinds, !usesMedia ? callback : (allowed) => {
    if (allowed && contents) mediaPages.add(contents)
    callback(allowed)
  })
}

// Pages given a camera, a microphone or a screen since they loaded, which
// may be in a call, so their tabs never go to sleep. Electron can't say
// when a page stops using them; a new page in the tab starts again.
const mediaPages = new WeakSet()

// A site wants to share the screen (getDisplayMedia, as Meet and Zoom do).
// Asked each time, in the picker of the tab that asked; the page or a frame
// of its own site, as for the camera.
function onShareRequest(contents, callback, details) {
  const site = siteFor(contents, details.securityOrigin ?? details.requestingUrl)
  if (site) {
    for (const controls of openWindows) {
      if (controls.askShare(contents, site, details, callback)) return
    }
  }
  callback(false)
}

// The page's own frames: those on its origin, the only ones that can ask.
const ownFrames = (contents) => contents.mainFrame.framesInSubtree.filter((frame) => frame.origin === contents.mainFrame.origin)

// What grantShare is granting, for onDisplayMedia, which Electron calls from
// within `callback(true)`.
// getUserMedia with chromeMediaSource makes the very same request, but then
// captures whatever the page names, without onDisplayMedia. It can't be refused
// beforehand: Electron's handler gets identical details for both, and only
// picks the way after the answer (MediaAccessAllowed in its
// web_contents_permission_helper.cc, as of 45). So the page is held still
// (SIGSTOP) while it is granted, which is done within this call, and goes on
// only if the choice was taken; else it is killed, having run nothing since and
// so having seen nothing. Site isolation keeps a process to one site, so at
// most that same site's other tabs go with it.
// A page that can't be held is refused.
let granting = null
function grantShare(contents, site, callback, streams) {
  const held = []
  const release = (name) => {
    for (const pid of held) {
      try {
        process.kill(pid, name)
      } catch {
        // Already gone.
      }
    }
  }
  try {
    for (const pid of new Set(ownFrames(contents).map((frame) => frame.osProcessId))) {
      process.kill(pid, 'SIGSTOP')
      held.push(pid)
    }
  } catch {
    release('SIGCONT')
    return callback(false)
  }
  let taken = false
  granting = { contents, site, streams, take: () => { taken = true; mediaPages.add(contents) } }
  try {
    callback(true)
  } finally {
    granting = null
    release(taken ? 'SIGCONT' : 'SIGKILL')
  }
}

// Captures only what grantShare is granting, to the page and site it is for.
// A request from anywhere else leaves the grant alone, and is refused.
function onDisplayMedia({ frame, securityOrigin }, callback) {
  const grant = granting
  const top = grant && !grant.contents.isDestroyed() ? grant.contents.mainFrame : null
  if (!frame || !top || frame.top?.frameTreeNodeId !== top.frameTreeNodeId || permissions.originOf(securityOrigin) !== grant.site) return callback(null)
  granting = null
  grant.take()
  callback(grant.streams)
}

// Whether macOS lets Lit see windows and screens. Tabs need no permission.
const canCaptureScreen = () => process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted'

// Opens where macOS grants that. Trying to list them first is what puts Lit
// on the list there.
function openScreenPermission() {
  desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => {})
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture').catch(() => {})
}

// Answers `site`'s request for `kinds` from its choices, or asks on the tab.
// Only a tab opens apps, whatever was saved.
function answerRequest(store, contents, site, kinds, callback) {
  if (!site || !kinds.length) return callback(false)
  if (permissions.isApp(kinds[0]) && ![...openWindows].some((controls) => controls.hasTab(contents))) return callback(false)
  const answer = permissions.status(store.sites, site, kinds)
  if (answer !== 'ask') return callback(answer === 'allow')
  for (const controls of openWindows) {
    if (controls.askPermission(contents, site, kinds, callback)) return
  }
  callback(false)
}

// Checks (Notification.permission, navigator.permissions.query, device
// labels) say yes only once a site was allowed. Electron has no "not asked
// yet", so until then they read as denied; asking still prompts. A frame
// reads as its requests are answered: its site's camera and microphone
// choices, and no for the rest. A check names the frame's real origin
// (`requestingOrigin`). A service worker (no page) reads its site's choice.
function onPermissionCheck(store, contents, permission, requestingOrigin, details) {
  const kinds = permissions.checkKindsOf(permission, details.mediaType)
  if (!kinds) return true
  if (contents && !details.isMainFrame && permission !== 'media') return false
  const site = siteFor(contents, requestingOrigin, details.embeddingOrigin)
  return Boolean(site) && kinds.length > 0 && permissions.status(store.sites, site, kinds) === 'allow'
}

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

// Chrome extensions: each profile's own, in its session, and never in its
// private windows (as in Chrome, where Incognito runs none until allowed).
// electron-chrome-web-store lets the Chrome Web Store add them to the
// profile's Extensions folder, after asking (confirmInstall), and loads them
// at launch; Lit updates them (updateExtensions). electron-chrome-extensions
// gives them the chrome.* APIs Electron lacks, acting on Lit's windows and
// tabs through the callbacks here; each window tells it of its pages and
// which is active (newView and sync in createWindow). The toolbar draws
// their buttons, and Settings lists them.
function setUpExtensions(profile) {
  const ses = profile.session
  profile.extensionsPath = path.join(profile.folder, extensionStore.FOLDER)
  profile.approvedInstalls = new Map()
  // The library and Lit each follow extensions loading and unloading, once
  // per profile: more listeners than Node's default of 10 before it warns of
  // a leak, but a fixed number, so the warning would only be noise.
  ses.extensions.setMaxListeners(30)
  // Lit's own APIs go in twice, around the library's (see src/extension-apis.js).
  const addApis = (when) => { for (const type of ['frame', 'service-worker']) ses.registerPreloadScript({ id: `lit-extension-apis-${when}-${type}`, type, filePath: EXTENSION_APIS_PRELOAD }) }
  addApis('before')
  profile.extensions = new ElectronChromeExtensions({
    session: ses,
    createTab: (details) => extensionTab(profile, details),
    selectTab: (page, win) => controlsOf(win)?.selectPage(page),
    // Also called as each page closes, which needs nothing more.
    removeTab: (page, win) => { if (!page.isDestroyed()) controlsOf(win)?.closePage(page) },
    createWindow: (details) => extensionWindow(profile, details),
    removeWindow: (win) => { if (!win.isDestroyed()) win.close() },
    // chrome.permissions.request, for what the extension did not ask for
    // when it was added.
    requestPermissions: (extension, { permissions = [], origins = [] } = {}) =>
      confirmMore(profile, extensionStore.describe(extension).name, extensionStore.warnings({ permissions, origins })),
  })
  // Chrome's permission checks, which the library leaves out: cookies, tabs'
  // addresses and titles, navigations (see guard in src/extensions.js). Its
  // router is private, so the library's version is pinned in package.json.
  // A tab id an extension gives, as the profile's tab: its page and window,
  // or null. Ids are Electron's, across sessions, so a private window's
  // pages (in sessions of their own) never answer.
  const tabOf = (tabId) => {
    const page = Number.isInteger(tabId) ? webContents.fromId(tabId) : null
    if (!page || page.isDestroyed() || page.session !== ses) return null
    const controls = windowsOf(profile).find((each) => !each.isPrivate && each.indexOfPage(page) >= 0)
    return controls ? { page, controls } : null
  }
  extensionStore.guard(profile.extensions.ctx.router, {
    extensionOf: (id) => ses.extensions.getExtension(id),
    // A tab the person gave the extension (activeTab; see src/extension-requests.js).
    hasActiveTab: (id, tabId) => Boolean(profile.extensionRequests?.hasActiveTab(id, tabId)),
    indexOf: (tabId) => { const tab = tabOf(tabId); return tab ? tab.controls.indexOfPage(tab.page) : -1 },
    urlOf: (tabId) => tabOf(tabId)?.page.getURL(),
    closeTab: (tabId) => { const tab = tabOf(tabId); if (tab) tab.controls.closePage(tab.page) },
    // The profile's window used last, for chrome.tabs.query's currentWindow.
    currentWindowId: () => windowsOf(profile).filter((each) => !each.isPrivate).at(-1)?.win.id,
    isActive: (tabId) => { const tab = tabOf(tabId); return tab ? tab.controls.activePage() === tab.page : undefined },
  })
  guardUpdates(profile)
  // After the library's own preload, which the constructor registered.
  addApis('after')
  // Their declarativeNetRequest rules and chrome.webRequest events (see
  // src/extension-requests.js), in the profile's tabs and any request of its
  // session.
  const router = profile.extensions.ctx.router
  profile.extensionRequests = createExtensionRequests({
    ses,
    router,
    folder: profile.folder,
    tabOf: (contents) => {
      const controls = windowsOf(profile).find((each) => !each.isPrivate && each.indexOfPage(contents) >= 0)
      return controls ? { tabId: contents.id, windowId: controls.win.id } : null
    },
    setBadge: (extension, tabId, text) => router.handlers.get('browserAction.setBadgeText')?.callback({ extension }, { tabId, text }),
  })
  // The other APIs Lit answers itself (src/extension-host.js), from its tabs,
  // bookmarks, history and downloads.
  const ownTab = (tabId) => {
    const tab = tabOf(tabId)
    return tab && { ...tab, windowId: tab.controls.win.id }
  }
  const lastWindow = () => windowsOf(profile).filter((each) => !each.isPrivate).at(-1)
  const downloadsHere = () => downloadsOf(ses)
  // The profile's recently closed tabs and windows as chrome.sessions gives
  // them, the one closed last first.
  const closedSessions = () => [...profile.closed].reverse().map((entry) => {
    const tab = (history) => {
      const page = history?.entries?.[history.index] || {}
      return { url: page.url || '', title: page.title || '', sessionId: String(entry.closedId), index: 0, windowId: -1, active: false, pinned: false, highlighted: false, incognito: false, selected: false, discarded: false, autoDiscardable: true, groupId: -1 }
    }
    const lastModified = Math.floor((entry.time || Date.now()) / 1000)
    return entry.tabs
      ? { lastModified, window: { sessionId: String(entry.closedId), tabs: entry.tabs.map(tab), incognito: false, alwaysOnTop: false, focused: false, state: 'normal', type: 'normal' } }
      : { lastModified, tab: tab(entry.history) }
  })
  profile.extensionHost = extensionHost.setUpHost({
    router,
    api: profile.extensions.api,
    ses,
    lit: {
      rights: extensionStore.rightsOf(router),
      clickAction: (id, windowId) => {
        const controls = windowsOf(profile).find((each) => !each.isPrivate && each.win.id === windowId) || lastWindow()
        if (!controls) throw new Error('No window to open the popup in.')
        controls.clickExtension(id)
      },
      commands: (id) => extensionCommands(profile).find(({ extension }) => extension.id === id)?.commands || [],
      tabOf: ownTab,
      activeTab: (windowId) => {
        const controls = windowsOf(profile).find((each) => !each.isPrivate && each.win.id === windowId) || lastWindow()
        const page = controls?.activePage()
        return page && !page.isDestroyed() ? { page, controls, windowId: controls.win.id } : null
      },
      tabAt: (windowId, index) => {
        const controls = windowsOf(profile).find((each) => !each.isPrivate && each.win.id === windowId) || (windowId === undefined ? lastWindow() : null)
        const page = Number.isInteger(index) ? controls?.pageAt(index) : null
        return page ? { page, controls, windowId: controls.win.id } : null
      },
      duplicate: ({ page, controls }) => controls.duplicatePage(page),
      move: (tabs, index) => tabs[0].controls.movePages(tabs.map(({ page }) => page), index),
      select: ({ page, controls }) => controls.selectPage(page),
      bookmarks: () => profile.bookmarks,
      setBookmarks: (next) => setBookmarks(profile, next),
      visited: () => profile.visited,
      visit: (url) => { if (typeof url === 'string') recordVisit(profile, url, '') },
      unvisit: (gone) => setVisited(profile, profile.visited.filter((entry) => !gone(entry)), { now: true }),
      recentlyClosed: () => closedSessions(),
      restoreClosed: (sessionId) => {
        // Only the one closed last comes back, as Reopen Closed Tab does.
        const [last] = closedSessions()
        if (!last || (sessionId !== undefined && String(sessionId) !== (last.tab || last.window).sessionId)) throw new Error('Lit can only reopen the tab or window closed last.')
        reopenClosed(lastWindow())
        return last
      },
      search: (text, disposition, tab) => {
        const url = searchUrl(text, profile.settings.searchEngine)
        if (tab) return tab.controls.navigatePage(tab.page, url)
        if (disposition === 'NEW_WINDOW') return createWindow({ profile, url })
        extensionTab(profile, { url, active: true })
      },
      downloads: downloadsHere,
      download: (extension, options) => downloadForExtension(profile, extension, options),
      fileExists: (file) => Boolean(file) && fs.existsSync(file),
      eraseDownloads: (ids) => {
        const erased = downloads.filter((download) => download.session === ses && ids.includes(download.id))
        if (!erased.length) return
        downloads.splice(0, downloads.length, ...downloads.filter((download) => !erased.includes(download)))
        downloadsChanged(true)
        for (const download of erased) router.sendEvent(undefined, 'downloads.onErased', download.id)
      },
      openDownload: async (extension, download) => {
        if (download.state !== 'completed') throw new Error('Download must be complete.')
        const controls = lastWindow()
        const options = { type: 'question', buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1, message: `“${extensionStore.describe(extension).name}” wants to open “${path.basename(download.path)}”`, detail: 'It opens with the app your Mac opens it with.' }
        const { response } = await (controls ? dialog.showMessageBox(controls.win, options) : dialog.showMessageBox(options))
        if (response !== 0) throw new Error('The person didn’t open the download.')
        const failure = await shell.openPath(download.path)
        if (failure) throw new Error(failure)
      },
      grantActiveTab: (id, tabId) => profile.extensionRequests.grantActiveTab(id, tabId),
      isToolbar: (contents) => windowsByToolbar.has(contents),
      hasActiveTab: (id, tabId) => profile.extensionRequests.hasActiveTab(id, tabId),
      showDownload: (download) => (download ? download.path && shell.showItemInFolder(download.path) : shell.openPath(app.getPath('downloads'))),
      removeDownloadFile: async (download) => {
        if (download.state !== 'completed') throw new Error('Download must be complete.')
        await fs.promises.rm(download.path, { force: true })
      },
      signIn: (url, finish, interactive) => extensionSignIn(profile, url, finish, interactive),
      // Side panels: in the window named, else the tab's, else the one used last.
      openSidePanel: (id, windowId, tabId) => panelWindow(windowId, tabId)?.openSidePanel(id, Number.isInteger(tabId) ? tabOf(tabId)?.page : undefined),
      closeSidePanel: (id, windowId, tabId) => {
        for (const controls of windowsOf(profile)) {
          if (Number.isInteger(windowId) || Number.isInteger(tabId) ? controls === panelWindow(windowId, tabId) : true) controls.closeSidePanel(id)
        }
      },
      toggleSidePanel: (id, tabId) => panelWindow(undefined, tabId)?.toggleSidePanel(id),
      sidePanelChanged: (id) => { for (const controls of windowsOf(profile)) controls.refreshSidePanel(id) },
    },
  })
  // Their user scripts (chrome.userScripts, src/extension-scripts.js), in the profile's tabs.
  profile.userScripts = createUserScripts({
    ses,
    router,
    folder: profile.folder,
    tabOf: (contents) => (windowsOf(profile).some((each) => !each.isPrivate && each.indexOfPage(contents) >= 0) ? {} : null),
    tabDetails: async (extension, contents) => router.handlers.get('tabs.get').callback({ extension }, contents.id),
  })
  const panelWindow = (windowId, tabId) => windowsOf(profile).find((each) => !each.isPrivate && each.win.id === windowId)
    || (Number.isInteger(tabId) && tabOf(tabId)?.controls)
    || lastWindow()
  ses.extensions.on('extension-unloaded', (_event, extension) => { for (const controls of windowsOf(profile)) controls.closeSidePanel(extension.id) })
  // Pages that fail to load (webNavigation.onErrorOccurred), which the
  // library never says.
  profile.extensions.ctx.store.on('tab-added', (page) => {
    page.on('did-fail-load', (_event, code, description, url, isMainFrame, processId, routingId) => {
      if (code === -3) return
      const frame = webFrameMain.fromId(processId, routingId)
      router.sendEvent(undefined, 'webNavigation.onErrorOccurred', {
        tabId: page.id, url, processId, frameId: isMainFrame || !frame ? 0 : frame.frameTreeNodeId, parentFrameId: isMainFrame ? -1 : 0,
        error: `net::${description}`, timeStamp: Date.now(), documentLifecycle: 'active', frameType: isMainFrame ? 'outermost_frame' : 'sub_frame',
      })
    })
  })
  // The toolbar, in the same session, draws the buttons' icons from crx: URLs.
  ElectronChromeExtensions.handleCRXProtocol(ses)
  // A button's popup opens links as tabs, as in Chrome, not windows of their own.
  profile.extensions.on('browser-action-popup-created', (popup) => {
    popup.browserWindow?.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?|chrome-extension):/i.test(url)) extensionTab(profile, { url, active: true })
      return { action: 'deny' }
    })
  })
  const changed = () => {
    for (const controls of windowsOf(profile)) controls.extensionsChanged()
    // Their keyboard shortcuts are in the menu (see buildMenu).
    if (profile === currentProfile) Menu.setApplicationMenu(buildMenu())
  }
  ses.extensions.on('extension-loaded', changed)
  ses.extensions.on('extension-unloaded', changed)
  // A Manifest V3 extension runs in a service worker, which Electron leaves
  // until something wakes it; started as it is added, it sets itself up
  // (its listeners and right-click items) right away, as in Chrome.
  ses.extensions.on('extension-ready', (_event, extension) => {
    if (extension.manifest.background?.service_worker) ses.serviceWorkers.startWorkerForScope(extension.url).catch(() => {})
  })
  profile.extensionsLoaded = webStore.installChromeWebStore({
    session: ses,
    extensionsPath: profile.extensionsPath,
    // Lit updates each profile's itself: the library's own check skips
    // every session but the first it was given.
    autoUpdate: false,
    beforeInstall: (details) => confirmInstall(profile, details),
  }).then(() => updateExtensions(profile), () => console.error('Couldn’t load extensions.'))
}

// Installs newer versions of the profile's extensions from the Web Store:
// once they load, then every few hours (see app.whenReady). One check at a
// time; `extensionUpdate` is the one on its way, which removing an
// extension waits for, so an update can't write a version after it is gone.
function updateExtensions(profile) {
  if (profile.deleted || profile.extensionUpdate) return
  profile.extensionUpdate = webStore.updateExtensions(profile.session)
    .catch(() => console.error('Couldn’t update extensions.'))
    .finally(() => { profile.extensionUpdate = null })
}

// Asks before an extension is added, or (`adding` false) given more
// permissions, saying what it could do (src/extensions.js). Answers whether
// to go on. More permissions that come with no warning need no question,
// as in Chrome.
async function confirmExtension(win, name, lines, { icon, adding = true } = {}) {
  if (!adding && !lines.length) return true
  const options = {
    type: 'question',
    ...(icon && !icon.isEmpty() && { icon: icon.resize({ width: 64, height: 64 }) }),
    buttons: adding ? ['Add Extension', 'Cancel'] : ['Allow', 'Deny'],
    defaultId: 0,
    cancelId: 1,
    message: adding ? `Add “${name}”?` : `“${name}” wants more permissions`,
    detail: !lines.length ? 'It needs no special permissions.' : `${adding ? 'It can' : 'It would also be able to'}:\n${lines.map((line) => `• ${line}`).join('\n')}`,
  }
  const { response } = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  return response === 0
}
// The Web Store's Add to Chrome, from a page in one of Lit's windows. What
// was agreed to is kept (`approvedInstalls`, by id), so the package that then
// downloads can't ask for more than its store page said (see guardUpdates).
async function confirmInstall(profile, { id, localizedName, manifest, icon, frame }) {
  const page = frame && !frame.isDestroyed() ? webContents.fromFrame(frame) : null
  const controls = page && [...openWindows].find((each) => each.hasTab(page))
  if (!controls) return { action: 'deny' }
  const added = await confirmExtension(controls.win, localizedName || manifest.name, extensionStore.warnings(extensionStore.asks(manifest)), { icon })
  if (added) profile.approvedInstalls.set(id, manifest)
  return { action: added ? 'allow' : 'deny' }
}
function confirmMore(profile, name, lines) {
  const controls = windowsOf(profile).filter((each) => !each.isPrivate).at(-1)
  return confirmExtension(controls?.win, name, lines, { adding: false })
}

// An update that would let an extension do more than the version before
// asks first, as in Chrome. electron-chrome-web-store writes an update beside
// the version before and loads it in its place (see updateExtension there),
// removing the one before only once it loaded; at launch it loads the newest
// version there is. So loading is where an update is caught, against the
// version loaded last or, at launch, one still beside it (an update
// unanswered when Lit quit). Refused, or failing to load, the update's
// files go and the version before loads again; the library, seeing the load fail, keeps its files.
// The next check for updates asks again.
function guardUpdates(profile) {
  const extensions = profile.session.extensions
  // Each extension's version loaded last: { name, path, manifest }.
  const loaded = new Map()
  extensions.on('extension-loaded', (_event, extension) => loaded.set(extension.id, { name: extensionStore.describe(extension).name, path: extension.path, manifest: extension.manifest }))
  // Another version in the same extension's folder (named by its id), if any.
  async function beside(folder) {
    const parent = path.dirname(folder)
    const names = await fs.promises.readdir(parent).catch(() => [])
    for (const name of names.sort().reverse()) {
      const other = path.join(parent, name)
      if (other === folder) continue
      try {
        const manifest = JSON.parse(await fs.promises.readFile(path.join(other, 'manifest.json'), 'utf8'))
        return { name: extensionStore.describe({ id: path.basename(parent), manifest, name: manifest.name }).name, path: other, manifest }
      } catch {}
    }
    return null
  }
  const load = extensions.loadExtension.bind(extensions)
  extensions.loadExtension = async (folder, options) => {
    // An install or update finishing as its profile is deleted loads nothing;
    // what it wrote goes with the profile's folder (see sweep in src/profiles.js).
    if (profile.deleted) throw new Error('The profile was deleted.')
    const id = path.basename(path.dirname(folder))
    // A new install: its package asks for no more than its store page did.
    const approved = profile.approvedInstalls.get(id)
    if (approved) {
      profile.approvedInstalls.delete(id)
      const manifest = JSON.parse(await fs.promises.readFile(path.join(folder, 'manifest.json'), 'utf8'))
      if (extensionStore.addedWarnings(approved, manifest).length) {
        await fs.promises.rm(path.dirname(folder), { recursive: true, force: true })
        throw new Error('The extension asks for more than its store page said, so it wasn’t added.')
      }
    }
    const last = loaded.get(id)
    const before = last && last.path !== folder && fs.existsSync(last.path) ? last : last ? null : await beside(folder)
    if (!before) return load(folder, options)
    // Refused, or not loading, the update goes and the version before comes back.
    const restore = async (error) => {
      await fs.promises.rm(folder, { recursive: true, force: true })
      await load(before.path, options)
      throw error
    }
    let extension = null
    try {
      const manifest = JSON.parse(await fs.promises.readFile(path.join(folder, 'manifest.json'), 'utf8'))
      const added = extensionStore.addedWarnings(before.manifest, manifest)
      if (!added.length || await confirmMore(profile, before.name, added)) extension = await load(folder, options)
    } catch (error) {
      return restore(error)
    }
    if (!extension) return restore(new Error('The update was refused, so the version before stays.'))
    // At launch, the version an update left behind is done with.
    if (!last) await fs.promises.rm(before.path, { recursive: true, force: true })
    return extension
  }
}

// A tab an extension opens (chrome.tabs.create, or a link in its popup): in
// the window it names if that is one of the profile's, else the one used
// last, or a new one. Answers [page, window], as electron-chrome-extensions
// wants. With no `url`, a new tab's search box.
function extensionTab(profile, { url, active = true, index, windowId } = {}) {
  const own = windowsOf(profile).filter((each) => !each.isPrivate)
  const controls = own.find((each) => each.win.id === windowId) || own.at(-1)
  if (!controls) {
    const opened = createWindow({ profile, url })
    return [opened.activePage(), opened.win]
  }
  return [controls.openForExtension({ url, active: active !== false, index }), controls.win]
}
// A window an extension opens (chrome.windows.create), with its addresses
// as tabs; never a private one.
function extensionWindow(profile, { url } = {}) {
  const urls = (Array.isArray(url) ? url : [url]).filter((each) => typeof each === 'string' && each)
  const controls = createWindow({ profile, url: urls[0] })
  for (const more of urls.slice(1)) controls.openForExtension({ url: more, active: false })
  return controls.win
}

// The new tab page an extension gives (chrome_url_overrides.newtab), the
// one added last if more do; null if none.
function extensionNewTab(profile) {
  const extension = profile.session.extensions.getAllExtensions().filter((each) => typeof each.manifest.chrome_url_overrides?.newtab === 'string').at(-1)
  return extension ? `chrome-extension://${extension.id}/${extension.manifest.chrome_url_overrides.newtab.replace(/^\//, '')}` : null
}

// The profile's extensions' keyboard shortcuts (chrome.commands), each
// extension's [{ name, description, accelerator }]: what was chosen in
// Settings (kept in extension-shortcuts.json), else what it suggests,
// unless Lit or another extension uses it (see assignShortcuts).
function extensionCommands(profile) {
  if (!profile.extensionShortcuts) {
    try {
      profile.extensionShortcuts = JSON.parse(fs.readFileSync(profile.files['extension-shortcuts'], 'utf8'))
    } catch {
      profile.extensionShortcuts = {}
    }
  }
  const taken = new Set(Object.entries(profile.settings).filter(([key, value]) => key.startsWith('shortcuts.') && value).map(([, value]) => value))
  return extensionHost.assignShortcuts(profile.session.extensions.getAllExtensions(), profile.extensionShortcuts, taken)
}
// A shortcut for an extension's command, chosen in Settings ('' for none).
// Answers an error, or null once it is saved.
function setExtensionShortcut(profile, id, command, accelerator) {
  const extension = profile.session.extensions.getExtension(id)
  if (!extension || !extensionHost.commandsOf(extension.manifest).some((each) => each.name === command)) return 'That extension has no such command.'
  if (accelerator) {
    const problem = shortcuts.problem(accelerator)
    if (problem) return problem
    const litCommand = settingsStore.SETTINGS.find((setting) => setting.type === 'shortcut' && profile.settings[setting.key] === accelerator)
    if (litCommand) return `${shortcuts.label(accelerator)} is used by ${litCommand.label}.`
    const other = extensionCommands(profile).flatMap(({ extension: each, commands }) => commands.map((one) => ({ each, one })))
      .find(({ each, one }) => one.accelerator === accelerator && !(each.id === id && one.name === command))
    if (other) return `${shortcuts.label(accelerator)} is used by ${extensionStore.describe(other.each).name}.`
  }
  const next = { ...profile.extensionShortcuts, [id]: { ...profile.extensionShortcuts[id], [command]: accelerator } }
  try {
    settingsStore.save(profile.files['extension-shortcuts'], next)
  } catch {
    return 'Couldn’t save the shortcut.'
  }
  profile.extensionShortcuts = next
  if (profile === currentProfile) Menu.setApplicationMenu(buildMenu())
  return null
}
// A shortcut pressed: the extension's button for _execute_action, else its
// commands.onCommand with the tab on show.
function runExtensionCommand(profile, id, command, controls) {
  if (!controls || controls.isPrivate || controls.profile !== profile) return
  const extension = profile.session.extensions.getExtension(id)
  if (!extension) return
  if (command === '_execute_action' || command === '_execute_browser_action') return controls.clickExtension(id)
  const page = controls.activePage()
  // A shortcut used on a tab gives the extension that tab (activeTab).
  if (page && !page.isDestroyed()) profile.extensionRequests.grantActiveTab(id, page.id)
  const router = profile.extensions.ctx.router
  Promise.resolve(page && !page.isDestroyed() ? router.handlers.get('tabs.get').callback({ extension }, page.id) : undefined)
    .catch(() => undefined)
    .then((tab) => router.sendEvent(id, 'commands.onCommand', command, tab))
}

// chrome.identity.launchWebAuthFlow: the sign-in page in a window of its
// own, in the profile's session, until it reaches the extension's own
// address (`finish`), which it answers; closing the window refuses it. A
// flow that isn't interactive gets a moment to finish unseen.
function extensionSignIn(profile, url, finish, interactive) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({ width: 520, height: 680, show: false, title: 'Sign in', webPreferences: { session: profile.session, sandbox: true, contextIsolation: true } })
    let done = false
    const end = (error, result) => {
      if (done) return
      done = true
      if (!win.isDestroyed()) win.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    const check = (event, next) => {
      if (!next.startsWith(finish)) return
      event?.preventDefault?.()
      end(null, next)
    }
    // Only the window's own page finishes it, not a frame in it.
    win.webContents.on('will-redirect', (event) => { if (event.isMainFrame !== false) check(event, event.url) })
    win.webContents.on('will-navigate', (event) => check(event, event.url))
    win.webContents.on('did-navigate', (_event, next) => check(null, next))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('closed', () => end(new Error('The user did not approve access.')))
    // A page that can't load ends it (one Lit stops at the callback aborts, which doesn't).
    win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) end(new Error(`The sign-in page couldn’t load (${description}).`))
    })
    if (interactive) win.once('ready-to-show', () => win.show())
    else setTimeout(() => end(new Error('User interaction required.')), 10_000)
    win.loadURL(url).catch(() => {})
  })
}

// What Settings lists of the profile's extensions, by name, each with its
// icon as a data: URL (or null), read once per version.
const extensionIcons = new Map()
function extensionIcon(extension) {
  const key = `${extension.id}@${extension.version}`
  if (!extensionIcons.has(key)) {
    const file = extensionStore.iconFile(extension.manifest, 48)
    const full = file && path.resolve(extension.path, file)
    const image = full && full.startsWith(extension.path + path.sep) ? nativeImage.createFromPath(full) : null
    extensionIcons.set(key, image && !image.isEmpty() ? image.resize({ width: 48, height: 48, quality: 'best' }).toDataURL() : null)
  }
  return extensionIcons.get(key)
}
const extensionsOf = (profile) => {
  const commands = new Map(extensionCommands(profile).map(({ extension, commands: list }) => [extension.id, list]))
  return profile.session.extensions.getAllExtensions()
    .map((extension) => ({
      ...extensionStore.describe(extension),
      icon: extensionIcon(extension),
      // Its keyboard shortcuts: what each does, and its keys ('' for none).
      commands: (commands.get(extension.id) || []).map(({ name, description, accelerator }) => ({
        name,
        label: name === '_execute_action' || name === '_execute_browser_action' ? 'Open the extension' : /^__MSG_\w+__$/.test(description) || !description ? name : description,
        accelerator,
        keys: accelerator ? shortcuts.label(accelerator) : '',
      })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// Removes an extension, after asking, from Settings or its button's menu.
// Answers with the Settings state.
async function removeExtension(win, profile, id) {
  const extension = profile.session.extensions.getExtension(id)
  if (!extension) return settingsState(profile)
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Remove', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Remove “${extensionStore.describe(extension).name}”?`,
    detail: profiles.length > 1 ? `It stops running and is removed from “${profile.name}”.` : 'It stops running and is removed from Lit.',
  })
  if (response !== 0 || profile.deleted) return settingsState(profile)
  await profile.extensionUpdate
  try {
    await webStore.uninstallExtension(id, { session: profile.session, extensionsPath: profile.extensionsPath })
    await profile.extensionRequests.forget(id)
    await profile.userScripts.forget(id)
    return settingsState(profile)
  } catch {
    return settingsState(profile, 'Couldn’t remove the extension.')
  }
}

// Opens an extension's address (its options, the Web Store) in a tab of
// `controls`, or, from a private window, of the profile's last window used,
// where its extensions run.
function openForProfile(controls, url) {
  if (!controls.isPrivate) return controls.openLink(url)
  const normal = windowsOf(controls.profile).filter((each) => !each.isPrivate).at(-1)
  if (!normal) return createWindow({ profile: controls.profile, url })
  if (normal.win.isMinimized()) normal.win.restore()
  normal.win.focus()
  normal.openLink(url)
}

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

// This run's downloads, newest first, in memory only: { id, item, session,
// path, state, received, total, speed } (see src/downloads.js). One joins
// the list once it has somewhere to go, so a save dialog someone cancels
// never shows. A window shows the downloads of its browsing session: every
// normal window of a profile the same ones, a private window only its own, which go
// (cancelled if still on their way) when it closes.
const downloads = []
let nextDownloadId = 1
// Progress arrives many times a second; windows hear about it at most
// this often, while a download starting or ending is sent right away.
const DOWNLOADS_EVERY = 250
let downloadsTimer = null

function downloadsChanged(now = false) {
  if (downloadsTimer && !now) return
  clearTimeout(downloadsTimer)
  const send = () => {
    downloadsTimer = null
    for (const controls of openWindows) controls.downloadsChanged()
  }
  if (now) send()
  else downloadsTimer = setTimeout(send, DOWNLOADS_EVERY)
}

const downloadsOf = (ses) => downloads.filter((download) => download.session === ses)
const downloadsSummary = (ses) => downloadsStore.summary(downloadsOf(ses))

// What the Downloads popup draws. A finished file someone has since moved
// or deleted says so, and can no longer be shown in Finder.
function downloadsState(ses) {
  return {
    downloads: downloadsOf(ses).map((download) => downloadsStore.row({
      ...download,
      missing: download.state === 'completed' && !fs.existsSync(download.path),
    })),
  }
}

// Follows one download from will-download to done. Saving straight to
// Downloads, when Settings says so; otherwise Electron asks where to save.
// A private window always asks, so no site there writes a file unasked.
// Paths of unfinished downloads count as taken, so two same-name downloads
// never share one.
const downloading = new Set()
// Every download not done yet, listed or still in its save dialog, so
// closing a private window can cancel all of its own.
const unfinished = new Set()
const askWhereToSave = (ses, profile) => profile.settings.downloadLocation !== 'downloads' || privateSessions.has(ses)
function trackDownload(item, ses, profile, contents) {
  let file = null
  // One an extension started (chrome.downloads.download) goes where it said.
  // Matched by the address asked for, before any redirect.
  const asked = takeExtensionDownload(ses, item.getURLChain()[0] || item.getURL(), contents)
  const parts = asked?.options.filename ? asked.options.filename.split(/[\\/]+/).filter(Boolean) : []
  const named = parts.length ? parts : null
  const ask = asked
    ? asked.options.conflictAction === 'prompt' || (typeof asked.options.saveAs === 'boolean' ? asked.options.saveAs : askWhereToSave(ses, profile))
    : askWhereToSave(ses, profile)
  if (!ask) {
    const folder = named ? path.join(app.getPath('downloads'), ...named.slice(0, -1)) : app.getPath('downloads')
    const name = named ? named.at(-1) : item.getFilename()
    const overwrite = asked?.options.conflictAction === 'overwrite'
    if (asked) try {
      // A link in Downloads can't take an extension's file elsewhere: what
      // of its folder is there already is checked before anything is made,
      // and the folder again after. Nor can overwriting follow one.
      const downloadsFolder = fs.realpathSync(app.getPath('downloads'))
      const inside = (where) => { const real = fs.realpathSync(where); return real === downloadsFolder || real.startsWith(downloadsFolder + path.sep) }
      if (named) {
        let there = folder
        while (!fs.existsSync(there)) there = path.dirname(there)
        if (!inside(there)) throw new Error('Outside Downloads.')
        fs.mkdirSync(folder, { recursive: true })
        if (!inside(folder)) throw new Error('Outside Downloads.')
      }
      if (overwrite && fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('A link.')
    } catch {
      // Somewhere it can't go (a file in the way, a link out): no download.
      item.cancel()
      asked.reject(new Error('Invalid filename.'))
      return
    }
    // Overwriting a file another download is still writing would lose one:
    // then it gets a name of its own instead.
    file = overwrite && !downloading.has(path.join(folder, name))
      ? path.join(folder, name)
      : downloadsStore.uniquePath(folder, name, (candidate) => downloading.has(candidate) || fs.existsSync(candidate))
    downloading.add(file)
    item.setSavePath(file)
  }
  const download = { id: nextDownloadId++, item, session: ses, path: '', state: 'progressing', received: 0, total: 0, speed: 0, url: item.getURL(), mime: item.getMimeType(), startTime: Date.now(), extensionId: asked?.extension.id }
  asked?.resolve(download.id)
  const read = (state) => {
    download.state = state
    download.path = item.getSavePath()
    download.received = item.getReceivedBytes()
    download.total = item.getTotalBytes()
    download.speed = state === 'progressing' ? item.getCurrentBytesPerSecond() : 0
    // Listed once it has a place: right away, or after the save dialog;
    // never again once its private window has dropped it.
    if (!download.path || download.dropped || downloads.includes(download)) return false
    downloads.unshift(download)
    return true
  }
  // Extensions hear of the profile's downloads (chrome.downloads).
  const told = { item: null }
  const tell = () => {
    if (privateSessions.has(ses) || !download.path || download.dropped) return
    const now = extensionHost.downloadItem(download)
    const router = profile.extensions?.ctx.router
    if (!told.item) router?.sendEvent(undefined, 'downloads.onCreated', now)
    else {
      const delta = { id: download.id }
      for (const key of ['url', 'finalUrl', 'filename', 'state', 'paused', 'canResume', 'error', 'endTime', 'totalBytes', 'fileSize', 'exists', 'mime']) {
        if (told.item[key] !== now[key]) delta[key] = { ...(told.item[key] !== undefined && { previous: told.item[key] }), ...(now[key] !== undefined && { current: now[key] }) }
      }
      if (Object.keys(delta).length > 1) router?.sendEvent(undefined, 'downloads.onChanged', delta)
    }
    told.item = now
  }
  item.on('updated', (_event, state) => { downloadsChanged(read(state)); tell() })
  item.once('done', (_event, state) => {
    unfinished.delete(download)
    if (file) downloading.delete(file)
    download.endTime = Date.now()
    read(state === 'interrupted' ? 'failed' : state)
    tell()
    // Done with Electron's item; the list keeps what it last said.
    download.item = null
    // The Dock's Downloads stack is shared, so a private one doesn't bounce it.
    if (state === 'completed' && !privateSessions.has(ses) && !download.dropped) app.dock?.downloadFinished(download.path)
    downloadsChanged(true)
  })
  unfinished.add(download)
  if (read('progressing')) downloadsChanged(true)
  tell()
}

// Downloads extensions asked for, by session: each started one by its
// address, waiting for Electron's item, and the ones asked for the same
// address after it, which start once it has its item. Only a download with
// no page behind it (session.downloadURL's) can be an extension's, and one
// address is on its way at a time, so each finds its own item.
const extensionDownloads = new Map()
function extensionDownloadsOf(ses) {
  if (!extensionDownloads.has(ses)) extensionDownloads.set(ses, { started: new Map(), queued: new Map() })
  return extensionDownloads.get(ses)
}
function startExtensionDownload(ses, asked) {
  const { started } = extensionDownloadsOf(ses)
  started.set(asked.url, asked)
  // A download that never starts (the server refuses it) is an error.
  asked.timer = setTimeout(() => {
    if (started.get(asked.url) !== asked) return
    started.delete(asked.url)
    asked.reject(new Error('The download didn’t start.'))
    startNextExtensionDownload(ses, asked.url)
  }, 30_000)
  const headers = Array.isArray(asked.options.headers) ? Object.fromEntries(asked.options.headers.filter((each) => each && typeof each.name === 'string').map(({ name, value }) => [name, String(value ?? '')])) : undefined
  ses.downloadURL(asked.url, headers ? { headers } : undefined)
}
function startNextExtensionDownload(ses, url) {
  const { queued } = extensionDownloadsOf(ses)
  const next = queued.get(url)?.shift()
  if (!queued.get(url)?.length) queued.delete(url)
  if (next) startExtensionDownload(ses, next)
}
function takeExtensionDownload(ses, url, contents) {
  if (contents) return null
  const { started } = extensionDownloadsOf(ses)
  const asked = started.get(url)
  if (!asked) return null
  started.delete(url)
  clearTimeout(asked.timer)
  startNextExtensionDownload(ses, url)
  return asked
}
// chrome.downloads.download: the download's id once it starts.
function downloadForExtension(profile, extension, options) {
  return new Promise((resolve, reject) => {
    const ses = profile.session
    const asked = { url: options.url, extension, options, resolve, reject }
    const { started, queued } = extensionDownloadsOf(ses)
    if (!started.has(asked.url)) return startExtensionDownload(ses, asked)
    if (!queued.has(asked.url)) queued.set(asked.url, [])
    queued.get(asked.url).push(asked)
  })
}

// A session going away takes its downloads with it, those on their way (or in
// their save dialog) cancelled; files already saved stay where they were
// saved. A dropped download never joins the list again.
function dropDownloads(ses) {
  for (const download of unfinished) {
    if (download.session !== ses) continue
    download.dropped = true
    download.item?.cancel()
  }
  downloads.splice(0, downloads.length, ...downloads.filter((download) => download.session !== ses))
  downloadsChanged(true)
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

// Import from Chrome (src/chrome.js), for Settings' Import section. What
// there is: { profiles: [{ id, name, bookmarks, history: { week, month,
// quarter, all }, passwords: { logins, never } }], ranges, limit, room },
// each count null when it can't be read, `ranges` the history choices,
// `limit` how many pages Lit keeps and `room` how many more `profile`'s
// history can take; or { error }.
function chromeSources(profile) {
  const found = chrome.profiles()
  if (!found.length) return { error: 'Chrome isn’t on this Mac, or has nothing to import.' }
  const count = (read) => {
    try {
      return read()
    } catch {
      return null
    }
  }
  return {
    ranges: chrome.RANGES.map(({ value, label }) => ({ value, label })),
    limit: historyStore.LIMIT,
    room: Math.max(0, historyStore.LIMIT - profile.visited.length),
    profiles: found.map(({ id, name }) => {
      const folder = path.join(chrome.ROOT, id)
      return {
        id,
        name,
        bookmarks: count(() => chrome.countBookmarks(chrome.readBookmarks(folder))),
        history: count(() => chrome.countHistory(folder)),
        passwords: count(() => chrome.countLogins(folder)),
      }
    }),
  }
}

// Imports what `choice` asks for, { profile, bookmarks, history, passwords }
// (a Chrome profile's id, true for bookmarks and passwords, a RANGES value or
// null for history), into `profile`. Passwords go first, as the Keychain asks
// about them. Answers with the Settings state, plus `imported`: { bookmarks,
// history, passwords }, how many of each were added, for those asked for and
// imported. Each kind that fails says why in `error`; the rest still import.
let importingChrome = false
async function importFromChrome(profile, choice) {
  const id = choice?.profile
  const range = chrome.RANGES.some((item) => item.value === choice?.history) ? choice.history : null
  if (!chrome.profiles().some((each) => each.id === id)) return settingsState(profile, 'That Chrome profile is gone.')
  if (importingChrome) return settingsState(profile, 'Already importing.')
  importingChrome = true
  try {
    const folder = path.join(chrome.ROOT, id)
    const imported = {}
    const errors = []
    if (choice.passwords === true) {
      try {
        const found = chrome.readLogins(folder)
        // Only logins Lit doesn't have yet need the key; sites never to save
        // on don't, so they come either way.
        const fresh = chrome.newLogins(profile.passwords, found.logins)
        let key = null
        if (fresh.length) {
          try {
            key = await chrome.chromeKey()
          } catch {
            errors.push('Passwords weren’t imported, as the Keychain didn’t give Lit Chrome’s key.')
          }
        }
        if (!profile.deleted) {
          const result = chrome.mergeLogins(profile.passwords, { logins: key ? fresh : [], never: found.never }, key, encrypt)
          if (result.error) errors.push(result.error)
          else if (!setPasswords(profile, result.store)) errors.push('Couldn’t save passwords.')
          else {
            // Not counted when the logins couldn't be.
            if (key || !fresh.length) imported.passwords = result.added
            if (result.unreadable) errors.push(`${result.unreadable === 1 ? 'One password' : `${result.unreadable} passwords`} couldn’t be read.`)
          }
        }
      } catch {
        errors.push('Couldn’t read Chrome’s passwords.')
      }
    }
    if (choice.bookmarks === true) {
      try {
        const { list, added } = chrome.mergeBookmarks(profile.bookmarks, chrome.readBookmarks(folder))
        if (setBookmarks(profile, list)) imported.bookmarks = added
        else errors.push('Couldn’t save bookmarks.')
      } catch {
        errors.push('Couldn’t read Chrome’s bookmarks.')
      }
    }
    // Only while history is saved, as Settings offers it.
    if (range && profile.settings.saveHistory) {
      try {
        const { entries, added } = chrome.mergeHistory(profile.visited, chrome.readHistory(folder, chrome.since(range, Date.now())))
        if (setVisited(profile, entries, { now: true })) imported.history = added
        else errors.push('Couldn’t save history.')
      } catch {
        errors.push('Couldn’t read Chrome’s history.')
      }
    }
    return { ...settingsState(profile, errors.join(' ') || undefined), imported }
  } finally {
    importingChrome = false
  }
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

// Where typed text goes: a quick search shortcut's site (`!yt lofi`), else
// an address or a search with the chosen engine.
const destination = (input, settings) =>
  (settings.quickSearch && quickSearch.resolve(input, settings.quickSearchPrefix)) || toUrl(input, settings.searchEngine)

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

// `key`, `tabs`, `activeIndex`, `bounds`, `maximized`, `fullScreen` and
// `split` reopen a closed window (see `closed`), `split` being its split view
// by the tabs' places (see cleanSplit in src/tabs.js). Its old position is used only while it is
// still on a connected display; otherwise only its size.
// `url` opens in the new window's first tab.
// `profile` is the one it browses as, for good; everything in it, from its
// session to its settings, is that profile's.
// `isPrivate` opens a private window: its own in-memory session, no history,
// nothing to reopen, and no part in the session saved for the next launch.
// It has its profile's settings and bookmarks, but
// suggests only bookmarks, nothing from history, and starts every site at the default
// zoom; only the sites' saved Blocks reach it. What changes in it goes when
// it closes.
function createWindow({ key = nextWindowKey++, profile = currentProfile, isPrivate = false, url, tabs: restored = [], activeIndex = 0, bounds, maximized, fullScreen: startsFullScreen, split: restoredSplit } = {}) {
  // A profile is chosen, by the picker or otherwise.
  picker?.close()
  // A private window's own permission choices, kept in memory, under the
  // saved Blocks, which always win (choosePermission settles its prompts too).
  const permissionStore = isPrivate
    ? (() => {
        let own = new Map()
        return {
          get sites() { return permissions.privateView(profile.sitePermissions, own) },
          choose(site, kinds, choice) { own = permissions.choose(own, site, kinds, choice); settlePrompts(); return true },
        }
      })()
    : profile.permissionStore
  const ses = isPrivate ? privateSession(key, profile, permissionStore) : profile.session
  // A private window's own site zooms, apart from the saved ones.
  const privateZooms = new Map()
  const zoomOf = (url) => (isPrivate ? privateZooms.get(zoom.siteOf(url)) ?? profile.settings.defaultZoom : zoomFor(profile, url))
  // Whether the site has a zoom of its own, which the address bar shows.
  const ownZoom = (url) => (isPrivate ? privateZooms : profile.siteZooms).has(zoom.siteOf(url))
  function changeZoom(url, factor) {
    if (!isPrivate) return zoomSite(profile, url, factor)
    const site = zoom.siteOf(url)
    if (!site) return
    if (zoom.same(factor, profile.settings.defaultZoom)) privateZooms.delete(site)
    else privateZooms.set(site, factor)
    controls.applyZoom(site)
  }
  const place = bounds && onScreen(bounds, screen.getAllDisplays().map((display) => display.workArea))
    ? bounds
    : { width: bounds?.width || 1200, height: bounds?.height || 800 }
  const win = new BrowserWindow({
    ...place,
    // See src/quiet.js. Going full screen would show a hidden window.
    show: !quiet,
    fullscreenable: !quiet,
    minWidth: 480,
    minHeight: 320,
    // Matches body's background in index.html.
    backgroundColor: isPrivate ? '#0c0a12' : '#090909',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 12 },
    // A private window's own pages (toolbar, popups, suggestions) use its
    // session too, so nothing of it lands in the profile on disk.
    webPreferences: { preload: PRELOAD, session: ses },
  })

  const tabs = []
  let activeId = null
  const find = (id) => tabs.find((tab) => tab.id === id)
  const active = () => find(activeId)
  const ids = () => tabs.map((tab) => tab.id)
  // The tab showing the page in `contents`, if one of this window's does.
  const tabOf = (contents) => tabs.find((tab) => tab.page === contents)
  // Split view: two to SPLIT_MOST tabs laid out as a tree of rows and
  // columns (see src/tabs.js), or null. It shows while any of them is the
  // active tab, which the toolbar is for; clicking another page makes that
  // one active.
  let split = null
  const inSplit = (id) => splitIds(split).includes(id)
  // The tabs on show: the active one, or all of the split's.
  const shownTabs = () => paneTabs() ?? (active() ? [active()] : [])
  // The split's tabs while it shows, in splitIds order, else null. Not while
  // the active page is full screen, which has the window to itself.
  const paneTabs = () => (inSplit(activeId) && active()?.fullScreen !== 'on' ? splitIds(split).map(find) : null)
  // The tabs in sight: the active one, or all of its split's, even while
  // one of them is full screen. A tab leaving them can take its video into
  // picture in picture, and one coming back brings it back (see leftSight
  // in src/tab.js). `inSight` is who they were at the last reveal.
  const sightTabs = () => (inSplit(activeId) ? splitIds(split).map(find) : [active()]).filter(Boolean)
  let inSight = []
  // Popup views by name, each made on first open (see openPopup), and the
  // name of the one open, if any.
  const popups = {}
  let popupOpen = null
  let recording = false
  let settingsSection
  // Whether the toolbar had focus when a popup opened, to give it back.
  let toolbarHadFocus = false
  // The keyboard layout's code -> character map, sent by the popup.
  let keyboardLayout = {}
  // How far down the pages start: lower with the bookmark bar, and while the
  // active tab has a prompt; at the very top, over the toolbar, while the
  // active page is full screen.
  let pageTop = BAR_HEIGHT
  // Whether the pages start right of the tab sidebar: while it shows, and
  // not while the active page is full screen. `sidebarShown` is how much of
  // the sidebar's width they start right of, 0 to 1, between the two while
  // it slides (see slideSidebar), and where the tabs were, to tell a slide.
  let besideSidebar = false
  let sidebarShown = 0
  let slideTimer = null
  let lastTabsAt = tabsPlace(profile.settings)
  // The sidebar's width while its edge is being dragged, before it is saved
  // as the setting, and the width the toolbar was last sent to draw it at.
  let sidebarDragged = null
  let sentSidebar = null
  const chosenSidebar = () => sidebarDragged ?? profile.settings.sidebarWidth
  // Whether pages are framed as a card (the Frame pages setting, and always
  // in split view, so the gaps and the active page's ring have room), which
  // a full screen page never is.
  let framed = profile.settings.framePages
  // The split view last laid out, as JSON, or ''.
  let shownPanes = ''
  // While the click that made the other page of a split view the active one
  // is still down, { tab, top }: the pages stay at `top`, so the toolbar's
  // prompt row coming or going doesn't move them under the pointer.
  let heldTop = null
  // The click is done, or something else took its release.
  const releaseHeldTop = () => { if (heldTop) { heldTop = null; sync() } }
  // The window's full screen, and the tab whose page took it there (see
  // src/fullscreen.js).
  let fullScreenState = fullScreen.initial

  // The height of the toolbar's row for the active tab's question: its
  // sign-in prompt, which goes before a permission prompt, or that.
  const promptHeight = (tab) => {
    const asked = tab?.signIns[0]
    if (asked) return SIGN_IN_HEIGHT + (asked.note ? SIGN_IN_NOTE : 0)
    return tab?.shownPrompt() ? PROMPT_HEIGHT : 0
  }

  // With no bookmarks the bar would be an empty row, so it stays hidden.
  const showsBookmarks = () => profile.settings.bookmarkBar && profile.bookmarks.length > 0

  // Everything the toolbar draws. Sent whenever any of it changes.
  function sync() {
    if (win.isDestroyed()) return
    const current = active()
    if (heldTop?.tab !== current) heldTop = null
    const top = current?.fullScreen === 'on' ? 0 : heldTop ? heldTop.top : BAR_HEIGHT + (showsBookmarks() ? BOOKMARKS_HEIGHT : 0) + promptHeight(current)
    const pair = paneTabs()
    const panes = pair ? JSON.stringify(split) : ''
    const frame = current?.fullScreen !== 'on' && (profile.settings.framePages || Boolean(pair))
    const tabsAt = tabsPlace(profile.settings)
    const beside = current?.fullScreen !== 'on' && tabsAt === 'side'
    // Only showing or hiding the sidebar slides it; tabs moving to or from
    // the top, or a page going full screen, are at once, as the toolbar's are.
    const slides = tabsAt !== lastTabsAt && tabsAt !== 'top' && lastTabsAt !== 'top'
    lastTabsAt = tabsAt
    // The page moves sideways with the sidebar, or into a pane, and the list
    // under its field would be left where it was, as when the window is
    // resized.
    if (beside !== besideSidebar || panes !== shownPanes) hideFillList()
    const moved = beside !== besideSidebar
    if (moved) slideSidebar(beside, slides)
    if (top !== pageTop || frame !== framed || moved || panes !== shownPanes || chosenSidebar() !== sentSidebar) { pageTop = top; framed = frame; layout() }
    else reveal()
    // Extensions' idea of the window's active tab follows Lit's.
    const page = !isPrivate && current?.page && !current.page.isDestroyed() ? current.page : null
    if (page) profile.extensions.selectTab(page)
    const title = current?.signInPage()?.url || current?.title || (current?.started ? current.url : '') || 'New Tab'
    const named = profiles.length > 1 ? `${title} — ${profile.name}` : title
    win.setTitle(isPrivate ? `${named} (Private)` : named)
    win.webContents.send('tabs', {
      activeId,
      navigationButtons: profile.settings.navigationButtons,
      framed,
      tabsAt,
      // The split view's tabs, shown or not, so the strip can mark them.
      split: split ? splitIds(split) : null,
      tabs: tabs.map((tab) => tab.forToolbar()),
      // The active page's WebContents id, for its extension buttons'
      // badges and popups; -1 for none (or a private window, which has none).
      actionTab: page ? page.id : -1,
    })
    for (const each of openWindows) each.shareTabsChanged()
    // A private window is no part of the saved session.
    if (!isPrivate) sessionChanged()
  }

  // The toolbar's tooltips show the current shortcuts.
  const sendShortcuts = () => { if (!win.isDestroyed()) win.webContents.send('shortcuts', settingsState(profile).labels) }
  // What the toolbar needs to turn a typed shortcut into a site chip, or
  // null while quick search is off.
  const sendQuickSearch = () => {
    if (!win.isDestroyed()) win.webContents.send('quick-search', profile.settings.quickSearch ? { prefix: profile.settings.quickSearchPrefix, sites: quickSearch.list() } : null)
  }
  const sendBookmarks = () => { if (!win.isDestroyed()) win.webContents.send('bookmarks', { visible: showsBookmarks(), items: profile.bookmarks }) }
  // The new tab's shortcuts, { visible, room, items: [{ id, url, icon,
  // label }] }; never in a private window, as in Chrome.
  const sendTiles = () => {
    if (win.isDestroyed()) return
    const items = profile.tiles.map((item) => ({ id: item.id, url: item.url, icon: item.icon, label: tileStore.label(item) }))
    win.webContents.send('tiles', { visible: profile.settings.newTabShortcuts && !isPrivate, room: items.length < tileStore.MAX, items })
  }
  // The toolbar's profile button, shown while there is more than one.
  const sendProfile = () => { if (!win.isDestroyed()) win.webContents.send('profile', { name: profile.name, color: profileStore.colorOf(profile.color).value, shown: profiles.length > 1 }) }
  // The new tab background, sent again only when it changes, as it can be
  // megabytes; null for none.
  let sentBackground
  const sendBackground = () => {
    const { name, image } = backgroundOf(profile)
    if (win.isDestroyed() || name === sentBackground) return
    sentBackground = name
    win.webContents.send('background', image)
  }
  // The toolbar's downloads indicator.
  const sendDownloads = () => { if (!win.isDestroyed()) win.webContents.send('downloads', downloadsSummary(ses)) }

  // Where the pages go: the room under the toolbar, or in split view its
  // panes, which the toolbar learns to draw what goes around and between
  // them (`panes`: { ids, rects: [{ x, y, width, height }], dividers, gap },
  // or null; see splitLayout in src/tabs.js). `area` is the room, { x, y,
  // width, height }, for the dividers (resizeSplit) and a dragged tab
  // (dropTabAt); `below` all of the window under the toolbar's rows.
  let area = { x: 0, y: 0, width: 0, height: 0 }
  let below = { x: 0, y: 0, width: 0, height: 0 }
  // The view a tab dragged from the strip is dropped on (see dragTab).
  let dropView = null
  function layout() {
    const { width, height } = win.getContentBounds()
    const inset = framed ? PAGE_INSET : 0
    // The toolbar draws the sidebar this wide too, narrower in a narrow window.
    if (chosenSidebar() !== sentSidebar) { sentSidebar = chosenSidebar(); win.webContents.send('sidebar-width', sentSidebar) }
    const pageLeft = Math.round(sidebarShown * sidebarShowing(sentSidebar, width))
    area = { x: pageLeft + inset, y: pageTop, width: Math.max(width - pageLeft - 2 * inset, 0), height: Math.max(height - pageTop - inset, 0) }
    // An extension's side panel takes the pages' right, up to half of it.
    if (sidePanel) {
      const panelWidth = Math.min(SIDE_PANEL_WIDTH, Math.round(area.width / 2))
      area.width = Math.max(area.width - panelWidth - SPLIT_GAP, 0)
      sidePanel.view.setBounds({ x: area.x + area.width + SPLIT_GAP, y: area.y, width: panelWidth, height: area.height })
      sidePanel.view.setBorderRadius(framed ? PAGE_RADIUS : 0)
    }
    below = { x: pageLeft, y: pageTop, width: Math.max(width - pageLeft, 0), height: Math.max(height - pageTop, 0) }
    const pair = paneTabs()
    const placed = pair && splitLayout(split, area, SPLIT_GAP, SPLIT_MIN)
    shownPanes = pair ? JSON.stringify(split) : ''
    for (const tab of tabs) {
      const { x, y, width: pageWidth, height: pageHeight } = placed?.panes[pair.indexOf(tab)] ?? area
      tab.view.setBounds({ x, y, width: pageWidth, height: pageHeight })
      tab.view.setBorderRadius(framed ? PAGE_RADIUS : 0)
    }
    for (const view of Object.values(popups)) view.setBounds({ x: 0, y: 0, width, height })
    if (dropView?.getVisible()) dropView.setBounds(below)
    reveal()
    win.webContents.send('panes', pair && { ids: splitIds(split), rects: placed.panes.map(({ id, ...rect }) => rect), dividers: placed.dividers, gap: SPLIT_GAP })
  }

  // An extension's side panel (chrome.sidePanel), at the pages' right: {
  // id, url, view }, or null. One at a time, for the tab on show: switching
  // tabs shows what the extension set for that one (refreshSidePanel).
  let sidePanel = null
  // Panels asked for on tabs not on show, by page.
  const waitingPanels = new WeakMap()
  function setSidePanel(id, url) {
    if (sidePanel && (sidePanel.id !== id || sidePanel.url !== url)) {
      const closed = sidePanel
      sidePanel = null
      win.contentView.removeChildView(closed.view)
      closed.view.webContents.close()
      profile.extensions.ctx.router.sendEvent(closed.id, 'sidePanel.onClosed', { windowId: win.id, path: closed.url.replace(/^chrome-extension:\/\/[^/]+\//, '') })
    }
    if (id && url && !sidePanel) {
      const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true } })
      // Its links open as tabs, as a popup's do.
      view.webContents.setWindowOpenHandler(({ url: link }) => {
        if (/^(https?|chrome-extension):/i.test(link)) addTab({ url: link })
        return { action: 'deny' }
      })
      view.webContents.on('context-menu', (_event, params) => showPageMenu(view.webContents, params, false))
      win.contentView.addChildView(view)
      for (const overlay of Object.values(popups)) win.contentView.addChildView(overlay)
      view.webContents.loadURL(url).catch(() => {})
      sidePanel = { id, url, view }
      profile.extensions.ctx.router.sendEvent(id, 'sidePanel.onOpened', { windowId: win.id, path: url.replace(/^chrome-extension:\/\/[^/]+\//, '') })
    }
    layout()
  }
  // The panel `id` shows for the tab on show, or null.
  const panelUrl = (id) => profile.extensionHost.sidePanelUrl(id, active()?.page.id)
  function refreshSidePanel(id = sidePanel?.id) {
    if (sidePanel && sidePanel.id === id) setSidePanel(id, panelUrl(id))
  }

  // Starts the pages right of the sidebar (`beside`) or at the window's
  // left. With `slides` they get there over SIDEBAR_SLIDE_MS, laid out each
  // frame, from wherever they are, so showing it again mid-slide turns back;
  // otherwise, or when the system asks for reduced motion, at once (the
  // caller lays them out).
  function slideSidebar(beside, slides) {
    besideSidebar = beside
    clearInterval(slideTimer)
    slideTimer = null
    const from = sidebarShown
    const to = beside ? 1 : 0
    if (!slides || systemPreferences.getAnimationSettings?.().prefersReducedMotion) { sidebarShown = to; return }
    const start = Date.now()
    slideTimer = setInterval(() => {
      if (win.isDestroyed()) { clearInterval(slideTimer); return }
      const t = Math.min((Date.now() - start) / SIDEBAR_SLIDE_MS, 1)
      sidebarShown = from + (to - from) * easeOut(t)
      if (t === 1) { clearInterval(slideTimer); slideTimer = null }
      layout()
    }, 1000 / 60)
  }

  // Shows the pages on show, and hides the rest: the active tab's, or all
  // of the split's. A blank tab shows the toolbar's search box (or, in split
  // view, its pane's card), and one that failed the toolbar's error page.
  function reveal() {
    const pair = paneTabs()
    // A sleeping tab coming on show wakes first.
    for (const tab of shownTabs()) tab.wake()
    for (const tab of tabs) tab.view.setVisible((pair ? pair.includes(tab) : tab.id === activeId) && tab.started && !tab.error && !tab.signInPage())
    const sight = sightTabs()
    for (const tab of inSight) if (!sight.includes(tab) && tabs.includes(tab)) tab.leftSight()
    for (const tab of sight) if (!inSight.includes(tab)) tab.cameIntoSight()
    inSight = sight
  }

  // Tab `tab`'s page left full screen, or the tab is gone: the window leaves
  // too if it went full screen for that page (see pageDone).
  function pageFullScreenDone(tab) {
    const { state, exit } = fullScreen.pageDone(fullScreenState, tab.id)
    fullScreenState = state
    if (exit) win.setFullScreen(false)
  }

  function focusAddress() {
    active()?.leaveFullScreen()
    win.webContents.focus()
    win.webContents.send('focus-address')
  }

  // A blank tab shows the toolbar's centered search box; a tab that has
  // loaded something shows its page, or the toolbar's error page if it failed.
  // `focus` is false when the toolbar keeps focus, as when arrow keys
  // move along the tabs.
  function show(tab, focus = true) {
    reveal()
    if (!focus || popupOpen) return
    if (tab.signInPage()) {
      win.webContents.focus()
      win.webContents.send('focus-sign-in', tab.signInPage().id)
    } else if (tab.error) {
      win.webContents.focus()
      win.webContents.send('focus-error')
    } else if (tab.started && !isNewTabPage(tab.pageUrl() || tab.pendingUrl)) tab.page.focus()
    // A new tab page waits for an address, as the search box does.
    else focusAddress()
  }

  function activate(id, focus = true) {
    const tab = find(id)
    if (!tab) return
    if (id !== activeId) hideFillList()
    // Sharing is asked by the tab on show.
    if (share && share.tab !== tab) closePopup()
    // Those left were on show until now; the one shown wakes (reveal), and
    // may be put to sleep again.
    for (const shown of shownTabs()) shown.seen = Date.now()
    tab.seen = Date.now()
    tab.keepAwake = false
    activeId = id
    // A page stays full screen only while it is the one on show.
    for (const other of tabs) if (other !== tab) other.leaveFullScreen()
    if (!isPrivate && waitingPanels.has(tab.page)) {
      const waiting = waitingPanels.get(tab.page)
      waitingPanels.delete(tab.page)
      setSidePanel(waiting, panelUrl(waiting))
    } else if (sidePanel && !isPrivate) refreshSidePanel()
    show(tab, focus)
    sync()
  }

  // A new tab at `index`, made the active one unless it opens in the
  // `background`; the rest is what it opens with (see open in src/tab.js).
  // `newTabPage`: the tab opens on what new tabs open (see newTabUrl), until
  // something else is loaded in it on purpose (see hasPages).
  function addTab({ url, webContents, history, referrer, background = false, index = tabs.length, newTabPage = false } = {}) {
    const tab = new Tab(host, { started: Boolean(url || webContents || history), newTabPage })
    tabs.splice(index, 0, tab)
    tab.open({ url, webContents, history, referrer })
    if (background) sync()
    else activate(tab.id)
    return tab
  }

  // Puts to sleep the tabs out of sight long enough (see maySleep in
  // src/tab.js), from a timer in main.
  function sleepIdle(now, minutes) {
    const shown = shownTabs()
    for (const tab of shown) tab.seen = now
    for (const tab of tabs) if (tab.maySleep(now, minutes, shown.includes(tab))) tab.sleep()
  }

  // What a new tab opens: the New tabs open setting's address, else an
  // extension's new tab page (not in a private window, where none run), else
  // nothing, for the search box.
  const newTabUrl = () => (profile.settings.newTabPage
    ? toUrl(profile.settings.newTabPage, profile.settings.searchEngine)
    : (!isPrivate && extensionNewTab(profile)) || undefined)
  const isNewTabPage = (url) => Boolean(url) && !isPrivate && url === extensionNewTab(profile)

  // A new tab from ⌘T or the + button, filled as Settings says. ⌘T places it
  // as Settings says too; the + button (`atEnd`) always adds it last.
  function newTab(url, atEnd = false) {
    const current = active()
    addTab({
      url: url || newTabUrl(),
      newTabPage: !url && Boolean(newTabUrl()),
      index: !atEnd && profile.settings.newTabPosition === 'next' && current ? tabs.indexOf(current) + 1 : tabs.length,
    })
  }

  // What Reopen Closed Tab needs to bring this window back. Full screen only
  // if it was without a page's help, as the page won't be when it reopens.
  // `histories` are all its tabs', in order, for its split view's places.
  function closedWindow(histories, activeIndex) {
    return {
      key, tabs: histories, activeIndex, bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: fullScreen.reopensFullScreen(fullScreenState), profile: profile.id,
      ...(split && histories.length === tabs.length && { split: mapPanes(split, (id) => tabs.findIndex((tab) => tab.id === id)) }),
    }
  }

  // Only tabs closed through here can be reopened (see close in src/tab.js).
  function closeTab(id, focus = true) {
    find(id)?.close(focus)
  }

  // The same tabs, in the order of their ids.
  function arrange(order) {
    tabs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    sync()
  }

  function removeTab(tab) {
    if (!find(tab.id)) return
    tab.dropPrompts()
    tab.dropSignIns()
    // It leaves its split view, which ends once one tab is left, and a tab
    // beside it takes its place.
    const partner = inSplit(tab.id) ? afterClose(splitIds(split), activeId, tab.id) : null
    if (partner !== null) leaveSplit(tab.id)
    const nextId = partner !== null && activeId === tab.id ? partner : afterClose(ids(), activeId, tab.id)
    const focus = tab.closeFocus ?? true
    const index = tabs.indexOf(tab)
    const history = tab.started ? tab.saveHistory() || tab.closeSnapshot || null : null
    // A page closed before it finished loading was still seen.
    if (tab.closedByUser) tab.settle()
    tabs.splice(index, 1)
    if (win.isDestroyed()) return
    if (!tab.asleep) win.contentView.removeChildView(tab.view)
    // Closing the last tab closes the window, as in Chrome and Safari,
    // unless it is the only window left and Settings says to keep that one
    // open with a new tab. A closed window is what reopens.
    const closesWindow = nextId === null && !(profile.settings.keepLastWindow && openWindows.size === 1)
    if (tab.closedByUser && !isPrivate) rememberClosed(profile, closesWindow ? closedWindow([history], 0) : { windowKey: key, index, history })
    // A page gone while full screen never leaves it, so its window does here.
    if (!closesWindow) pageFullScreenDone(tab)
    if (nextId === null) return closesWindow ? win.close() : newTab()
    if (nextId !== activeId) activate(nextId, focus)
    else sync()
  }

  // Permission prompts, on the tab whose page asks (see askPermission in
  // src/tab.js). Answers whether the page is one of this window's.
  function askPermission(contents, site, kinds, callback) {
    const tab = tabOf(contents)
    if (!tab) return false
    tab.askPermission(site, kinds, callback)
    return true
  }

  // The toolbar answers only the active tab's prompt.
  function answerPrompt(tabId, promptId, kinds, choice) {
    if (tabId === activeId) find(tabId)?.answerPrompt(promptId, kinds, choice)
  }

  // The saved choices changed: each tab's requests they now decide are
  // answered, and the rest redrawn.
  function settlePrompts() {
    for (const tab of tabs) tab.settlePrompts()
    sync()
  }

  // Whether sign-ins in the window are offered to be saved (see src/tab.js).
  const savesPasswords = () => profile.settings.savePasswords && !isPrivate
  // Which of a form's addresses and cards are offered to be saved.
  const savesAutofill = () => ({ address: profile.settings.autofillAddresses && !isPrivate, card: profile.settings.autofillCards && !isPrivate })

  // The list under the field someone is in (src/fill.html): the site's saved
  // logins (`kind` 'login', for src/page.js), or the saved addresses or
  // cards ('address', 'card', for src/forms.js), then Manage…. In a view of
  // its own like the suggestions; the page keeps focus, and main handles the
  // keys. `fillList` is the list on show, or null: { kind, tab, frame, site,
  // at, request, needsPassword, items, selected }, `at` being where its field
  // is. A click on it takes focus from the page, which closes it, so it lasts
  // until it has faded.
  let fillView = null
  let fillList = null
  let fillFading = null
  let fillHide = null
  let fillGeneration = 0

  function fillItems(kind, site) {
    const { settings } = profile
    if (kind === 'login') return settings.fillPasswords ? passwords.forSite(profile.passwords, site).map(({ id, username }) => ({ id, title: username || 'No username', detail: '' })) : []
    if (kind === 'address') return settings.autofillAddresses ? profile.autofill.addresses.map((address) => ({ id: address.id, ...autofill.describeAddress(address) })) : []
    // A card number goes only into a secure page.
    return settings.autofillCards && autofill.secureSite(site) ? profile.autofill.cards.map((card) => ({ id: card.id, ...autofill.describeCard(card) })) : []
  }
  const MANAGE = { login: 'Manage passwords…', address: 'Manage addresses…', card: 'Manage cards…' }

  function showFillList(kind, tab, frame, site, { request, x, top: fieldTop, y, width, needsPassword = false }) {
    const items = fillItems(kind, site)
    // Nothing to list leaves another kind's list for the same click. A field
    // that is both a login's and an address's (an email, in a sign-in of two
    // steps) keeps its logins, which src/page.js asks for first.
    const at = `${x},${fieldTop}`
    if (!items.length) return (fillList?.kind === kind || fillList?.tab !== tab) && hideFillList()
    if (kind !== 'login' && fillList?.kind === 'login' && fillList.tab === tab && fillList.at === at) return
    if (tab.id !== activeId || tab.error || popupOpen || !win.isFocused()) return hideFillList()
    if (!fillView) {
      fillView = new WebContentsView({ webPreferences: { preload: PRELOAD, session: ses } })
      fillView.setBackgroundColor('#00000000')
      fillView.setVisible(false)
      windowsByPopup.set(fillView.webContents, { controls, name: 'fill' })
      // The first list is sent before the page can hear it; send it again.
      fillView.webContents.on('did-finish-load', sendFillList)
      fillView.webContents.loadFile(path.join(__dirname, 'fill.html'))
    }
    clearTimeout(fillHide)
    fillFading = null
    items.push({ id: 'manage', title: MANAGE[kind], detail: '' })
    fillList = { kind, tab, frame, site, at, request, needsPassword, items, selected: -1 }
    fillGeneration++
    const bounds = win.getContentBounds()
    const listWidth = Math.min(Math.max(Math.round(width * tab.zoom), kind === 'login' ? FILL_WIDTH : FILL_WIDE), bounds.width)
    const height = FILL_HEADER + Math.min(items.length, FILL_ROWS) * SUGGESTION_ROW + FILL_MANAGE_GAP + SUGGESTIONS_PAD * 2
    // Above the field when only there it fits; else below, moved up to fit.
    const below = pageTop + Math.round(y * tab.zoom) + 4
    const above = pageTop + Math.round(fieldTop * tab.zoom) - 4 - height
    const top = below + height > bounds.height && above >= pageTop ? above : Math.max(pageTop, Math.min(below, bounds.height - height))
    fillView.setBounds({
      // The page's own left edge, which a framed page has in from the window's.
      x: Math.max(0, Math.min(tab.view.getBounds().x + Math.round(x * tab.zoom), bounds.width - listWidth)),
      y: top,
      width: listWidth,
      height: Math.max(1, Math.min(height, bounds.height - top)),
    })
    if (!fillView.getVisible()) win.contentView.addChildView(fillView)
    fillView.setVisible(true)
    sendFillList()
  }
  function sendFillList() {
    if (!fillList) return
    const { kind, items, site } = fillList
    const header = kind === 'login' ? passwords.label(site) : kind === 'address' ? 'Addresses' : 'Cards'
    fillView.webContents.send('fill-show', { kind, items, header, generation: fillGeneration })
  }

  // `left` is the page's field losing focus, which a click on the list does
  // too, so that click still counts while the list fades.
  function hideFillList(left = false) {
    if (!left) fillFading = null
    if (!fillList) return
    fillFading = left ? fillList : null
    fillList = null
    fillView.webContents.send('fill-hide')
    clearTimeout(fillHide)
    fillHide = setTimeout(() => {
      fillFading = null
      if (win.isDestroyed()) return
      const hadFocus = fillView.webContents.isFocused()
      fillView.setVisible(false)
      const tab = active()
      if (hadFocus && tab) show(tab)
    }, SUGGESTIONS_FADE)
  }

  function hideFillListOf(tab) {
    if ((fillList ?? fillFading)?.tab === tab) hideFillList()
  }

  // Whether the list took the key.
  function fillListKey(key) {
    if (!fillList) return false
    const count = fillList.items.length
    if (key === 'Escape') {
      hideFillList()
      return true
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      fillList.selected = key === 'ArrowDown' ? (fillList.selected + 1) % count : fillList.selected < 1 ? count - 1 : fillList.selected - 1
      fillView.webContents.send('fill-select', fillList.selected)
      return true
    }
    if (key !== 'Enter' || fillList.selected < 0) return false
    pickFill(fillList.items[fillList.selected].id, fillGeneration)
    return true
  }

  // Fills the one picked, only into the very page that asked: the frame must
  // still be there and on that site, and it checks again itself. Manage…
  // opens Settings.
  async function pickFill(id, generation) {
    const list = fillList || fillFading
    if (!list || generation !== fillGeneration || !list.items.some((item) => item.id === id)) return
    hideFillList()
    if (id === 'manage') return openPopup('settings', list.kind === 'login' ? 'passwords' : 'autofill')
    const { tab, frame, site, request } = list
    const still = () => !tab.page.isDestroyed() && !frame.isDestroyed() && frame === tab.page.mainFrame && frame.origin === site
    if (!still()) return
    if (list.kind === 'login') {
      const login = passwords.forSite(profile.passwords, site).find((each) => each.id === id)
      if (!login) return
      // A field for the name alone (the first step of two) gets just that.
      const password = list.needsPassword ? decrypt(login.secret) : null
      if (list.needsPassword && password === null) {
        dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t read this password', detail: 'The Keychain didn’t unlock it. You can remove it in Settings and save it again.' }).catch(() => {})
        return
      }
      tab.page.focus()
      frame.send('login-fill', { request, site, username: login.username, password })
      return
    }
    if (list.kind === 'address') {
      const address = profile.autofill.addresses.find((each) => each.id === id)
      if (!address) return
      tab.page.focus()
      frame.send('autofill-fill', { request, site, values: autofill.addressValues(address) })
      return
    }
    const find = () => profile.autofill.cards.find((each) => each.id === id)
    const card = find()
    if (!card || !autofill.secureSite(site)) return
    if (profile.settings.autofillCardTouchID && systemPreferences.canPromptTouchID?.()) {
      try {
        await systemPreferences.promptTouchID(`fill your ${card.brand} card ending in ${card.last4} on ${passwords.label(site)}`)
      } catch {
        return
      }
      // The page may have gone on meanwhile.
      if (win.isDestroyed() || !still() || !find() || tab.id !== activeId) return
    }
    const number = decrypt(find().secret)
    if (number === null) {
      dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t read this card', detail: 'The Keychain didn’t unlock its number. You can remove it in Settings and add it again.' }).catch(() => {})
      return
    }
    tab.page.focus()
    frame.send('autofill-fill', { request, site, values: autofill.cardValues(find(), number) })
  }

  // Screen sharing. The tab's request waiting in the picker (src/share.html):
  // { id, tab, site, audio, callback, frames, sources, shown }, `audio` being
  // whether it wants sound too, `frames` the frames that may have asked (none
  // if the page did itself), `shown`
  // the tabs last sent to the picker, as text, and `sources` the windows and screens, null until listed. One
  // at a time, for the tab on show; others are refused, as is one while another
  // popup is open. Closing the picker, however that comes about, refuses it.
  let share = null
  function askShare(contents, site, { mediaTypes = [], isMainFrame, requestingUrl }, callback) {
    const tab = tabOf(contents)
    if (!tab) return false
    if (!profile.settings.screenSharing || share || popupOpen || tab.id !== activeId) {
      callback(false)
      return true
    }
    const asked = share = {
      id: nextShareId++,
      tab, site, callback,
      audio: mediaTypes.includes('audio'),
      frames: isMainFrame ? [] : ownFrames(contents).filter((frame) => frame.url === requestingUrl).map((frame) => frame.frameToken),
      allowed: canCaptureScreen(),
      sources: null,
    }
    openPopup('share')
    const listed = asked.allowed
      ? desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 340, height: 212 }, fetchWindowIcons: true })
      : Promise.resolve([])
    listed.catch(() => []).then((sources) => {
      if (share !== asked) return
      asked.sources = shareStore.sourceRows(sources)
      popups.share.webContents.send('share-changed', shareState())
    })
    return true
  }
  const dropShare = () => {
    if (!share) return
    const { callback } = share
    share = null
    callback(false)
  }
  // The tabs a share can be of: those of the windows on the same session (so
  // never across profiles, or in and out of private windows), but for the one
  // asking, which would show itself.
  const shareTabs = () => [...openWindows].filter((c) => c.session === ses).flatMap((c) => c.shareableTabs()).filter((tab) => tab !== share?.tab)
  const shareRows = () => shareTabs().map(({ id, pageId, title, url, favicon }) => ({ id, page: `${pageId} ${url}`, name: title || url, icon: favicon }))
  // A tab changed somewhere, which the picker follows.
  function shareTabsChanged() {
    if (!share) return
    const shown = JSON.stringify(shareRows())
    if (shown === share.shown) return
    share.shown = shown
    popups.share?.webContents.send('share-changed', shareState())
  }
  const shareState = () => share && {
    id: share.id,
    site: permissions.label(share.site),
    audio: share.audio,
    allowed: share.allowed,
    tabs: shareRows(),
    windows: share.sources && share.sources.windows,
    screens: share.sources && share.sources.screens,
  }
  // Shares what was picked. A tab is picked as the page the picker showed
  // (`page`): one that moved on meanwhile isn't it. A window or screen is looked
  // for again, as they may have gone while the picker was open; by id, since a
  // window's title can change all the time. What has gone is taken off the
  // picker, to choose again. A later choice replaces one still being looked for.
  // A frame that asked and has gone can't be given anything; all Electron says
  // of it is its address, so any with that one that has gone refuses it.
  async function chooseShare(kind, id, audio, page) {
    if (!share) return
    const asked = share
    const { tab, site, callback, audio: wantsAudio, frames } = asked
    const choice = asked.choice = {}
    let streams = null
    if (kind === 'tabs') {
      const picked = shareTabs().find((each) => each.id === id)
      if (picked && !shareRows().some((row) => row.id === id && row.page === page)) return shareTabsChanged()
      const frame = picked?.page.mainFrame
      if (frame && !frame.isDestroyed()) streams = shareStore.tabStreams(frame, wantsAudio && audio === true)
    } else if (kind === 'windows' || kind === 'screens') {
      const now = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => [])
      if (share !== asked || asked.choice !== choice) return
      const source = asked.sources?.[kind].find((each) => each.id === id)
      if (source && !now.some((each) => each.id === id)) {
        asked.sources = shareStore.stillThere(asked.sources, now)
        return popups.share?.webContents.send('share-changed', shareState())
      }
      if (source) streams = shareStore.sourceStreams(source)
    }
    const own = new Set(ownFrames(tab.page).map((frame) => frame.frameToken))
    if (!streams || !frames.every((token) => own.has(token))) return closePopup()
    share = null
    closePopup()
    grantShare(tab.page, site, callback, streams)
  }

  // Sign-in prompts, on the tab whose page asks (see askSignIn in
  // src/tab.js), which main has checked is one of this window's.
  function askSignIn(contents, request, callback) {
    tabOf(contents).askSignIn(request, callback)
  }

  // The toolbar answers only the active tab's prompt.
  function answerSignIn(tabId, promptId, credentials) {
    if (tabId === activeId) find(tabId)?.answerSignIn(promptId, credentials)
  }

  function navigate(input) {
    const tab = active()
    if (!tab || !input.trim()) return
    hideSuggestions()
    tab.started = true
    // Gone somewhere on purpose, even before its new tab page has loaded.
    tab.newTabPage = false
    show(tab)
    tab.page.loadURL(destination(input, profile.settings)).catch(() => {})
  }

  // Pops up a right-click menu of items from src/menus.js, at `at` ({ x, y },
  // in the window) or the pointer; `run` gets each chosen item's command and
  // arg. Shortcuts are only shown, since the application menu already answers
  // them.
  function popup(items, run, at) {
    if (!items.length || win.isDestroyed()) return
    Menu.buildFromTemplate(items.map((item) => (item.menuItem || (item.type === 'separator' ? item : {
      label: item.label,
      enabled: item.enabled ?? true,
      accelerator: item.accelerator || undefined,
      registerAccelerator: false,
      click: () => item.command && run(item.command, item.arg),
    })))).popup({ window: win, ...(at && { x: Math.round(at.x), y: Math.round(at.y) }) })
  }

  // The right-click menu for a page, or (isPage false) for a text field in
  // the toolbar or Settings, which only gets the editing items.
  function showPageMenu(contents, params, isPage = true) {
    const items = pageMenu(params, {
      isPage,
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      engineName: engineOf(profile.settings.searchEngine).name,
      askWhereToSave: askWhereToSave(ses, profile),
      keys: Object.fromEntries(['reload', 'back', 'forward', 'print', 'pictureInPicture'].map((command) => [command, profile.settings[`shortcuts.${command}`]])),
      inSubframe: Boolean(params.frame && params.frame !== contents.mainFrame),
      isPrivate,
      extensionItems: isPage && !isPrivate && tabOf(contents) ? profile.extensions.getContextMenuItems(contents, params) : [],
    })
    popup(items, (command, arg) => {
      if (contents.isDestroyed()) return
      // New tabs go right after the page's tab (or the active one).
      const from = tabOf(contents) || active()
      const index = from ? tabs.indexOf(from) + 1 : tabs.length
      switch (command) {
        // Like ⌘-click: in the background unless Settings says to switch.
        // The page the link is on is the referrer, under that frame's policy.
        case 'openInNewTab': return addTab({
          url: arg,
          referrer: { url: params.frameURL || params.pageURL, policy: params.referrerPolicy?.policy || 'default' },
          index,
          background: !profile.settings.switchToNewTabs,
        })
        case 'search': return addTab({ url: searchUrl(arg, profile.settings.searchEngine), index })
        // Through will-download, so the Downloads setting applies.
        case 'download': return contents.downloadURL(arg)
        case 'copyText': return clipboard.writeText(arg)
        case 'copyImage': return contents.copyImageAt(params.x, params.y)
        case 'replaceMisspelling': return contents.replaceMisspelling(arg)
        case 'addToDictionary': return contents.session.addWordToSpellCheckerDictionary(arg)
        case 'back': return contents.navigationHistory.goBack()
        case 'forward': return contents.navigationHistory.goForward()
        case 'reload': return contents.reload()
        case 'print': return print(contents)
        case 'inspect': return contents.inspectElement(params.x, params.y)
        // The video right-clicked, in its frame.
        case 'pictureInPicture': return tabOf(contents)?.enterPictureInPicture({ frame: params.frame, at: { x: params.x, y: params.y } })
        case 'leavePictureInPicture': return tabOf(contents)?.leavePictureInPicture()
        // undo, redo, cut, copy, paste, selectAll
        default: return contents[command]()
      }
    })
  }

  // Split View: the active tab beside a new one, or, in split view, its
  // tabs one at a time again.
  function toggleSplit() {
    if (inSplit(activeId)) closeSplit()
    else openSplit(null)
  }

  // Shows tab `id` beside the active one (see splitWith), or a new tab
  // (null) right after it, and makes it the active one. The new tab is blank
  // whatever new tabs open, so its pane lists the tabs to pick from.
  function openSplit(id) {
    const current = active()
    if (!current || id === activeId || (id !== null && !find(id))) return
    // The active tab's pane, to split the way it is longer.
    const pane = paneTabs() ? current.view.getBounds() : null
    if (id === null ? splitFull(split, activeId) : !splitWith(split, activeId, id, pane)) return
    const other = id === null ? addTab({ index: tabs.indexOf(current) + 1, background: true }) : find(id)
    split = splitWith(split, activeId, other.id, pane)
    activate(other.id)
  }

  // Its tabs stay, the active one on show.
  function closeSplit() {
    if (!split) return
    split = null
    sync()
  }

  // Takes tab `id` out of the split, which ends once one tab is left.
  function leaveSplit(id) {
    const rest = splitWithout(split, id)
    split = typeof rest === 'object' ? rest : null
  }

  // Remove from Split View: the rest of the split stays, and if the tab was
  // the active one, a tab beside it takes over.
  function removeFromSplit(id) {
    if (!inSplit(id)) return
    const next = id === activeId ? afterClose(splitIds(split), activeId, id) : null
    leaveSplit(id)
    if (next !== null) activate(next)
    else sync()
  }

  // A tab picked in the blank pane of a new split view goes there instead,
  // and the blank tab closes, never to be reopened.
  function pickForSplit(blankId, id) {
    const blank = find(blankId)
    if (!blank || blank.started || blankId !== activeId || !inSplit(blankId) || inSplit(id) || !find(id)) return
    split = splitSwap(split, blankId, id)
    activate(id)
    if (blank.page.isDestroyed()) removeTab(blank)
    else blank.page.close()
  }

  // The divider after pane `index` of the group at `path` (see splitLayout)
  // dragged to `at` across the window, or that group made even (null).
  function resizeSplit(path, index, at) {
    if (!paneTabs()) return
    split = splitResize(split, path, index, at, area, SPLIT_GAP, SPLIT_MIN)
    hideFillList()
    layout()
    if (!isPrivate) sessionChanged()
  }

  // Dragging a tab over the pages splits them. While a tab is dragged from
  // the strip, a transparent view (src/drop.html) lies over everything
  // under the toolbar's rows to take the drag, as the pages would. It asks
  // where the tab would go as it moves (dropPreview), and drops it there
  // (dropTabAt). `draggedTab` is the tab, kept after the drag ends, as the
  // drop and the end come from different pages in no set order. `dropView`
  // is made on the first drag (declared with the layout, which places it).
  let draggedTab = null
  function dragTab(id) {
    if (id !== null) {
      if (!find(id) || active()?.fullScreen === 'on') return
      draggedTab = id
      if (!dropView) {
        dropView = new WebContentsView({ webPreferences: { preload: PRELOAD, session: ses } })
        dropView.setBackgroundColor('#00000000')
        windowsByPopup.set(dropView.webContents, { controls, name: 'drop' })
        dropView.webContents.loadFile(path.join(__dirname, 'drop.html'))
      }
      dropView.setBounds(below)
      // Re-adding moves it over the pages.
      win.contentView.addChildView(dropView)
      dropView.setVisible(true)
    } else if (dropView?.getVisible()) {
      dropView.setVisible(false)
      dropView.webContents.send('drop-clear')
    }
  }

  // Where the dragged tab would land at `point` in the drop view: the split
  // that would make, and the tab's place in it, or null.
  function dropAt(point) {
    const tab = find(draggedTab)
    if (!tab || !active() || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null
    const shown = paneTabs() ? splitLayout(split, area, SPLIT_GAP, SPLIT_MIN).panes : [{ id: activeId, ...area }]
    const drop = splitDrop(shown, { x: point.x + below.x, y: point.y + below.y }, Boolean(paneTabs()))
    const next = drop && splitDropped(paneTabs() ? split : null, activeId, tab.id, drop)
    return next && { next, rect: splitLayout(next, area, SPLIT_GAP, SPLIT_MIN).panes.find((pane) => pane.id === tab.id) }
  }

  // The rect, in the drop view, the tab would fill, or null.
  function dropPreview(point) {
    const found = dropAt(point)
    if (!found) return null
    const { x, y, width, height } = found.rect
    return { x: x - below.x, y: y - below.y, width, height }
  }

  // Null, with no point, puts the drop view away.
  function dropTabAt(point) {
    const found = dropAt(point)
    dragTab(null)
    if (!found) return
    split = found.next
    activate(draggedTab)
  }

  // The sidebar's edge can move only while the sidebar shows, and in a
  // window wide enough for it to be more than the rail (narrower, its edge
  // is not there to drag).
  const sidebarResizable = () => tabsPlace(profile.settings) === 'side' && active()?.fullScreen !== 'on' &&
    win.getContentBounds().width >= SIDEBAR.fullFrom
  // How wide the sidebar shows in this window, at most, and as saved.
  const sidebarFits = () => sidebarShowing(SIDEBAR.most, win.getContentBounds().width)
  const savedSidebarShows = () => sidebarShowing(profile.settings.sidebarWidth, win.getContentBounds().width)

  // The sidebar's edge dragged to `x` in the window: the sidebar follows it
  // in this window (see sidebarWidth), only as wide as it can show, and
  // with `done`, on release, that is saved as the setting, for every window.
  // `x` null resets it to the default.
  function resizeSidebar(x, done) {
    if (!sidebarResizable()) { sidebarDragged = null; return layout() }
    const width = x === null ? SIDEBAR.standard : sidebarWidth(Math.min(x, sidebarFits()))
    hideFillList()
    if (!done) { sidebarDragged = width; layout(); return }
    sidebarDragged = null
    // Let go where it already was, as when dragged against the window's
    // limit, it keeps the width saved, which other windows may show wider.
    if (x !== null && width === savedSidebarShows()) return layout()
    saveSidebar(width)
  }

  // ← or → on the sidebar's edge (`direction` -1 or 1), `big` with ⇧; at the
  // window's limit it stays, keeping the width saved, as above.
  function nudgeSidebar(direction, big) {
    if (!sidebarResizable()) return
    const width = Math.min(sidebarNudged(savedSidebarShows(), direction, big ? SIDEBAR_BIG_STEP : SIDEBAR_STEP), sidebarFits())
    if (width === savedSidebarShows()) return
    hideFillList()
    saveSidebar(width)
  }

  // Saving lays out every window (see settingsChanged); a failed save puts
  // this one back.
  function saveSidebar(width) {
    if (width !== profile.settings.sidebarWidth && changeSetting(profile, 'sidebarWidth', width)) {
      dialog.showMessageBox({ type: 'warning', message: 'Couldn’t save settings' }).catch(() => {})
    }
    layout()
  }

  function toggleMute(id) {
    find(id)?.toggleMute()
  }

  // A copy of the tab right after it, with its back/forward history (see
  // copy in src/tab.js).
  function duplicateTab(id) {
    const tab = find(id)
    if (tab) addTab({ ...tab.copy(), index: tabs.indexOf(tab) + 1 })
  }

  // The kept tab comes to the front first, so closing the others never
  // shows one of them on the way.
  function closeOtherTabs(id) {
    const tab = find(id)
    if (!tab) return
    activate(id)
    for (const other of tabs.filter((each) => each !== tab)) closeTab(other.id)
  }

  function closeTabsToRight(id) {
    const index = tabs.indexOf(find(id))
    if (index === -1) return
    if (index < tabs.indexOf(active())) activate(id)
    for (const other of tabs.slice(index + 1)) closeTab(other.id)
  }

  // The right-click menu for a tab in the strip. Tabs are looked up again
  // on click, as they may have changed while the menu was open.
  function showTabMenu(id) {
    const tab = find(id)
    if (!tab) return
    const keys = Object.fromEntries(['reload', 'duplicateTab', 'muteTab', 'splitView', 'leaveSplit', 'closeTab', 'closeOtherTabs', 'closeTabsToRight']
      .map((command) => [command, profile.settings[`shortcuts.${command}`]]))
    const count = inSplit(id) ? splitIds(split).length : 0
    const full = splitFull(split, activeId)
    popup(tabMenu({ index: tabs.indexOf(tab), count: tabs.length, started: tab.started, muted: tab.audio() === 'muted', split: count, full, active: id === activeId, keys }), (command) => {
      if (!find(id)) return
      switch (command) {
        // Beside the active tab, or, for the active tab itself, a new one.
        case 'split': return openSplit(id === activeId ? null : id)
        case 'unsplit': return inSplit(id) && closeSplit()
        case 'leaveSplit': return removeFromSplit(id)
        case 'reload': return tab.reload()
        case 'duplicate': return duplicateTab(id)
        case 'mute': return toggleMute(id)
        case 'close': return closeTab(id)
        case 'closeOthers': return closeOtherTabs(id)
        case 'closeToRight': return closeTabsToRight(id)
      }
    })
  }

  // The toolbar's ad blocking button, for the tab it showed. Each choice
  // reloads the page, for its ads to come or go; other tabs on the site
  // change at their next load.
  function showAdsMenu(id, at) {
    const tab = find(id)
    const ads = tab && !tab.error && tab.ads(tab.url)
    if (!ads) return
    const site = permissions.originOf(tab.url)
    popup(adsMenu({ ads, label: permissions.label(site) }), (command) => {
      // The tab may have closed or moved on while the menu was open.
      if (!find(id) || permissions.originOf(tab.url) !== site) return
      if (command === 'settings') return openPopup('settings', 'privacy')
      tab.adsOnce = command === 'stopOnce' ? site : null
      // Unsaved, a choice still holds until Lit quits.
      if (command === 'stopSite') permissionStore.choose(site, ['ads'], 'allow')
      if (command === 'resume' && tab.ads(tab.url) === 'site') permissionStore.choose(site, ['ads'], null)
      tab.reload()
      sync()
    }, at)
  }

  // The right-click menu of an extension's toolbar button.
  function showExtensionMenu(id, at) {
    const extension = !isPrivate && ses.extensions.getExtension(id)
    if (!extension) return
    const options = extensionStore.optionsUrl(extension)
    const panel = profile.extensionHost.hasSidePanel(id) ? (controls.sidePanelOpen(id) ? 'close' : 'open') : null
    popup(extensionMenu({ name: extensionStore.describe(extension).name, options: Boolean(options), sidePanel: panel }), (command) => {
      if (command === 'sidePanel') return controls.toggleSidePanel(id)
      if (command === 'store') return newTab(`${extensionStore.STORE_URL}detail/${id}`)
      if (command === 'options' && options) return newTab(options)
      if (command === 'manage') return openPopup('settings', 'extensions')
      if (command === 'remove') return removeExtension(win, profile, id)
    }, at)
  }

  // The toolbar's profile button: every profile, and managing them.
  function showProfileMenu({ x, y }) {
    if (win.isDestroyed()) return
    Menu.buildFromTemplate(profileItems(profile)).popup({ window: win, x: Math.round(x), y: Math.round(y) })
  }

  // The Settings, History, Downloads, Bookmarks and screen sharing popups
  // and the command palette (src/settings.html, src/history.html,
  // src/downloads.html, src/bookmarks.html, src/share.html,
  // src/palette.html): each is made on first use, then hidden and shown; one is open at a time.
  // While a shortcut is being recorded in Settings, key presses go to it
  // instead of the menu, so ⌘T records ⌘T rather than opening a tab.
  function popupView(name) {
    if (popups[name]) return popups[name]
    const view = new WebContentsView({ webPreferences: { preload: PRELOAD, session: ses } })
    view.setBackgroundColor('#00000000')
    windowsByPopup.set(view.webContents, { controls, name })
    if (name === 'settings') {
      view.webContents.on('before-input-event', (event, input) => {
        if (!recording || input.type !== 'keyDown') return
        event.preventDefault()
        const plain = !input.control && !input.alt && !input.shift && !input.meta
        if (input.key === 'Escape') view.webContents.send('shortcut-pressed', { cancel: true })
        else if (plain && (input.code === 'Backspace' || input.code === 'Delete')) view.webContents.send('shortcut-pressed', { accelerator: '' })
        else {
          const accelerator = shortcuts.fromInput(input, keyboardLayout)
          if (accelerator) view.webContents.send('shortcut-pressed', { accelerator })
        }
      })
    }
    // Their text fields get the editing right-click menu.
    view.webContents.on('context-menu', (_event, params) => showPageMenu(view.webContents, params, false))
    view.webContents.loadFile(path.join(__dirname, `${name}.html`))
    popups[name] = view
    return view
  }

  // Opening one popup over another swaps them; focus still goes back to
  // where it was before the first.
  // `section` is the Settings section to show, if not the one shown last.
  function openPopup(name, section) {
    hideSuggestions()
    hideFillList()
    const view = popupView(name)
    if (!popupOpen) toolbarHadFocus = win.webContents.isFocused()
    else if (popupOpen !== name) {
      popups[popupOpen].setVisible(false)
      recording = false
      dropShare()
    }
    popupOpen = name
    settingsSection = section
    win.contentView.addChildView(view)
    layout()
    view.setVisible(true)
    view.webContents.focus()
    view.webContents.send(`${name}-open`, name === 'bookmarks' ? bookmarksState() : popupState(name, controls))
  }

  // Popups have no exit animation, so they just hide. Focus goes back
  // where it was: the toolbar (its settings button, or the address bar)
  // keeps its own focused element, otherwise the page gets it.
  // `focus` is false when the active page has gone, and whatever comes next
  // takes it.
  function closePopup(focus = true) {
    if (!popupOpen) return
    popups[popupOpen].setVisible(false)
    popupOpen = null
    recording = false
    dropShare()
    if (!focus) return
    if (toolbarHadFocus) return win.webContents.focus()
    const tab = active()
    if (tab) show(tab)
  }

  // Address bar suggestions (src/suggestions.html), in a view of their own
  // sized to the list and laid over the page just under the address field,
  // since the toolbar's page ends above the tabs. The toolbar keeps focus
  // and handles the keys; the view only draws the list and reports a click.
  // A click arrives while the list fades out (the toolbar closes it on
  // losing focus to the click), so the list is kept until it is hidden.
  let suggestionsView = null
  let suggestions = []
  // What was typed for them, which the list marks in each.
  let suggestionsText = ''
  let suggestionsOpen = false
  let suggestionsHide = null
  // Counts each list shown; a click names the list it was on, so a click
  // on a list that has since changed opens nothing.
  let suggestionsGeneration = 0

  function showSuggestions(items, text, { x, y, width }) {
    if (!suggestionsView) {
      suggestionsView = new WebContentsView({ webPreferences: { preload: PRELOAD, session: ses } })
      suggestionsView.setBackgroundColor('#00000000')
      suggestionsView.setVisible(false)
      windowsByPopup.set(suggestionsView.webContents, { controls, name: 'suggestions' })
      // The first list is sent before the page can hear it; send it again.
      suggestionsView.webContents.on('did-finish-load', () => {
        if (suggestionsOpen) suggestionsView.webContents.send('suggestions-show', { items: suggestions, text: suggestionsText, generation: suggestionsGeneration })
      })
      suggestionsView.webContents.loadFile(path.join(__dirname, 'suggestions.html'))
    }
    clearTimeout(suggestionsHide)
    suggestions = items
    suggestionsText = text
    const { width: windowWidth, height: windowHeight } = win.getContentBounds()
    const left = Math.max(0, Math.min(Math.round(x), windowWidth - 1))
    const top = Math.max(0, Math.round(y))
    suggestionsView.setBounds({
      x: left,
      y: top,
      width: Math.max(1, Math.min(Math.round(width), windowWidth - left)),
      height: Math.max(1, Math.min(items.length * SUGGESTION_ROW + SUGGESTIONS_PAD * 2, windowHeight - top)),
    })
    // Re-adding moves it over the tabs.
    if (!suggestionsView.getVisible()) win.contentView.addChildView(suggestionsView)
    suggestionsView.setVisible(true)
    suggestionsOpen = true
    suggestionsGeneration++
    suggestionsView.webContents.send('suggestions-show', { items, text, generation: suggestionsGeneration })
  }

  // `blur` is the toolbar closing the list as the address field loses
  // focus, which a click on the list does too, so that click still counts
  // while the list fades. Any other close (Escape, a tab switch, opening a
  // page) ends clicks on it at once.
  function hideSuggestions(blur = false) {
    if (!blur) suggestionsGeneration++
    if (!suggestionsOpen) return
    suggestionsOpen = false
    suggestionsView.webContents.send('suggestions-hide')
    clearTimeout(suggestionsHide)
    suggestionsHide = setTimeout(() => {
      suggestions = []
      if (win.isDestroyed()) return
      // A click on the list's edge leaves focus on it; give it back.
      const hadFocus = suggestionsView.webContents.isFocused()
      suggestionsView.setVisible(false)
      const tab = active()
      if (hadFocus && tab) show(tab)
    }, SUGGESTIONS_FADE)
  }

  // What to list under the field at `rect` ({ x, y, width }, in the
  // window) for what is typed: the quick search sites a half-typed
  // shortcut could be ({ kind: 'site', id, name, alias, icon, shortcut },
  // `shortcut` being `!yt`), else
  // bookmarks and pages from history ({ url, title, bookmarked }; only
  // bookmarks in a private window). Answers with the items shown.
  function suggest(text, rect) {
    const fits = rect && ['x', 'y', 'width'].every((key) => Number.isFinite(rect[key]))
    const ok = fits && !popupOpen && typeof text === 'string' && text.length <= 2048
    const sites = ok && profile.settings.quickSearch
      ? quickSearch.complete(text, profile.settings.quickSearchPrefix).map((site) => ({ kind: 'site', ...site, shortcut: profile.settings.quickSearchPrefix + site.alias }))
      : []
    const items = sites.length ? sites : ok && profile.settings.addressSuggestions ? historyStore.suggestWithBookmarks(bookmarkStore.pages(profile.bookmarks), isPrivate ? [] : profile.visited, text) : []
    if (items.length) showSuggestions(items, text, rect)
    else hideSuggestions()
    return items
  }

  function pickSuggestion(index, generation) {
    const item = generation === suggestionsGeneration && suggestions[index]
    if (!item) return
    hideSuggestions()
    // A site goes back to the address field as its chip, to type a search.
    if (item.kind === 'site') {
      win.webContents.focus()
      win.webContents.send('quick-search-pick', { id: item.id, alias: item.alias })
    } else navigate(item.url)
  }

  // Bookmarks. The popup shows one of two things at `at` ({ x, y } in the
  // window): { kind: 'list', folderId | ids }, what is in a folder or the
  // bookmarks that don't fit the bar; or { kind: 'form', id, folder, values
  // }, to edit one (`id` null to add it) or to say it was just added. The
  // same form, with `tile` set, edits the new tab's shortcuts.
  let bookmarksView = null

  function bookmarksState() {
    const view = bookmarksView
    if (!view) return null
    if (view.kind === 'list') {
      const folder = view.folderId && bookmarkStore.get(profile.bookmarks, view.folderId)
      const items = folder ? folder.items : profile.bookmarks.filter((item) => view.ids?.includes(item.id))
      return { kind: 'list', at: view.at, folderId: folder ? folder.id : null, title: folder ? folder.title : 'More bookmarks', items }
    }
    const { kind, at, id, folder, heading, values, tile = false } = view
    const folders = tile ? [] : bookmarkStore.folders(profile.bookmarks).map(({ id, title }) => ({ id, title }))
    return { kind, at, id, folder, tile, heading, values, folders }
  }

  function openBookmarks(view) {
    bookmarksView = view
    openPopup('bookmarks')
  }

  // Where the form goes when the pointer didn't say: under the star.
  const underStar = () => ({ x: win.getContentBounds().width, y: BAR_HEIGHT })

  function editBookmark(id, at = underStar(), heading) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item) return
    const folder = bookmarkStore.isFolder(item)
    openBookmarks({
      kind: 'form', at, id, folder, heading: heading || (folder ? 'Rename folder' : 'Edit bookmark'),
      values: { title: item.title, url: item.url, folderId: bookmarkStore.folderOf(profile.bookmarks, id) },
    })
  }

  // The star or ⌘D: bookmarks the page at the end of the bar and offers to
  // change its name or folder; a page already bookmarked just opens that.
  function bookmarkPage() {
    const tab = active()
    const url = tab?.started && !tab.signInPage() ? bookmarkStore.address(tab.url) : null
    if (!url) return
    const existing = bookmarkStore.pages(profile.bookmarks).find((item) => item.url === url)
    if (existing) return editBookmark(existing.id)
    const item = bookmarkStore.page({ title: tab.title || url, url })
    if (!changeBookmarks(profile, win, bookmarkStore.add(profile.bookmarks, item))) return
    addIcon(profile, url, tab.favicon, ses)
    editBookmark(item.id, undefined, 'Bookmark added')
  }

  function newBookmark(folder, at) {
    const tab = active()
    const url = !folder && tab?.started ? bookmarkStore.address(tab.url) : null
    openBookmarks({
      kind: 'form', at, id: null, folder, heading: folder ? 'Add folder' : 'Add page',
      values: { title: url ? tab.title : '', url: url || '', folderId: null },
    })
  }

  // Done in the form. Answers { error }, or closes it.
  function saveBookmark(values) {
    const view = bookmarksView
    if (popupOpen !== 'bookmarks' || view?.kind !== 'form') return {}
    if (view.tile) return saveTile(view, values)
    const title = String(values?.title ?? '').trim().slice(0, 1024)
    const folderId = values?.folderId || null
    let next
    let url
    // Removed in another window while it was edited here.
    if (view.id && !bookmarkStore.get(profile.bookmarks, view.id)) return { error: `This ${view.folder ? 'folder' : 'bookmark'} was removed.` }
    if (view.folder) {
      if (!title) return { error: 'Give the folder a name.' }
      next = view.id ? bookmarkStore.update(profile.bookmarks, view.id, { title }) : bookmarkStore.add(profile.bookmarks, bookmarkStore.folder(title))
    } else {
      url = bookmarkStore.address(values?.url)
      if (!url) return { error: 'Enter a web address.' }
      const old = view.id && bookmarkStore.get(profile.bookmarks, view.id)
      const target = bookmarkStore.folders(profile.bookmarks).some((each) => each.id === folderId) ? folderId : null
      if (!old) next = bookmarkStore.add(profile.bookmarks, bookmarkStore.page({ title, url }), target)
      else {
        // Another address is another site's icon.
        next = bookmarkStore.update(profile.bookmarks, old.id, { title, url, icon: url === old.url ? old.icon : '' })
        if (target !== bookmarkStore.folderOf(profile.bookmarks, old.id)) next = bookmarkStore.move(next, old.id, target)
      }
    }
    if (!setBookmarks(profile, next)) return { error: 'Couldn’t save bookmarks.' }
    if (url) for (const tab of tabs) if (tab.url === url) addIcon(profile, url, tab.favicon, ses)
    closePopup()
    return {}
  }

  // The new tab's shortcuts (src/tiles.js), edited in the bookmark form
  // without its folder, which opens at `at`.
  const getTile = (id) => profile.tiles.find((item) => item.id === id)

  // Private windows don't show them, so they don't change them either.
  function addTile(at) {
    if (isPrivate || profile.tiles.length >= tileStore.MAX) return
    openBookmarks({ kind: 'form', tile: true, at, id: null, folder: false, heading: 'Add shortcut', values: { title: '', url: '' } })
  }

  function editTile(id, at) {
    const item = !isPrivate && getTile(id)
    if (item) openBookmarks({ kind: 'form', tile: true, at, id, folder: false, heading: 'Edit shortcut', values: { title: item.title, url: item.url } })
  }

  // One address gets one shortcut; a site can have several, one per page
  // (github.com/me, github.com/work).
  function saveTile(view, values) {
    const title = String(values?.title ?? '').trim().slice(0, 1024)
    const url = bookmarkStore.address(values?.url)
    if (!url) return { error: 'Enter a web address.' }
    const old = view.id && getTile(view.id)
    if (view.id && !old) return { error: 'This shortcut was removed.' }
    if (profile.tiles.some((item) => item.url === url && item.id !== view.id)) return { error: 'There’s a shortcut to this address already.' }
    if (!old && profile.tiles.length >= tileStore.MAX) return { error: `There’s room for ${tileStore.MAX} shortcuts.` }
    const item = old || bookmarkStore.page({ title, url })
    // Another address is another site's icon.
    const next = old ? bookmarkStore.update(profile.tiles, old.id, { title, url, icon: url === old.url ? old.icon : '' }) : [...profile.tiles, item]
    if (!setTiles(profile, next)) return { error: 'Couldn’t save shortcuts.' }
    // Without one it keeps its letter.
    findTileIcon(profile, item.id, ses, tabs).catch(() => {})
    closePopup()
    return {}
  }

  function openTile(id, newTab) {
    const item = getTile(id)
    if (!item) return
    if (newTab) openInTabs([item.url])
    else navigate(item.url)
  }

  // The menu opens at `at`, and Edit's form at `formAt`.
  function showTileMenu(id, at, formAt) {
    const item = getTile(id)
    if (!item) return
    popup(tileMenu(), (command) => {
      switch (command) {
        case 'openInNewTab': return openTile(id, true)
        case 'openInNewWindow': return createWindow({ profile, url: item.url })
        case 'openInPrivateWindow': return createWindow({ profile, url: item.url, isPrivate: true })
        case 'copyAddress': return clipboard.writeText(item.url)
        case 'edit': return editTile(id, formAt)
        case 'delete': return changeTiles(profile, win, profile.tiles.filter((each) => each.id !== id))
        case 'hide': return changeSetting(profile, 'newTabShortcuts', false)
      }
    }, at)
  }

  // A folder with pages in it asks first, as it takes them with it.
  function deleteBookmark(id) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item) return
    if (bookmarkStore.isFolder(item) && item.items.length) {
      const count = item.items.length
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Delete', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: `Delete “${item.title}”?`,
        detail: count === 1 ? 'The bookmark in it is deleted too.' : `The ${count} bookmarks in it are deleted too.`,
      })
      if (choice !== 0) return
    }
    changeBookmarks(profile, win, bookmarkStore.remove(profile.bookmarks, id))
  }

  function openBookmark(id, newTab) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item || bookmarkStore.isFolder(item)) return
    closePopup()
    if (newTab) openInTabs([item.url])
    else navigate(item.url)
  }

  // New tabs next to the current one, in order, like ⌘-clicked links.
  function openInTabs(urls) {
    const index = active() ? tabs.indexOf(active()) + 1 : tabs.length
    urls.forEach((url, i) => addTab({ url, index: index + i, background: i > 0 || !profile.settings.switchToNewTabs }))
  }

  function showBookmarkMenu(id, at) {
    const item = id === null ? null : bookmarkStore.get(profile.bookmarks, id)
    if (id !== null && !item) return
    const folder = Boolean(item && bookmarkStore.isFolder(item))
    popup(bookmarkMenu({ kind: item && (folder ? 'folder' : 'page'), count: folder ? item.items.length : 0, key: profile.settings['shortcuts.bookmarkBar'] }), (command) => {
      switch (command) {
        case 'openInNewTab': return openBookmark(id, true)
        case 'openInNewWindow': return createWindow({ profile, url: item.url })
        case 'openInPrivateWindow': return createWindow({ profile, url: item.url, isPrivate: true })
        case 'openAll': closePopup(); return openInTabs(item.items.map((each) => each.url))
        case 'copyAddress': return clipboard.writeText(item.url)
        case 'edit': return editBookmark(id, at)
        case 'delete': return deleteBookmark(id)
        case 'addPage': return newBookmark(false, at)
        case 'addFolder': return newBookmark(true, at)
        case 'hideBar': closePopup(); return toggleBookmarkBar(profile)
      }
    })
  }

  // A page picked in History opens in the current tab, or with ⌘ in a
  // background tab next to it, leaving History open.
  function openFromHistory(url, background) {
    if (background) {
      const current = active()
      return addTab({ url, background: true, index: current ? tabs.indexOf(current) + 1 : tabs.length })
    }
    closePopup()
    navigate(url)
  }

  // Every page the window has besides its toolbar, to wait for as they close.
  const pages = () => [...tabs.map((tab) => tab.page), ...Object.values(popups).map((view) => view.webContents), suggestionsView?.webContents, fillView?.webContents, dropView?.webContents]

  // What each tab gets of its window (see src/tab.js).
  const host = {
    profile,
    isPrivate,
    permissionStore,
    isNewTabPage,
    mediaPages,
    has: (tab) => !win.isDestroyed() && tabs.includes(tab),
    isActive: (tab) => tab.id === activeId,
    isShown: (tab) => shownTabs().includes(tab),
    inSight: (tab) => sightTabs().includes(tab),
    runInFrame,
    indexOf: (tab) => tabs.indexOf(tab),
    addTab,
    removeTab,
    sync,
    show,
    reveal,
    mayTakeFocus: () => win.isFocused() && !win.webContents.isFocused(),
    focusToolbar(message) {
      win.webContents.focus()
      win.webContents.send(message)
    },
    newView(webContents) {
      const view = new WebContentsView(webContents
        ? { webContents, webPreferences: PAGE_PREFERENCES }
        : { webPreferences: { ...PAGE_PREFERENCES, session: ses, devTools: !isPrivate } })
      // Extensions see each page as a tab (chrome.tabs), until it closes.
      if (!isPrivate) {
        profile.extensions.addTab(view.webContents, win)
        const tabId = view.webContents.id
        view.webContents.once('destroyed', () => profile.extensionRequests.tabClosed(tabId))
      }
      return view
    },
    addView(view) {
      view.setVisible(false)
      win.contentView.addChildView(view)
      // Re-adding a view moves it to the top, so popups stay over new tabs.
      for (const overlay of Object.values(popups)) win.contentView.addChildView(overlay)
      layout()
    },
    removeView: (view) => win.contentView.removeChildView(view),
    // In split view, clicking another page makes it the active one; the
    // click gives it focus itself. The pages move for its prompts once the
    // click is done (see heldTop).
    pagePressed(tab) {
      if (tab.id === activeId || !paneTabs()?.includes(tab)) return
      heldTop = { tab, top: pageTop }
      activate(tab.id, false)
    },
    pageReleased(tab) {
      if (heldTop?.tab === tab) releaseHeldTop()
    },
    // A right-click's menu takes the release of the click (see heldTop).
    contextMenu(page, params) {
      releaseHeldTop()
      showPageMenu(page, params)
    },
    popup,
    fillListKey,
    hideFillListOf,
    pageEnteredFullScreen(tab) {
      fullScreenState = fullScreen.pageEntered(fullScreenState, tab.id)
    },
    pageLeftFullScreen: pageFullScreenDone,
    closePopup,
    asksToShare: (tab) => share?.tab === tab,
    zoomOf,
    ownZoom,
    changeZoom,
    recordVisit: (url, title) => recordVisit(profile, url, title),
    takeBack: (visit) => takeBack(profile, visit),
    retitle: (url, title) => setVisited(profile, historyStore.retitle(profile.visited, url, title)),
    addIcons(url, favicon) {
      addIcon(profile, url, favicon, ses)
      addTileIcon(profile, url, favicon, ses)
    },
    savesPasswords,
    savesAutofill,
    encrypt,
    decrypt,
    setPasswords: (next) => setPasswords(profile, next),
    setAutofill: (next) => setAutofill(profile, next),
    warn(message, detail) {
      if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', message, detail }).catch(() => {})
    },
    confirmLeave: () => dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Leave', 'Stay'],
      defaultId: 0,
      cancelId: 1,
      message: 'Leave this page?',
      detail: 'Changes you made may not be saved.',
    }) === 0,
    cancelQuit() {
      quitting = false
    },
  }

  const controls = {
    win,
    key,
    profile,
    isPrivate,
    session: ses,
    pages,
    newTab: (atEnd) => newTab(undefined, atEnd),
    // A link from another app, in a new tab over any popup.
    openLink(url) {
      closePopup()
      newTab(url)
    },
    closeTab: (id = activeId, focus = true) => closeTab(id, focus),
    // Before another tab, or last (null).
    moveTab: (id, beforeId) => arrange(moved(ids(), id, beforeId)),
    // One place left (-1) or right (1).
    nudgeTab: (id, direction) => arrange(nudged(ids(), id, direction)),
    reopenTab(history, index) {
      closePopup()
      addTab({ history, index: reopenIndex(index, tabs.length) })
    },
    activate,
    // Every tab but the active one, for the command palette.
    otherTabs: () => tabs.filter((tab) => tab.id !== activeId).map((tab) => ({ id: tab.id, title: tab.title, url: tab.pageUrl() })),
    navigate,
    focusAddress,
    step: (delta) => activate(step(ids(), activeId, delta)),
    byNumber: (number) => activate(byNumber(ids(), number)),
    // The active page, for back, forward and its developer tools.
    page: () => (active()?.started && !active().page.isDestroyed() ? active().page : null),
    // See togglePictureInPicture outside createWindow.
    togglePictureInPicture: () => active()?.togglePictureInPicture() ?? false,
    leavePictureInPicture: () => Promise.all(tabs.map((tab) => tab.leavePictureInPicture())),
    // Whether it failed, so there is nothing of it to print.
    failed: () => Boolean(active()?.error),
    reload: (ignoreCache) => active()?.reload(ignoreCache),
    stop: () => active()?.stop(),
    stepPage: (delta, newTab) => active()?.stepPage(delta, newTab),
    showStepMenu: (delta, at) => active()?.showStepMenu(delta, at),
    // The page came back while its error page or sign-in prompt had focus,
    // or asks to sign in again already.
    focusPage: () => { const tab = active(); if (tab?.started && !tab.error && !popupOpen && !tab.page.isDestroyed()) show(tab) },
    // Zoom acts on the active tab's page, once it has an address.
    // No zoom while an error shows in its place.
    zoomBy: (direction) => { const tab = active(); if (tab?.started && !tab.error) tab.zoomBy(direction) },
    resetZoom: () => { const tab = active(); if (tab?.started && !tab.error) tab.zoomBy(0) },
    // Every tab's zoom again, or only those on `site`.
    applyZoom(site) {
      for (const tab of tabs) {
        const url = tab.pageUrl()
        if (url && (!site || zoom.siteOf(url) === site)) tab.setZoom(zoomOf(url))
      }
      sync()
    },
    isActive: (id) => id === activeId,
    savesPasswords,
    savesAutofill,
    askPermission,
    pickFill,
    // A message from src/page.js or src/forms.js in the tab whose top frame
    // sent it, now on `site`.
    pageMessage(contents, frame, site, message, value) {
      const tab = tabOf(contents)
      if (!tab) return
      // A login field came into focus, or left it: the list of logins under
      // it. The same for an address or card form's field.
      if (message === 'field') showFillList('login', tab, frame, site, value)
      else if (message === 'left') { if (fillList?.tab === tab && fillList.kind === 'login') hideFillList(true) }
      else if (message === 'autofill-field') showFillList(value.group, tab, frame, site, value)
      else if (message === 'autofill-left') { if (fillList?.tab === tab && fillList.kind !== 'login') hideFillList(true) }
      else if (message === 'autofill-submitted') tab.autofillSubmitted(site, value)
      else tab.loginMessage(message, site, value)
    },
    focusActive: () => { const tab = active(); if (tab) show(tab) },
    askShare,
    shareState,
    shareTabsChanged,
    chooseShare,
    isSharing: (id) => Boolean(share) && share.id === id,
    // Not sleeping ones, whose page is closed: a tab is shared as it shows.
    shareableTabs: () => tabs.filter((tab) => tab.started && !tab.error && tab.url && !tab.page.isDestroyed()),
    // A page in the tab, or a frame in it, was edited by hand.
    pageEdited(contents) {
      const tab = tabOf(contents)
      if (tab) tab.edited = true
    },
    askSignIn,
    answerSignIn,
    hasTab: (contents) => Boolean(tabOf(contents)),
    // Whether a frame started the page's current navigation.
    startedByFrame: (contents) => Boolean(tabOf(contents)?.startedByFrame),
    answerPrompt,
    settlePrompts,
    // Find in page, in the active tab.
    openFind: (forward) => active()?.openFind(forward),
    findText: (text) => active()?.findText(text),
    findAgain: (forward) => active()?.findAgain(forward),
    closeFind: () => active()?.closeFind(),
    openPopup,
    closePopup,
    popupOpen: () => popupOpen,
    settingsSection: () => settingsSection,
    profileChanged() { sendProfile(); sync() },
    showProfileMenu,
    showAdsMenu,
    showExtensionMenu,
    // For electron-chrome-extensions (see setUpExtensions): the tab showing
    // `page` made active or closed by an extension, its place among the
    // tabs, and a tab it opens, answering its page.
    selectPage(page) {
      const tab = tabOf(page)
      if (tab && tab.id !== activeId) activate(tab.id)
    },
    closePage(page) {
      const tab = tabOf(page)
      if (tab) closeTab(tab.id)
    },
    indexOfPage: (page) => tabs.findIndex((tab) => tab.page === page),
    pageAt: (index) => tabs[index]?.page,
    // chrome.tabs.duplicate and move, and search.query in a tab.
    duplicatePage(page) {
      const tab = tabOf(page)
      return tab ? addTab({ ...tab.copy(), index: tabs.indexOf(tab) + 1 }).page : null
    },
    // The pages' tabs together at `index` among the rest (-1 for the end), in
    // the order given, as chrome.tabs.move places them.
    movePages(pages, index) {
      const moving = pages.map((page) => tabOf(page)?.id).filter((id) => id !== undefined)
      const rest = ids().filter((id) => !moving.includes(id))
      const at = index >= 0 && index < rest.length ? index : rest.length
      arrange([...rest.slice(0, at), ...moving, ...rest.slice(at)])
    },
    navigatePage(page, url) {
      const tab = tabOf(page)
      if (!tab) return
      tab.started = true
      tab.newTabPage = false
      if (tab.id === activeId) show(tab)
      tab.page.loadURL(url).catch(() => {})
    },
    // An extension's button, clicked by its shortcut or action.openPopup.
    clickExtension: (id) => win.webContents.send('extension-click', id),
    // For a tab not on show, the panel opens once it is.
    openSidePanel(id, page) {
      if (page && page !== active()?.page) waitingPanels.set(page, id)
      else setSidePanel(id, panelUrl(id))
    },
    closeSidePanel: (id) => { if (sidePanel?.id === id) setSidePanel(null) },
    toggleSidePanel: (id) => setSidePanel(sidePanel?.id === id ? null : id, sidePanel?.id === id ? null : panelUrl(id)),
    sidePanelOpen: (id) => sidePanel?.id === id,
    refreshSidePanel,
    openForExtension({ url, active = true, index }) {
      if (active) closePopup()
      return addTab({ url: url || newTabUrl(), newTabPage: !url && Boolean(newTabUrl()), background: !active, index: Number.isInteger(index) && index >= 0 && index <= tabs.length ? index : tabs.length }).page
    },
    activePage: () => active()?.page,
    // An extension was added, updated or removed: Settings lists them.
    extensionsChanged() {
      popups.settings?.webContents.send('settings-changed', settingsState(profile))
    },
    // Whether ad blocking leaves the page in `contents` alone, if it is one
    // of this window's tabs: at `url`, the page it shows or is opening.
    sparesAds(contents, url) {
      const ads = tabOf(contents)?.ads(url)
      return ads === 'site' || ads === 'once'
    },
    openFromHistory,
    suggest,
    selectSuggestion: (index) => { if (suggestionsOpen) suggestionsView.webContents.send('suggestions-select', index) },
    hideSuggestions: (blur) => hideSuggestions(blur),
    pickSuggestion,
    showTabMenu,
    bookmarkPage,
    openBookmark,
    showBookmarkMenu,
    saveBookmark,
    bookmarksState,
    listBookmarks: (view) => openBookmarks({ kind: 'list', ...view }),
    moveBookmark: (id, folderId, beforeId) => changeBookmarks(profile, win, bookmarkStore.move(profile.bookmarks, id, folderId, beforeId)),
    // The form's Delete.
    removeBookmark() {
      const { id, tile } = bookmarksView ?? {}
      closePopup()
      if (id && tile) changeTiles(profile, win, profile.tiles.filter((item) => item.id !== id))
      else if (id) deleteBookmark(id)
    },
    addTile,
    openTile,
    showTileMenu,
    moveTile: (id, beforeId) => changeTiles(profile, win, bookmarkStore.move(profile.tiles, id, null, beforeId)),
    tilesChanged: () => sendTiles(),
    // The bar can come or go with the change, moving the page. A list follows
    // the change, and closes once nothing is left to list; a form keeps what
    // is typed in it.
    bookmarksChanged() {
      sync()
      sendBookmarks()
      if (popupOpen !== 'bookmarks' || bookmarksView.kind !== 'list') return
      const gone = bookmarksView.folderId && !bookmarkStore.get(profile.bookmarks, bookmarksView.folderId)
      const state = bookmarksState()
      if (gone || (!bookmarksView.folderId && !state.items.length)) closePopup()
      else popups.bookmarks.webContents.send('bookmarks-changed', state)
    },
    duplicateTab: () => duplicateTab(activeId),
    toggleMute: (id = activeId) => toggleMute(id),
    closeOtherTabs: () => closeOtherTabs(activeId),
    closeTabsToRight: () => closeTabsToRight(activeId),
    toggleSplit,
    removeFromSplit: () => removeFromSplit(activeId),
    resizeSplit,
    dragTab,
    dropPreview,
    dropTabAt,
    resizeSidebar,
    nudgeSidebar,
    pickForSplit,
    setRecording: (on, keys) => {
      recording = on
      keyboardLayout = on && keys && typeof keys === 'object' ? keys : {}
    },
    settingsChanged() {
      if (!profile.settings.savePasswords) {
        for (const tab of tabs) tab.forgetLogin()
      }
      for (const tab of tabs) tab.forgetAutofill(savesAutofill())
      if (fillList && !fillItems(fillList.kind, fillList.site).length) hideFillList()
      sendShortcuts()
      sync()
      sendQuickSearch()
      sendBackground()
      sendBookmarks()
      sendTiles()
      // Sharing turned off refuses what is being asked.
      if (share && !profile.settings.screenSharing) closePopup()
      popups.settings?.webContents.send('settings-changed', settingsState(profile))
      controls.historyChanged()
    },
    // History removed `url` (or everything, without one): tabs drop their
    // visits to it, and their pages still loading are not recorded.
    forgetVisits(url) {
      for (const tab of tabs) tab.forgetVisits(url)
    },
    // Save history was turned off: drop what each tab kept to reopen.
    forgetTabHistories() {
      for (const tab of tabs) tab.forgetHistory()
    },
    // Records the pages still loading, as Lit quits.
    settleAll: () => { for (const tab of tabs) tab.settle() },
    sleepIdle,
    // Whether a tab is on a page rather than a new tab, so the window is
    // worth reopening. A new tab is on the search box, or still on the page
    // it opened on (the New tabs open address or an extension's new tab
    // page), however that page redirects or routes itself (see newTabPage in
    // src/tab.js).
    hasPages: () => !isPrivate && tabs.some((tab) => tab.sessionHistory() && !tab.newTabPage),
    // What reopening this window at the next launch needs (see src/session.js).
    snapshot: () => (tabs.length && !isPrivate ? closedWindow(tabs.map((tab) => tab.sessionHistory()), Math.max(tabs.indexOf(active()), 0)) : null),
    historyChanged() {
      if (popupOpen === 'history') popups.history.webContents.send('history-changed', historyState(profile))
    },
    downloadsChanged() {
      sendDownloads()
      if (popupOpen === 'downloads') popups.downloads.webContents.send('downloads-changed', downloadsState(ses))
    },
  }
  windowsByToolbar.set(win.webContents, controls)
  openWindows.add(controls)

  win.on('resize', () => { hideFillList(); layout() })
  // Another app or window comes to the front.
  win.on('blur', () => { hideFillList(); releaseHeldTop() })
  // Where the window is, and which window was in front, come back next
  // launch; a private window changes none of that.
  const changed = () => { if (!isPrivate) sessionChanged() }
  for (const change of ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(change, changed)
  win.on('enter-full-screen', () => { fullScreenState = fullScreen.windowEntered(fullScreenState) })
  win.on('leave-full-screen', () => {
    const { state, reenter } = fullScreen.windowLeft(fullScreenState, find(fullScreenState.page)?.fullScreen === 'on')
    fullScreenState = state
    if (reenter) win.setFullScreen(true)
    else active()?.leaveFullScreen()
    // Electron tells a page that left that it has only as its view changes
    // size, and not while the window is still changing; so change it now.
    const view = active()?.view
    if (!view) return
    const bounds = view.getBounds()
    view.setBounds({ ...bounds, height: Math.max(bounds.height - 1, 0) })
    setTimeout(() => { if (!win.isDestroyed()) layout() }, 50)
  })
  win.on('focus', () => {
    openWindows.delete(controls)
    openWindows.add(controls)
    profileUsed(profile, isPrivate)
    changed()
  })
  win.webContents.on('context-menu', (_event, params) => showPageMenu(win.webContents, params, false))
  // A window closed with tabs still in it (⇧⌘W, the close button) can be
  // reopened whole. A window closed by its last tab was remembered in
  // removeTab. Its tabs are read while it is still there, and remembered
  // only once it is really gone, in case the close is cancelled.
  let closingWindow = null
  win.on('close', () => {
    if (isPrivate) return
    const histories = tabs.map((tab) => (tab.started ? tab.saveHistory() : null))
    closingWindow = histories.length ? closedWindow(histories, Math.max(tabs.indexOf(active()), 0)) : null
  })
  // The toolbar asks for the tabs once it has loaded (and again if reloaded).
  // What was sent before the toolbar loaded never reached it.
  win.webContents.on('did-finish-load', () => { sentSidebar = null; sentBackground = undefined; layout(); sync(); sendShortcuts(); sendQuickSearch(); sendBackground(); sendBookmarks(); sendTiles(); sendDownloads(); sendProfile() })
  win.on('closed', () => {
    openWindows.delete(controls)
    dropShare()
    changed()
    if (closingWindow) rememberClosed(profile, closingWindow)
    // Its own pages too, read before they close.
    const open = pages()
    for (const tab of tabs.splice(0)) tab.closeWithWindow()
    for (const view of Object.values(popups)) view.webContents.close()
    clearTimeout(suggestionsHide)
    suggestionsView?.webContents.close()
    clearTimeout(fillHide)
    fillView?.webContents.close()
    dropView?.webContents.close()
    sidePanel?.view.webContents.close()
    if (isPrivate) {
      dropDownloads(ses)
      forgetSession(ses, open)
    }
  })

  // The toolbar draws a private window a little differently.
  win.loadFile(path.join(__dirname, 'index.html'), isPrivate ? { query: { private: '1' } } : {})
  if (maximized) win.maximize()
  if (startsFullScreen) win.setFullScreen(true)
  if (restored.length) {
    for (const history of restored) addTab(history ? { history, background: true } : { background: true })
    const kept = cleanSplit(restoredSplit, tabs.length)
    if (kept) split = mapPanes(kept, (index) => tabs[index].id)
    activate(tabs[Math.min(activeIndex, tabs.length - 1)].id)
  } else if (url) addTab({ url })
  else newTab()
  return controls
}

// Scripts run in a frame of a page, in isolated world `world`, through its
// preload (see 'run-isolated' in src/page.js), which a tab's host offers
// as runInFrame. Each is answered by its id; a frame that doesn't answer
// within FRAME_ANSWER_MS (gone, or not loaded yet) answers null.
const FRAME_ANSWER_MS = 1000
const frameAsks = new Map()
let nextFrameAsk = 1
function runInFrame(frame, world, code, gesture = false) {
  return new Promise((resolve) => {
    const id = nextFrameAsk++
    const done = (answer) => {
      clearTimeout(timer)
      frameAsks.delete(id)
      resolve(answer)
    }
    const timer = setTimeout(() => done(null), FRAME_ANSWER_MS)
    frameAsks.set(id, { frame, done })
    try {
      frame.send('run-isolated', id, world, code, gesture)
    } catch {
      done(null)
    }
  })
}

// Menu actions go to the focused window, which Electron passes to `click`.
const controlsOf = (win) => (win && !win.isDestroyed() ? windowsByToolbar.get(win.webContents) : undefined)
// Opens the system print dialog for a page. Cancelling it is not a failure
// worth reporting; anything else is logged.
function print(page) {
  page.print({}, (printed, reason) => {
    if (!printed && reason && !/cancel/i.test(reason)) console.error(`Print failed: ${reason}`)
  })
}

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
ipcMain.handle('extensions-remove', fromSettings((c, id) => (typeof id === 'string' ? removeExtension(c.win, c.profile, id) : settingsState(c.profile))))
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
ipcMain.on('run-isolated-answer', (event, id, answer) => {
  const asked = frameAsks.get(id)
  if (asked && event.senderFrame && asked.frame.processId === event.senderFrame.processId && asked.frame.routingId === event.senderFrame.routingId) asked.done(answer)
})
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
// Import from Chrome: what there is, and importing it into the window's profile.
ipcMain.handle('chrome-sources', fromSettings((c) => chromeSources(c.profile)))
ipcMain.handle('chrome-import', fromSettings((c, choice) => importFromChrome(c.profile, choice)))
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
  downloads.splice(0, downloads.length, ...downloads.filter((download) => !cleared.includes(download)))
  downloadsChanged(true)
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
