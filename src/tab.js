// A tab and the page in it. Its window (createWindow in src/window.js) owns
// the list of tabs, which one is active, where pages go and what is around
// them: the toolbar, popups, split view, the lists laid over pages. A tab
// owns everything about its own page, from its first load to its close:
// loading, failing and crashing, the back/forward list and the visits it
// records, sleeping and waking, zoom, find, full screen, and what the page
// asks of the person (permission and sign-in prompts, an offer to save a
// password, an address or a card), which the toolbar shows for it (forToolbar).
//
// A tab reaches its window only through `host`, so it needs nothing from
// Electron itself, and test/tab.test.js runs it with stand-ins for both.
// The window makes one per tab, and gives each the same host; a tab dragged
// to another window gets that one's (see takeTab in src/window.js):
//
//   What it browses as: `profile`, `isPrivate`, `permissionStore` (the site
//   choices it asks and answers from) and `mediaPages` (pages given a
//   camera, microphone or screen, which never sleep).
//   The window's tabs: has(tab) (still one of them, in a window still
//   open), isActive(tab), isShown(tab) (on show: the active tab, or one of
//   the split view on show), indexOf(tab), addTab(options) (answers the new
//   tab) and removeTab(tab), once its page has gone.
//   Drawing: sync() redraws the toolbar after a change it shows;
//   show(tab, focus) shows the active tab, its page or what stands in for it,
//   and gives it focus unless `focus` is false; reveal() shows the pages on
//   show, without moving focus; mayTakeFocus() says whether a page coming
//   up may take focus (the window has it, and not its toolbar or agent
//   sidebar);
//   focusToolbar(message) gives the toolbar focus, telling it where.
//   The page's view: newView(webContents, tab) makes one, for `webContents`
//   or a new page in the window's session; addView(view) puts it in the
//   window, hidden, under the popups, and lays it out; removeView(view).
//   The page's input: pagePressed(tab) and pageReleased(tab) (a click on a
//   page, which in split view makes it active), contextMenu(page, params),
//   popup(items, run, at) (a menu from src/menus.js), fillListKey(key)
//   (whether the list under a login, address or card field took a key) and
//   hideFillListOf(tab).
//   pageEnteredFullScreen(tab) and pageLeftFullScreen(tab), for the window's
//   own full screen (see src/fullscreen.js);
//   inSight(tab), whether it is the active tab or one of its split view,
//   even while another page of it is full screen, for picture in picture;
//   runInFrame(frame, world, code, gesture) runs `code` in a frame of the
//   page in isolated world `world`, answering what it does or null.
//   closePopup(focus) and asksToShare(tab) (whether the screen sharing
//   picker is open for the tab).
//   Zoom, per site: zoomOf(url), ownZoom(url) (whether the site has a zoom
//   of its own), changeZoom(url, factor).
//   History: recordVisit(url, title) (answers the visit, or null),
//   takeBack(visit), retitle(url, title); addIcons(url, favicon), for
//   bookmarks and shortcuts without one.
//   Passwords: savesPasswords(), encrypt(password), decrypt(secret),
//   setPasswords(next) (answers whether they were saved).
//   Addresses and cards: savesAutofill() ({ address, card }, which may be
//   offered to be saved), setAutofill(next) (answers whether they were saved).
//   Asking: warn(message, detail); confirmLeave() (a page objecting to
//   being left: answers whether to leave anyway); cancelQuit(), as a page
//   kept open keeps Lit from quitting.
//
// What the tab holds, besides what the constructor sets: `pendingUrl`, the
// address being opened before it commits; `visit`, the visit its page
// recorded, and `toRecord`, the page ({ url, title }) still waiting to be
// (see committed); `restoring` while a restored back/forward list loads;
// `stopped`, a load stopped before its first page; `sleeping` while its page
// closes to sleep and `keepAwake` once one refused; `closedByUser`,
// `closeFocus` and `closeSnapshot` while it closes (see close); `claimed`
// once the person uses an agent's tab, and `cleaningUp` while it closes after
// the agent (see closeTemporary); `submitted`,
// `loginName` and `offer` for saving a password; `fillOffer` for saving an
// address or card; `swiped`, a swipe on its page went back or forward and
// its wheel events haven't paused since, and `lastWheel`, when the last came; `adsOnce`, the site ad
// blocking is stopped on until the tab leaves it; `pageId`, which names each
// page it loads, for the sharing picker; `newTabPage` while it is still on
// the page a new tab opened on (see committed); and the page's own state: `touched`,
// `edited`, `leaving`, `startedByPage`, `startedByFrame`, `response`,
// `position` and `lastFindText`.
const errors = require('./errors')
const findState = require('./find')
const historyStore = require('./history')
const passwords = require('./passwords')
const autofill = require('./autofill')
const pdf = require('./pdf')
const permissions = require('./permissions')
const pip = require('./pip')
const translation = require('./translation')
const promptQueue = require('./prompts')
const signIn = require('./signin')
const zoom = require('./zoom')
const { addressParts } = require('./url')
const { sleepy } = require('./tabs')
const { SWIPE } = require('./page')
const { navigationMenu } = require('./menus')

// Runs preloads in the frames inside a page too, for passkeys.js. page.js and
// the ad blocker's keep to the top frame. Pages get no Node either way.
const PAGE_PREFERENCES = { nodeIntegrationInSubFrames: true }
// How long (ms) a tab must be silent to stop showing as playing audio.
const SILENCE_AFTER = 1500
// Run on a page to end its full screen. A page can have one element full
// screen over another, so it leaves each (up to a point, as a page can break
// exitFullscreen). One told it may enter has not done so yet, and can't leave
// before it has; waiting for that ends soon, so as not to undo a later one.
const EXIT_FULL_SCREEN = `{
  const exit = async () => {
    try {
      for (let tries = 20; document.fullscreenElement && tries; tries--) await document.exitFullscreen()
    } catch {}
  }
  if (document.fullscreenElement) exit()
  else document.addEventListener('fullscreenchange', exit, { once: true, signal: AbortSignal.timeout(1000) })
}`
// Chromium's code for a load that was stopped, not one that failed.
const ERR_ABORTED = -3
// The isolated world Lit asks a page in, apart from the page's own scripts.
const CHECK_WORLD = 1001
// Whether the page's response had no body.
const EMPTY_RESPONSE = `performance.getEntriesByType('navigation')[0]?.decodedBodySize === 0`
// How long (ms) after a sign-in is submitted a page can still show it worked.
const LOGIN_TIME = 60000

let nextTabId = 1
// Permission and sign-in prompts and password offers, across windows.
let nextPromptId = 1
// Names each page a tab loads, so the sharing picker can tell one from the next.
let nextPageId = 1

class Tab {
  // `started` is whether it opens on something to load, rather than on the
  // search box. Its page comes with open. `agent` is the agent (see
  // src/agents.js) the tab is for while it works in it, else null.
  constructor(host, { started = false, newTabPage = false, agent = null } = {}) {
    this.host = host
    this.id = nextTabId++
    this.agent = agent
    this.view = null
    this.page = null
    this.title = ''
    this.url = ''
    this.favicon = null
    this.loading = false
    this.started = started
    this.newTabPage = newTabPage
    // The back/forward list kept to reopen it (see saveHistory).
    this.history = null
    this.find = null
    this.zoom = host.profile.settings.defaultZoom
    this.pdf = false
    this.prompts = []
    this.signIns = []
    this.submitted = null
    this.offer = null
    this.fillOffer = null
    // 'on', 'leaving' (asked to stop), or null.
    this.fullScreen = null
    this.error = null
    this.audible = false
    // When it was last on show, for maySleep.
    this.seen = Date.now()
    // What a sleeping tab needs to wake (see sleep).
    this.asleep = null
  }

  // Gives the tab its page and loads it. `webContents` is passed when a page
  // opens the tab itself, so the new page keeps its link back to the opener
  // (sign-in popups need it). `history` ({ entries, index }) restores a
  // back/forward list, of a closed tab or of the tab being duplicated; `url`
  // is then loaded only if that fails. `referrer` ({ url, policy }) is sent
  // with `url`, as a link opened from a page sends it.
  open({ url, webContents, history, referrer } = {}) {
    const page = this.attach(webContents)
    if (history) this.restore(history, url)
    else if (url) page.loadURL(url, referrer ? { httpReferrer: referrer } : {}).catch(() => {})
    // A popup can stay on the about:blank its opener writes into, without
    // ever firing did-navigate, so it gets its zoom here.
    if (webContents) this.setZoom(this.host.zoomOf(page.getURL() || 'about:blank'))
  }

  // Gives the tab a page of its own, in a view under the window's popups:
  // when it opens, and again each time it wakes. Its events act on the
  // tab while this page is the tab's, and on the window the tab is in by
  // then (`this.host`), as it can move to another.
  attach(webContents) {
    // A page a tab opened is already in its session.
    // Private pages get no DevTools, which saves its state (breakpoints and
    // the like) to the profile on disk, whatever the session. A page opened
    // by another needs PAGE_PREFERENCES both here and in its opener's
    // setWindowOpenHandler, or its frames miss them.
    const view = this.host.newView(webContents, this)
    // `page` keeps the WebContents itself: once it is destroyed (a popup
    // calling window.close(), or the tab going to sleep), Electron clears
    // `view.webContents`.
    const page = view.webContents
    this.view = view
    this.page = page
    // A page opened by another ignores the devTools preference.
    if (this.host.isPrivate) page.on('devtools-opened', () => page.closeDevTools())
    // Lit sets each page's zoom itself (setZoom). Chromium's own sharing,
    // by URL, would also zoom Lit's toolbar when a tab shows its file.
    page.setZoomMode('isolated')
    this.host.addView(view)

    page.on('did-start-loading', () => { this.loading = true; this.started = true; this.refresh() })
    page.on('did-stop-loading', () => { this.loading = false; this.leaving = false; this.settle(); this.dropSignIns(true); this.host.sync(); this.checkResponse(); this.checkLogin() })
    // The address being opened, before it commits: a tab duplicated or
    // closed before its first page commits gets it.
    // Whether the page started it (a link, a script) or Lit did (the
    // address bar, Back, a reload), for `committed`.
    page.on('did-start-navigation', ({ url, isMainFrame, isSameDocument, initiator }) => {
      if (!isMainFrame) return
      this.pendingUrl = url
      // Leaving the page, or a load that asks, drops their sign-ins, and the
      // page left asks no more (askSignIn); a load only stopped drops its own
      // (did-stop-loading).
      if (!isSameDocument) { this.leaving = true; this.dropSignIns() }
      // For onAppRedirect in src/permission-requests.js. Read now: a frame can be gone by the time
      // its navigation redirects. A new page cancels the one still on its
      // way, so this is the latest's; a move within the page (#section)
      // leaves it loading, so it changes nothing here.
      if (!isSameDocument) this.startedByFrame = Boolean(initiator?.parent)
      this.startedByPage = Boolean(initiator)
      // The address bar, Back or a reload is not the sign-in going on.
      if (!isSameDocument && !initiator) this.submitted = this.loginName = null
    })
    // Asked about in onAppRedirect, not here; a frame's is refused.
    page.on('will-redirect', (event) => { if (permissions.opensApp(event.url)) event.preventDefault() })
    // A click, key press, touch or scroll on the page since its last page
    // committed, for `committed`: a page moving on with none is redirecting.
    page.on('input-event', (_event, input) => {
      // A pause in wheel events ends a swipe's momentum (see swiped).
      if (input.type === 'mouseWheel') {
        const now = Date.now()
        if (now - this.lastWheel > SWIPE.pause) this.swiped = false
        this.lastWheel = now
      }
      if (['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'mouseWheel', 'gestureScrollBegin'].includes(input.type)) {
        this.touched = true
        // The agent's own clicks and keys come here too (see cdp in src/browser-tools.js).
        if (this.agent && this.agent.inputPage !== page) this.claimed = true
      }
      // In split view, clicking another page makes it the active one.
      if (['mouseDown', 'touchStart'].includes(input.type)) this.host.pagePressed(this)
      if (['mouseUp', 'touchEnd', 'touchCancel'].includes(input.type)) this.host.pageReleased(this)
      // Back skips pages that added themselves with no click or key press on
      // them, so one can be what makes it possible, with no other event.
      // Chromium counts it a moment later.
      const canGoBack = () => !page.isDestroyed() && page.navigationHistory.canGoBack()
      if (['mouseDown', 'rawKeyDown', 'keyDown', 'touchEnd'].includes(input.type) && !canGoBack()) {
        setTimeout(() => { if (canGoBack()) this.host.sync() }, 200)
      }
    })
    // Each new page opens at its site's zoom. A new page has no title yet; a restored one keeps its entry's title,
    // as Chromium does not announce a title it already had.
    page.on('did-navigate', (_event, url, status) => {
      const history = page.navigationHistory
      this.title = history.getEntryAtIndex(history.getActiveIndex())?.title || ''
      this.favicon = null
      this.clearTranslation()
      this.pageId = nextPageId++
      this.host.mediaPages.delete(page)
      // A new page has nothing typed into it (page-edited).
      this.edited = false
      this.find = findState.reset(this.find)
      // A new page has not asked for anything yet; the old page's requests go.
      this.dropPrompts()
      this.moveLogin(status)
      this.dropSignIns()
      this.leaving = false
      // Until checkPdf says otherwise.
      this.pdf = false
      // Leaving the site ends its Stop on This Site Once.
      if (this.adsOnce && permissions.originOf(url) !== this.adsOnce) this.adsOnce = null
      this.setZoom(this.host.zoomOf(url))
      // For checkResponse; a new object for each page.
      this.response = { status }
      this.committed(url, false)
      if (this.error) {
        this.error = null
        if (this.host.isActive(this)) this.host.show(this, false)
      }
      this.host.sync()
    })
    // A page that couldn't load, whose address and place in the back/forward
    // list are now the tab's. This event is only for those: a page that
    // breaks off halfway, or a load stopped or turned into a download, keeps
    // what the tab shows.
    page.on('did-fail-provisional-load', (_event, code, name, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return
      this.url = url
      this.title = ''
      this.favicon = null
      this.response = null
      this.fail({ kind: 'load', name })
    })
    // Within a page that failed (#section), it is still the failed one. Back
    // from a page that couldn't load or crashed is never one of these, even
    // to the same page: Chromium loads that again.
    page.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        // A route change can replace the article without replacing the
        // document. A jump to a section still belongs to the same article.
        const job = this.translation
        if (job) {
          if (job.url.split('#')[0] === url.split('#')[0]) job.url = url
          else this.clearTranslation({ restore: true })
        }
        this.committed(url, true)
      }
      // A frame's moves are in the back/forward list too.
      this.host.sync()
    })
    // A title goes to the tab's visit once it is recorded; until then the
    // visit takes the tab's latest title when it is.
    page.on('page-title-updated', (_event, title) => {
      this.title = title
      if (this.toRecord) this.toRecord.title = title
      else if (this.visit && this.host.profile.settings.saveHistory) this.host.retitle(this.visit.url, title)
      this.host.sync()
    })
    // A bookmark added by hand gets its icon the first time its page shows,
    // and a shortcut without one the first time its site does.
    // Not in a private window, so browsing there changes nothing saved.
    page.on('page-favicon-updated', (_event, favicons) => {
      this.favicon = favicons[0] || null
      if (!this.host.isPrivate) this.host.addIcons(this.url, this.favicon)
      this.host.sync()
    })
    // A short silence (between songs) doesn't count as stopping, so the
    // tab's speaker doesn't come and go.
    page.on('audio-state-changed', ({ audible }) => {
      clearTimeout(this.silence)
      if (audible) { this.audible = true; this.host.sync() }
      else this.silence = setTimeout(() => { this.audible = false; this.host.sync() }, SILENCE_AFTER)
    })
    page.on('did-stop-loading', () => { if (this.fullScreen === 'leaving') this.leaveFullScreen() })
    // The page asked to be full screen (a video's button), or stopped.
    // Electron makes the window full screen with it; the toolbar hides.
    // One granted it only after its tab was left gives it back, as does one
    // with a question in the toolbar, or an agent's, which would hide Stop.
    page.on('enter-html-full-screen', () => {
      this.fullScreen = 'on'
      this.host.pageEnteredFullScreen(this)
      this.host.sync()
      if (!this.host.isActive(this) || this.prompts.length || this.signIns.length || this.agent) this.leaveFullScreen()
    })
    page.on('leave-html-full-screen', () => {
      this.fullScreen = null
      this.host.pageLeftFullScreen(this)
      this.host.sync()
    })
    // Keys for the list under a login field, while it shows; any other goes
    // to the page. Here, so the page never answers them itself. Escape that
    // didn't close the list closes the page's find field too, as in Safari
    // and Firefox; the page still gets it, and an input method keeps its own.
    page.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isComposing || !this.host.isActive(this)) return
      if (this.host.fillListKey(input.key)) event.preventDefault()
      else if (input.key === 'Escape' && this.find) this.closeFind()
    })
    // A new page (or a reload) gets the open search run again once its
    // document is ready, without waiting for slow images; did-stop-loading
    // covers pages restored from the back-forward cache, which skip dom-ready.
    const rerunFind = () => { if (this.find?.text && this.find.requestId === null) this.search() }
    page.on('dom-ready', rerunFind)
    page.on('did-stop-loading', rerunFind)
    // Whether the page is a PDF, which zooms in its viewer (src/pdf.js).
    // Asked apart from the page's own scripts, so no page passes for one.
    const checkPdf = async () => {
      const { pageId } = this
      if (page.isDestroyed()) return
      const isPdf = (await page.executeJavaScriptInIsolatedWorld(CHECK_WORLD, [{ code: pdf.IS_PDF }]).catch(() => false)) === true
      if (this.pageId !== pageId || this.pdf === isPdf) return
      this.pdf = isPdf
      this.host.sync()
    }
    page.on('dom-ready', checkPdf)
    page.on('did-stop-loading', checkPdf)
    page.on('found-in-page', (_event, result) => {
      const next = findState.result(this.find, result)
      if (next === this.find) return
      this.find = next
      this.host.sync()
      // A step asked for while the search was starting goes now.
      if (next.matches !== null && next.queued !== null) {
        this.find = { ...next, queued: null }
        if (this.host.isActive(this)) this.findAgain(next.queued)
      }
    })
    // A page's process can also end in good order, which is no crash, nor is
    // the end of one that only holds a failed page's empty document.
    page.on('render-process-gone', (_event, { reason, exitCode }) => {
      if (reason !== 'clean-exit' && !this.error) this.fail({ kind: 'crash', reason, exitCode })
    })
    // Every tab leaves through here: after close's request, or when a page
    // closes itself (window.close() on a popup it opened). A page closed to
    // sleep leaves its tab asleep instead.
    page.on('destroyed', () => {
      if (this.page !== page) return
      this.clearTranslation()
      if (this.sleeping && !this.closedByUser) this.fellAsleep()
      else this.host.removeTab(this)
    })
    // Electron cancels an unload a page objects to without asking; ask the
    // way other browsers do, both for closing the tab and for leaving the page.
    // A page going to sleep is not asked: it stays awake, until it is next
    // on show, as it may hold something typed that would be lost.
    page.on('will-prevent-unload', (event) => {
      if (this.sleeping && !this.closedByUser) {
        this.sleeping = null
        this.keepAwake = true
        return
      }
      // Cleaning up after an agent never asks either (see closeTemporary).
      if (this.cleaningUp && !this.closedByUser) {
        delete this.cleaningUp
        delete this.closeFocus
        this.keepAwake = true
        return
      }
      if (this.host.confirmLeave()) event.preventDefault()
      // Staying cancels a close in progress, so a later close the page
      // makes itself is not taken for one made here.
      else {
        // A quit waits for every page, so staying cancels it too.
        this.host.cancelQuit()
        delete this.closedByUser
        delete this.closeFocus
        delete this.snooze
        delete this.closeSnapshot
      }
    })

    // Links and window.open become tabs right after the opener: Cmd-click
    // opens in the background (unless Settings says to switch to it),
    // everything else comes to the front.
    // The new tab outlives its opener, so closing the page a link came from
    // keeps the link's tab.
    // A link to another app loads nothing in its tab, and its prompt is on
    // this one, so that tab stays behind and closes once the app was asked for.
    // A tab an agent's page opens is the agent's too.
    page.setWindowOpenHandler(({ url, disposition }) => ({
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: PAGE_PREFERENCES },
      createWindow: (options) => {
        const toApp = permissions.opensApp(url)
        const tab = this.host.addTab({
          webContents: options.webContents,
          // One an agent works in behind the person's own stays there.
          background: toApp || (this.agent?.background && !this.host.isActive(this)) || (disposition === 'background-tab' && !this.host.profile.settings.switchToNewTabs),
          note: !toApp && !this.agent?.background,
          focus: !this.agent,
          index: this.host.indexOf(this) + 1,
          agent: this.agent,
        })
        // Perhaps opened by the person, in an agent's tab they use.
        tab.claimed = this.claimed
        const opened = tab.page
        if (toApp) opened.once('did-stop-loading', () => { if (!opened.getURL()) opened.close() })
        return opened
      },
    }))

    page.on('context-menu', (_event, params) => this.host.contextMenu(page, params))
    return page
  }

  // Loads a back/forward list ({ entries, index }) into the tab's page: a
  // closed tab reopened, a tab restored or duplicated, or one waking.
  // `url` loads if that fails.
  restore(history, url) {
    const { page } = this
    // Shows the page's address and title until it loads.
    const current = history.entries[history.index] || {}
    this.url = current.url || ''
    this.title = current.title || ''
    this.history = history
    // Reopening a page is not a new visit to it, as in other browsers.
    this.restoring = true
    // If restoring fails, the page it was on still loads.
    const retry = url || current.url
    // When neither commits, the next page is a visit again.
    const restored = () => { this.restoring = false }
    page.navigationHistory.restore(history).catch(() => {
      // Restored, though its page couldn't load; the error page says so.
      if (this.error || this.page !== page) return
      if (retry && !this.stopped && !page.isDestroyed()) page.loadURL(retry).catch(restored)
      else restored()
    })
  }

  // A tab's first load turns it from the search box into its page.
  refresh() {
    const { host } = this
    if (host.isActive(this) && !this.error && !this.signInPage() && !this.view.getVisible()) host.show(this)
    host.sync()
  }

  // A page failed: the toolbar shows why in its place (`error` as in
  // src/errors.js), until another page commits. Its find and requests go,
  // and it has no visit to take back or title.
  // Focus follows the page, but is never taken from the toolbar, where
  // someone may be typing, nor does it bring a window behind to the front.
  fail(error) {
    const { host } = this
    if (!host.has(this)) return
    this.settle()
    this.visit = null
    this.error = error
    this.clearTranslation()
    this.find = null
    this.restoring = false
    this.startedByPage = false
    this.submitted = null
    this.dropPrompts()
    host.hideFillListOf(this)
    this.dropSignIns()
    if (host.isActive(this)) host.show(this, host.mayTakeFocus())
    host.sync()
  }

  // A site can answer with an HTTP error and an empty page, which would show
  // as a blank one. The page is asked once it has loaded whether the site
  // sent it no bytes, by its navigation timing rather than its document, as
  // extensions may have added to that by then; anything else from the site
  // is left alone. The site answered, so History has it like its other
  // error pages.
  async checkResponse() {
    const { response } = this
    if (!(response?.status >= 400) || this.error || this.page.isDestroyed()) return
    const empty = await this.page.executeJavaScriptInIsolatedWorld(CHECK_WORLD, [{ code: EMPTY_RESPONSE }]).catch(() => false)
    // Another page may have come meanwhile.
    if (empty === true && this.response === response && !this.error) this.fail({ kind: 'http', status: response.status })
  }

  // Reload, for a page as it is or one that failed.
  reload(ignoreCache = false) {
    // A sleeping tab loads its page again by waking.
    if (this.asleep) return this.wake()
    if (!this.started || this.page.isDestroyed()) return
    if (this.error) this.retry(ignoreCache)
    else if (ignoreCache) this.page.reloadIgnoringCache()
    else this.page.reload()
  }

  // Loads the failed address again. Chromium reloads nothing when that would
  // send a form again, so its address is opened without the form instead (past
  // the cache, if asked, only for the page itself: Electron can't for the rest).
  retry(ignoreCache = false) {
    const url = this.url || this.page.getURL() || this.pendingUrl
    if (this.page.getURL() === url) {
      if (ignoreCache) this.page.reloadIgnoringCache()
      else this.page.reload()
    }
    if (!this.page.isLoading()) this.page.loadURL(url, ignoreCache ? { extraHeaders: 'Cache-Control: no-cache\nPragma: no-cache' } : {}).catch(() => {})
  }

  // Stops loading. A tab stopped before its first page came has nothing to
  // show, so it goes back to the search box. A restored one keeps its address
  // and back/forward list, for Reload to load, as in other browsers. Only
  // for the active tab.
  stop() {
    if (!this.started || this.page.isDestroyed()) return
    // Before its first page, a restored tab stopped is not to try again (restore).
    this.stopped = true
    this.page.stop()
    if (this.url || this.error || this.page.getURL()) return
    this.started = false
    this.pendingUrl = undefined
    this.host.show(this)
    this.host.sync()
  }

  // Back (`delta` -1) or forward (1) one page, or in a new tab next to this
  // one, with its back/forward list, as ⌘-clicked links open. Chromium may
  // skip a page that added itself to the list; the new tab can't, as Electron
  // doesn't say which those are.
  stepPage(delta, newTab) {
    if (!this.started || this.page.isDestroyed()) return
    const list = this.page.navigationHistory
    if (!newTab) return delta < 0 ? list.goBack() : list.goForward()
    const history = { entries: list.getAllEntries(), index: list.getActiveIndex() + delta }
    if (history.entries[history.index]) this.host.addTab({ history, index: this.host.indexOf(this) + 1, background: !this.host.profile.settings.switchToNewTabs, note: true })
  }

  // The pages Back or Forward leads to, to pick one, at { x, y }.
  showStepMenu(delta, at) {
    if (!this.started || this.page.isDestroyed()) return
    const list = this.page.navigationHistory
    const entries = list.getAllEntries()
    this.host.popup(navigationMenu({ entries, index: list.getActiveIndex() }, delta), (_command, index) => {
      // The list may have changed while the menu was open.
      if (this.page.isDestroyed() || list.getEntryAtIndex(index)?.url !== entries[index].url) return
      list.goToIndex(index)
      if (this.host.isActive(this)) this.host.show(this)
    }, at)
  }

  // What a copy of the tab opens with, for addTab: its back/forward list,
  // and the address to load if that fails. A tab whose first page has not
  // committed yet has no list, so its copy loads the address being opened.
  // A tab on the search box copies as blank.
  copy() {
    if (this.asleep) return { history: this.asleep.history, url: this.url }
    const destroyed = this.page.isDestroyed()
    const url = (!destroyed && this.page.getURL()) || this.url || this.pendingUrl || undefined
    const list = destroyed ? null : this.page.navigationHistory
    const entries = list ? list.getAllEntries() : []
    return entries.length ? { history: { entries, index: list.getActiveIndex() }, url } : { url }
  }

  // Asks the page to close, so its beforeunload can still keep it open; the
  // window's removeTab runs once it is gone. Only tabs closed through here
  // can be reopened. `focus` is false when the toolbar keeps focus.
  close(focus = true) {
    this.closeFocus = focus
    this.closedByUser = true
    // Read now, while the page is still there to read.
    this.closeSnapshot = this.saveHistory()
    if (this.page.isDestroyed()) this.host.removeTab(this)
    else this.page.close({ waitForBeforeUnload: true })
  }

  // Closes a tab an agent left as it finished, unless it may matter to the
  // person: they used it (`claimed`), it is pinned, or it holds something
  // typed, asked or playing. Nothing is asked, so a page that objects to
  // leaving stays, and Reopen Closed Tab keeps to the person's own tabs.
  closeTemporary(keepWindow = false) {
    if (this.closedByUser || this.pinned || this.claimed || this.edited || this.preparingField || this.keepAwake || this.page.isDestroyed()) return
    const { asking, inUse } = this.activity()
    if (asking || inUse || this.audible || this.fullScreen) return
    this.cleaningUp = keepWindow ? 'keep-window' : 'close-window'
    this.closeFocus = false
    this.page.close({ waitForBeforeUnload: true })
  }

  // Its window closed: what the page still asks is refused, a page still
  // loading is recorded, and the page closes.
  closeWithWindow() {
    for (const prompt of this.prompts) for (const callback of prompt.callbacks) callback(false)
    for (const prompt of this.signIns.splice(0)) for (const callback of prompt.callbacks) callback()
    this.settle()
    if (!this.page.isDestroyed()) this.page.close()
  }

  // Sleeping tabs. A tab out of sight for a while (the Sleep tabs setting)
  // closes its page, which frees its memory, and keeps what the tab strip
  // shows (title, icon, address) and its back/forward list, with each
  // page's scroll position and form values, to load again once shown. The
  // page is closed the way closing the tab does, so one that would ask
  // before leaving stays awake instead (will-prevent-unload).
  // `sleeping` is set while its page closes, `asleep` once it has.

  // Whether it may go to sleep now, from main's timer every minute (see
  // sleepy in src/tabs.js). `shown` is whether it is on show.
  // An agent's tab stays awake while the agent works in it.
  maySleep(now, minutes, shown) {
    if (this.sleeping || this.page.isDestroyed() || this.agent) return false
    const { asking, inUse } = this.activity()
    const site = permissions.originOf(this.url)
    const notifies = Boolean(site) && permissions.status(this.host.permissionStore.sites, site, ['notifications']) === 'allow'
    // The page's own address: a popup can be on one that never committed.
    return sleepy({ ...this, shown, url: this.started && this.url && this.pageUrl(), asking, inUse: inUse || notifies }, now, minutes)
  }

  // Whether the tab asks the person something, or its page is in use
  // whether or not it is on show.
  activity() {
    const { host, page } = this
    const inUse = page.isBeingCaptured() || page.isCurrentlyAudible() || page.isDevToolsOpened() || host.mediaPages.has(page)
    const asking = this.prompts.length > 0 || this.signIns.length > 0 || Boolean(this.offer || this.fillOffer) || host.asksToShare(this)
    return { asking, inUse }
  }

  // Sleeping would close a video in picture in picture, so a page with one
  // stays awake. Shown while that is asked, it wakes once asleep (see
  // fellAsleep).
  async sleep() {
    if (await this.inPictureInPicture()) return
    if (this.sleeping || this.asleep || this.page.isDestroyed()) return
    const history = this.liveHistory()
    if (!history) return
    this.sleeping = { history, muted: this.page.isAudioMuted() }
    this.page.close({ waitForBeforeUnload: true })
  }

  // The page closed; the tab keeps no view until it wakes. Shown meanwhile
  // (or beside the active tab in split view), it wakes right away.
  fellAsleep() {
    const { host } = this
    if (!host.has(this)) return
    host.removeView(this.view)
    this.asleep = this.sleeping
    this.sleeping = null
    this.loading = false
    clearTimeout(this.silence)
    this.audible = false
    this.leaving = false
    if (host.isActive(this)) host.show(this)
    else if (host.isShown(this)) host.reveal()
    host.sync()
  }

  // A new page for the tab, on the page it was on, as when it is reopened:
  // not a new visit. Muting belongs to the tab, so it stays. One woken
  // out of sight (Reload in its menu) counts as just seen, so it isn't put
  // back to sleep as soon as it loads.
  wake() {
    if (!this.asleep) return
    const { history, muted } = this.asleep
    this.asleep = null
    this.stopped = false
    this.seen = Date.now()
    this.attach()
    this.page.setAudioMuted(muted)
    this.restore(history)
  }

  // Copies the tab's back/forward list onto it, as it is now, for Reopen
  // Closed Tab. Read when the tab or its window closes, so scroll positions
  // and form values are fresh; a reopened tab starts with the list it was
  // restored from. A page still loading is not part of it: a tab reopens
  // as it was when closed.
  // Until its first page commits (`url` is set), Chromium's list holds
  // only its initial blank entry, so it is not read; the address being
  // loaded stands in, if any.
  saveHistory() {
    // While Save history is off, or in a private window, nothing is kept to reopen.
    if (!this.host.profile.settings.saveHistory || this.host.isPrivate) return (this.history = null)
    this.history = this.liveHistory() || this.history
    return this.history || this.pendingHistory()
  }

  // The page's back/forward list as Chromium has it now, once its first
  // page has committed; a sleeping tab's, as it was when it fell asleep.
  liveHistory() {
    if (this.asleep) return this.asleep.history
    if (this.page.isDestroyed() || !this.url) return null
    const entries = this.page.navigationHistory.getAllEntries()
    return entries.length ? { entries, index: this.page.navigationHistory.getActiveIndex() } : null
  }

  // Before its first page commits, the address being opened stands in.
  pendingHistory() {
    return !this.url && this.pendingUrl ? { entries: [{ url: this.pendingUrl, title: '' }], index: 0 } : null
  }

  // A tab's back/forward list for the next launch. Unlike saveHistory it is
  // kept while Save history is off, but then only as the page the tab is on.
  sessionHistory() {
    if (!this.started) return null
    const history = this.liveHistory() || this.history || this.pendingHistory()
    if (!history || this.host.profile.settings.saveHistory) return history
    // Without its page state, which holds form values and scroll position.
    const current = history.entries[history.index]
    return current ? { entries: [{ url: current.url, title: current.title }], index: 0 } : null
  }

  // History follows the back/forward list, and records a page only once it
  // has settled (see afterCommit in src/history.js, for the rules). A
  // restored page (a reopened or restored tab, a duplicate) is not a new
  // visit.
  committed(url, sameDocument) {
    const list = this.page.navigationHistory
    const position = { length: list.length(), index: list.getActiveIndex(), next: list.getEntryAtIndex(list.getActiveIndex() + 1)?.url }
    const before = this.position
    const left = this.url
    // A same-document move that adds or replaces an entry is always the
    // page's own (Electron names no initiator for pushState).
    const unprompted = (this.startedByPage || sameDocument) && !this.touched
    // A new tab's page left after the person used it: the tab is on a page
    // now. The page's own redirects and route changes keep the mark, as does
    // going back to it; main clears it too when it loads something there.
    if (this.touched && left && left !== url) this.newTabPage = false
    this.position = position
    this.url = url
    this.startedByPage = false
    if (this.restoring) {
      this.restoring = false
      this.touched = false
      this.toRecord = null
      this.visit = null
      return
    }
    const move = historyStore.afterCommit({ before, after: position, url, left, sameDocument, unprompted, visit: this.visit, now: Date.now() })
    if (!move) return
    this.touched = false
    if (move.takeBack) {
      this.host.takeBack(this.visit)
      this.visit = null
    }
    // A page left while loading, other than by its own doing, still counts.
    if (!move.redirected) this.settle()
    this.toRecord = { url, title: this.title }
    if (!this.page.isLoading()) this.settle()
  }

  // Records the page waiting to be. A private window records nothing.
  settle() {
    if (!this.toRecord) return
    this.visit = this.host.isPrivate ? null : this.host.recordVisit(this.toRecord.url, this.toRecord.title)
    this.toRecord = null
  }

  // History removed `url` (or everything, without one): the tab drops its
  // visit to it, and its page still loading is not recorded.
  forgetVisits(url) {
    if (!url || this.visit?.url === url) this.visit = null
    if (!url || this.toRecord?.url === url) this.toRecord = null
  }

  // Save history was turned off: it drops what it kept to reopen.
  forgetHistory() {
    this.history = null
    this.visit = null
    this.toRecord = null
    delete this.closeSnapshot
  }

  // Takes a full screen page out of it, bringing the toolbar back right
  // away, as the page may be slow to answer. Electron then restores the
  // window if the page had changed it; it needs the page to leave first.
  // Until the page has left, asking again tries again.
  leaveFullScreen() {
    if (!this.fullScreen) return
    this.fullScreen = 'leaving'
    this.host.sync()
    if (this.page.isDestroyed()) return
    // In a world of Lit's own, as a page can replace the method in its own.
    // That would wait for a page still loading, so its own world is tried
    // meanwhile, and did-stop-loading asks again if that didn't do.
    const left = this.page.isLoadingMainFrame()
      ? this.page.mainFrame.executeJavaScript(EXIT_FULL_SCREEN)
      : this.page.executeJavaScriptInIsolatedWorld(CHECK_WORLD, [{ code: EXIT_FULL_SCREEN }])
    left.catch(() => {})
  }

  // Picture in picture (src/pip.js): a video of the page in a window of its
  // own, floating over the rest. Any of the page's frames can have it, so
  // each is asked, but an empty about:blank one, which runs no preload to
  // ask through; one gone meanwhile answers null. Only one video in all of
  // Lit can be in picture in picture at a time: Chromium closes the last one.
  // `autoPip` is set while the tab's video is in it because the tab was
  // left (see leftSight).
  pipFrames() {
    if (this.page.isDestroyed()) return []
    return this.page.mainFrame.framesInSubtree.filter((frame) => frame.url && frame.url !== 'about:blank')
  }

  askFrames(action) {
    return Promise.all(this.pipFrames().map((frame) => this.askFrame(frame, action)))
  }

  // `gesture` counts it as a click on the page, which entering needs.
  askFrame(frame, action, options, gesture = false) {
    return this.host.runInFrame(frame, pip.WORLD, pip.script(action, options), gesture)
  }

  // Whether a video of the page is in picture in picture.
  async inPictureInPicture() {
    return (await this.askFrames('showing')).some((showing) => showing === true)
  }

  // The page's best video into picture in picture (see choose in
  // src/pip.js), or with `auto` only one playing with sound, and not when
  // one of its videos is in it already. `frame` and `at` ({ x, y }) take the
  // video at that point in that frame instead (a right-click on it), or its
  // best. Answers whether one went in.
  async enterPictureInPicture({ auto = false, frame = null, at = null } = {}) {
    if (frame) return (await this.askFrame(frame, 'enter', { at }, true)) === true
    const frames = this.pipFrames()
    const scans = await Promise.all(frames.map((each) => this.askFrame(each, 'scan')))
    if (auto && scans.some((scan) => scan?.showing)) return false
    // Every video of every frame, best first; one that won't go in passes
    // to the next.
    const videos = scans.flatMap((scan, i) => (Array.isArray(scan?.videos) ? scan.videos.map((video) => ({ ...video, frame: frames[i] })) : []))
    for (let best; (best = pip.choose(videos, auto, pip.AUTO_AREA)); videos.splice(videos.indexOf(best), 1)) {
      if ((await this.askFrame(best.frame, 'enter', { index: best.index }, true)) === true) return true
    }
    return false
  }

  // Takes the page's video out of picture in picture, back into the page.
  // Answers whether it had one there.
  async leavePictureInPicture() {
    this.autoPip = false
    return (await this.askFrames('leave')).some((left) => left === true)
  }

  // The Picture in Picture command: the page's video out of picture in
  // picture if one is in it, else its best one in. Answers whether a video
  // went in or out.
  async togglePictureInPicture() {
    if (this.asleep || this.sleeping) return false
    return (await this.leavePictureInPicture()) || this.enterPictureInPicture()
  }

  // The tab was left for another (see reveal in src/window.js): a video playing with
  // sound goes on in picture in picture, as the Picture in picture setting
  // says, and comes back into the page when the tab is shown again.
  async leftSight() {
    const { page, host } = this
    if (!host.profile.settings.autoPictureInPicture || !this.audible || this.asleep || this.sleeping || page.isDestroyed() || page.isAudioMuted()) return
    if (!(await this.enterPictureInPicture({ auto: true }))) return
    this.autoPip = true
    // Shown again while it went in.
    if (this.host.inSight(this)) this.cameIntoSight()
  }

  cameIntoSight() {
    if (this.autoPip) this.leavePictureInPicture()
  }

  // Zoom is per site, so changing it goes through the window's changeZoom,
  // which comes back here for every tab on that site.
  setZoom(factor) {
    this.zoom = factor
    if (!this.page.isDestroyed()) this.page.setZoomFactor(factor)
  }

  // The page's own URL, not `url`: a popup can stay on the about:blank its
  // opener writes into, which never fires did-navigate.
  // A sleeping tab's is the one it fell asleep on.
  pageUrl() {
    return this.asleep ? this.url : this.page.isDestroyed() ? '' : this.page.getURL()
  }

  // One step in (`direction` 1) or out (-1), or (0) back to the default.
  // A PDF zooms in its viewer, apart from its site's zoom (see src/pdf.js).
  zoomBy(direction) {
    const url = this.pageUrl()
    if (this.pdf) this.zoomPdf(direction)
    else if (url) this.host.changeZoom(url, direction ? zoom.step(this.zoom, direction) : this.host.profile.settings.defaultZoom)
  }

  zoomPdf(direction) {
    if (!this.page.isDestroyed()) pdf.viewerOf(this.page)?.executeJavaScript(pdf.zoomScript(direction)).catch(() => {})
  }

  // Muting belongs to the tab: it lasts across pages, until it closes.
  toggleMute() {
    if (this.asleep) {
      this.asleep.muted = !this.asleep.muted
      return this.host.sync()
    }
    if (this.page.isDestroyed()) return
    this.page.setAudioMuted(!this.page.isAudioMuted())
    this.host.sync()
  }

  // What its speaker shows: 'muted' (even while nothing plays), 'playing',
  // or null.
  audio() {
    const { page, audible, asleep } = this
    return (asleep ? asleep.muted : !page.isDestroyed() && page.isAudioMuted()) ? 'muted' : audible ? 'playing' : null
  }

  // What ad blocking does on the page at `url`: null where it does nothing
  // (it is off, or the page is no web site's), else 'block', 'site' (Stop on
  // This Site: the site's ads kind saved as Allow, in the window's
  // permission store) or 'once' (Stop on This Site Once: this tab, until it
  // leaves the site). See adsMenu and src/adblock.js.
  ads(url) {
    const site = this.host.profile.settings.blockAds && /^https?:/i.test(url || '') ? permissions.originOf(url) : null
    if (!site) return null
    if (this.adsOnce === site) return 'once'
    return permissions.status(this.host.permissionStore.sites, site, ['ads']) === 'allow' ? 'site' : 'block'
  }

  // Find in page. The window's ⌘F opens the active tab's find field in the
  // toolbar (or selects its text again); a tab on the search box has nothing
  // to search. Reopening brings back the tab's last search and runs it
  // again, in `forward`'s direction (⇧⌘G on a closed field searches
  // backward). Each is for the active tab.
  openFind(forward = true) {
    if (!this.started || this.error || this.page.isDestroyed()) return
    this.host.closePopup()
    this.leaveFullScreen()
    if (!this.find) {
      this.find = findState.open(null, this.lastFindText)
      if (this.find.text) this.search(forward)
    }
    this.host.sync()
    this.host.focusToolbar('focus-find')
  }

  // Starts a new search for the find text; results come back through
  // found-in-page. A new search starts from the page's selection, which
  // closing Find keeps, so reopening carries on from the last match.
  search(forward = true) {
    if (this.page.isDestroyed()) return
    this.find = { ...this.find, requestId: this.page.findInPage(this.find.text, { forward, findNext: true }) }
  }

  // Searches as the field changes; empty text clears the highlights.
  findText(text) {
    if (!this.find || this.page.isDestroyed()) return
    this.find = findState.setText(this.find, text)
    if (text) this.search()
    else this.page.stopFindInPage('clearSelection')
    this.host.sync()
  }

  // The next or previous match (Enter, ⇧Enter, ⌘G, ⇧⌘G). Without text yet,
  // it opens the field instead. After a navigation it starts a new search.
  findAgain(forward) {
    if (!this.find?.text) return this.openFind(forward)
    if (this.page.isDestroyed()) return
    if (this.find.requestId === null) return this.search(forward)
    // Chromium drops a step sent before a new search's first answer, so
    // it waits for that answer (see found-in-page).
    if (this.find.matches === null) { this.find = { ...this.find, queued: forward }; return }
    this.find = { ...this.find, requestId: this.page.findInPage(this.find.text, { forward, findNext: false }) }
  }

  // Escape or the close button: the page keeps the selected match, and
  // focus goes back to the page, like other browsers.
  closeFind() {
    if (!this.find) return
    this.lastFindText = this.find.text
    this.find = null
    if (!this.page.isDestroyed()) this.page.stopFindInPage('keepSelection')
    this.host.sync()
    this.host.show(this)
  }

  clearTranslation({ restore = false } = {}) {
    const job = this.translation
    if (!job) return
    job.controller.abort()
    this.translation = null
    if (restore && job.stage !== 'ask') translation.restore(this.page, job.id).catch(() => {})
  }

  translatePage() {
    if (this.asleep || this.error || this.pdf || this.leaving || this.page.isDestroyed()) return
    const url = this.page.getURL()
    if (!/^https?:/.test(url)) return
    if (!this.translation) {
      const target = this.host.profile.settings.translationLanguage
      this.translation = { id: nextPromptId++, url, target, controller: new AbortController() }
      this.translationPrompt('ask', 'Send page text to Google Translate?', 'Translate to ' + translation.languages[target])
    } else if (!this.translation.prompt) {
      this.translationPrompt('done', 'Translated to ' + translation.languages[this.translation.target], 'Show Original')
    }
    this.leaveFullScreen()
    this.host.sync()
  }

  translationPrompt(stage, site, action) {
    this.translation.stage = stage
    this.translation.prompt = {
      id: nextPromptId++, kinds: ['translation'], site, says: '',
      allow: action ? { text: action, label: action } : null,
    }
  }

  async answerTranslation(choice) {
    const job = this.translation
    if (job.stage === 'done' && choice !== 'allow') {
      job.prompt = null
    } else if (job.stage === 'ask' && choice === 'allow' && !this.leaving && this.page.getURL() === job.url) {
      this.translationPrompt('working', 'Translating to ' + translation.languages[job.target] + '…', 'Cancel')
      this.host.sync()
      try {
        const applied = await translation.apply(this.page, job)
        if (this.translation !== job) return
        if (applied === 'large') this.translationPrompt('large', 'This page is too large to translate')
        else if (applied === 'unchanged') this.translationPrompt('unchanged', 'Translation left the text unchanged')
        else if (applied) this.translationPrompt('done', 'Translated to ' + translation.languages[job.target], 'Show Original')
        else this.translationPrompt('empty', 'No page text to translate')
      } catch {
        if (this.translation !== job) return
        this.translationPrompt('error', 'Couldn’t translate this page', 'Try Again')
      }
    } else {
      this.clearTranslation({ restore: true })
      if (job.stage === 'error' && choice === 'allow') this.translatePage()
    }
    this.host.sync()
  }

  // Permission prompts: the tab's requests wait in `prompts`, one in the
  // toolbar at a time (see src/prompts.js).
  askPermission(site, kinds, callback) {
    const asked = promptQueue.ask(this.prompts, { id: nextPromptId++, site, kinds }, callback)
    for (const refused of asked.refused) refused(false)
    // Refused outright: nothing new to show.
    if (asked.prompts === this.prompts) return
    this.prompts = asked.prompts
    // The question is in the toolbar.
    this.leaveFullScreen()
    this.host.sync()
  }

  // What a prompt asks about now: its kinds without a choice yet.
  asking(prompt) {
    return permissions.undecided(this.host.permissionStore.sites, prompt.site, prompt.kinds)
  }

  // What the toolbar shows: its oldest request, else its offer to save a
  // password, address or card. Translation waits behind all of these, and
  // all of them behind an agent asking the person to sign in (`login`, see
  // src/agent-login.js).
  shownPrompt() {
    return this.login?.prompt() || promptQueue.shown(this, (prompt) => this.asking(prompt)) || this.translation?.prompt
  }

  // The handoff row stays visible alongside an HTTP sign-in form.
  toolbarPrompt() {
    return this.signIns.length ? this.login?.prompt() : this.shownPrompt()
  }

  // Refuses its waiting requests, without saving anything; and sharing.
  dropPrompts() {
    if (this.host.asksToShare(this)) this.host.closePopup(!this.page.isDestroyed())
    if (!this.prompts.length) return
    for (const prompt of this.prompts.splice(0)) for (const callback of prompt.callbacks) callback(false)
    this.host.sync()
  }

  // The toolbar's answer to the prompt on show, as the active tab. Allow or
  // Block saves the choice for the site, which answers this prompt and any
  // other it settles; dismissing (null) refuses only this request, so the
  // site can ask again. `kinds` is what the row showed; an answer to a row
  // that has since changed is ignored. An offer to save a password, an
  // address or a card, the translation bar and an agent asking for a sign-in
  // are answered here too.
  answerPrompt(promptId, kinds, choice) {
    if (this.login) return this.login.answer(promptId, choice)
    const translating = this.translation?.prompt
    if (translating && translating.id === promptId && this.shownPrompt() === translating) return this.answerTranslation(choice)
    if (this.offer && !this.prompts.length && !this.signIns.length && this.offer.id === promptId) return this.answerOffer(choice)
    if (this.fillOffer && !this.offer && !this.prompts.length && !this.signIns.length && this.fillOffer.id === promptId) return this.answerFillOffer(choice)
    const [prompt] = this.prompts
    if (prompt?.id !== promptId || !Array.isArray(kinds) || kinds.join() !== this.asking(prompt).join()) return
    if (choice) {
      const kinds = this.asking(prompt)
      prompt.answered = true
      if (this.host.permissionStore.choose(prompt.site, kinds, choice)) return
      // The choice still holds; say it won't outlast this run.
      this.host.warn('Couldn’t save site permissions', `${permissions.label(prompt.site)} ${choice === 'allow' ? 'can' : 'can’t'} ${permissions.describe(kinds)} until Lit quits, but it will be asked again after that.`)
      return
    }
    this.prompts.splice(this.prompts.indexOf(prompt), 1)
    for (const callback of prompt.callbacks) callback(false)
    this.host.sync()
  }

  // Answers every waiting request the saved choices now decide (see
  // promptQueue.settle). The window redraws the rest, as what they ask
  // about may have changed.
  settlePrompts() {
    const settled = promptQueue.settle(this.prompts, (prompt) => permissions.status(this.host.permissionStore.sites, prompt.site, prompt.kinds))
    this.prompts = settled.prompts
    for (const [callbacks, allowed] of settled.answers) for (const callback of callbacks) callback(allowed)
  }

  // Sign-in prompts: the tab's wait in `signIns`, one at a time (see
  // src/prompts.js). Electron's callbacks are each called exactly once:
  // with the username and password, or with none, which refuses it and leaves
  // the server's own response. The one on show goes before a permission
  // prompt; the one for the tab's page itself (signInPage) hides the page
  // meanwhile.
  signInPage() {
    return this.signIns.find((prompt) => prompt.main)
  }

  // A page that asks is on its way to replace the one there, whose requests
  // are refused as soon as it starts to load, so its prompt is the tab's
  // only one. It gets the keyboard, but not from someone typing in the
  // toolbar, nor in a window behind.
  askSignIn(request, callback) {
    if (!request.main && this.leaving) return callback()
    this.signIns = promptQueue.askSignIn(this.signIns, { id: nextPromptId++, ...request }, callback)
    // The question is in the toolbar.
    this.leaveFullScreen()
    this.host.hideFillListOf(this)
    if (request.main && this.host.isActive(this)) this.host.show(this, this.host.mayTakeFocus())
    this.host.sync()
  }

  // Refuses its waiting sign-ins, or (`mainOnly`) only its page's. The
  // page there is shown again; the toolbar hands back the focus.
  dropSignIns(mainOnly = false) {
    const dropped = this.signIns.filter((prompt) => prompt.main || !mainOnly)
    if (dropped.length) this.endSignIns(dropped)
  }

  endSignIns(ended, ...credentials) {
    this.signIns = this.signIns.filter((prompt) => !ended.includes(prompt))
    for (const prompt of ended) for (const callback of prompt.callbacks) callback(...credentials)
    if (this.host.isActive(this) && !this.page.isDestroyed()) this.host.show(this, false)
    this.host.sync()
  }

  // Signs in, or (`credentials` null) cancels, as the active tab. Only the
  // prompt on show: its first.
  answerSignIn(promptId, credentials) {
    const [prompt] = this.signIns
    if (prompt?.id !== promptId) return
    if (credentials) this.endSignIns([prompt], credentials.username, credentials.password)
    else this.endSignIns([prompt])
  }

  // Saving a password someone signed in with. src/page.js says what was
  // submitted, kept in `submitted` until the sign-in looks to have worked:
  // the next page, once loaded, has no password field, or the page that
  // stayed lost its own. Then `offer` asks, until it is answered or a later
  // page comes. The password never leaves main.

  // A message from src/page.js in the tab's top frame, now on `site`:
  // 'name' (the first step of a sign-in in two, kept for the second),
  // 'abandoned', 'submitted' or 'done'.
  loginMessage(message, site, value) {
    if (message === 'name') this.loginName = !this.host.savesPasswords() ? null : { site, username: value.username, at: Date.now() }
    else if (message === 'abandoned') this.submitted = this.loginName = null
    else if (message === 'submitted') this.loginSubmitted(site, value)
    else if (message === 'done') { if (this.submitted?.site === site && !this.submitted.moved) this.offerLogin() }
  }

  loginSubmitted(site, { username, password, old }) {
    const { loginName } = this
    // A click and the submit it makes both say so, the name only once.
    const before = this.submitted
    const known = before?.site === site && before.password === password && !before.moved ? before.username : loginName?.site === site && Date.now() - loginName.at < LOGIN_TIME * 5 ? loginName.username : ''
    this.loginName = null
    this.submitted = this.host.savesPasswords() ? { site, username: username || known, password, old, at: Date.now(), moved: false } : null
  }

  // A new page came, or an error page, after which nothing is saved.
  moveLogin(status) {
    this.host.hideFillListOf(this)
    if (this.submitted) {
      if (status >= 400 || Date.now() - this.submitted.at > LOGIN_TIME) this.submitted = null
      else this.submitted.moved = true
    }
    // The second step's page comes by itself; one the person went on to from
    // there is no part of it.
    if (this.loginName?.moved && this.touched) this.loginName = null
    else if (this.loginName) this.loginName.moved = true
    // Signing in often passes through more pages by itself, as does paying.
    if (this.offer && Date.now() - this.offer.at > LOGIN_TIME) this.offer = null
    if (this.fillOffer && Date.now() - this.fillOffer.at > LOGIN_TIME) this.fillOffer = null
  }

  async checkLogin() {
    const { submitted } = this
    if (!submitted?.moved || this.page.isDestroyed()) return
    const failed = await this.page.executeJavaScriptInIsolatedWorld(CHECK_WORLD, [{
      // Pages often draw their form after they load, maybe in a shadow tree,
      // so it is looked for a while.
      code: `(async () => {
        const asks = (root) => [...root.querySelectorAll('*')].some((each) => (each.matches('input[type=password]') && each.checkVisibility()) || (each.shadowRoot && asks(each.shadowRoot)))
        for (let i = 0; i < 8; i++) {
          if (asks(document)) return true
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return asks(document)
      })()`,
    }]).catch(() => null)
    // The page left before it could tell; the next one is checked.
    if (failed === null) return
    // Another page or sign-in may have come meanwhile.
    if (this.submitted !== submitted || this.page.isDestroyed() || this.page.isLoadingMainFrame()) return
    if (failed) this.submitted = null
    else this.offerLogin()
  }

  offerLogin() {
    const { host, submitted } = this
    this.submitted = null
    if (!submitted || !host.has(this) || !host.savesPasswords()) return
    const offer = passwords.offerFor(host.profile.passwords, submitted, host.decrypt)
    if (!offer) return
    this.offer = { id: nextPromptId++, site: submitted.site, action: offer.action, username: offer.username, login: offer.id, secret: offer.secret, submitted, at: Date.now() }
    host.sync()
  }

  // 'allow' saves it, 'block' never asks for the site again, null is not now.
  answerOffer(choice) {
    const { host, offer } = this
    this.offer = null
    host.sync()
    // Saved, changed or removed meanwhile (in another tab or Settings): what
    // was asked no longer holds, so ask again if there is still reason to.
    const now = passwords.offerFor(host.profile.passwords, offer.submitted, host.decrypt)
    if (choice && (now?.action !== offer.action || now.id !== offer.login || now.secret !== offer.secret)) {
      this.submitted = offer.submitted
      return this.offerLogin()
    }
    let saved = true
    if (choice === 'allow') {
      const secret = host.encrypt(offer.submitted.password)
      saved = secret !== null && host.setPasswords(passwords.put(host.profile.passwords, { site: offer.site, username: offer.username, secret }))
    } else if (choice === 'block' && offer.action === 'save') saved = host.setPasswords(passwords.neverFor(host.profile.passwords, offer.site))
    if (!saved) host.warn(choice === 'allow' ? 'Couldn’t save the password' : 'Couldn’t save that choice', 'Nothing was changed.')
  }

  // Saving passwords was turned off: what was on its way to be saved goes.
  forgetLogin() {
    this.submitted = this.loginName = this.offer = null
  }

  // Saving addresses and cards. src/forms.js says what a form held as it was
  // sent, `sent` (see readSent in src/autofill.js); the first address or card
  // in it not saved yet is offered at once, as a form that was refused is
  // seldom sent again unchanged. A card comes only from a secure page, and
  // never leaves main.
  autofillSubmitted(site, sent) {
    const { host } = this
    if (!host.has(this)) return
    const offer = autofill.offerFor(host.profile.autofill, sent, host.decrypt, this.autofillAsks(site))
    if (!offer) return
    this.fillOffer = { id: nextPromptId++, site, sent, at: Date.now(), ...offer }
    host.sync()
  }
  autofillAsks(site) {
    const saves = this.host.savesAutofill()
    return { address: saves.address, card: saves.card && autofill.secureSite(site) }
  }

  // 'allow' saves it, null is not now. There is no Never, as one site's
  // forms are no reason not to save an address or card from another's.
  // Either answer to a card leaves the form's address to offer next.
  answerFillOffer(choice) {
    const { host, fillOffer } = this
    this.fillOffer = null
    host.sync()
    if (choice === 'allow') this.saveFillOffer(fillOffer)
    if (fillOffer.kind === 'card') this.autofillSubmitted(fillOffer.site, { ...fillOffer.sent, card: null })
  }
  saveFillOffer({ site, sent, kind, address }) {
    const { host } = this
    const store = host.profile.autofill
    let next
    // Saved meanwhile (in another tab or Settings): not saved twice.
    if (kind === 'address') {
      if (store.addresses.some((each) => autofill.sameAddress(each, address))) return
      next = autofill.putAddress(store, address).store
    } else {
      // Saved or changed meanwhile: saved as things are now, if there is
      // still reason to.
      const offer = autofill.offerFor(store, { card: sent.card }, host.decrypt, this.autofillAsks(site))
      if (!offer) return
      const secret = host.encrypt(offer.card.number)
      next = secret === null ? null : autofill.putCard(store, { ...offer.card, secret }, offer.id ?? null).store
    }
    if (!next || !host.setAutofill(next)) host.warn(kind === 'card' ? 'Couldn’t save the card' : 'Couldn’t save the address', 'Nothing was changed.')
  }

  // Saving addresses or cards was turned off (`saves` says which may still
  // be): an offer of either goes.
  forgetAutofill(saves) {
    if (this.fillOffer && !saves[this.fillOffer.kind]) this.fillOffer = null
  }

  // What the toolbar draws for the tab (see onTabs in src/preload.js).
  forToolbar() {
    const { host, id, title, favicon, loading, started, find, zoom: factor, pdf: isPdf, page, signIns, error, asleep } = this
    // An extension's new tab page shows no address, as the search box doesn't.
    const url = host.isNewTabPage?.(this.url) ? '' : this.url
    const { settings } = host.profile
    // The page asking to sign in, which hides the tab's.
    const asking = this.signInPage()
    return {
      id, title, url, favicon, loading, started,
      pinned: this.pinned,
      asleep: Boolean(asleep),
      // The name of the agent working in it, which the strip marks it with.
      agent: this.agent?.name ?? null,
      canGoBack: asleep ? asleep.history.index > 0 : !page.isDestroyed() && page.navigationHistory.canGoBack(),
      canGoForward: asleep ? asleep.history.index < asleep.history.entries.length - 1 : !page.isDestroyed() && page.navigationHistory.canGoForward(),
      audio: settings.tabAudio ? this.audio() : null,
      address: addressParts(asking?.url ?? url, settings.fullAddress),
      // The address asking to sign in, not the page it would replace, so
      // another site's name is never over its prompt.
      ...(asking && { title: '', url: asking.url, favicon: null }),
      // The tab's oldest unanswered sign-in; the rest wait.
      signIn: signIns[0] && { id: signIns[0].id, name: signIns[0].name, asks: signIn.asks(signIns[0]), note: signIns[0].note, main: signIns[0].main },
      // The tab's oldest unanswered permission request; the rest wait. Then
      // its offer to save a password.
      prompt: this.toolbarPrompt(),
      // The address bar shows the zoom, to reset it, when it is not the
      // default or the site has its own (which can match a later default).
      // A PDF's viewer shows its own zoom instead.
      zoom: started && !error && !isPdf && !asking && (!zoom.same(factor, settings.defaultZoom) || host.ownZoom(asleep ? url : page.isDestroyed() ? '' : page.getURL()))
        ? zoom.percent(factor)
        : '',
      find: find && { text: find.text, active: find.active, matches: find.matches },
      // The ad blocking button: what blocking does on the page, and its
      // site's name, or null to hide the button.
      ads: started && !error && !asking && this.ads(url)
        ? { state: this.ads(url), site: permissions.label(permissions.originOf(url)) }
        : null,
      error: error && !asking && {
        ...errors.describe(error, url),
        action: error.kind === 'crash' ? 'Reload' : 'Try again',
      },
    }
  }
}

module.exports = { Tab, PAGE_PREFERENCES }
