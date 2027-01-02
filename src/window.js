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
//   profile menu. windowColor(isPrivate): the theme's window background.
// - settingsState, popupState, historyState, backgroundOf, changeSetting,
//   toggleBookmarkBar: as in main.
// - zoomFor, zoomSite, rememberClosed, sessionChanged: as in main.
// - privateSession, forgetSession: a private window's session (see
//   src/sessions.js).
// - recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords,
//   setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon,
//   findTileIcon: the profile's saved data (src/profile-data.js).
// - downloadsSummary, downloadsState, dropDownloads, askWhereToSave: the
//   downloads list (src/download-list.js).
// - extensionNewTab, pageMoved, removeExtension: extensions (src/profile-extensions.js).
// - mediaPages, grantShare: permission requests (src/permission-requests.js).
// - agentSetup, agents, bridge: the agent sidebar's (src/chat-panel.js).
// - hiddenChanged: a window was hidden or shown again, or opened or closed
//   hidden (see `hidden` in createWindow).
const { BrowserWindow, Menu, WebContentsView, clipboard, dialog, screen, systemPreferences } = require('electron')
const path = require('node:path')
const { quiet } = require('./quiet')
const { toUrl, searchUrl, engineOf } = require('./url')
const quickSearch = require('./quicksearch')
const { afterClose, step, byNumber, moved, nudged, reopenIndex, onScreen, dragEnd, windowAt, tabsPlace, SIDEBAR, sidebarWidth, sidebarNudged, sidebarShowing, splitIds, mapPanes, splitWithout, splitSwap, splitLayout, splitResize, splitDrop, splitDropped, splitWith, splitFull, cleanSplit } = require('./tabs')
const historyStore = require('./history')
const tileStore = require('./tiles')
const shortcuts = require('./shortcuts')
const zoom = require('./zoom')
const permissions = require('./permissions')
const profileStore = require('./profiles')
const { pageMenu, tabMenu, adsMenu, extensionMenu } = require('./menus')
const fullScreen = require('./fullscreen')
const { Tab, PAGE_PREFERENCES } = require('./tab')
const extensionStore = require('./extensions')
const { runInFrame } = require('./frames')
const { encrypt, decrypt } = require('./keychain')
const { createFillList } = require('./fill-list')
const { createSuggestionList } = require('./suggestion-list')
const { createSharePicker } = require('./share-picker')
const { createBookmarkPopup } = require('./bookmark-popup')
const { createTabToast } = require('./tab-toast')
const { createChatPanel } = require('./chat-panel')
const { print } = require('./app-menu')

// The preload of Lit's own pages: the toolbar, its popups and the picker.
const PRELOAD = path.join(__dirname, 'preload.js')

// Keep in sync with .strip and .bar heights in index.html. With vertical
// tabs the address row sits in the strip, a little taller, so the pages
// start just under it. The row sits SIDE_BAR_DROP lower there, off the
// window's top edge, and the window's buttons move down with it to stay level.
const STRIP_HEIGHT = 38
const BAR_HEIGHT = STRIP_HEIGHT + 44
const SIDE_BAR_DROP = 6
const SIDE_BAR_HEIGHT = 42 + SIDE_BAR_DROP
const barHeight = (settings) => (tabsPlace(settings) === 'top' ? BAR_HEIGHT : SIDE_BAR_HEIGHT)
const windowButtons = (settings) => ({ x: 16, y: 12 + (tabsPlace(settings) === 'top' ? 0 : SIDE_BAR_DROP) })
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
// window's sides and bottom; keep PAGE_RADIUS in sync with --round-card in
// theme.css.
const PAGE_INSET = 6
const PAGE_RADIUS = 16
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
// How long (ms) after a dragged tab's drag ends its drop may still come.
const DROP_WAIT = 1000
// How wide an extension's side panel is, at most half the pages' width.
const SIDE_PANEL_WIDTH = 360

// Where typed text goes in `profile`: a quick search shortcut's site
// (`!yt lofi`), else an address or a search with the chosen engine.
const destination = (input, { settings, quickSearch: sites }) =>
  (settings.quickSearch && quickSearch.resolve(input, settings.quickSearchPrefix, sites)) || toUrl(input, settings.searchEngine)

function createWindows({
  windowsByToolbar, windowsByPopup, openWindows,
  profileCount, currentProfile, profileUsed, closePicker, isQuitting, cancelQuit, profileItems, windowColor,
  settingsState, popupState, historyState, backgroundOf, changeSetting, toggleBookmarkBar,
  zoomFor, zoomSite, rememberClosed, sessionChanged,
  privateSession, forgetSession,
  recordVisit, takeBack, setVisited, setBookmarks, setTiles, setPasswords, setAutofill, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon,
  downloadsSummary, downloadsState, dropDownloads, askWhereToSave,
  extensionNewTab, pageMoved, removeExtension,
  mediaPages, grantShare,
  agentSetup, agents, bridge,
  hiddenChanged,
}) {
  // Names a window for Reopen Closed Tab; a reopened window keeps its key,
  // so tabs closed from it earlier still find their way back to it.
  let nextWindowKey = 1

  // The tab last dragged from a window's strip (see startTabDrag), or null:
  // { from, tab, over, drop }, `from` being its window's controls, `over`
  // whether the drag has ended, and `drop` what to do once it has.
  let tabDrag = null

  // What a private window keeps while it is open: its session, its own site
  // zooms (`zooms`), apart from the saved ones, and its own permission
  // choices, under the saved Blocks, which always win (choosePermission
  // settles its prompts too). `pages` are those of its windows closed so far.
  function newPrivacy(key, profile) {
    let own = new Map()
    const permissionStore = {
      get sites() { return permissions.privateView(profile.sitePermissions, own) },
      choose(site, kinds, choice) {
        own = permissions.choose(own, site, kinds, choice)
        for (const each of openWindows) if (each.privacy === privacy) each.settlePrompts()
        return true
      },
    }
    const privacy = { session: privateSession(key, profile, permissionStore), permissionStore, zooms: new Map(), pages: [] }
    return privacy
  }

  // An agent began or stopped working hidden: main's menu, and every other
  // window's toolbar, which says so.
  function hiddenAgentsChanged() {
    hiddenChanged()
    for (const each of openWindows) if (!each.isHidden()) each.redraw()
  }

  // `key`, `tabs`, `activeIndex`, `bounds`, `maximized`, `fullScreen` and
  // `split` reopen a closed window (see `closed`), `split` being its split view
  // by the tabs' places (see cleanSplit in src/tabs.js). Its old position is used only while it is
  // still on a connected display; otherwise only its size.
  // `url` opens in the new window's first tab.
  // `profile` is the one it browses as, for good; everything in it, from its
  // session to its settings, is that profile's.
  // `agent` opens it for an agent (see src/agents.js), its first tab, on
  // `url`, being the agent's; `inactive` shows it without taking focus, and
  // `hidden` not at all (see setHidden).
  // `isPrivate` opens a private window: its own in-memory session, no history,
  // nothing to reopen, and no part in the session saved for the next launch.
  // It has its profile's settings and bookmarks, but
  // suggests its own tabs and bookmarks, nothing from history, and starts every site at the default
  // zoom; only the sites' saved Blocks reach it. What changes in it goes when
  // it closes.
  // `moved` ({ from, tab }) opens it for a tab of the window `from` (its
  // controls), which moves into it. From a private window, it shares that
  // one's session and all it keeps, its `privacy`.
  function createWindow({ key = nextWindowKey++, profile = currentProfile(), isPrivate = false, url, agent = null, inactive = false, hidden = false, tabs: restored = [], pinnedCount = 0, snoozed = [], activeIndex = 0, bounds, maximized, fullScreen: startsFullScreen, split: restoredSplit, moved } = {}) {
    // A profile is chosen, by the picker or otherwise.
    if (!hidden) closePicker()
    // What a private window keeps, in memory, shared with those opened by
    // dragging its tabs out, until the last of them closes; null for others.
    const privacy = isPrivate ? moved?.from.privacy ?? newPrivacy(key, profile) : null
    const permissionStore = privacy?.permissionStore ?? profile.permissionStore
    const ses = privacy?.session ?? profile.session
    const privateZooms = privacy?.zooms
    // The windows sharing its session: a private one's, or the profile's.
    const sameSession = () => [...openWindows].filter((each) => each.session === ses)
    const zoomOf = (url) => (isPrivate ? privateZooms.get(zoom.siteOf(url)) ?? profile.settings.defaultZoom : zoomFor(profile, url))
    // Whether the site has a zoom of its own, which the address bar shows.
    const ownZoom = (url) => (isPrivate ? privateZooms : profile.siteZooms).has(zoom.siteOf(url))
    function changeZoom(url, factor) {
      if (!isPrivate) return zoomSite(profile, url, factor)
      const site = zoom.siteOf(url)
      if (!site) return
      if (zoom.same(factor, profile.settings.defaultZoom)) privateZooms.delete(site)
      else privateZooms.set(site, factor)
      for (const each of sameSession()) each.applyZoom(site)
    }
    const place = bounds && onScreen(bounds, screen.getAllDisplays().map((display) => display.workArea))
      ? bounds
      : { width: bounds?.width || 1200, height: bounds?.height || 800 }
    const win = new BrowserWindow({
      ...place,
      // See src/quiet.js. Going full screen would show a hidden window.
      show: !quiet && !inactive,
      fullscreenable: !quiet,
      minWidth: 480,
      minHeight: 320,
      // Matches the toolbar's --bg in src/theme.css.
      backgroundColor: windowColor(isPrivate),
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: windowButtons(profile.settings),
      // A private window's own pages (toolbar, popups, suggestions) use its
      // session too, so nothing of it lands in the profile on disk.
      webPreferences: { preload: PRELOAD, session: ses },
    })

    const tabs = []
    // Pins form a contiguous prefix, even for tabs inserted by extensions.
    const pinCount = () => tabs.findLastIndex((tab) => tab.pinned) + 1
    // Snoozed pages belong to this window, outside the open tab order.
    let nextSnooze = 1
    const waiting = snoozed.map((entry) => ({ ...entry, id: nextSnooze++ }))
    let wakeTimer
    let snoozeTarget
    let activeId = null
    // The agents working in the window (see src/agents.js), from their first
    // tab here until they are gone, even while they have no tab open.
    const agentsHere = new Set(agent ? [agent] : [])
    const find = (id) => tabs.find((tab) => tab.id === id)
    const active = () => find(activeId)
    const ids = () => tabs.map((tab) => tab.id)
    // The tab showing the page in `contents`, if one of this window's does.
    const tabOf = (contents) => tabs.find((tab) => tab.page === contents)
    // Whether a swipe on `tab`'s page can take it back (-1) or forward (1).
    const canSwipe = (tab, delta) => {
      // Not again until the wheel events of the swipe that went stop: a
      // quick one goes before its momentum is over, and the rest reaches the
      // page it went to. Nor in an agent's tab, where the wheel may be the
      // agent's, scrolling sideways (see src/browser-tools.js).
      if (!tab?.started || tab.swiped || tab.agent || !profile.settings.swipeNavigation || tab.page.isDestroyed()) return false
      const list = tab.page.navigationHistory
      return delta < 0 ? list.canGoBack() : list.canGoForward()
    }
    // Each page's tab, from the moment the page is made (see newView).
    const pageTabs = new WeakMap()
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
    // A transparent view over the window for one of its popups, `name`,
    // whose messages main answers for this window alone (see fromPopup).
    const overlay = (name) => {
      const view = new WebContentsView({ webPreferences: { preload: PRELOAD, session: ses } })
      view.setBackgroundColor('#00000000')
      windowsByPopup.set(view.webContents, { controls, name })
      return view
    }
    let recording = false
    let settingsSection
    // Whether the toolbar had focus when a popup opened, to give it back.
    let toolbarHadFocus = false
    // The keyboard layout's code -> character map, sent by the popup.
    let keyboardLayout = {}
    // How far down the pages start: lower with the bookmark bar, and while the
    // active tab has a prompt; at the very top, over the toolbar, while the
    // active page is full screen.
    let pageTop = barHeight(profile.settings)
    // Whether the pages start right of the tab sidebar: while it shows, and
    // not while the active page is full screen. `sidebarShown` is how much of
    // the sidebar's width they start right of, 0 to 1, between the two while
    // it slides (see slideSidebar), and where the tabs were, to tell a slide.
    let besideSidebar = false
    let sidebarShown = 0
    let slideTimer = null
    // The same for the agent sidebar at the pages' right: whether it shows,
    // and how far in it is (see slideChat).
    let besideChat = false
    let chatShown = 0
    let chatSlideTimer = null
    // The room it takes, as the toolbar was last sent it.
    let sentChatRoom = null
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
    // sign-in form, with the agent's handoff row above it if both are open.
    const promptHeight = (tab) => {
      const asked = tab?.signIns[0]
      const row = tab?.toolbarPrompt() ? PROMPT_HEIGHT : 0
      return asked ? row + SIGN_IN_HEIGHT + (asked.note ? SIGN_IN_NOTE : 0) : row
    }

    // With no bookmarks the bar would be an empty row, so it stays hidden.
    const showsBookmarks = () => profile.settings.bookmarkBar && profile.bookmarks.length > 0

    // Everything the toolbar draws. Sent whenever any of it changes.
    function sync() {
      if (win.isDestroyed()) return
      const current = active()
      if (heldTop?.tab !== current) heldTop = null
      const top = current?.fullScreen === 'on' ? 0 : heldTop ? heldTop.top : barHeight(profile.settings) + (showsBookmarks() ? BOOKMARKS_HEIGHT : 0) + promptHeight(current)
      const pair = paneTabs()
      const panes = pair ? JSON.stringify(split) : ''
      const frame = current?.fullScreen !== 'on' && (profile.settings.framePages || Boolean(pair))
      const tabsAt = tabsPlace(profile.settings)
      const beside = current?.fullScreen !== 'on' && tabsAt === 'side'
      // Only showing or hiding the sidebar slides it; tabs moving to or from
      // the top, or a page going full screen, are at once, as the toolbar's are.
      const slides = tabsAt !== lastTabsAt && tabsAt !== 'top' && lastTabsAt !== 'top'
      if (tabsAt !== lastTabsAt) win.setWindowButtonPosition(windowButtons(profile.settings))
      lastTabsAt = tabsAt
      // The page moves sideways with the sidebar, or into a pane, and the list
      // under its field would be left where it was, as when the window is
      // resized.
      if (beside !== besideSidebar || panes !== shownPanes) hideFillList()
      const moved = beside !== besideSidebar
      if (moved) slideSidebar(beside, slides)
      // The agent sidebar always slides, as the toolbar's room for it does.
      const chatBeside = chatPanel.isOpen()
      const chatMoved = chatBeside !== besideChat
      if (chatMoved) slideChat(chatBeside)
      if (top !== pageTop || frame !== framed || moved || chatMoved || panes !== shownPanes || chosenSidebar() !== sentSidebar) { pageTop = top; framed = frame; layout() }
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
        snoozed: snoozedList(),
        tabs: tabs.map((tab) => tab.forToolbar()),
        // The names of the agents working in the window, for its Stop button.
        agents: [...agentsHere].map((each) => each.name),
        // And of those at work in hidden windows, for its Show button.
        hiddenAgents: [...openWindows].filter((each) => each !== controls && each.isHidden()).flatMap((each) => each.agentNames()),
        // Whether the agent sidebar shows, for its button.
        chatOpen: chatPanel.isOpen(),
        // The active page's WebContents id, for its extension buttons'
        // badges and popups; -1 for none (or a private window, which has none).
        actionTab: page ? page.id : -1,
      })
      for (const each of openWindows) each.shareTabsChanged()
      // The sidebar shows the page it would tell its agent about.
      chatPanel.changed()
      tabToast.changed()
      // A private window is no part of the saved session.
      if (!isPrivate) sessionChanged()
    }

    // The toolbar's tooltips show the current shortcuts.
    const sendShortcuts = () => { if (!win.isDestroyed()) win.webContents.send('shortcuts', settingsState(profile).labels) }
    // What the toolbar needs to turn a typed shortcut into a site chip, or
    // null while quick search is off.
    const sendQuickSearch = () => {
      if (!win.isDestroyed()) win.webContents.send('quick-search', profile.settings.quickSearch ? { prefix: profile.settings.quickSearchPrefix, sites: quickSearch.list(profile.quickSearch) } : null)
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
    // The view a tab dragged from the strip is dropped on (see startTabDrag).
    let dropView = null
    function layout() {
      const { width, height } = win.getContentBounds()
      const inset = framed ? PAGE_INSET : 0
      // The toolbar draws the sidebar this wide too, narrower in a narrow window.
      if (chosenSidebar() !== sentSidebar) { sentSidebar = chosenSidebar(); win.webContents.send('sidebar-width', sentSidebar) }
      const pageLeft = Math.round(sidebarShown * sidebarShowing(sentSidebar, width))
      area = { x: pageLeft + inset, y: pageTop, width: Math.max(width - pageLeft - 2 * inset, 0), height: Math.max(height - pageTop - inset, 0) }
      // The agent sidebar takes the pages' right, up to half of it, and an
      // extension's side panel goes left of it. Not beside a full screen page.
      const stripBottom = tabsPlace(profile.settings) === 'top' ? STRIP_HEIGHT : SIDE_BAR_HEIGHT
      area = chatPanel.place(area, { top: stripBottom, framed, gap: SPLIT_GAP, radius: PAGE_RADIUS, hidden: active()?.fullScreen === 'on', shown: chatShown })
      // The toolbar's rows under the strip leave it this much room.
      if (chatPanel.room() !== sentChatRoom) { sentChatRoom = chatPanel.room(); win.webContents.send('chat-room', sentChatRoom) }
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
      tabToast.place()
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
      slideTimer = slide(sidebarShown, beside ? 1 : 0, slides, (value) => { sidebarShown = value })
    }
    // The agent sidebar coming in at the pages' right (`beside`) or going,
    // as the tab sidebar does at their left.
    function slideChat(beside) {
      besideChat = beside
      clearInterval(chatSlideTimer)
      chatSlideTimer = slide(chatShown, beside ? 1 : 0, true, (value) => { chatShown = value })
    }
    // Moves a value from `from` to `to` (each 0 to 1), set with `set`: with
    // `slides` over SIDEBAR_SLIDE_MS, laying out each frame, and answering
    // its timer; otherwise, or when the system asks for reduced motion, at
    // once (the caller lays out).
    function slide(from, to, slides, set) {
      if (!slides || systemPreferences.getAnimationSettings?.().prefersReducedMotion) { set(to); return null }
      const start = Date.now()
      const timer = setInterval(() => {
        if (win.isDestroyed()) { clearInterval(timer); return }
        const t = Math.min((Date.now() - start) / SIDEBAR_SLIDE_MS, 1)
        set(from + (to - from) * easeOut(t))
        if (t === 1) clearInterval(timer)
        layout()
      }, 1000 / 60)
      return timer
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

    // An agent's own window can be hidden, while it works or once it is done
    // (the While an agent works and When an agent is done settings). Its
    // pages load, draw and take the agent's input all the same. macOS puts a
    // hidden window on screen by itself for a question on it (a page's
    // alert, leaving a page), as request_login does for a sign-in; it is
    // still `hidden`, and goes again after. `revealed` is whether the person
    // asked to see it: then it is never hidden again.
    let revealed = false
    function setHidden(next) {
      if (hidden === next || (next && revealed) || win.isDestroyed()) return
      hidden = next
      if (hidden) {
        putLast()
        win.hide()
      } else win.showInactive()
      hiddenAgentsChanged()
    }
    // Behind the others in openWindows, so none of what goes to the window
    // used last goes to one out of sight.
    function putLast() {
      const others = [...openWindows].filter((each) => each !== controls)
      openWindows.clear()
      for (const each of [controls, ...others]) openWindows.add(each)
    }
    win.on('sheet-end', () => { if (hidden && !tabs.some((tab) => tab.login)) win.hide() })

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

    // The person used an agent's tab, so cleaning up after the agent leaves
    // it open (see closeTemporary in src/tab.js).
    function claim(id) {
      const tab = find(id)
      if (tab?.agent) tab.claimed = true
    }

    // Shows a tab the person picked.
    function selectTab(id, focus) {
      claim(id)
      activate(id, focus)
    }

    function activate(id, focus = true) {
      const tab = find(id)
      if (!tab) return
      if (id !== activeId) hideFillList()
      // Sharing is asked by the tab on show.
      if (sharing() && !asksToShare(tab)) closePopup()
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
    // `background`, its page given focus unless `focus` is false; the rest is
    // what it opens with (see open in src/tab.js).
    // `newTabPage`: the tab opens on what new tabs open (see newTabUrl), until
    // something else is loaded in it on purpose (see hasPages).
    // `agent`: the agent the tab is for (see src/agents.js), or null.
    // `note`: a tab someone opened in the background on purpose (a ⌘-clicked
    // link) says so in a note at the pages' corner (src/tab-toast.js).
    function addTab({ url, webContents, history, referrer, background = false, focus = true, index = tabs.length, pinned = false, newTabPage = false, agent = null, note = false } = {}) {
      const tab = new Tab(host, { started: Boolean(url || webContents || history), newTabPage, agent })
      tab.pinned = pinned
      tabs.splice(pinned ? Math.min(index, pinCount()) : Math.max(index, pinCount()), 0, tab)
      tab.open({ url, webContents, history, referrer })
      if (!background) activate(tab.id, focus)
      else {
        sync()
        if (note) tabToast.note(tab)
      }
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
    function newTab(url, atEnd = false, focus = true) {
      const current = active()
      addTab({
        url: url || newTabUrl(),
        newTabPage: !url && Boolean(newTabUrl()),
        focus,
        index: !atEnd && profile.settings.newTabPosition === 'next' && current ? tabs.indexOf(current) + 1 : tabs.length,
      })
    }

    // What Reopen Closed Tab needs to bring this window back. Full screen only
    // if it was without a page's help, as the page won't be when it reopens.
    // `histories` are all its tabs', in order, for its split view's places.
    function closedWindow(histories, activeIndex, pins = pinCount()) {
      return {
        ...(waiting.length && { snoozed: waiting.map(({ id, ...item }) => item) }),
        key, ...(pins && { pinnedCount: pins }), tabs: histories, activeIndex, bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: fullScreen.reopensFullScreen(fullScreenState), profile: profile.id,
        ...(split && histories.length === tabs.length && { split: mapPanes(split, (id) => tabs.findIndex((tab) => tab.id === id)) }),
      }
    }

    function showSnooze(id = activeId) {
      snoozeTarget = id
      openPopup('snooze')
    }

    function snoozeState() {
      if (snoozeTarget !== null) {
        const tab = find(snoozeTarget)
        const url = tab?.url || tab?.pendingUrl
        return {
          title: tab?.title || url || 'New Tab',
          edited: Boolean(tab?.edited),
          available: Boolean(url && !url.startsWith('blob:') && !tab.agent && tab.sessionHistory()),
        }
      }
      return { list: snoozedList() }
    }

    function snoozedList() {
      return waiting.map(({ id, until, history, favicon, muted }) => {
        const { title, url } = history.entries[history.index]
        return { id, title, url, until, favicon, started: true, audio: muted ? 'muted' : null }
      })
    }

    // Capture before closing, but hide only once beforeunload has agreed.
    function snoozeTab(until) {
      if (popupOpen !== 'snooze' || snoozeTarget === null || !snoozeState().available) return
      if (until !== null && !(Number.isSafeInteger(until) && until > Date.now() && until <= 8640000000000000)) return
      const tab = find(snoozeTarget)
      const history = tab.sessionHistory()
      if (!history?.entries[history.index] || tab.closedByUser) return
      closePopup()
      tab.snooze = { history, pinned: tab.pinned, until, favicon: tab.favicon, muted: tab.audio() === 'muted' }
      tab.close()
    }

    function closeSnoozed(id) {
      const at = waiting.findIndex((entry) => entry.id === id)
      if (at < 0) return
      const [{ history, index, pinned }] = waiting.splice(at, 1)
      if (!isPrivate) rememberClosed(profile, { windowKey: key, history, index, pinned })
      scheduleWake()
      sync()
    }

    function unmuteSnoozed(id) {
      const entry = waiting.find((item) => item.id === id)
      if (!entry) return
      entry.muted = false
      sync()
    }

    function wakeTab(id, timed = false) {
      const at = waiting.findIndex((entry) => entry.id === id)
      if (at < 0) return
      const [{ history, index, muted, pinned }] = waiting.splice(at, 1)
      if (!timed && popupOpen === 'snooze') closePopup(false)
      const tab = addTab({ history, pinned, index: reopenIndex(index, tabs.length), background: timed && !profile.settings.switchToWokenTabs })
      if (muted) tab.toggleMute()
      if (popupOpen === 'snooze' && snoozeTarget === null) popups.snooze.webContents.send('snooze-open', snoozeState())
      scheduleWake()
    }

    // Recheck the wall clock after sleep or a clock change. Short waits
    // still fire at the selected time, even for a date months away.
    function scheduleWake() {
      clearTimeout(wakeTimer)
      const next = waiting.find((entry) => entry.until !== null)
      if (!next) return
      wakeTimer = setTimeout(() => {
        if (next.until <= Date.now()) wakeTab(next.id, true)
        else scheduleWake()
      }, Math.min(60_000, Math.max(0, next.until - Date.now())))
    }

    // Only tabs closed through here can be reopened (see close in src/tab.js).
    function closeTab(id, focus = true) {
      find(id)?.close(focus)
    }

    // The same tabs, in the order of their ids.
    function arrange(order) {
      tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned) || order.indexOf(a.id) - order.indexOf(b.id))
      sync()
    }

    // Takes `tab`, about to go, out of its split view, which ends once one tab
    // is left. Answers the tab to show then: one beside it there, if it was
    // the active one, else as afterClose says.
    function makeWay(tab) {
      const partner = inSplit(tab.id) ? afterClose(splitIds(split), activeId, tab.id) : null
      if (partner !== null) leaveSplit(tab.id)
      return partner !== null && activeId === tab.id ? partner : afterClose(ids(), activeId, tab.id)
    }

    function removeTab(tab) {
      if (!find(tab.id)) return
      tab.dropPrompts()
      tab.dropSignIns()
      const nextId = makeWay(tab)
      const focus = tab.closeFocus ?? true
      const index = tabs.indexOf(tab)
      const history = tab.started ? tab.saveHistory() || tab.closeSnapshot || null : null
      // A page closed before it finished loading was still seen.
      if (tab.closedByUser) tab.settle()
      tabs.splice(index, 1)
      if (win.isDestroyed()) return
      if (!tab.asleep) win.contentView.removeChildView(tab.view)
      // Keep a window with snoozed tabs open, even after its last visible
      // tab goes away, so those tabs can still return.
      if (tab.snooze) {
        waiting.push({ ...tab.snooze, index, id: nextSnooze++ })
        waiting.sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity))
        scheduleWake()
      }
      const keepsWindow = tab.cleaningUp === 'keep-window' ||
        (!tab.cleaningUp && profile.settings.keepLastWindow && ![...openWindows].some((each) => each !== controls && !each.isHidden()))
      const closesWindow = nextId === null && !waiting.length && !keepsWindow
      if (tab.closedByUser && !tab.snooze && !isPrivate) rememberClosed(profile, closesWindow ? closedWindow([history], 0, Number(tab.pinned)) : { windowKey: key, index, history, pinned: tab.pinned })
      // A page gone while full screen never leaves it, so its window does here.
      if (!closesWindow) pageFullScreenDone(tab)
      if (nextId === null) return closesWindow ? win.close() : newTab(undefined, false, focus)
      if (nextId !== activeId) activate(nextId, focus)
      else sync()
    }

    // Moving a tab between windows keeps its page as it is: playing, half
    // filled in, asking. The window it leaves lets go of it (giveTab), then the
    // other takes it (takeTab), and then the first shows what is left, by the
    // function giveTab answers; or closes, if that was its last tab, which
    // must not come before the page has its new window.
    function giveTab(tab) {
      hideFillListOf(tab)
      if (asksToShare(tab)) closePopup(false)
      const nextId = makeWay(tab)
      tabs.splice(tabs.indexOf(tab), 1)
      if (!tab.asleep) win.contentView.removeChildView(tab.view)
      pageFullScreenDone(tab)
      return () => {
        if (nextId !== null) return nextId !== activeId ? activate(nextId, false) : sync()
        // Its snoozed tabs still return here.
        if (waiting.length) newTab(undefined, false, false)
        else win.close()
      }
    }

    // Before tab `beforeId`, or last (null), among the pins if it is pinned.
    function takeTab(tab, beforeId = null) {
      const at = beforeId === null ? -1 : ids().indexOf(beforeId)
      const index = at === -1 ? tabs.length : at
      tab.host = host
      tabs.splice(tab.pinned ? Math.min(index, pinCount()) : Math.max(index, pinCount()), 0, tab)
      // A sleeping tab has no page; it gets one here as it wakes.
      if (tab.asleep) return
      if (!isPrivate) {
        pageTabs.set(tab.page, tab)
        pageMoved(profile, tab.page, win)
      }
      host.addView(tab.view)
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

    // The list under the field someone is in (src/fill-list.js).
    const { showFillList, hideFillList, hideFillListOf, fillListKey, pickFill, fieldLeft, fillSettingsChanged, fillPage, closeFillList } = createFillList({ win, profile, overlay, activeId: () => activeId, popupOpen: () => popupOpen, pageTop: () => pageTop, active, show, openPopup })
    // Clicking the note shows its tab, closing History, which stays open
    // while its pages are ⌘-clicked, so it doesn't cover the tab.
    const tabToast = createTabToast({ win, profile, overlay, area: () => area, tabs, activeId: () => activeId, activate: (id) => { closePopup(false); selectTab(id) } })

    // Screen sharing, asked in the picker (src/share-picker.js).
    const { askShare, dropShare, shareTabsChanged, shareState, chooseShare, sharing, asksToShare, isSharing } = createSharePicker({ profile, ses, openWindows, popups, tabOf, activeId: () => activeId, popupOpen: () => popupOpen, openPopup, closePopup, grantShare })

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
      claim(tab.id)
      hideSuggestions()
      tab.started = true
      // Gone somewhere on purpose, even before its new tab page has loaded.
      tab.newTabPage = false
      show(tab)
      tab.page.loadURL(destination(input, profile)).catch(() => {})
    }

    // Searches for `text` with the chosen engine, even one that looks like
    // an address: a search suggestion such as python.org.
    const search = (text) => navigate(searchUrl(text, profile.settings.searchEngine))

    // Pops up a right-click menu of items from src/menus.js, at `at` ({ x, y },
    // in the window) or the pointer; `run` gets each chosen item's command and
    // arg. Shortcuts are only shown, since the application menu already answers
    // them. An item with `checked` has a check mark when it is true. `at.item`
    // puts that item, rather than the menu's top, at `at`, as a pop-up button
    // opens on its choice.
    function popup(items, run, at) {
      if (!items.length || win.isDestroyed()) return
      Menu.buildFromTemplate(items.map((item) => (item.menuItem || (item.type === 'separator' ? item : {
        label: item.label,
        enabled: item.enabled ?? true,
        ...(item.checked !== undefined && { type: 'checkbox', checked: item.checked }),
        accelerator: item.accelerator || undefined,
        registerAccelerator: false,
        click: () => item.command && run(item.command, item.arg),
      })))).popup({ window: win, ...(at && { x: Math.round(at.x), y: Math.round(at.y) }), ...(at?.item >= 0 && { positioningItem: at.item }) })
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
        keys: Object.fromEntries(['reload', 'back', 'forward', 'print', 'translate', 'pictureInPicture', 'askAgent'].map((command) => [command, profile.settings[`shortcuts.${command}`]])),
        inSubframe: Boolean(params.frame && params.frame !== contents.mainFrame),
        isPrivate,
        extensionItems: isPage && !isPrivate && tabOf(contents) ? profile.extensions.getContextMenuItems(contents, params) : [],
        // Only a tab's page can be added to a message.
        agentName: isPage && tabOf(contents) && !tabOf(contents).agent ? chatPanel.agentName() : null,
      })
      // The page the menu opened on, which Ask is about: never one the tab
      // went to while the menu was open.
      const menuPageId = tabOf(contents)?.pageId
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
            note: true,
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
          case 'translate': {
            const tab = tabOf(contents)
            if (!tab || tab.pageId !== menuPageId || contents.getURL() !== params.pageURL) return
            if (tab.id !== activeId) activate(tab.id, false)
            return tab.translatePage()
          }
          case 'print': return print(contents)
          case 'inspect': return contents.inspectElement(params.x, params.y)
          // The video right-clicked, in its frame.
          case 'pictureInPicture': return tabOf(contents)?.enterPictureInPicture({ frame: params.frame, at: { x: params.x, y: params.y } })
          case 'leavePictureInPicture': return tabOf(contents)?.leavePictureInPicture()
          // The selection, read again from its frame, as Chromium's copy
          // may be cut short, and only that; else the page. Chromium's copy
          // stands in only where the frame can't answer (a PDF), never in a
          // field, which may hold a secret. In split view, its tab is made
          // the active one, whose page the sidebar adds.
          case 'askAgent': {
            const tab = tabOf(contents)
            if (!tab || tab.pageId !== menuPageId || contents.getURL() !== params.pageURL) return
            if (tab.id !== activeId) activate(tab.id, false)
            return chatPanel.askAbout(arg ? { frame: params.frame, fallback: params.isEditable ? '' : arg, only: true, quoted: arg } : { whole: true })
          }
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
      claim(current.id)
      selectTab(other.id)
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
      selectTab(id)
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

    // Dragging a tab. Over the pages of its window, it splits them; over
    // another window of its session, it goes there, as a tab or into a split;
    // and dropped outside its window where nothing takes it, it gets a window
    // of its own. An agent's tab stays in its window while the agent works.
    // While a tab is dragged, a transparent view (src/drop.html) lies over
    // everything under the toolbar's rows of each window that can take it, to
    // take the drag, as the pages would. It asks where the tab would go as it
    // moves (dropPreview), and drops it there (dropTabAt). The drop and the
    // end come from different pages in no set order, so `tabDrag` outlives the
    // drag by DROP_WAIT. `dropView` is made on the first drag (declared with
    // the layout, which places it).
    function startTabDrag(id) {
      const tab = find(id)
      if (!tab || active()?.fullScreen === 'on') return
      tabDrag = { from: controls, tab, over: false, drop: null }
      for (const each of openWindows) each.tabDragStarted()
    }

    // The dragged tab, if it can go in this window, its own or another; else
    // null. It may have closed since, or its window.
    function draggedTab() {
      if (!tabDrag || win.isDestroyed()) return null
      const { from, tab } = tabDrag
      if (from === controls) return find(tab.id) ?? null
      const may = openWindows.has(from) && from.session === ses && from.mayGive(tab)
      return may && !hidden && active()?.fullScreen !== 'on' ? tab : null
    }
    // Whether `tab` can move to another window.
    const mayGive = (tab) => tabs.includes(tab) && !tab.agent && !tab.closedByUser && (Boolean(tab.asleep) || !tab.page.isDestroyed())

    function tabDragStarted() {
      const tab = draggedTab()
      if (tabDrag.from !== controls) sendGuest(tab && { pinned: Boolean(tab.pinned) })
      if (!tab) return
      if (!dropView) {
        dropView = overlay('drop')
        dropView.webContents.loadFile(path.join(__dirname, 'drop.html'))
      }
      dropView.setBounds(below)
      // Re-adding moves it over the pages.
      win.contentView.addChildView(dropView)
      dropView.setVisible(true)
    }

    // A tab of another window this one's toolbar can take, or null for none.
    function sendGuest(guest) {
      if (!win.isDestroyed()) win.webContents.send('guest-tab', guest)
    }

    function hideDropView() {
      if (win.isDestroyed() || !dropView?.getVisible()) return
      dropView.setVisible(false)
      dropView.webContents.send('drop-clear')
    }

    // The drag of this window's tab is over, at `point` on the screen if
    // nothing took the tab, else null. Answers whether the tab left the window.
    function endTabDrag(point) {
      if (tabDrag?.from !== controls || tabDrag.over) return false
      tabDrag.over = true
      for (const each of openWindows) each.hideDropView()
      const ended = tabDrag
      const { tab, drop } = ended
      // Then nothing dropped later, which a page can make look like a tab,
      // moves this one.
      setTimeout(() => {
        if (tabDrag !== ended) return
        tabDrag = null
        for (const each of openWindows) each.sendGuest(null)
      }, DROP_WAIT)
      if (drop) drop()
      else if (point) tearOff(tab, point)
      return !tabs.includes(tab)
    }

    // Opens a window for `tab` where its drag `ended`, as Chromium says it, or, for the window's only tab, moves
    // the window there. Not inside the window, where it was let go over
    // something that takes no tab.
    function tearOff(tab, ended) {
      const { x, y, width, height } = win.getBounds()
      const point = dragEnd(ended, screen.getDisplayMatching({ x, y, width, height }).bounds, screen.getPrimaryDisplay().bounds)
      if (!mayGive(tab) || (point.x >= x && point.x < x + width && point.y >= y && point.y < y + height)) return
      const place = windowAt(point, win.getNormalBounds(), screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea)
      if (tabs.length === 1 && !win.isFullScreen()) return win.setBounds(place)
      createWindow({ profile, isPrivate, bounds: place, moved: { from: controls, tab } })
    }

    // Moves the dragged tab of another window here, and shows it. `place`
    // answers where: { beforeId, next }, `next` being the split it makes, if
    // any. Once the drag is over, as macOS still holds the window it started
    // in until then, and taking its only tab closes that.
    function takeDragged(place) {
      const move = () => {
        const tab = draggedTab()
        if (!tab) return
        const { beforeId, next } = place()
        const settle = tabDrag.from.giveTab(tab)
        takeTab(tab, beforeId)
        if (next) {
          split = next
          for (const id of splitIds(split)) claim(id)
        }
        closePopup(false)
        activate(tab.id)
        settle()
        win.focus()
      }
      if (!draggedTab()) return
      if (tabDrag.over) move()
      else tabDrag.drop = move
    }

    // Dropped on the toolbar, before tab `beforeId` or last (null).
    function takeGuestTab(beforeId) {
      if (tabDrag?.from !== controls) takeDragged(() => ({ beforeId }))
    }

    // Where the dragged tab would land at `point` in the drop view: the split
    // that would make (`next`) and the tab's place in it, or null. One from
    // another window can also just join this one's tabs, with no split: in the
    // middle of a page shown alone, or where the split is full.
    function dropAt(point) {
      const tab = draggedTab()
      if (!tab || !active() || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null
      const guest = tabDrag.from !== controls
      const shown = paneTabs() ? splitLayout(split, area, SPLIT_GAP, SPLIT_MIN).panes : [{ id: activeId, ...area }]
      const drop = splitDrop(shown, { x: point.x + below.x, y: point.y + below.y }, guest || Boolean(paneTabs()))
      const next = drop && splitDropped(paneTabs() ? split : null, activeId, tab.id, drop)
      if (!next) return guest ? { next: null, rect: area } : null
      return { next, rect: splitLayout(next, area, SPLIT_GAP, SPLIT_MIN).panes.find((pane) => pane.id === tab.id) }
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
      hideDropView()
      if (!found) return
      const { tab, from } = tabDrag
      if (from !== controls) {
        // Next to the active tab, looked at again as the drag ends.
        return takeDragged(() => ({ beforeId: tabs[tabs.indexOf(active()) + 1]?.id ?? null, next: dropAt(point)?.next }))
      }
      split = found.next
      for (const id of splitIds(split)) claim(id)
      selectTab(tab.id)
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

    // Pin at the end of the pins, unpin at the start of the regular tabs.
    function togglePin(id) {
      const tab = find(id)
      if (!tab) return
      claim(id)
      tabs.splice(tabs.indexOf(tab), 1)
      tab.pinned = !tab.pinned
      tabs.splice(pinCount(), 0, tab)
      sync()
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
      selectTab(id)
      for (const other of tabs.filter((each) => each !== tab && !each.pinned)) closeTab(other.id)
    }

    function closeTabsToRight(id) {
      const index = tabs.indexOf(find(id))
      if (index === -1) return
      if (!active()?.pinned && index < tabs.indexOf(active())) selectTab(id)
      for (const other of tabs.slice(Math.max(index + 1, pinCount()))) closeTab(other.id)
    }

    // The right-click menu for a tab in the strip. Tabs are looked up again
    // on click, as they may have changed while the menu was open.
    function showTabMenu(id) {
      const tab = find(id)
      if (!tab) return
      const keys = Object.fromEntries(['reload', 'duplicateTab', 'pinTab', 'muteTab', 'snoozeTab', 'splitView', 'leaveSplit', 'closeTab', 'closeOtherTabs', 'closeTabsToRight']
        .map((command) => [command, profile.settings[`shortcuts.${command}`]]))
      const count = inSplit(id) ? splitIds(split).length : 0
      const full = splitFull(split, activeId)
      popup(tabMenu({ pinnedCount: pinCount(), index: tabs.indexOf(tab), count: tabs.length, started: tab.started, muted: tab.audio() === 'muted', split: count, full, active: id === activeId, keys }), (command) => {
        if (!find(id)) return
        switch (command) {
          // Beside the active tab, or, for the active tab itself, a new one.
          case 'split': return openSplit(id === activeId ? null : id)
          case 'unsplit': return inSplit(id) && closeSplit()
          case 'leaveSplit': return removeFromSplit(id)
          case 'reload': return tab.reload()
          case 'snooze': return showSnooze(id)
          case 'duplicate': return duplicateTab(id)
          case 'pin': return togglePin(id)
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
      // One loaded unpacked has no store page.
      const unpacked = !extensionStore.isInside(extension.path, profile.extensionsPath)
      popup(extensionMenu({ name: extensionStore.describe(extension).name, options: Boolean(options), sidePanel: panel, unpacked }), (command) => {
        if (command === 'sidePanel') return controls.toggleSidePanel(id)
        if (command === 'store' && !unpacked) return newTab(`${extensionStore.STORE_URL}detail/${id}`)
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
      const view = overlay(name)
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

    // The command palette and address bar both offer the other tabs in this window.
    const otherTabs = () => tabs.filter((tab) => tab.id !== activeId).map((tab) => ({ id: tab.id, title: tab.title, url: tab.pageUrl() }))
    const { suggest, pickSuggestion, selectSuggestion, hideSuggestions, suggestionsPage, closeSuggestions } = createSuggestionList({ win, ses, profile, isPrivate, overlay, popupOpen: () => popupOpen, active, otherTabs, activate: selectTab, show, navigate, search })

    // The agent sidebar (src/chat-panel.js), at the pages' right.
    const chatPanel = createChatPanel({
      win, profile, isPrivate, overlay, tabs, active, addTab, agentSetup, agents, bridge, changeSetting,
      controls: () => controls,
      layout: () => { layout(); sync() },
      raise: () => { for (const view of Object.values(popups)) win.contentView.addChildView(view) },
      focusPage: () => { const tab = active(); if (tab && !popupOpen) show(tab) },
    })

    // Bookmarks and the new tab's shortcuts, in the bookmarks popup (src/bookmark-popup.js).
    const { bookmarksState, bookmarkPage, saveBookmark, openBookmark, showBookmarkMenu, listBookmarks, moveBookmark, removeBookmark, bookmarkListChanged, addTile, openTile, showTileMenu, moveTile } = createBookmarkPopup({ win, ses, profile, isPrivate, tabs, popups, active, popupOpen: () => popupOpen, openPopup, closePopup, navigate, addTab, popup, createWindow, underStar, changeSetting, toggleBookmarkBar, setBookmarks, setTiles, changeBookmarks, changeTiles, addIcon, findTileIcon })

    // Where the bookmark form goes when the pointer didn't say: under the star.
    function underStar() {
      return { x: win.getContentBounds().width, y: barHeight(profile.settings) }
    }

    // A page picked in History opens in the current tab, or with ⌘ in a
    // background tab next to it, leaving History open.
    function openFromHistory(url, background) {
      if (background) {
        const current = active()
        return addTab({ url, background: true, note: true, index: current ? tabs.indexOf(current) + 1 : tabs.length })
      }
      closePopup()
      navigate(url)
    }

    // Every page the window has besides its toolbar, to wait for as they close.
    const pages = () => [...tabs.map((tab) => tab.page), ...Object.values(popups).map((view) => view.webContents), suggestionsPage(), fillPage(), tabToast.toastPage(), dropView?.webContents]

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
      mayTakeFocus: () => win.isFocused() && !win.webContents.isFocused() && !chatPanel.hasFocus(),
      focusToolbar(message) {
        win.webContents.focus()
        win.webContents.send(message)
      },
      newView(webContents, tab) {
        const view = new WebContentsView(webContents
          ? { webContents, webPreferences: PAGE_PREFERENCES }
          : { webPreferences: { ...PAGE_PREFERENCES, session: ses, devTools: !isPrivate } })
        // Extensions see each page as a tab (chrome.tabs), until it closes.
        // The tab doesn't hold the page yet, so the library's taking a new
        // page as the active one selects nothing; pageTabs says whose it is.
        if (!isPrivate) {
          pageTabs.set(view.webContents, tab)
          profile.extensions.addTab(view.webContents, win)
          const tabId = view.webContents.id
          view.webContents.once('destroyed', () => profile.extensionRequests.tabClosed(tabId))
        }
        return view
      },
      addView(view) {
        win.contentView.addChildView(view)
        // Its size first: a page never on show is told none after, and an
        // agent in the background couldn't click in a page of no size.
        view.setBounds(area)
        view.setVisible(false)
        // Re-adding a view moves it to the top, so popups stay over new tabs,
        // and the background tab note over them, as it was shown.
        for (const overlay of Object.values(popups)) win.contentView.addChildView(overlay)
        tabToast.raise()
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
      asksToShare,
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
      cancelQuit,
    }

    const controls = {
      win,
      key,
      profile,
      isPrivate,
      privacy,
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
      moveTab(id, beforeId) { claim(id); arrange(moved(ids(), id, beforeId)) },
      // One place left (-1) or right (1).
      nudgeTab(id, direction) { claim(id); arrange(nudged(ids(), id, direction)) },
      reopenTab(history, index, pinned) {
        closePopup()
        addTab({ history, pinned, index: reopenIndex(index, tabs.length) })
      },
      activate: selectTab,
      otherTabs,
      navigate,
      search,
      focusAddress,
      step: (delta) => selectTab(step(ids(), activeId, delta)),
      byNumber: (number) => selectTab(byNumber(ids(), number)),
      // The active page, for back, forward and its developer tools.
      page: () => (active()?.started && !active().page.isDestroyed() ? active().page : null),
      // See togglePictureInPicture outside createWindow.
      translatePage: () => active()?.translatePage(),
      togglePictureInPicture: () => active()?.togglePictureInPicture() ?? false,
      leavePictureInPicture: () => Promise.all(tabs.map((tab) => tab.leavePictureInPicture())),
      // Whether it failed, so there is nothing of it to print.
      failed: () => Boolean(active()?.error),
      reload(ignoreCache) { claim(activeId); active()?.reload(ignoreCache) },
      stop: () => active()?.stop(),
      stepPage(delta, newTab) { claim(activeId); active()?.stepPage(delta, newTab) },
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
      // The background tab note, which its page answers (src/tab-toast.js).
      toast: tabToast,
      // A message from src/page.js or src/forms.js in the tab whose top frame
      // sent it, now on `site`.
      pageMessage(contents, frame, site, message, value) {
        const tab = tabOf(contents)
        if (!tab) return
        // An agent's tab never lists saved logins, addresses or cards, so
        // none can be filled where it could read them.
        if (tab.agent && (message === 'field' || message === 'autofill-field')) return
        // A login field came into focus, or left it: the list of logins under
        // it. The same for an address or card form's field.
        if (message === 'field') showFillList('login', tab, frame, site, value)
        else if (message === 'left') fieldLeft(tab, true)
        else if (message === 'autofill-field') showFillList(value.group, tab, frame, site, value)
        else if (message === 'autofill-left') fieldLeft(tab, false)
        else if (message === 'autofill-submitted') tab.autofillSubmitted(site, value)
        else tab.loginMessage(message, site, value)
      },
      focusActive: () => { const tab = active(); if (tab) show(tab) },
      askShare,
      shareState,
      shareTabsChanged,
      chooseShare,
      isSharing,
      // Not sleeping ones, whose page is closed: a tab is shared as it shows.
      shareableTabs: () => tabs.filter((tab) => tab.started && !tab.error && tab.url && !tab.page.isDestroyed()),
      // A swipe on a tab's page (src/page.js): whether it can go back (`delta`
      // -1) or forward (1) while swipes are on, and going there.
      canSwipe: (contents, delta) => canSwipe(tabOf(contents), delta),
      swipe(contents, delta) {
        const tab = tabOf(contents)
        if (!canSwipe(tab, delta)) return
        tab.swiped = true
        tab.stepPage(delta, false)
      },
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
      isPinnedPage: (page) => tabOf(page)?.pinned,
      indexOfPage: (page) => tabs.findIndex((tab) => tab.page === page),
      // Whether the tab of `page` is on the new tab page, its page having
      // loaded nothing; known as the page is made (see newView).
      isBlankPage: (page) => pageTabs.get(page)?.started === false,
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
      // An agent's tabs here (see src/agents.js): those it opened, and those
      // their pages opened, less any closing; whether a page is one of an
      // agent's; whether an agent works here in a window of its own (not a
      // guest in the person's); how many tabs the window has; showing one,
      // without taking focus; a new one on `url`, on show or, for an agent
      // in the background, not; loading `url` in one; and, once the agent
      // has finished or gone, its tabs made plain ones. Given `keep`, the
      // ids of those to leave open, it cleans up the others (the Close
      // temporary agent tabs setting), and what is left comes on show, or its
      // window hides, as `show` says, or else the When an agent is done setting.
      // Without `keep` it was stopped, and what it had always shows.
      agentTabs: (agent, includeClosing) => tabs.filter((tab) => tab.agent === agent && (includeClosing || !tab.closedByUser)),
      isAgentPage: (contents) => Boolean(tabOf(contents)?.agent),
      activeTabId: () => activeId,
      hasAgents: () => [...agentsHere].some((agent) => !agent.guest),
      agentNames: () => [...agentsHere].map((agent) => agent.name),
      isHidden: () => hidden,
      setHidden,
      // The person asked to see it.
      reveal() {
        revealed = true
        setHidden(false)
        win.focus()
      },
      redraw: () => sync(),
      tabCount: () => tabs.length,
      selectAgentTab: (id) => activate(id, false),
      openAgentTab(agent, url) {
        agentsHere.add(agent)
        return addTab({ url, agent, focus: false, background: agent.background })
      },
      // Answers the load's promise (Electron's loadURL), which fails if the
      // page stays, as it does for a download.
      loadAgentTab(tab, url) {
        if (!tabs.includes(tab)) return Promise.resolve()
        tab.started = true
        tab.newTabPage = false
        if (tab.id === activeId) show(tab, false)
        return tab.page.loadURL(url)
      },
      releaseAgent(agent, keep, show = profile.settings.agentDone === 'show') {
        agentsHere.delete(agent)
        const owned = tabs.filter((tab) => tab.agent === agent)
        for (const tab of owned) tab.agent = null
        if (keep && profile.settings.closeAgentTabs && !isQuitting()) {
          for (const tab of owned) {
            if (!keep.has(tab.id) && !inSplit(tab.id)) tab.closeTemporary(agent.guest)
          }
        }
        sync()
        if (isQuitting() || profile.deleted) return
        if (!agent.door && keep && show && (agent.guest || !win.isFocused())) {
          // It is a result they see, not another tab left open; but in the
          // agent's own window, the tab they are on while they use it.
          const results = owned.filter((tab) => keep.has(tab.id))
          const result = results.find((tab) => tab.id === agent.last) ?? results.at(-1)
          if (result) activate(result.id, false)
        }
        if (agent.guest) return
        if (hidden) hiddenAgentsChanged()
        if (!keep || show) {
          // Not for tabs about to close, unless a page objects to it.
          if (tabs.some((tab) => !tab.cleaningUp)) setHidden(false)
          else for (const tab of tabs) tab.page.once('will-prevent-unload', () => setHidden(false))
        } else if (!win.isFocused() && tabs.every((tab) => owned.includes(tab) && !tab.claimed)) {
          // Never from someone using it.
          setHidden(true)
        }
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
      // The agent sidebar, and what its page asks of it (src/messages.js).
      toggleChat: () => chatPanel.toggle(),
      // View › Ask Agent About This Page: the selection, else the page.
      askAgent: () => chatPanel.askAbout(),
      chat: chatPanel,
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
      // An agent was let in, revoked, connected or let go (src/agents.js):
      // Settings lists them. Also as Lit quits, so only to a page still there.
      agentGrantsChanged() {
        const page = popups.settings?.webContents
        if (page && !page.isDestroyed()) page.send('settings-changed', settingsState(profile))
      },
      // Whether ad blocking leaves the page in `contents` alone, if it is one
      // of this window's tabs: at `url`, the page it shows or is opening.
      sparesAds(contents, url) {
        const ads = tabOf(contents)?.ads(url)
        return ads === 'site' || ads === 'once'
      },
      openFromHistory,
      suggest,
      selectSuggestion,
      hideSuggestions: (blur) => hideSuggestions(blur),
      pickSuggestion,
      showTabMenu, showSnooze, snoozeState, snoozeTab, wakeTab, closeSnoozed, unmuteSnoozed,
      bookmarkPage,
      openBookmark,
      showBookmarkMenu,
      saveBookmark,
      bookmarksState,
      listBookmarks,
      moveBookmark,
      removeBookmark,
      addTile,
      openTile,
      showTileMenu,
      moveTile,
      tilesChanged: () => sendTiles(),
      // The bar can come or go with the change, moving the page; an open
      // list follows it (see bookmarkListChanged).
      bookmarksChanged() {
        sync()
        sendBookmarks()
        bookmarkListChanged()
      },
      duplicateTab: () => duplicateTab(activeId),
      togglePin: () => togglePin(activeId),
      toggleMute: (id = activeId) => toggleMute(id),
      closeOtherTabs: () => closeOtherTabs(activeId),
      closeTabsToRight: () => closeTabsToRight(activeId),
      toggleSplit,
      removeFromSplit: () => removeFromSplit(activeId),
      resizeSplit,
      startTabDrag,
      tabDragStarted,
      endTabDrag,
      hideDropView,
      sendGuest,
      mayGive,
      giveTab,
      takeGuestTab,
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
        fillSettingsChanged()
        sendShortcuts()
        sync()
        sendQuickSearch()
        sendBackground()
        sendBookmarks()
        sendTiles()
        // Sharing turned off refuses what is being asked.
        if (sharing() && !profile.settings.screenSharing) closePopup()
        popups.settings?.webContents.send('settings-changed', settingsState(profile))
        controls.historyChanged()
        chatPanel.changed()
      },
      // History removed `url` (or everything, without one): tabs drop their
      // visits to it, and their pages still loading are not recorded.
      forgetVisits(url) {
        for (const tab of tabs) tab.forgetVisits(url)
      },
      // Save history was turned off: drop what each tab kept to reopen.
      forgetTabHistories() {
        for (const tab of tabs) tab.forgetHistory()
        for (const entry of waiting) {
          const { title, url } = entry.history.entries[entry.history.index]
          entry.history = { entries: [{ title, url }], index: 0 }
        }
      },
      // Records the pages still loading, as Lit quits.
      settleAll: () => { for (const tab of tabs) tab.settle() },
      sleepIdle,
      // Whether a tab is on a page rather than a new tab, so the window is
      // worth reopening. A new tab is on the search box, or still on the page
      // it opened on (the New tabs open address or an extension's new tab
      // page), however that page redirects or routes itself (see newTabPage in
      // src/tab.js).
      hasPages: () => !isPrivate && (waiting.length > 0 || pinCount() > 0 || tabs.some((tab) => tab.sessionHistory() && !tab.newTabPage)),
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
    if (hidden) {
      putLast()
      hiddenAgentsChanged()
    }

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
      chatPanel.windowFocused()
      profileUsed(profile, isPrivate)
      changed()
    })
    win.webContents.on('context-menu', (_event, params) => showPageMenu(win.webContents, params, false))
    // A window closed with tabs still in it (⇧⌘W, the close button) can be
    // reopened whole. A window closed by its last tab was remembered in
    // removeTab. Its tabs are read while it is still there, and remembered
    // only once it is really gone, in case the close is cancelled.
    let closingWindow = null
    win.on('close', (event) => {
      const restoring = isQuitting() && !isPrivate && profile.settings.restoreSession
      if (waiting.length && !restoring) {
        const answer = dialog.showMessageBoxSync(win, {
          type: 'question',
          message: 'Close this window with snoozed tabs?',
          detail: 'Snoozed tabs belong to this window. They won’t return while it’s closed.',
          buttons: ['Keep Open', 'Close Window'],
          defaultId: 0,
          cancelId: 0,
        })
        if (answer !== 1) {
          event.preventDefault()
          cancelQuit()
          return
        }
      }
      if (isPrivate) return
      const histories = tabs.map((tab) => (tab.started ? tab.saveHistory() : null))
      closingWindow = histories.length ? closedWindow(histories, Math.max(tabs.indexOf(active()), 0)) : null
    })
    // The toolbar asks for the tabs once it has loaded (and again if reloaded).
    // What was sent before the toolbar loaded never reached it.
    win.webContents.on('did-finish-load', () => { sentSidebar = null; sentChatRoom = null; sentBackground = undefined; layout(); sync(); sendShortcuts(); sendQuickSearch(); sendBackground(); sendBookmarks(); sendTiles(); sendDownloads(); sendProfile() })
    win.on('closed', () => {
      clearTimeout(wakeTimer)
      openWindows.delete(controls)
      dropShare()
      changed()
      if (hidden) hiddenAgentsChanged()
      if (closingWindow) rememberClosed(profile, closingWindow)
      // Its own pages too, read before they close.
      const open = pages()
      for (const tab of tabs.splice(0)) tab.closeWithWindow()
      for (const view of Object.values(popups)) view.webContents.close()
      closeSuggestions()
      closeFillList()
      tabToast.close()
      dropView?.webContents.close()
      sidePanel?.view.webContents.close()
      chatPanel.closeWindow()
      if (isPrivate) {
        privacy.pages.push(...open)
        // Another window may have been opened from its tabs.
        if (!sameSession().length) {
          dropDownloads(ses)
          forgetSession(ses, privacy.pages)
        }
      }
    })

    // The toolbar draws a private window a little differently.
    win.loadFile(path.join(__dirname, 'index.html'), isPrivate ? { query: { private: '1' } } : {})
    if (maximized) win.maximize()
    if (startsFullScreen) win.setFullScreen(true)
    if (restored.length) {
      restored.forEach((history, index) => addTab({ history, pinned: index < pinnedCount, background: true }))
      const kept = cleanSplit(restoredSplit, tabs.length)
      if (kept) split = mapPanes(kept, (index) => tabs[index].id)
      activate(tabs[Math.min(activeIndex, tabs.length - 1)].id)
    } else if (moved) {
      const settle = moved.from.giveTab(moved.tab)
      takeTab(moved.tab)
      activate(moved.tab.id)
      settle()
    } else if (url) addTab({ url, agent, focus: !inactive })
    else newTab()
    scheduleWake()
    if (inactive && !hidden) win.showInactive()
    return controls
  }

  return { createWindow }
}

module.exports = { createWindows, PRELOAD }
