// Chrome extensions, per profile: setting up each profile's (in its session),
// keeping them updated, asking before they are added or given more, their
// tabs, windows, keyboard shortcuts and sign-ins, and what Settings shows of
// them; and the unpacked ones, loaded from a folder for people making one.
// `createProfileExtensions` takes what it needs of the rest of Lit as
// callbacks (see src/main.js):
// - windows: the open windows' controls (see createWindow there), and
//   controlsOf, the one of a BrowserWindow; isToolbar, whether a webContents
//   is a window's toolbar.
// - createWindow, setBookmarks, recordVisit, setVisited, reopenClosed: as in
//   main.
// - downloadsOf, removeDownloads, downloadForExtension: the downloads list
//   (src/download-list.js).
// - menuChanged(profile): its extensions' shortcuts changed, for the menu.
// - profileCount: how many profiles there are.
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, dialog, nativeImage, shell, webContents, webFrameMain } = require('electron')
// Required before Lit is ready, as it registers its crx: scheme (the toolbar's
// extension icons) then; main requires this module early for that.
const { ElectronChromeExtensions } = require('electron-chrome-extensions')
const webStore = require('electron-chrome-web-store')
const extensionStore = require('./extensions')
const { createExtensionRequests } = require('./extension-requests')
const { createUserScripts } = require('./extension-scripts')
const extensionHost = require('./extension-host')
const shortcuts = require('./shortcuts')
const settingsStore = require('./settings')
const { searchUrl } = require('./url')

// The chrome.* APIs Lit answers itself, in extensions' pages and workers.
const EXTENSION_APIS_PRELOAD = path.join(__dirname, 'extension-apis.js')

function createProfileExtensions({ windows, controlsOf, isToolbar, createWindow, setBookmarks, recordVisit, setVisited, reopenClosed, downloadsOf, removeDownloads, downloadForExtension, menuChanged, profileCount }) {
  const windowsOf = (profile) => [...windows()].filter((controls) => controls.profile === profile)
  // Those the person can see, newest last; no private window has extensions.
  const browsingWindowsOf = (profile) => windowsOf(profile).filter((controls) => !controls.isPrivate && !controls.isHidden())

  // Chrome extensions: each profile's own, in its session, and never in its
  // private windows (as in Chrome, where Incognito runs none until allowed).
  // electron-chrome-web-store lets the Chrome Web Store add them to the
  // profile's Extensions folder, after asking (confirmInstall), and loads them
  // at launch; Lit updates them (updateExtensions). electron-chrome-extensions
  // gives them the chrome.* APIs Electron lacks, acting on Lit's windows and
  // tabs through the callbacks here; each window tells it of its pages and
  // which is active (newView and sync in createWindow). The toolbar draws
  // their buttons, and Settings lists them. Unpacked ones load after the
  // store's (see loadUnpackedFolders).
  function setUpExtensions(profile) {
    const ses = profile.session
    profile.extensionsPath = path.join(profile.folder, extensionStore.FOLDER)
    profile.approvedInstalls = new Map()
    // The folders loaded unpacked, as saved; why each that didn't load
    // couldn't, by folder; and the id each had when it last loaded, to clear
    // what it kept (its rules and user scripts) when removed while broken.
    profile.unpacked = extensionStore.loadUnpacked(profile.files[extensionStore.UNPACKED_FILE])
    profile.unpackedErrors = new Map()
    profile.unpackedIds = new Map()
    // Anything else that removes an unpacked extension (the Web Store page's
    // Remove, for one whose key gives a listed id) removes it from Lit as
    // Settings does, so it doesn't come back at launch; if Lit can't save
    // that, it stays. Lit's own reload and remove unload it with
    // `unloadExtension`, which keeps its folder listed.
    const extensions = ses.extensions
    profile.unloadExtension = extensions.removeExtension.bind(extensions)
    extensions.removeExtension = (id) => {
      const extension = extensions.getExtension(id)
      if (!extension || !isUnpacked(profile, extension.path) || profile.deleted) return profile.unloadExtension(id)
      if (!saveUnpacked(profile, profile.unpacked.filter((each) => each !== extension.path))) throw new Error('Couldn’t remove the extension.')
      profile.unpackedErrors.delete(extension.path)
      profile.unpackedIds.delete(extension.path)
      profile.unloadExtension(id)
      Promise.all([profile.extensionRequests.forget(id), profile.userScripts.forget(id)]).catch(() => {})
    }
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
      // Asked of each window, as tabs.onCreated comes before the tab holds its page.
      isNewTab: (tabId) => {
        const page = Number.isInteger(tabId) ? webContents.fromId(tabId) : null
        return Boolean(page) && windowsOf(profile).some((controls) => !controls.isPrivate && controls.isBlankPage(page))
      },
      closeTab: (tabId) => { const tab = tabOf(tabId); if (tab) tab.controls.closePage(tab.page) },
      // The profile's window used last, for chrome.tabs.query's currentWindow.
      currentWindowId: () => windowsOf(profile).filter((each) => !each.isPrivate).at(-1)?.win.id,
      isPinned: (tabId) => { const tab = tabOf(tabId); return tab?.controls.isPinnedPage(tab.page) },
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
    const lastWindow = () => browsingWindowsOf(profile).at(-1)
    const downloadsHere = () => downloadsOf(ses)
    // The profile's recently closed tabs and windows as chrome.sessions gives
    // them, the one closed last first.
    const closedSessions = () => [...profile.closed].reverse().map((entry) => {
      const tab = (history, index = 0) => {
        const page = history?.entries?.[history.index] || {}
        return { url: page.url || '', title: page.title || '', sessionId: String(entry.closedId), index, windowId: -1, active: false, pinned: entry.tabs ? index < entry.pinnedCount : Boolean(entry.pinned), highlighted: false, incognito: false, selected: false, discarded: false, autoDiscardable: true, groupId: -1 }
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
          const erased = downloadsOf(ses).filter((download) => ids.includes(download.id))
          if (!erased.length) return
          removeDownloads(erased)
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
        isToolbar: (contents) => isToolbar(contents),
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
      // Their keyboard shortcuts are in the menu (see buildMenu in src/app-menu.js).
      menuChanged(profile)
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
    }).then(() => true, () => { console.error('Couldn’t load extensions.'); return false })
      .then(async (stored) => {
        await loadUnpackedFolders(profile)
        if (stored) updateExtensions(profile)
      })
  }

  // Whether an extension (or its folder) was loaded unpacked: Lit loads
  // only those from outside the profile's Extensions folder.
  const isUnpacked = (profile, folder) => !extensionStore.isInside(folder, profile.extensionsPath)
  const loadedFrom = (profile, folder) => profile.session.extensions.getAllExtensions().find((extension) => extension.path === folder)

  // Loads an unpacked folder, as it is; answers why it couldn't, or null.
  // Its manifest is read first: Lit refuses Manifest V2, and one whose key
  // gives the id of an extension already loaded from elsewhere, which
  // Electron would quietly put in its place.
  async function loadFolder(profile, folder) {
    let manifest
    try {
      manifest = JSON.parse(await fs.promises.readFile(path.join(folder, 'manifest.json'), 'utf8'))
    } catch (error) {
      return error.code === 'ENOENT' ? 'There’s no manifest.json in that folder.' : error.code ? 'Couldn’t read its manifest.json.' : 'Its manifest.json isn’t valid JSON.'
    }
    const problem = extensionStore.unpackedProblem(manifest)
    if (problem) return problem
    const id = extensionStore.idOfKey(manifest.key)
    const other = id && profile.session.extensions.getExtension(id)
    if (other && other.path !== folder) return `It has the same ID as “${extensionStore.describe(other).name}”, which is already added.`
    try {
      const extension = await profile.session.extensions.loadExtension(folder)
      profile.unpackedIds.set(folder, extension.id)
      return null
    } catch (error) {
      // Chromium's reason, without the folder Settings already shows.
      return String(error?.message || '').replace(/^Loading extension at .* failed with: /s, '') || 'Couldn’t load the extension.'
    }
  }

  // Runs `work` once the profile's unpacked changes before it (loading at
  // launch, Load Unpacked, reloading, a confirmed removal) are done, so one
  // can't land in the middle of another. Answers what `work` does.
  function queued(profile, work) {
    const next = (profile.unpackedQueue || Promise.resolve()).then(work)
    profile.unpackedQueue = next.catch(() => {})
    return next
  }

  // Tells the profile's open Settings of a change to its unpacked
  // extensions that no extension event announces (one that didn't load).
  const listChanged = (profile) => { for (const controls of windowsOf(profile)) controls.extensionsChanged() }

  // At launch, the profile's unpacked folders, one at a time.
  function loadUnpackedFolders(profile) {
    return queued(profile, async () => {
      for (const folder of profile.unpacked) {
        if (profile.deleted) return
        const error = await loadFolder(profile, folder)
        if (error) profile.unpackedErrors.set(folder, error)
      }
      if (profile.unpackedErrors.size) listChanged(profile)
    })
  }

  // Saves the unpacked folders; answers whether it could.
  function saveUnpacked(profile, folders) {
    try {
      settingsStore.save(profile.files[extensionStore.UNPACKED_FILE], folders)
    } catch {
      return false
    }
    profile.unpacked = folders
    return true
  }

  // Settings' Load Unpacked: asks for a folder and loads it, remembering it
  // for next launch. A folder already loaded unpacked loads again, as in
  // Chrome. Answers why it couldn't, if so.
  async function loadUnpacked(win, profile) {
    const options = { title: 'Load Unpacked Extension', buttonLabel: 'Load', properties: ['openDirectory'] }
    const { canceled, filePaths } = await (win && !win.isDestroyed() ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (canceled || !filePaths?.length) return
    const folder = path.resolve(filePaths[0])
    if (!isUnpacked(profile, folder)) return 'That folder holds an extension added from the store.'
    return queued(profile, async () => {
      if (profile.deleted) return
      if (profile.unpacked.includes(folder)) return reload(profile, folder)
      const error = await loadFolder(profile, folder)
      if (error) return error
      if (!saveUnpacked(profile, [...profile.unpacked, folder])) {
        const loaded = loadedFrom(profile, folder)
        if (loaded) profile.unloadExtension(loaded.id)
        return 'Couldn’t save the extension, so it wasn’t loaded.'
      }
    })
  }

  // Loads an unpacked folder again, picking up what changed in it. If it
  // no longer loads, it stays listed with why, to reload once mended.
  function reloadUnpacked(profile, folder) {
    return queued(profile, () => reload(profile, folder))
  }
  async function reload(profile, folder) {
    if (!profile.unpacked.includes(folder) || profile.deleted) return
    const loaded = loadedFrom(profile, folder)
    if (loaded) {
      profile.unloadExtension(loaded.id)
      // Its icon may have changed without its version.
      for (const key of extensionIcons.keys()) if (key.startsWith(`${loaded.id}@`)) extensionIcons.delete(key)
    }
    const error = await loadFolder(profile, folder)
    if (error) {
      profile.unpackedErrors.set(folder, error)
      listChanged(profile)
    } else {
      profile.unpackedErrors.delete(folder)
    }
    return error || undefined
  }

  // Installs newer versions of the profile's extensions from the Web Store:
  // once they load, then every few hours (see app.whenReady). One check at a
  // time; `extensionUpdate` is the one on its way, which removing an
  // extension waits for, so an update can't write a version after it is gone.
  // Unpacked extensions never update: the library would write the update
  // beside their folder and delete it, so it sees only the store's.
  function updateExtensions(profile) {
    if (profile.deleted || profile.extensionUpdate) return
    const extensions = profile.session.extensions
    const stored = {
      getAllExtensions: () => extensions.getAllExtensions().filter((extension) => !isUnpacked(profile, extension.path)),
      getExtension: (id) => extensions.getExtension(id),
      removeExtension: (id) => extensions.removeExtension(id),
      loadExtension: (...args) => extensions.loadExtension(...args),
    }
    profile.extensionUpdate = webStore.updateExtensions({ extensions: stored })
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
    const controls = page && [...windows()].find((each) => each.hasTab(page))
    if (!controls) return { action: 'deny' }
    const added = await confirmExtension(controls.win, localizedName || manifest.name, extensionStore.warnings(extensionStore.asks(manifest)), { icon })
    if (added) profile.approvedInstalls.set(id, manifest)
    return { action: added ? 'allow' : 'deny' }
  }
  function confirmMore(profile, name, lines) {
    const controls = browsingWindowsOf(profile).at(-1)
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
  // The next check for updates asks again. Unpacked folders are none of
  // this: they load as they are.
  function guardUpdates(profile) {
    const extensions = profile.session.extensions
    // Each store extension's version loaded last: { name, path, manifest }.
    const loaded = new Map()
    extensions.on('extension-loaded', (_event, extension) => {
      if (!isUnpacked(profile, extension.path)) loaded.set(extension.id, { name: extensionStore.describe(extension).name, path: extension.path, manifest: extension.manifest })
    })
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
      if (isUnpacked(profile, folder)) return load(folder, options)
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
    const controls = own.find((each) => each.win.id === windowId) || browsingWindowsOf(profile).at(-1)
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

  // A tab's page moved to another of the profile's windows, `win`. The library
  // has no call for it, so its own notes of where the page is are changed.
  function pageMoved(profile, page, win) {
    const { ctx: { store }, api } = profile.extensions
    if (!store.tabs.has(page)) return
    store.tabToWindow.set(page, win)
    store.addWindow(win)
    api.tabs.createTabDetails(page)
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
    menuChanged(profile)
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
  // icon as a data: URL (or null), read once per version. An unpacked one
  // has its `folder`, and one that didn't load is listed by its folder's
  // name, with no id, and `error`, why.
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
    const loaded = profile.session.extensions.getAllExtensions()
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
        ...(isUnpacked(profile, extension.path) && { folder: extension.path }),
      }))
    const failed = profile.unpacked.filter((folder) => !loadedFrom(profile, folder) && profile.unpackedErrors.has(folder))
      .map((folder) => ({ id: null, name: path.basename(folder), version: '', description: '', options: false, icon: null, commands: [], folder, error: profile.unpackedErrors.get(folder) }))
    return [...loaded, ...failed].sort((a, b) => a.name.localeCompare(b.name))
  }

  // Removes an extension, after asking, from Settings or its button's menu:
  // by its id, or an unpacked one that didn't load by its folder. An unpacked
  // one's folder stays; Lit forgets it. Answers why it couldn't, if so.
  async function removeExtension(win, profile, key) {
    const extension = profile.session.extensions.getExtension(key)
    const folder = extension ? (isUnpacked(profile, extension.path) ? extension.path : null) : profile.unpacked.includes(key) ? key : null
    if (!extension && !folder) return
    const from = profileCount() > 1 ? `“${profile.name}”` : 'Lit'
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Remove “${extension ? extensionStore.describe(extension).name : path.basename(folder)}”?`,
      detail: folder ? `It stops running and is removed from ${from}. Its folder stays where it is.` : `It stops running and is removed from ${from}.`,
    })
    if (response !== 0 || profile.deleted) return
    // An unpacked one, once a reload under way is done, as whatever is then
    // loaded from its folder, or (broken) by the id it last loaded with.
    if (folder) {
      return queued(profile, async () => {
        if (!profile.unpacked.includes(folder) || profile.deleted) return
        if (!saveUnpacked(profile, profile.unpacked.filter((each) => each !== folder))) return 'Couldn’t remove the extension.'
        profile.unpackedErrors.delete(folder)
        const loaded = loadedFrom(profile, folder)
        // Not an id another extension has since loaded with (its store version).
        const remembered = profile.unpackedIds.get(folder)
        const id = loaded?.id || (remembered && !profile.session.extensions.getExtension(remembered) ? remembered : null)
        profile.unpackedIds.delete(folder)
        if (loaded) profile.unloadExtension(loaded.id)
        else listChanged(profile)
        if (!id) return
        try {
          await profile.extensionRequests.forget(id)
          await profile.userScripts.forget(id)
        } catch {
          return 'Couldn’t remove the extension.'
        }
      })
    }
    await profile.extensionUpdate
    try {
      await webStore.uninstallExtension(extension.id, { session: profile.session, extensionsPath: profile.extensionsPath })
      await profile.extensionRequests.forget(extension.id)
      await profile.userScripts.forget(extension.id)
    } catch {
      return 'Couldn’t remove the extension.'
    }
  }

  // Opens an extension's address (its options, the Web Store) in a tab of
  // `controls`, or, from a private window, of the profile's last window used,
  // where its extensions run.
  function openForProfile(controls, url) {
    if (!controls.isPrivate) return controls.openLink(url)
    const normal = browsingWindowsOf(controls.profile).at(-1)
    if (!normal) return createWindow({ profile: controls.profile, url })
    if (normal.win.isMinimized()) normal.win.restore()
    normal.win.focus()
    normal.openLink(url)
  }

  return { setUpExtensions, updateExtensions, pageMoved, extensionNewTab, extensionCommands, setExtensionShortcut, runExtensionCommand, extensionsOf, removeExtension, loadUnpacked, reloadUnpacked, openForProfile }
}

module.exports = { createProfileExtensions }
