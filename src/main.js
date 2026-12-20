// Lit's main process: its profiles and what they share, the windows open,
// the session reopened at launch, and settings as they change, wired to the
// modules that do the rest. Each window (src/window.js) has a toolbar on top
// (src/index.html, the window's own page) and one Chromium WebContentsView
// per tab below it, whose page src/tab.js looks after. Find in page lives in
// the toolbar; each tab keeps its own search (src/find.js). A site asking for
// the camera, location and the like, or to open another app, gets a prompt
// in the toolbar, below the address row (src/permissions.js), and so does the
// offer to save a password just used (src/passwords.js; src/page.js watches
// pages for them). A server or proxy asking for a username and password gets
// one there too (src/signin.js). The toolbar also draws the page shown in
// place of one that failed to load or crashed (src/errors.js), while that
// tab's view is hidden.
// A private window (⇧⌘N) browses in an in-memory session of its own and
// keeps nothing once it closes (see src/sessions.js), except the bookmarks
// someone adds in it. Every window belongs to one profile (see openProfile),
// whose saved data src/profile-data.js keeps.
// Each profile's Chrome extensions are set up in src/profile-extensions.js,
// sites' permission requests answered in src/permission-requests.js,
// downloads followed in src/download-list.js, the application menu built in
// src/app-menu.js, and messages from Lit's pages answered in src/messages.js.
// Coding agents drive Lit through src/agents.js, and people chat with them
// in each window's agent sidebar (src/chat-panel.js).
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, nativeTheme, session, shell, webContents } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const { quiet } = require('./quiet')
const { webAddress } = require('./url')
const { remember, keepNewest, sidebarToggle } = require('./tabs')
const settingsStore = require('./settings')
const theme = require('./theme')
const historyStore = require('./history')
const bookmarkStore = require('./bookmarks')
const tileStore = require('./tiles')
const sessionStore = require('./session')
const shortcuts = require('./shortcuts')
const zoom = require('./zoom')
const permissions = require('./permissions')
const passwords = require('./passwords')
const autofill = require('./autofill')
const signIn = require('./signin')
const profileStore = require('./profiles')
const commandStore = require('./commands')
const quickSearch = require('./quicksearch')
const { createAdblock } = require('./adblock')
const background = require('./background')
const extensionStore = require('./extensions')
// Required before Lit is ready, as electron-chrome-extensions registers its
// crx: scheme (the toolbar's extension icons) then.
const { createProfileExtensions } = require('./profile-extensions')
const { createPermissionRequests } = require('./permission-requests')
const { createDownloadList } = require('./download-list')
const { createSessions } = require('./sessions')
const { createProfileData } = require('./profile-data')
const { createDefaultBrowser } = require('./default-browser')
const { createBrowserImport } = require('./browser-import')
const { createSiteCookies } = require('./site-cookies')
const { createWindows, PRELOAD } = require('./window')
const { createAppMenu } = require('./app-menu')
const { registerMessages } = require('./messages')
const { createQuestions } = require('./questions')
const { createAgents } = require('./agents')
const { createAgentSetup } = require('./agent-setup')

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
// - quickSearch: its quick search sites, as changed and added (see
//   src/quicksearch.js).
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
  const files = Object.fromEntries(['settings', 'zoom', 'permissions', 'passwords', 'autofill', 'history', 'bookmarks', 'tiles', 'quick-search', 'extension-shortcuts'].map((file) => [file, path.join(folder, `${file}.json`)]))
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
    quickSearch: quickSearch.load(files['quick-search']),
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
// The profile's windows the person browses in, newest last, for what comes
// to Lit from outside a window: not private ones, nor an agent's own while
// it works there (see src/agents.js). One whose sidebar agent browses is
// still theirs.
const browsingWindowsOf = (profile) => windowsOf(profile).filter((controls) => !controls.isPrivate && !controls.hasAgents())
// Settings every profile shares: Keyboard Shortcuts, and those marked
// `shared` in src/settings.js.
const shared = () => profiles[0].settings

// Native theme applies to the whole app. Lit's own pages also receive the
// shared accent, which their preload paints using the theme.css tokens.
const LIT_PAGES = `${pathToFileURL(__dirname).href}/`
const accentStyle = () => theme.accentStyle(profiles[0]?.settings.accentColor)
let sentAccent = ''
function applyTheme() {
  nativeTheme.themeSource = shared().theme
  if (shared().accentColor === sentAccent) return
  sentAccent = shared().accentColor
  const style = accentStyle()
  for (const page of webContents.getAllWebContents()) {
    if (!page.isDestroyed() && page.getURL().startsWith(LIT_PAGES)) page.send('accent', style)
  }
}
ipcMain.on('accent', (event) => { event.returnValue = accentStyle() })
// For web pages, in plain colors (see solidAccent).
const pageAccent = () => theme.solidAccent(profiles[0]?.settings.accentColor, nativeTheme.shouldUseDarkColors)

// A window's color shows before its page draws, and while it resizes.
const windowColor = (isPrivate) => theme.windowColor(nativeTheme.shouldUseDarkColors, isPrivate)
nativeTheme.on('updated', () => {
  for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowColor(controlsOf(win)?.isPrivate))
})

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
  const controls = browsingWindowsOf(profile).at(-1)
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
    backgroundColor: windowColor(),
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

// This run's downloads (src/download-list.js), which every window hears of.
const { downloadsOf, downloadsSummary, downloadsState, downloadsChanged, removeDownloads, askWhereToSave, trackDownload, downloadForExtension, dropDownloads } = createDownloadList({
  isPrivate: (ses) => isPrivateSession(ses),
  changed: () => { for (const controls of openWindows) controls.downloadsChanged() },
})

// Each profile's session, and each private window's (src/sessions.js).
const { setUpSession, privateSession, forgetSession, applyDoNotTrack, sessionsOf, isPrivateSession } = createSessions({
  onPermissionRequest, onPermissionCheck, onDisplayMedia, onAppRedirect, trackDownload,
  adblock: () => adblock,
})

// What each profile saves of what is done in it (src/profile-data.js).
const { saveVisited, setVisited, recordVisit, takeBack, setBookmarks, setTiles, setPasswords, setAutofill, setQuickSearch, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon } = createProfileData({ windowsOf })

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
    // them has a page or pin: windows of nothing but unpinned new tabs aren't worth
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
  snooze: () => c.snoozeState(),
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
  return { sections: settingsStore.SECTIONS, values: settings, labels, previews, sitePermissions: permissions.list(sitePermissions), passwords: passwords.list(profile.passwords), autofill: autofill.list(profile.autofill), extensions: extensionsOf(profile), quickSearchSites: quickSearch.forSettings(profile.quickSearch), profileId: profile.id, profiles: profileList.profiles, profileColors: profileStore.COLORS, defaultBrowser: defaultBrowser(), ...(error && { error }) }
}

// Whether Lit is the default browser (src/default-browser.js).
const { defaultBrowser, checkDefaultBrowser, makeDefaultBrowser, noteDefaultBrowser } = createDefaultBrowser({
  changed: () => { for (const controls of openWindows) controls.settingsChanged() },
})

// Import from other browsers (src/browser-import.js).
const { importSources, importFrom, openDiskAccess } = createBrowserImport({ settingsState, setPasswords, setBookmarks, setVisited })

// Links and files other apps open in Lit. Those that arrive before Lit is
// ready, as when one launches it, wait in `waitingLinks`; null once ready.
let waitingLinks = []
function openExternalLink(url) {
  if (waitingLinks) return waitingLinks.push(url)
  // In the profile used last, and never in a private window.
  const controls = browsingWindowsOf(currentProfile).at(-1)
  if (!controls || currentProfile.settings.externalLinks === 'window') return createWindow({ url })
  if (controls.win.isMinimized()) controls.win.restore()
  controls.win.focus()
  controls.openLink(url)
}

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
  const normal = focused?.isPrivate ? browsingWindowsOf(profile).at(-1) : focused
  const target = [...openWindows].find((c) => c.key === entry.windowKey) || normal
  if (!target) return createWindow({ profile, tabs: [entry.history], pinnedCount: entry.pinned ? 1 : 0 })
  if (target !== focused) {
    if (target.win.isMinimized()) target.win.restore()
    target.win.focus()
  }
  target.reopenTab(entry.history, entry.index, entry.pinned)
}

// After a change: rebuild the menu for new shortcuts, and tell every window.
function applySettings() {
  Menu.setApplicationMenu(buildMenu())
  applyTheme()
  agents.enable(shared().allowAgents)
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

// The agent sidebar's agents on this Mac (src/agent-setup.js).
const agentSetup = createAgentSetup({ folder: () => app.getPath('userData'), openPath: (file) => shell.openPath(file) })

// How an agent's harness runs Lit's MCP bridge (src/agent-bridge.js): on
// Lit's own binary in Node mode, the bridge being in the app's Resources
// (see package.json's extraResources) or, from source, beside this file.
function agentBridge() {
  const script = app.isPackaged ? path.join(process.resourcesPath, 'agent-bridge.js') : path.join(__dirname, 'agent-bridge.js')
  return { command: process.execPath, args: [script] }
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
  isQuitting: () => quitting,
  cancelQuit: () => { quitting = false },
  profileItems: (current) => profileItems(current),
  windowColor,
  settingsState, popupState, historyState, backgroundOf, changeSetting, toggleBookmarkBar,
  zoomFor, zoomSite, rememberClosed, sessionChanged,
  privateSession, forgetSession,
  recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords, setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon,
  downloadsSummary, downloadsState, dropDownloads, askWhereToSave,
  extensionNewTab, removeExtension,
  mediaPages, grantShare,
  agentSetup,
  // Made below; asked only once a sidebar's agent runs.
  agents: { openDoor: (options) => agents.openDoor(options) },
  bridge: agentBridge(),
})

// The application menu (src/app-menu.js).
const { buildMenu, profileItems } = createAppMenu({
  appName: () => app.name,
  controlsOf,
  openWindows,
  profiles: () => profiles,
  currentProfile: () => currentProfile,
  picker: () => picker,
  createWindow, newWindow, switchProfile, addProfile, reopenClosed, toggleTabSidebar, toggleBookmarkBar, extensionCommands, runExtensionCommand,
})

// Asks the person whether to let the agent `name` control Lit, and as which
// profile (src/agents.js); answers the profile, or null. Lit comes to the
// front for it, as the agent waits on the answer.
// The question closes once `signal` aborts, as the agent cancels or goes;
// on a Mac only a question on a window can, so it is on the window in
// front, or with none open, on a small one of its own.
async function askAgent(name, signal) {
  const choices = profiles.filter((profile) => !profile.deleted)
  const allow = choices.length > 1 ? choices.map((profile) => `Allow as ${profile.name}`) : ['Allow']
  app.focus({ steal: true })
  // Not on another agent's question (src/questions.js), which can close by
  // itself and take this with it.
  const focused = BrowserWindow.getFocusedWindow()
  const open = focused && (focused === picker || controlsOf(focused)) ? focused : [...openWindows].at(-1)?.win ?? picker
  const parent = open ?? new BrowserWindow({ width: 480, height: 360, title: 'Lit', resizable: false, fullscreenable: false, show: !quiet, backgroundColor: windowColor() })
  const { response } = await dialog.showMessageBox(parent, {
    type: 'question',
    buttons: [...allow, 'Don’t Allow'],
    defaultId: allow.length,
    cancelId: allow.length,
    message: `Let ${name} control Lit?`,
    signal,
    detail: `${name} asks to browse in a Lit window of its own: to open pages, read them, and click and type in them, signed in to sites as ${choices.length > 1 ? 'the profile you pick' : 'you are in Lit'}. It never sees your other tabs, private windows, or saved passwords, addresses and cards. Stop it from its window at any time.`,
  }).finally(() => { if (!open) parent.destroy() })
  return signal.aborted ? null : choices[response] ?? null
}

// Coding agents driving Lit, while Allow agents to control Lit is on.
const agents = createAgents({
  folder: () => app.getPath('userData'),
  profiles: () => profiles,
  ask: askAgent,
  askUser: createQuestions({
    BrowserWindow, preload: PRELOAD, windowColor,
    colorOf: (profile) => profileStore.colorOf(profile.color).value,
  }),
  createWindow: (options) => createWindow(options),
  isOpen: (controls) => openWindows.has(controls),
  version: app.getVersion(),
  warn: (message, detail) => dialog.showMessageBox({ type: 'warning', message, detail }).catch(() => {}),
})

// Cookies, for Settings (src/site-cookies.js).
const { cookiesState, removeCookies } = createSiteCookies({ profileCount: () => profiles.length })

// Messages from Lit's own pages and from web pages (src/messages.js).
registerMessages({
  ipcMain,
  windowsByToolbar, windowsByPopup, openWindows, windowsOf,
  profiles: () => profiles,
  picker: () => picker,
  pickerState, popupState, settingsState, historyState, paletteSearch, runCommand,
  createWindow, switchProfile, addProfile, updateProfile, deleteProfile, changeSetting, chooseBackground, setBackground, choosePermission, forgetClosed, toggleTabSidebar,
  setPasswords, setAutofill, setQuickSearch, setVisited,
  cookiesState, removeCookies,
  removeExtension, setExtensionShortcut, openForProfile,
  downloadsOf, downloadsState, removeDownloads,
  makeDefaultBrowser,
  importSources, importFrom, openDiskAccess,
  stopAgents: (controls) => agents.stopIn(controls),
  pageAccent,
})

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
  applyTheme()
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
  // A session of nothing but unpinned search-box tabs, as Lit saved before it left
  // those out (see saveSession), reopens nothing either.
  if (restored.some(({ tabs, snoozed, pinnedCount }) => pinnedCount || snoozed?.length || tabs.some(Boolean))) for (const saved of restored) createWindow(saved)
  // A link that launched Lit opens in a window of its own, if none reopened.
  else if (!waitingLinks.length) newWindow()
  const links = waitingLinks
  waitingLinks = null
  links.forEach(openExternalLink)
  noteDefaultBrowser()
  agents.enable(shared().allowAgents)
  app.on('did-become-active', checkDefaultBrowser)
  // Like other Mac browsers, Lit keeps running with no windows open;
  // clicking the Dock icon opens a fresh one, or the profile picker.
  // Registered after the first window so a launch-time activate cannot open
  // a second. An agent's question (src/questions.js) isn't one to browse in.
  app.on('activate', () => { if (!openWindows.size && !picker) newWindow() })
})

// The session is saved as the quit begins, before windows start closing.
app.on('before-quit', () => {
  saveSession()
  quitting = true
  for (const controls of openWindows) controls.settleAll()
})
// A save still waiting when Lit quits is written now.
app.on('will-quit', () => {
  for (const profile of profiles) if (profile.historySave) saveVisited(profile)
  agents.enable(false)
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
