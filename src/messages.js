// Messages from Lit's own pages and from web pages, each checked against
// what sent it: a window's toolbar (fromToolbar), one of its popups, for that
// popup alone (fromPopup), the profile picker, or a page's top frame
// (fromPage, which takes the site from Chromium, never from the message).
// What they ask goes to the sender's window, its controls (see createWindow
// in src/window.js), or the rest of Lit, which `registerMessages` takes as
// callbacks (see src/main.js) along with `ipcMain`, where it listens:
// - windowsByToolbar, windowsByPopup, openWindows, windowsOf: the windows'
//   controls, by toolbar, by popup, all of them, and a profile's.
// - profiles, picker: the profiles, and the profile picker's window, if open.
// - pickerState, popupState, settingsState, historyState, paletteSearch,
//   runCommand: what the picker and popups draw, and the palette's commands.
// - createWindow, switchProfile, addProfile, updateProfile, deleteProfile,
//   changeSetting, chooseBackground, setBackground, choosePermission,
//   forgetClosed, toggleTabSidebar: as in main.
// - setPasswords, setAutofill, setQuickSearch, setVisited: save into a profile
//   (src/profile-data.js).
// - cookiesState, removeCookies (src/site-cookies.js); removeExtension,
//   loadUnpacked, reloadUnpacked, setExtensionShortcut, openForProfile
//   (src/profile-extensions.js);
//   downloadsOf, downloadsState, removeDownloads (src/download-list.js);
//   makeDefaultBrowser (src/default-browser.js); importSources, importFrom,
//   openDiskAccess (src/browser-import.js); stopAgents(controls), which
//   lets go of the agents working in a window, showHiddenAgents(), which
//   shows the windows they keep out of sight, and revokeAgent(id), which
//   forgets a remembered agent and disconnects it (src/agents.js).
//   agentClients(), how to add Lit to other agents (src/agent-clients.js).
// - pageAccent: the accent in plain colors, for web pages (src/theme.js).
const { clipboard, shell } = require('electron')
const { SPLIT_MOST } = require('./tabs')
const historyStore = require('./history')
const downloadsStore = require('./downloads')
const permissions = require('./permissions')
const passwords = require('./passwords')
const autofill = require('./autofill')
const quickSearch = require('./quicksearch')
const findState = require('./find')
const extensionStore = require('./extensions')
const { openScreenPermission } = require('./permission-requests')
const { encrypt, decrypt, readPassword } = require('./keychain')
const { answerFrame } = require('./frames')

function registerMessages({
  ipcMain,
  windowsByToolbar, windowsByPopup, openWindows, windowsOf,
  profiles, picker,
  pickerState, popupState, settingsState, historyState, paletteSearch, runCommand,
  createWindow, switchProfile, addProfile, updateProfile, deleteProfile, changeSetting, chooseBackground, setBackground, choosePermission, forgetClosed, toggleTabSidebar,
  setPasswords, setAutofill, setQuickSearch, setVisited,
  cookiesState, removeCookies,
  removeExtension, loadUnpacked, reloadUnpacked, setExtensionShortcut, openForProfile,
  downloadsOf, downloadsState, removeDownloads,
  makeDefaultBrowser,
  importSources, importFrom, openDiskAccess,
  stopAgents, showHiddenAgents, agentClients, revokeAgent,
  pageAccent,
}) {
  // Toolbar messages, each checked against the window that sent it.
  const fromToolbar = (handler) => (event, ...args) => {
    const controls = windowsByToolbar.get(event.sender)
    if (controls) handler(controls, ...args)
  }
  ipcMain.on('navigate', fromToolbar((c, input) => typeof input === 'string' && c.navigate(input)))
  ipcMain.on('search', fromToolbar((c, text) => typeof text === 'string' && c.search(text)))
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
  ipcMain.on('toggle-sidebar', fromToolbar((c) => toggleTabSidebar(c.profile)))
  ipcMain.on('mute-tab', fromToolbar((c, id) => Number.isInteger(id) && c.toggleMute(id)))
  ipcMain.on('close-snoozed', fromToolbar((c, id) => c.closeSnoozed(id)))
  ipcMain.on('unmute-snoozed', fromToolbar((c, id) => c.unmuteSnoozed(id)))
  ipcMain.on('wake-tab', fromToolbar((c, id) => c.wakeTab(id)))
  ipcMain.on('tab-menu', fromToolbar((c, id) => c.showTabMenu(id)))
  // Stop, beside the agents' names in the strip: the agents the sidebar
  // started too.
  ipcMain.on('stop-agents', fromToolbar((c) => { stopAgents(c); c.chat.stopAll() }))
  // Show, beside the names of those working hidden.
  ipcMain.on('show-hidden-agents', fromToolbar(() => showHiddenAgents()))
  // The agent sidebar's button.
  ipcMain.on('toggle-chat', fromToolbar((c) => c.toggleChat()))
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
  // A tab dragged from the strip, the drag ending, at a point on the screen if
  // nothing took the tab, and one from another window dropped on this one's
  // toolbar (see startTabDrag).
  ipcMain.on('tab-drag', fromToolbar((c, id) => Number.isInteger(id) && c.startTabDrag(id)))
  ipcMain.handle('tab-drag-end', (event, point) => windowsByToolbar.get(event.sender)?.endTabDrag(isPoint(point) ? { x: point.x, y: point.y } : null) ?? false)
  ipcMain.on('take-guest-tab', fromToolbar((c, beforeId) => (beforeId === null || Number.isInteger(beforeId)) && c.takeGuestTab(beforeId)))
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
  const fromSnooze = (handler) => fromPopup('snooze', (c, value) => c.popupOpen() === 'snooze' && handler(c, value))
  ipcMain.handle('snooze-get', fromSnooze((c) => c.snoozeState()))
  ipcMain.on('snooze-set', fromSnooze((c, until) => c.snoozeTab(until)))
  ipcMain.on('snooze-wake', fromSnooze((c, id) => c.wakeTab(id)))
  ipcMain.on('snooze-close', fromSnooze((c) => c.closePopup()))
  const fromSettings = (handler) => fromPopup('settings', handler)
  const fromHistory = (handler) => fromPopup('history', handler)
  const fromDownloads = (handler) => fromPopup('downloads', handler)
  // Where over the pages a dragged tab is, or was dropped (see startTabDrag).
  ipcMain.handle('drop-preview', fromPopup('drop', (c, point) => c.dropPreview(point)))
  // The agent sidebar (src/chat.html, src/chat-panel.js).
  const fromChat = (handler) => fromPopup('chat', handler)
  ipcMain.handle('chat-ask', fromChat((c, text, agent, model, attached, task) => c.chat.ask(text, agent, model, attached, task ?? null)))
  ipcMain.on('chat-attach', fromChat((c, pageId, url, selection) => Number.isInteger(pageId) && c.chat.attach(pageId, url, selection === true)))
  ipcMain.on('chat-detach', fromChat((c, id) => Number.isInteger(id) && c.chat.detach(id)))
  ipcMain.on('chat-clear-context', fromChat((c, task) => c.chat.clearContext(task)))
  ipcMain.on('chat-stop', fromChat((c, task) => (Number.isInteger(task) ? c.chat.stop(task) : c.chat.stop())))
  ipcMain.on('chat-reset', fromChat((c) => c.chat.reset()))
  ipcMain.on('chat-open-task', fromChat((c, task) => Number.isInteger(task) && c.chat.openTask(task)))
  ipcMain.on('chat-remove-task', fromChat((c, task) => Number.isInteger(task) && c.chat.removeTask(task)))
  ipcMain.on('chat-choose', fromChat((c, id) => typeof id === 'string' && c.chat.choose(id)))
  ipcMain.on('chat-check', fromChat((c) => c.chat.check()))
  ipcMain.on('chat-set-up', fromChat((c, id) => typeof id === 'string' && c.chat.setUp(id)))
  ipcMain.on('chat-open-link', fromChat((c, url) => c.chat.openLink(url)))
  ipcMain.on('chat-load-models', fromChat((c) => c.chat.loadModels()))
  ipcMain.on('chat-model', fromChat((c, id, value) => typeof id === 'string' && typeof value === 'string' && value.length <= 200 && c.chat.setModel(id, value)))
  ipcMain.on('chat-close', fromChat((c) => c.chat.close()))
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
    const open = picker()
    if (open && event.sender === open.webContents) return handler(...args)
  }
  ipcMain.handle('picker-get', fromPicker(() => pickerState()))
  // Picking a profile opens a new window of it, even when it has one open.
  ipcMain.on('picker-open', fromPicker((id) => {
    const profile = profiles().find((each) => each.id === id)
    if (profile && !profile.deleted) createWindow({ profile })
  }))
  // One at a time, so a double-click adds one profile. addProfile puts the
  // new one at `index` before it waits for anything.
  let pickerAdding = false
  ipcMain.handle('picker-add', fromPicker(async () => {
    if (pickerAdding) return
    pickerAdding = true
    try {
      const index = profiles().length
      const error = await addProfile()
      if (error) return pickerState(error)
      createWindow({ profile: profiles()[index] }).openPopup('settings', 'profiles')
    } finally {
      pickerAdding = false
    }
  }))
  ipcMain.handle('picker-show', fromPicker((on) => pickerState(changeSetting(profiles()[0], 'profilePicker', on))))
  // Profiles: adding, changing and deleting answer with the state.
  ipcMain.handle('profiles-add', fromSettings(async (c) => settingsState(c.profile, await addProfile())))
  ipcMain.handle('profiles-update', fromSettings((c, id, changes) => settingsState(c.profile, updateProfile(id, { name: changes?.name, color: changes?.color }))))
  ipcMain.handle('profiles-delete', fromSettings(async (c, id) => settingsState(c.profile, await deleteProfile(c.win, id))))
  ipcMain.on('profiles-open', fromSettings((c, id) => {
    const profile = profiles().find((each) => each.id === id)
    if (!profile) return
    c.closePopup()
    switchProfile(profile)
  }))
  // Revokes a remembered agent (state.agentGrants), from any profile's
  // Settings; every open Settings hears of it through settings-changed.
  ipcMain.on('agents-revoke', fromSettings((_c, id) => revokeAgent(id)))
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
  // Quick search sites: changing one or adding one (`id` null adds),
  // turning one off or on, and removing one (a built-in one goes back to how
  // it comes, on or off as it was). Each answers with the state, with `error` if nothing changed.
  const saveQuickSearch = (c, next, error) => {
    if (error) return settingsState(c.profile, error)
    if (next === c.profile.quickSearch) return settingsState(c.profile)
    return settingsState(c.profile, setQuickSearch(c.profile, next) ? undefined : 'Couldn’t save quick search sites, so nothing was changed.')
  }
  ipcMain.handle('quick-search-save', fromSettings((c, id, values) => {
    const { store, error } = quickSearch.put(c.profile.quickSearch, typeof id === 'string' ? id : null, values)
    return saveQuickSearch(c, store, error)
  }))
  ipcMain.handle('quick-search-switch', fromSettings((c, id, on) => saveQuickSearch(c, quickSearch.setOn(c.profile.quickSearch, id, on === true))))
  ipcMain.handle('quick-search-remove', fromSettings((c, id) => saveQuickSearch(c, quickSearch.remove(c.profile.quickSearch, id))))
  ipcMain.handle('passwords-copy', fromSettings(async (c, id) => {
    const { password, error } = await readPassword(c.profile, id)
    if (password !== undefined) clipboard.writeText(password)
    return error ? { error } : { copied: password !== undefined }
  }))

  // How to add Lit to another agent (src/agent-clients.js); answers whether
  // it was copied.
  ipcMain.handle('agent-setup-copy', fromSettings((_c, name) => {
    const client = agentClients().find((each) => each.name === name)
    if (client) clipboard.writeText(client.snippet)
    return Boolean(client)
  }))

  ipcMain.handle('cookies-get', fromSettings((c) => cookiesState(c.profile)))
  // Extensions: removing one (after asking; by id, or by folder for an
  // unpacked one that didn't load), loading one unpacked (asking for its
  // folder) and loading an unpacked one again answer with the state, with
  // `error` if it went wrong; its options and the Web Store open in a tab,
  // closing Settings.
  ipcMain.handle('extensions-remove', fromSettings(async (c, id) => settingsState(c.profile, typeof id === 'string' ? await removeExtension(c.win, c.profile, id) : undefined)))
  ipcMain.handle('extensions-load-unpacked', fromSettings(async (c) => settingsState(c.profile, await loadUnpacked(c.win, c.profile))))
  ipcMain.handle('extensions-reload', fromSettings(async (c, folder) => settingsState(c.profile, typeof folder === 'string' ? await reloadUnpacked(c.profile, folder) : undefined)))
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
  // A two-finger swipe at the page's edge (createSwiper in src/page.js), from
  // its top frame. 'swipe-can' answers whether its tab can go back (-1) or
  // forward (1) while swipes are on, with what the arrow needs, { zoom,
  // accent, onAccent }, else null; always, as the page waits for it.
  // 'swipe' goes.
  const fromTop = (event) => event.senderFrame && !event.senderFrame.isDestroyed() && event.senderFrame === event.sender.mainFrame
  ipcMain.on('swipe-can', (event, direction) => {
    const can = fromTop(event) && isStep(direction) && [...openWindows].some((controls) => controls.canSwipe(event.sender, direction))
    event.returnValue = can ? { zoom: event.sender.getZoomFactor(), ...pageAccent() } : null
  })
  ipcMain.on('swipe', (event, direction) => {
    if (fromTop(event) && isStep(direction)) for (const controls of openWindows) controls.swipe(event.sender, direction)
  })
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
  ipcMain.on('toast-open', fromPopup('toast', (c, generation) => c.toast.open(generation)))
  ipcMain.on('toast-expire', fromPopup('toast', (c, generation) => c.toast.expire(generation)))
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
}

module.exports = { registerMessages }
