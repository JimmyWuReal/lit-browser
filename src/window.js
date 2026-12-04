// One browser window: its toolbar on top (src/index.html, the window's own
// page) and one Chromium WebContentsView per tab below it, whose page
// src/tab.js looks after. Only the active tab's view is visible, or, in split
// view, it and the tabs beside it (see `split` in createWindow). The
// Settings, History and Downloads popups and the command palette
// (src/commands.js) are each one more view, transparent and over everything,
// shown only while open.
// `createWindows` takes what a window needs of the rest of Lit (see
// src/main.js):
// - windowsByToolbar, windowsByPopup, openWindows: where main finds each
//   window's controls, by its toolbar, by one of its popups, and all of them.
// - profileCount, currentProfile: how many profiles there are, and the one
//   a window opens in by default. profileUsed(profile, isPrivate): a window
//   came to the front. closePicker: closes the profile picker, if open.
//   cancelQuit: a page stopped Lit quitting. profileItems(profile): the
//   profile menu.
// - settingsState, popupState, historyState, backgroundOf, changeSetting,
//   toggleBookmarkBar: as in main.
// - zoomFor, zoomSite, rememberClosed, sessionChanged: as in main.
// - privateSession, forgetSession: a private window's session (see
//   src/sessions.js).
// - recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords,
//   setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon,
//   findTileIcon: the profile's saved data (src/profile-data.js).
// - encrypt, decrypt: the Keychain (src/keychain.js).
// - downloadsSummary, downloadsState, dropDownloads, askWhereToSave: the
//   downloads list (src/download-list.js).
// - extensionNewTab, removeExtension: extensions (src/profile-extensions.js).
// - mediaPages, grantShare: permission requests (src/permission-requests.js).
const { BrowserWindow, Menu, WebContentsView, clipboard, desktopCapturer, dialog, screen, systemPreferences } = require('electron')
const path = require('node:path')
const { quiet } = require('./quiet')
const { toUrl, searchUrl, engineOf } = require('./url')
const quickSearch = require('./quicksearch')
const { afterClose, step, byNumber, moved, nudged, reopenIndex, onScreen, tabsPlace, SIDEBAR, sidebarWidth, sidebarNudged, sidebarShowing, splitIds, mapPanes, splitWithout, splitSwap, splitLayout, splitResize, splitDrop, splitDropped, splitWith, splitFull, cleanSplit } = require('./tabs')
const historyStore = require('./history')
const bookmarkStore = require('./bookmarks')
const tileStore = require('./tiles')
const shortcuts = require('./shortcuts')
const zoom = require('./zoom')
const permissions = require('./permissions')
const passwords = require('./passwords')
const autofill = require('./autofill')
const shareStore = require('./share')
const profileStore = require('./profiles')
const { pageMenu, tabMenu, bookmarkMenu, tileMenu, adsMenu, extensionMenu } = require('./menus')
const fullScreen = require('./fullscreen')
const { Tab, PAGE_PREFERENCES } = require('./tab')
const extensionStore = require('./extensions')
const { ownFrames, canCaptureScreen } = require('./permission-requests')
const { runInFrame } = require('./frames')

// The preload of Lit's own pages: the toolbar, its popups and the picker.
const PRELOAD = path.join(__dirname, 'preload.js')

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
// How wide an extension's side panel is, at most half the pages' width.
const SIDE_PANEL_WIDTH = 360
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

// Where typed text goes: a quick search shortcut's site (`!yt lofi`), else
// an address or a search with the chosen engine.
const destination = (input, settings) =>
  (settings.quickSearch && quickSearch.resolve(input, settings.quickSearchPrefix)) || toUrl(input, settings.searchEngine)

// Opens the system print dialog for a page. Cancelling it is not a failure
// worth reporting; anything else is logged.
function print(page) {
  page.print({}, (printed, reason) => {
    if (!printed && reason && !/cancel/i.test(reason)) console.error(`Print failed: ${reason}`)
  })
}

function createWindows({
  windowsByToolbar, windowsByPopup, openWindows,
  profileCount, currentProfile, profileUsed, closePicker, cancelQuit, profileItems,
  settingsState, popupState, historyState, backgroundOf, changeSetting, toggleBookmarkBar,
  zoomFor, zoomSite, rememberClosed, sessionChanged,
  privateSession, forgetSession,
  recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords, setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon,
  encrypt, decrypt,
  downloadsSummary, downloadsState, dropDownloads, askWhereToSave,
  extensionNewTab, removeExtension,
  mediaPages, grantShare,
}) {
  // Names a window for Reopen Closed Tab; a reopened window keeps its key,
  // so tabs closed from it earlier still find their way back to it.
  let nextWindowKey = 1
  let nextShareId = 1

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
  function createWindow({ key = nextWindowKey++, profile = currentProfile(), isPrivate = false, url, tabs: restored = [], activeIndex = 0, bounds, maximized, fullScreen: startsFullScreen, split: restoredSplit } = {}) {
    // A profile is chosen, by the picker or otherwise.
    closePicker()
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
      const named = profileCount() > 1 ? `${title} — ${profile.name}` : title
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
    const sendProfile = () => { if (!win.isDestroyed()) win.webContents.send('profile', { name: profile.name, color: profileStore.colorOf(profile.color).value, shown: profileCount() > 1 }) }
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
        cancelQuit()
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

  return { createWindow }
}

module.exports = { createWindows, PRELOAD, print }
