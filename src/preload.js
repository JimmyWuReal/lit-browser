// The only bridge between Lit's own pages (the toolbar, the address bar's
// suggestions, the background tab note, the command palette, the profile picker, an agent's question, the agent sidebar, and the Settings, History and Downloads popups) and the
// main process. Web pages get src/page.js instead.
const { contextBridge, ipcRenderer } = require('electron')

const on = (channel, callback) => ipcRenderer.on(channel, (_event, value) => callback(value))

// The accent color (src/theme.js) on :root, for src/theme.css: asked for
// at once, so a page never draws in the wrong one, and again on a change.
function paintAccent({ accent, onAccent }) {
  const paint = () => {
    document.documentElement.style.setProperty('--accent', accent)
    document.documentElement.style.setProperty('--on-accent', onAccent)
  }
  if (document.documentElement) paint()
  else document.addEventListener('DOMContentLoaded', paint, { once: true })
}
paintAccent(ipcRenderer.sendSync('accent'))
on('accent', paintAccent)

contextBridge.exposeInMainWorld('lit', {
  navigate: (input) => ipcRenderer.send('navigate', input),
  // Searches for `text` with the search engine, even if it looks like an address.
  search: (text) => ipcRenderer.send('search', text),
  newTab: () => ipcRenderer.send('new-tab'),
  // `focus: false` keeps keyboard focus in the toolbar.
  closeTab: (id, focus = true) => ipcRenderer.send('close-tab', id, focus),
  activateTab: (id, focus = true) => ipcRenderer.send('activate-tab', id, focus),
  // Lets go of the agents working in the window (see src/agents.js).
  stopAgents: () => ipcRenderer.send('stop-agents'),
  // Shows the windows agents keep out of sight.
  showHiddenAgents: () => ipcRenderer.send('show-hidden-agents'),
  // Before another tab, or last (null).
  moveTab: (id, beforeId) => ipcRenderer.send('move-tab', id, beforeId),
  // One place left (-1) or right (1), from where it is by then.
  nudgeTab: (id, direction) => ipcRenderer.send('nudge-tab', id, direction),
  // Focus to the active tab's page, or what stands in for it.
  focusActive: () => ipcRenderer.send('focus-active'),
  // { activeId, navigationButtons, framed, tabsAt, split, actionTab, agents, hiddenAgents, tabs: [{ id, title, url, address, favicon, loading,
  // started, asleep, agent, canGoBack, canGoForward, audio, find, zoom, signIn, prompt, error }] },
  // `agents` being the names of the agents working in the window,
  // `hiddenAgents` of those at work in windows out of sight, and a
  // tab's `agent` the name of the one working in it, or null,
  // `asleep` being a tab whose page is closed until it is shown,
  // `address` being the url's parts to draw (addressParts in src/url.js),
  // `zoom` '125%', or '' at the default zoom, `signIn` what asks for a
  // username and password, { id, name, asks, note, main }, `main` when it is
  // the page itself, and `prompt` the tab's permission request or offer to save
  // a password, { id, site, kinds, says, allow, block }: what to say after the
  // site, and the two buttons, { text, label } (block null for none). Both can
  // be undefined. `audio` is
  // 'playing', 'muted' or null. `error` is
  // what to show instead of a page that failed, { title, detail, code,
  // action }, or null.
  onTabs: (callback) => on('tabs', callback),
  // Split view while it shows: { ids, rects: [{ x, y, width, height }],
  // dividers: [{ path, index, dir, share, x, y, width, height }], gap }, its pages'
  // places in the window and the dividers between them (see splitLayout in
  // src/tabs.js), or null. Comes before the tabs it goes with. The tabs say
  // all its tabs as `split`, shown or not.
  onPanes: (callback) => on('panes', callback),
  // Drags a split view divider to `at` across the window (x for a 'row'
  // group's, y for a 'column''s), or makes its group even (null).
  resizeSplit: (path, index, at) => ipcRenderer.send('split-resize', path, index, at),
  // A tab dragged from the strip, and that drag being over: dropped where
  // nothing took it, at `point` ({ x, y } on the screen), or taken (null).
  // Answers whether the tab left the window.
  dragTab: (id) => ipcRenderer.send('tab-drag', id),
  endTabDrag: (point) => ipcRenderer.invoke('tab-drag-end', point),
  // A tab dragged from another window that this one can take, { pinned }, or
  // null for one it can't; and taking it, before tab `beforeId` or last (null).
  onGuestTab: (callback) => on('guest-tab', callback),
  takeGuestTab: (beforeId) => ipcRenderer.send('take-guest-tab', beforeId),
  // The drop view (src/drop.html): the rect the dragged tab would fill at
  // { x, y }, or null; dropping it there; and the drag being over.
  dropPreview: (point) => ipcRenderer.invoke('drop-preview', point),
  dropTab: (point) => ipcRenderer.send('drop-tab', point),
  onDropClear: (callback) => ipcRenderer.on('drop-clear', () => callback()),
  // The tab sidebar's width, as chosen; narrow windows show it narrower.
  onSidebarWidth: (callback) => on('sidebar-width', callback),
  // The room the agent sidebar takes from the pages' right while it shows.
  onChatRoom: (callback) => on('chat-room', callback),
  // Drags the tab sidebar's edge to x in the window, saving it on release
  // (`done`), or resets its width (null); or moves it with ← (-1) or → (1).
  resizeSidebar: (x, done = false) => ipcRenderer.send('sidebar-resize', x, done),
  nudgeSidebar: (direction, big = false) => ipcRenderer.send('sidebar-nudge', direction, big),
  // Puts tab `id` in place of the blank tab of a new split view.
  pickForSplit: (blankId, id) => ipcRenderer.send('split-pick', blankId, id),
  onFocusAddress: (callback) => ipcRenderer.on('focus-address', () => callback()),
  // The error page's buttons, for the tab it is on.
  reload: (tabId) => ipcRenderer.send('reload', tabId),
  goBack: (tabId) => ipcRenderer.send('go-back', tabId),
  // The toolbar's Back (`delta` -1), Forward (1) and Reload buttons, for the
  // tab they showed. Back and Forward can open in a new tab instead, or list
  // where they lead, at { x, y } in the window; Reload can skip the cache.
  step: (tabId, delta, newTab = false) => ipcRenderer.send('step', tabId, delta, newTab),
  showStepMenu: (tabId, delta, at) => ipcRenderer.send('step-menu', tabId, delta, at),
  reloadTab: (tabId, ignoreCache = false) => ipcRenderer.send('reload-tab', tabId, ignoreCache),
  stop: (tabId) => ipcRenderer.send('stop', tabId),
  // Main shows an error page and gives it focus; focusPage hands it to the
  // page once there is one again.
  onFocusError: (callback) => ipcRenderer.on('focus-error', () => callback()),
  focusPage: (tabId) => ipcRenderer.send('focus-page', tabId),
  openSettings: () => ipcRenderer.send('open-settings'),
  // The strip's sidebar button: View › Show Tab Sidebar.
  toggleSidebar: () => ipcRenderer.send('toggle-sidebar'),
  // The strip's agent sidebar button: View › Show Agent Sidebar.
  toggleChat: () => ipcRenderer.send('toggle-chat'),
  // The profile button: { name, color, shown }, not shown while there is only
  // one profile. Its menu opens at { x, y }, in the window.
  onProfile: (callback) => on('profile', callback),
  openProfileMenu: (at) => ipcRenderer.send('profile-menu', at),
  // The ad blocking button's menu, for the tab it showed.
  openAdsMenu: (tabId, at) => ipcRenderer.send('ads-menu', tabId, at),
  // Extensions' toolbar buttons, through electron-chrome-extensions'
  // messages for the toolbar's own session (none in a private window, where
  // `extensionActions` answers undefined). It answers { actions: [{ id,
  // title, text, color, iconModified, tabs }] }, `tabs` holding what an
  // extension set for one page (by WebContents id) over that. Each button's
  // icon is crx://extension-icon/<id>/<size>/<resize>?tabId=<page>.
  // onExtensionActions is told when any of it changes. Clicking one
  // (`activateExtension`) runs it on the page `tabId` (the tabs' actionTab),
  // its popup hanging from `rect`, the button's place in the window.
  extensionActions: () => ipcRenderer.invoke('crx-msg-remote', '_self', 'browserAction.getState'),
  onExtensionActions(callback) {
    ipcRenderer.invoke('crx-msg-remote', '_self', 'browserAction.addObserver').catch(() => {})
    ipcRenderer.on('browserAction.update', () => callback())
  },
  activateExtension: (id, tabId, rect) => ipcRenderer.invoke('crx-msg-remote', '_self', 'browserAction.activate', { eventType: 'click', extensionId: id, tabId, anchorRect: rect, alignment: '' }),
  // A button's right-click menu, at { x, y } in the window.
  showExtensionMenu: (id, at) => ipcRenderer.send('extension-menu', id, at),
  // Main asks for a button to be clicked (an extension's shortcut, or
  // action.openPopup), so its popup hangs from it.
  onExtensionClick: (callback) => on('extension-click', callback),
  openDownloads: () => ipcRenderer.send('open-downloads'),
  // The downloads indicator: { count, active, progress }, `progress` being
  // 0–1, or null while none is running or one has no known size.
  onDownloads: (callback) => on('downloads', callback),
  // Answers a permission prompt: 'allow', 'block', or null to dismiss it.
  // `kinds` is what the prompt showed, so a stale answer is ignored.
  answerPermission: (tabId, promptId, kinds, choice) => ipcRenderer.send('answer-permission', tabId, promptId, kinds, choice),
  // Answers a sign-in prompt: { username, password }, or null to cancel.
  // Main gives the prompt with that id the focus, maybe before it is drawn.
  answerSignIn: (tabId, promptId, credentials) => ipcRenderer.send('answer-sign-in', tabId, promptId, credentials),
  onFocusSignIn: (callback) => on('focus-sign-in', callback),
  // Puts the active page back at the default zoom.
  resetZoom: () => ipcRenderer.send('reset-zoom'),
  // Find in page, on the tab the toolbar shows (main ignores a tab that is
  // no longer active). Its state comes with onTabs as tab.find:
  // { text, active, matches } or null while closed.
  find: (tabId, text) => ipcRenderer.send('find', tabId, text),
  findAgain: (tabId, forward = true) => ipcRenderer.send('find-again', tabId, forward),
  closeFind: (tabId) => ipcRenderer.send('close-find', tabId),
  onFocusFind: (callback) => ipcRenderer.on('focus-find', () => callback()),
  // Address bar suggestions. `suggest` shows what fits `text` under the
  // field and answers with it: quick search sites for a half-typed
  // shortcut, [{ kind: 'site', id, name, alias, icon, shortcut }], else open tabs
  // ({ kind: 'tab', id, url, title }), bookmarks and
  // pages from history, [{ url, title, bookmarked? }] ([] when none match or suggestions are off); `rect` is { x, y, width },
  // where the list goes. `selectSuggestion` highlights one (-1 for none).
  // onSuggestionsGrown is the search engine's suggestions arriving after,
  // { text, items }: the whole list for `text`, its searches, { kind:
  // 'search', text }, added at the end.
  suggest: (text, rect) => ipcRenderer.invoke('suggest', text, rect),
  onSuggestionsGrown: (callback) => on('suggestions-grown', callback),
  selectSuggestion: (index) => ipcRenderer.send('suggestions-select', index),
  // `blur` when the field lost focus, maybe to a click on the list.
  closeSuggestions: (blur = false) => ipcRenderer.send('suggestions-close', blur),
  // Quick search: { prefix, sites: [{ id, name, aliases, icon }] }, or
  // null while it is off. onQuickSearchPick is a site clicked in the
  // suggestions, { id, alias }, to show as the field's chip.
  onQuickSearch: (callback) => on('quick-search', callback),
  onQuickSearchPick: (callback) => on('quick-search-pick', callback),
  // Mutes or unmutes a tab.
  toggleMute: (id) => ipcRenderer.send('mute-tab', id),
  closeSnoozed: (id) => ipcRenderer.send('close-snoozed', id),
  unmuteSnoozed: (id) => ipcRenderer.send('unmute-snoozed', id),
  wakeTab: (id) => ipcRenderer.send('wake-tab', id),
  snooze: {
    get: () => ipcRenderer.invoke('snooze-get'),
    onOpen: (callback) => on('snooze-open', callback),
    set: (until) => ipcRenderer.send('snooze-set', until),
    wake: (id) => ipcRenderer.send('snooze-wake', id),
    close: () => ipcRenderer.send('snooze-close'),
  },
  // The right-click menu for a tab.
  showTabMenu: (id) => ipcRenderer.send('tab-menu', id),
  // The new tab background as { type, bytes }, or null for none.
  onBackground: (callback) => on('background', callback),
  // { 'shortcuts.newTab': '⌘T', ... }, '' for a command without one.
  onShortcuts: (callback) => on('shortcuts', callback),
  // The bookmark bar: { visible, items } (see src/bookmarks.js).
  onBookmarks: (callback) => on('bookmarks', callback),
  // Bookmarks the active page, or edits its bookmark.
  bookmarkPage: () => ipcRenderer.send('bookmark-page'),
  // Opens a bookmark here, or (`newTab`) in a new tab.
  openBookmark: (id, newTab = false) => ipcRenderer.send('bookmark-open', id, newTab),
  // The right-click menu for a bookmark or folder, or (null) the bar. `at`
  // ({ x, y }, in the window) is where a form it opens goes.
  showBookmarkMenu: (id, at) => ipcRenderer.send('bookmark-menu', id, at),
  // Into a folder (null for the bar), before another item there or last.
  moveBookmark: (id, folderId, beforeId) => ipcRenderer.send('bookmark-move', id, folderId, beforeId),
  // Lists what is in a folder, or (an array of ids) the bookmarks that do
  // not fit the bar, at `at`.
  listBookmarks: (folderOrIds, at) => ipcRenderer.send('bookmark-list', folderOrIds, at),
  // The new tab's shortcuts: { visible, room, items } (see sendTiles in src/window.js).
  onTiles: (callback) => on('tiles', callback),
  // Opens one here, or (`newTab`) in a new tab.
  openTile: (id, newTab = false) => ipcRenderer.send('tile-open', id, newTab),
  // Its right-click menu at `at`; its Edit form opens at `formAt`.
  showTileMenu: (id, at, formAt) => ipcRenderer.send('tile-menu', id, at, formAt),
  // The form that adds one, at `at`.
  addTile: (at) => ipcRenderer.send('tile-add', at),
  // Moves one before `beforeId`, or (null) last.
  moveTile: (id, beforeId) => ipcRenderer.send('tile-move', id, beforeId),
  // For the Bookmarks popup only: a list of bookmarks, or the form that
  // edits one (see bookmarksState in src/bookmark-popup.js).
  bookmarks: {
    get: () => ipcRenderer.invoke('bookmarks-get'),
    // { title, url?, folderId? }; answers { error } when it can't be saved.
    save: (values) => ipcRenderer.invoke('bookmarks-save', values),
    remove: () => ipcRenderer.send('bookmarks-remove'),
    close: () => ipcRenderer.send('bookmarks-close'),
    onOpen: (callback) => on('bookmarks-open', callback),
    onChanged: (callback) => on('bookmarks-changed', callback),
  },
  // For the agent sidebar only (src/chat.html). State is { agent, agents:
  // [{ id, name, installed, signedIn, running, model, models }], checking,
  // problem, browsing, model, page, pages, attached, maxPages, task, tasks, full, taskIds,
  // messages, running }: the agent chatted with; each agent, `installed`
  // and `signedIn` null while not yet known (signedIn also when it couldn't say), its model setting
  // ('' for its own default) and the models it offers ([{ id, name,
  // note? }], null until it has said); whether they are being looked
  // for; why setting one up failed, or null; whether agents may browse;
  // the model the agent answers with, { id, name }, id '' for its own
  // default; available pages, attached chips, and the task on show.
  // The renderer keeps a draft for each task ID (see src/chat-panel.js).
  onChatState: (callback) => on('chat-state', callback),
  onChatFocus: (callback) => ipcRenderer.on('chat-focus', () => callback()),
  // Send only the attachments whose chips the person saw.
  chatAsk: (text, agent, model, attached = [], task = null) => ipcRenderer.invoke('chat-ask', text, agent, model, attached, task),
  chatAttach: (pageId, url, selection) => ipcRenderer.send('chat-attach', pageId, url, selection),
  chatDetach: (id) => ipcRenderer.send('chat-detach', id),
  chatClearContext: (task) => ipcRenderer.send('chat-clear-context', task),
  // Stops the task `task`'s run, the one on show's by default.
  chatStop: (task = null) => ipcRenderer.send('chat-stop', task),
  // A new task, the others kept; puts the task `id` on show; takes it out
  // (not while it runs).
  chatReset: () => ipcRenderer.send('chat-reset'),
  chatOpenTask: (id) => ipcRenderer.send('chat-open-task', id),
  chatRemoveTask: (id) => ipcRenderer.send('chat-remove-task', id),
  chatChoose: (id) => ipcRenderer.send('chat-choose', id),
  chatCheck: () => ipcRenderer.send('chat-check'),
  // Opens Terminal to install the agent `id` and sign in to it.
  chatSetUp: (id) => ipcRenderer.send('chat-set-up', id),
  chatOpenLink: (url) => ipcRenderer.send('chat-open-link', url),
  // The model picker: it opened; `value` picked as agent `id`'s model
  // ('' for its own default), which also chooses `id`.
  chatLoadModels: () => ipcRenderer.send('chat-load-models'),
  chatModel: (id, value) => ipcRenderer.send('chat-model', id, value),
  chatClose: () => ipcRenderer.send('chat-close'),

  // For the Settings popup only; main ignores these from anywhere else.
  // State is { sections, values, labels, previews, sitePermissions, passwords, autofill, extensions, quickSearchSites,
  // profileId, profiles, profileColors, defaultBrowser, agentGrants, error? } (see settingsState in main),
  // for the window's profile, with the `section` to show as it opens, if any.
  settings: {
    get: () => ipcRenderer.invoke('settings-get'),
    set: (key, value) => ipcRenderer.invoke('settings-set', key, value),
    // A site's choice for one kind: 'allow', 'block', or null to forget it.
    setPermission: (site, kind, choice) => ipcRenderer.invoke('permissions-set', site, kind, choice),
    // Saved passwords. Removing answers with the state; revealing (after
    // Touch ID, where there is one) with { password } or { error }, and
    // copying with {} or { error }.
    removePassword: (id) => ipcRenderer.invoke('passwords-remove', id),
    askAgain: (site) => ipcRenderer.invoke('passwords-ask-again', site),
    revealPassword: (id) => ipcRenderer.invoke('passwords-reveal', id),
    copyPassword: (id) => ipcRenderer.invoke('passwords-copy', id),
    // The setup of one of state.agentClients, by name; answers whether it
    // was copied.
    copyAgentSetup: (name) => ipcRenderer.invoke('agent-setup-copy', name),
    // Saved addresses and cards (state.autofill, see list in
    // src/autofill.js). Saving takes the id of the one to change, or null to
    // add one, and what the form holds: an address's fields, or a card's {
    // number, name, month, year }, `number` empty to keep it. Each answers
    // with the state, with `error` if nothing changed.
    saveAddress: (id, values) => ipcRenderer.invoke('autofill-save-address', id, values),
    saveCard: (id, values) => ipcRenderer.invoke('autofill-save-card', id, values),
    removeAutofill: (id) => ipcRenderer.invoke('autofill-remove', id),
    // Quick search sites (state.quickSearchSites, see forSettings in
    // src/quicksearch.js). Saving takes the id of the one to change, or null
    // to add one, and { name, aliases, search }; removing one added deletes
    // it, and a built-in one goes back to how it comes, on or off as it was. Each answers with
    // the state, with `error` if nothing changed.
    saveQuickSite: (id, values) => ipcRenderer.invoke('quick-search-save', id, values),
    switchQuickSite: (id, on) => ipcRenderer.invoke('quick-search-switch', id, on),
    removeQuickSite: (id) => ipcRenderer.invoke('quick-search-remove', id),
    // The profile's cookies, as { domains, error? } (see cookiesState in
    // main). Removing takes { domain } for a domain's, { domain, name, path,
    // hostOnly } for one, or null for all, which asks first and answers null if not.
    cookies: () => ipcRenderer.invoke('cookies-get'),
    removeCookies: (target) => ipcRenderer.invoke('cookies-remove', target),
    // The profile's extensions come with the state, as `extensions`: [{ id,
    // name, version, description, options, icon, commands: [{ name, label,
    // accelerator }], folder?, error? }], `folder` for one loaded unpacked
    // and `error` (with no id) for one of those that didn't load. Removing
    // one (by id, else folder) asks first and answers with the state, as do
    // loading one unpacked, which asks for its folder, and loading an
    // unpacked one's folder again; its options and the Chrome Web Store
    // open in a tab.
    removeExtension: (id) => ipcRenderer.invoke('extensions-remove', id),
    loadUnpackedExtension: () => ipcRenderer.invoke('extensions-load-unpacked'),
    reloadExtension: (folder) => ipcRenderer.invoke('extensions-reload', folder),
    // An extension command's shortcut ('' for none): the state, with
    // `error` if it can't be used.
    setExtensionShortcut: (id, command, accelerator) => ipcRenderer.invoke('extensions-shortcut', id, command, accelerator),
    openExtensionOptions: (id) => ipcRenderer.send('extensions-options', id),
    openWebStore: () => ipcRenderer.send('extensions-store'),
    // Profiles. All but openProfile answer with the new state.
    addProfile: () => ipcRenderer.invoke('profiles-add'),
    // { name? , color? }
    updateProfile: (id, changes) => ipcRenderer.invoke('profiles-update', id, changes),
    // Asks first.
    deleteProfile: (id) => ipcRenderer.invoke('profiles-delete', id),
    openProfile: (id) => ipcRenderer.send('profiles-open', id),
    // Revoking a remembered agent updates state.agentGrants (items and
    // any persistence warning) through onChanged.
    revokeAgent: (id) => ipcRenderer.send('agents-revoke', id),
    // Asks macOS to make Lit the default browser; answers with the state.
    makeDefaultBrowser: () => ipcRenderer.invoke('default-browser-make'),
    // Import from other browsers: their profiles, with how much each holds
    // (see importSources in src/browser-import.js), and importing { source, bookmarks,
    // history, passwords } from one, which answers with the state and
    // `imported`, the counts added. Reading Safari takes Full Disk Access,
    // which openDiskAccess shows in System Settings.
    importSources: () => ipcRenderer.invoke('import-sources'),
    importFrom: (choice) => ipcRenderer.invoke('import-run', choice),
    openDiskAccess: () => ipcRenderer.send('import-disk-access'),
    // The new tab background: choosing asks for an image first. Both
    // answer with the state.
    chooseBackground: () => ipcRenderer.invoke('background-choose'),
    removeBackground: () => ipcRenderer.invoke('background-remove'),
    close: () => ipcRenderer.send('settings-close'),
    // While on, key presses come back through onShortcutPressed as
    // { accelerator } ('' clears) or { cancel: true }, not to the menu.
    // `layout` is the keyboard's { code: character } map.
    record: (on, layout) => ipcRenderer.send('settings-record', on, layout),
    onShortcutPressed: (callback) => on('shortcut-pressed', callback),
    onOpen: (callback) => on('settings-open', callback),
    onChanged: (callback) => on('settings-changed', callback),
  },
  // For the History popup only. State is { entries: [{ url, title, time }],
  // enabled, closedTabs, error? } (see historyState in main), newest first.
  history: {
    get: () => ipcRenderer.invoke('history-get'),
    // `background` opens it in a new tab behind the current one.
    open: (url, background = false) => ipcRenderer.send('history-open-page', url, background),
    // Both answer with the new state, with `error` if nothing changed.
    remove: (url) => ipcRenderer.invoke('history-remove', url),
    clear: () => ipcRenderer.invoke('history-clear'),
    close: () => ipcRenderer.send('history-close'),
    onOpen: (callback) => on('history-open', callback),
    onChanged: (callback) => on('history-changed', callback),
  },
  // For the address bar's suggestions list only: it shows the items
  // (onShow, { items, text, generation }, as `suggest` answers them for `text`), highlights the one
  // the toolbar selects, and says which one was clicked, on which list.
  suggestions: {
    pick: (index, generation) => ipcRenderer.send('suggestions-pick', index, generation),
    onShow: (callback) => on('suggestions-show', callback),
    onSelect: (callback) => on('suggestions-select', callback),
    onHide: (callback) => ipcRenderer.on('suggestions-hide', () => callback()),
  },
  // For the list under a page's field only (src/fill.html): it shows the
  // site's logins, or the addresses or cards (onShow, { kind, items: [{ id,
  // title, detail }], header, generation }, the last item Manage…, id
  // 'manage'), highlights the one main selects, and says which was clicked.
  fill: {
    pick: (id, generation) => ipcRenderer.send('fill-pick', id, generation),
    onShow: (callback) => on('fill-show', callback),
    onSelect: (callback) => on('fill-select', callback),
    onHide: (callback) => ipcRenderer.on('fill-hide', () => callback()),
  },
  // For the background tab note only (src/toast.html): it shows how many
  // tabs opened and the last one's page (onShow, { generation, count, title,
  // url, favicon }), shows that tab when clicked (open), and says when its
  // time ran out (expire).
  toast: {
    open: (generation) => ipcRenderer.send('toast-open', generation),
    expire: (generation) => ipcRenderer.send('toast-expire', generation),
    onShow: (callback) => on('toast-show', callback),
    onHide: (callback) => ipcRenderer.on('toast-hide', () => callback()),
  },
  // For the Downloads popup only. State is { downloads: [{ id, name, state,
  // progress, status }] }, newest first (see row in src/downloads.js).
  downloads: {
    get: () => ipcRenderer.invoke('downloads-get'),
    cancel: (id) => ipcRenderer.send('downloads-cancel', id),
    showInFinder: (id) => ipcRenderer.send('downloads-show', id),
    // Removes every download that is no longer on its way.
    clear: () => ipcRenderer.send('downloads-clear'),
    close: () => ipcRenderer.send('downloads-close'),
    onOpen: (callback) => on('downloads-open', callback),
    onChanged: (callback) => on('downloads-changed', callback),
  },
  // For the command palette only. Its state is { commands }, every command
  // as `search` answers them for '': [{ id, label, group, keys?, detail?,
  // state? }] (see src/commands.js), best match first. `run` closes the
  // palette and runs one.
  palette: {
    get: () => ipcRenderer.invoke('palette-get'),
    search: (text) => ipcRenderer.invoke('palette-search', text),
    run: (id) => ipcRenderer.send('palette-run', id),
    close: () => ipcRenderer.send('palette-close'),
    onOpen: (callback) => on('palette-open', callback),
  },
  // For an agent's question only (src/question.html). Its state is {
  // question, options, name, sidebar, minutes, maxAnswer, profile: { name,
  // color } }. `answer` takes { option }, its place, or { text }; `size`
  // says how tall the page is, which shows the window. Only that window
  // listens for these (src/questions.js).
  question: {
    get: () => ipcRenderer.invoke('question-get'),
    answer: (answer) => ipcRenderer.send('question-answer', answer),
    cancel: () => ipcRenderer.send('question-cancel'),
    // Stops the agent, unless it is the sidebar's.
    stop: () => ipcRenderer.send('question-stop'),
    size: (height) => ipcRenderer.send('question-size', height),
  },
  // For the profile picker only (src/picker.html). State is { profiles,
  // lastId, show, error? } (see pickerState in main). Opening a profile
  // opens a new window of it, which closes the picker; adding one opens its
  // window too, to name it, and answers with the state only if it couldn't.
  // `show` turns the picker on or off for new windows.
  picker: {
    get: () => ipcRenderer.invoke('picker-get'),
    open: (id) => ipcRenderer.send('picker-open', id),
    add: () => ipcRenderer.invoke('picker-add'),
    show: (on) => ipcRenderer.invoke('picker-show', on),
  },
  // For the screen sharing picker only. State is { id, site, audio, allowed,
  // tabs, windows, screens } (see shareState in src/share-picker.js), or null once it is over.
  // Each call names the request it answers, `shareId`.
  share: {
    get: () => ipcRenderer.invoke('share-get'),
    // `kind` is 'tabs', 'windows' or 'screens'; `audio` adds a tab's sound,
    // and `page` is the page the tab was shown with.
    choose: (shareId, kind, id, audio, page) => ipcRenderer.send('share-choose', shareId, kind, id, audio, page),
    // Opens macOS's Screen Recording permission.
    allow: (shareId) => ipcRenderer.send('share-allow', shareId),
    close: (shareId) => ipcRenderer.send('share-close', shareId),
    onOpen: (callback) => on('share-open', callback),
    onChanged: (callback) => on('share-changed', callback),
  },
})
