// The application menu, built for the profile in front (currentProfile),
// and the profiles menu it shares with the toolbar's profile button. Menu
// actions go to the focused window, which Electron passes to `click`.
// `createAppMenu` takes what the menu does in the rest of Lit (see
// src/main.js): `appName`; controlsOf, the controls of a BrowserWindow, if
// it is one of Lit's windows; `openWindows`, every window's controls;
// `hiddenWindows`, those agents keep out of sight;
// `profiles`, `currentProfile` and `picker`, the profiles, the one in front
// and the profile picker's window, if open; and createWindow, newWindow,
// switchProfile, addProfile, reopenClosed, toggleTabSidebar,
// toggleBookmarkBar, extensionCommands and runExtensionCommand.
const { Menu, dialog } = require('electron')
const { tabsPlace } = require('./tabs')
const extensionStore = require('./extensions')

// Opens the system print dialog for a page. Cancelling it is not a failure
// worth reporting; anything else is logged.
function print(page) {
  page.print({}, (printed, reason) => {
    if (!printed && reason && !/cancel/i.test(reason)) console.error(`Print failed: ${reason}`)
  })
}

function createAppMenu({ appName, controlsOf, openWindows, hiddenWindows, profiles, currentProfile, picker, createWindow, newWindow, switchProfile, addProfile, reopenClosed, toggleTabSidebar, toggleBookmarkBar, extensionCommands, runExtensionCommand }) {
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
  const orPicker = (click) => (item, win) => (win && win === picker() ? picker().close() : click(item, win))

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
      ...profiles().map((profile) => ({ label: profile.name, type: 'radio', checked: profile === current, click: () => switchProfile(profile) })),
      { type: 'separator' },
      { label: 'New Profile…', ...key('newProfile'), click: newProfile },
      { label: 'Manage Profiles…', ...key('profiles'), click: manageProfiles },
    ]
  }

  // The menu holds every shortcut, so they work whether the toolbar or a page
  // has focus. Most come from Settings; hidden items still answer their
  // shortcuts on macOS. Keep the fixed ones in RESERVED in src/shortcuts.js.
  function menuTemplate() {
    const { settings, closed } = currentProfile()
    const key = (command) => settings[`shortcuts.${command}`] || undefined
    const hidden = (label, accelerator, click) => ({ label, accelerator, click, visible: false })
    const numbers = Array.from({ length: 9 }, (_, i) =>
      hidden(`Select Tab ${i + 1}`, `CmdOrCtrl+${i + 1}`, inFocused((c) => c.byNumber(i + 1))))
    const pageAction = (action) => inFocused((c) => { const page = c.page(); if (page) action(page) })

    return [
      {
        label: appName(),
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
          { label: 'Snooze Tab…', accelerator: key('snoozeTab'), click: inFocused((c) => c.showSnooze()) },
          { label: 'Snoozed Tabs…', accelerator: key('snoozedTabs'), click: inFocused((c) => c.showSnooze(null)) },
          { label: 'Pin or Unpin Tab', accelerator: key('pinTab'), click: inFocused((c) => { c.closePopup(); c.togglePin() }) },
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
          { label: 'Show Tab Sidebar', type: 'checkbox', checked: tabsPlace(settings) === 'side', accelerator: key('tabSidebar'), click: (_item, win) => toggleTabSidebar(controlsOf(win)?.profile ?? currentProfile()) },
          // The agent sidebar (src/chat-panel.js), at the window's right; never
          // in a private window.
          { label: 'Show Agent Sidebar', accelerator: key('agentSidebar'), click: inFocused((c) => { c.closePopup(); c.toggleChat() }) },
          // Opens it with the selection, or else the page, added to the
          // next message, as Ask in a page's right-click menu does.
          { label: 'Ask Agent About This Page', accelerator: key('askAgent'), click: inFocused((c) => { c.closePopup(); c.askAgent() }) },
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
          { label: 'Translate Page…', accelerator: key('translate'), click: inFocused((c) => { c.closePopup(); c.translatePage() }) },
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
          { label: 'Show Bookmark Bar', type: 'checkbox', checked: settings.bookmarkBar, accelerator: key('bookmarkBar'), click: (_item, win) => toggleBookmarkBar(controlsOf(win)?.profile ?? currentProfile()) },
        ],
      },
      { label: 'Profiles', submenu: profileItems(currentProfile()) },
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
          // What agents do, or left, out of sight (setHidden in src/window.js).
          { id: 'showHiddenAgents', label: 'Show Hidden Agent Windows', accelerator: key('showHiddenAgents'), enabled: hiddenWindows().length > 0, click: () => { for (const each of hiddenWindows()) each.reveal() } },
          { label: 'Extensions', accelerator: key('extensions'), click: (_item, win) => (controlsOf(win) || createWindow()).openPopup('settings', 'extensions') },
          // The extensions' own shortcuts (chrome.commands), out of sight.
          ...extensionCommands(currentProfile()).flatMap(({ extension, commands }) => commands.filter((command) => command.accelerator).map((command) =>
            hidden(`${extensionStore.describe(extension).name}: ${command.description || command.name}`, command.accelerator, (_item, win) => runExtensionCommand(currentProfile(), extension.id, command.name, controlsOf(win))))),
          { type: 'separator' },
          { role: 'front' },
        ],
      },
    ]
  }

  const buildMenu = () => Menu.buildFromTemplate(menuTemplate())

  return { buildMenu, menuTemplate, profileItems }
}

module.exports = { createAppMenu, print }
