// Every user setting lives in SECTIONS, grouped the way the Settings popup
// shows them. Adding an entry here is all it takes for the popup to draw it
// and for load/update to check it; main then reads it from `settings`.
// Plain Node, so it is tested in test/settings.test.js.
const fs = require('node:fs')
const path = require('node:path')
const { SEARCH_ENGINES } = require('./url')
const { languages } = require('./translation')
const zoom = require('./zoom')
const shortcuts = require('./shortcuts')
const quickSearch = require('./quicksearch')
const { SIDEBAR } = require('./tabs')
const background = require('./background')
const theme = require('./theme')
const { WAITS, WAIT } = require('./questions')

// Settings has two kinds of section, Profile and General. A Profile one
// (`scope: 'profile'`) holds each profile's own values, and the popup says
// whose; a General one is shared by every profile. The section a setting is
// in therefore decides which it is: anything someone could want different
// in another profile goes in a Profile one; General holds only what is the
// same for everyone by nature (keyboard shortcuts, which the menu bar
// shares, and importing). The Profile ones come first. A setting in a
// Profile section that can't differ between profiles (one Lit reads before
// any profile is open) is marked `shared: true` and says so.
// A section can also name a `list` the popup draws after its settings, from
// state main sends with them (sitePermissions, passwords, autofill, extensions, quickSearchSites, profiles, defaultBrowser, agentClients, agentGrants)
// or, for cookies and importing from other browsers, asked for on their own,
// with `listWords`, the words that find it in Settings' search.
// Each setting: { key, label, description?, group?, type, default, ...type
// fields }. Settings next to each other with the same `group` get it as a
// heading. Settings with no group go first, as one after a heading would
// look like part of it; for the same reason a section's `list` belongs to
// its last heading, if it has any.
// Types the popup can draw:
//   choice    `options` is [{ value, label }]; a segmented control.
//   toggle    true or false; a switch.
//   text      a string up to 2048 characters, `placeholder` while empty.
//   shortcut  an accelerator from src/shortcuts.js, or '' for none; recorded
//             by pressing it. Each one is a menu command (see buildMenu).
//   size      a whole number of pixels from `min` to `max`, changed
//             elsewhere (by dragging); the popup shows it, `minLabel` at
//             `min`, with a button to reset it.
//   image     '' for none, or the name of a picture chosen from disk and
//             copied into the profile's folder (src/background.js); main
//             picks it and sends the popup a small preview.
//   color     one of `options` ({ value, label, color }, color null for
//             one with none of its own), or any color as #rrggbb; swatches,
//             and one more to pick any color.
const shortcut = (command, label, accelerator) => ({ key: `shortcuts.${command}`, label, type: 'shortcut', default: accelerator })
const group = (name, settings) => settings.map((setting) => ({ ...setting, group: name }))

const SECTIONS = [
  {
    id: 'search',
    title: 'Search',
    scope: 'profile',
    // Also lists every quick search site and its shortcuts, after the
    // settings, so under Quick search, to change, turn off or add to. The
    // sites are the profile's own (src/quicksearch.js), not settings.
    list: 'quickSearchSites',
    listWords: 'Quick search sites shortcuts add site custom search engine keyword',
    settings: [
      {
        key: 'searchEngine',
        label: 'Search engine',
        description: 'Used for anything typed that is not an address.',
        type: 'choice',
        options: Object.entries(SEARCH_ENGINES).map(([value, { name }]) => ({ value, label: name })),
        default: 'google',
      },
      {
        key: 'addressSuggestions',
        label: 'Suggest pages as you type',
        description: 'In the address bar, show bookmarks and visited pages whose title or address matches.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'tabSuggestions',
        label: 'Suggest open tabs',
        description: 'Offer to switch to another tab in this window when its title or address matches.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'searchSuggestions',
        label: 'Suggest searches as you type',
        description: 'In the address bar, show what your search engine suggests, after open tabs, bookmarks and visited pages. What you type is sent to it, except addresses. Not in private windows.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'translationLanguage',
        label: 'Translate pages into',
        description: 'Translate Page asks before sending page text to Google Translate.',
        type: 'choice',
        dropdown: true,
        options: Object.entries(languages).map(([value, label]) => ({ value, label })),
        default: 'en',
      },
      ...group('Quick search', [
        {
          key: 'quickSearch',
          label: 'Search sites with shortcuts',
          description: 'Type a shortcut with your search, such as !yt lofi, to search YouTube instead of your search engine. A shortcut alone opens the site.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'quickSearchPrefix',
          label: 'Shortcut prefix',
          description: 'The character that starts a shortcut.',
          type: 'choice',
          options: quickSearch.PREFIXES.map((value) => ({ value, label: value })),
          default: '!',
        },
      ]),
    ],
  },
  {
    id: 'newTab',
    title: 'New Tab Page',
    scope: 'profile',
    settings: [
      {
        key: 'newTabPage',
        label: 'New tabs open',
        description: 'An address or search. Leave empty for the search box, or an extension’s new tab page if one has one.',
        type: 'text',
        placeholder: 'Search box',
        default: '',
      },
      {
        key: 'newTabBackground',
        label: 'New tab background',
        description: 'An image behind the search box on new tabs. Lit keeps a copy, so the original can move.',
        type: 'image',
        default: '',
      },
      {
        key: 'newTabShortcuts',
        label: 'Show shortcuts on new tabs',
        description: 'Sites you save, under the search box. Not in private windows.',
        type: 'toggle',
        default: true,
      },
    ],
  },
  {
    id: 'appearance',
    title: 'Appearance',
    scope: 'profile',
    settings: [
      // For every profile, as Lit sets them for the whole app (the profile
      // picker too, which no profile owns).
      ...group('Theme', [
        {
          key: 'theme',
          label: 'Mode',
          description: 'A light or dark theme, for Lit and the sites that offer both. System follows macOS. For every profile.',
          type: 'choice',
          options: theme.MODES,
          default: 'system',
          shared: true,
        },
        {
          key: 'accentColor',
          label: 'Accent color',
          description: 'For focus, switches, buttons and progress. Graphite is black or white. For every profile.',
          type: 'color',
          options: theme.ACCENTS,
          default: theme.DEFAULT_ACCENT,
          shared: true,
        },
      ]),
      ...group('Toolbar', [
        {
          key: 'navigationButtons',
          label: 'Show back, forward and reload',
          description: 'Buttons before the address bar. Their shortcuts work either way.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'fullAddress',
          label: 'Show full addresses',
          description: 'Otherwise https:// only shows while you edit the address.',
          type: 'toggle',
          default: false,
        },
        {
          key: 'bookmarkBar',
          label: 'Show bookmark bar',
          description: 'A row of your bookmarks below the address bar. Hidden while there are none.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Pages', [
        {
          key: 'framePages',
          label: 'Frame pages',
          description: 'Pages sit inside the window with rounded corners. Otherwise they reach its edges.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'defaultZoom',
          label: 'Page zoom',
          description: 'For sites you have not zoomed yourself.',
          type: 'choice',
          options: [0.8, 0.9, 1, 1.1, 1.25, 1.5].map((value) => ({ value, label: zoom.percent(value) })),
          default: 1,
        },
      ]),
    ],
  },
  {
    id: 'tabs',
    title: 'Tabs',
    scope: 'profile',
    settings: [
      ...group('Opening tabs', [
        {
          key: 'newTabPosition',
          label: 'New tab position',
          description: 'For ⌘T. The + button always adds the tab at the end.',
          type: 'choice',
          options: [{ value: 'end', label: 'At the end' }, { value: 'next', label: 'Next to current' }],
          default: 'end',
        },
        {
          key: 'switchToNewTabs',
          label: 'Switch to ⌘-clicked links',
          description: 'Otherwise they open in the background.',
          type: 'toggle',
          default: false,
        },
        {
          key: 'noteBackgroundTabs',
          label: 'Note tabs opened in the background',
          description: 'A note at the bottom right says a ⌘-clicked link opened, and a click on it shows the tab.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Back and forward', [
        {
          key: 'swipeNavigation',
          label: 'Swipe between pages',
          description: 'Swipe left or right with two fingers on a trackpad to go back or forward, where the page can’t scroll any further that way.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Layout', [
        {
          key: 'verticalTabs',
          label: 'Vertical tabs',
          description: 'Tabs in a sidebar down the left of the window, with their full titles, instead of across the top.',
          type: 'toggle',
          default: false,
        },
        {
          key: 'tabSidebar',
          label: 'Show tab sidebar',
          description: 'With vertical tabs. Hide it to give pages the whole width; the tab shortcuts still work.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'sidebarWidth',
          label: 'Tab sidebar width',
          description: 'Drag the sidebar’s right edge to change it. At its narrowest it shows only the tabs’ icons, as it does in a narrow window.',
          type: 'size',
          min: SIDEBAR.rail,
          max: SIDEBAR.most,
          minLabel: 'Icons only',
          default: SIDEBAR.standard,
        },
        {
          key: 'tabAudio',
          label: 'Show sound on tabs',
          description: 'A speaker on tabs that are playing sound or muted; click it to mute or unmute the tab.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Background tabs', [
        {
          key: 'autoPictureInPicture',
          label: 'Picture in picture when you leave a tab',
          description: 'A video playing with sound keeps playing in a small window over the others when you switch to another tab, and goes back into its page when you come back.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'switchToWokenTabs',
          label: 'Switch to snoozed tabs when they return',
          description: 'Bring a tab to the front at its scheduled time. Otherwise it returns in the background.',
          type: 'toggle',
          default: false,
        },
        {
          key: 'sleepTabsAfter',
          label: 'Sleep tabs',
          description: 'Tabs you haven’t looked at for this long close their page to save memory, keeping their title, icon and back and forward history, and load again when you click them. Never a tab playing sound or a video in picture in picture, using your camera, microphone or screen, or on a site allowed to show notifications.',
          type: 'choice',
          options: [
            { value: 0, label: 'Never' },
            { value: 15, label: '15 min' },
            { value: 30, label: '30 min' },
            { value: 60, label: '1 hour' },
            { value: 120, label: '2 hours' },
          ],
          default: 30,
        },
      ]),
      ...group('Closing and reopening', [
        {
          key: 'keepLastWindow',
          label: 'Keep the last window open',
          description: 'Closing the last tab of your only window leaves a new tab instead of closing the window. Other windows still close with their last tab.',
          type: 'toggle',
          default: false,
        },
        {
          key: 'closedTabsLimit',
          label: 'Closed tabs to remember',
          description: 'For Reopen Closed Tab; a closed window counts each of its tabs. Kept in memory only, and forgotten when Lit quits.',
          type: 'choice',
          options: [10, 25, 50, 100].map((value) => ({ value, label: String(value) })),
          default: 50,
        },
        {
          key: 'restoreSession',
          label: 'Reopen windows from last time',
          description: 'Lit opens with this profile’s windows and tabs that were open when it quit.',
          type: 'toggle',
          default: true,
        },
      ]),
    ],
  },
  {
    id: 'downloads',
    title: 'Downloads',
    scope: 'profile',
    settings: [
      {
        key: 'downloadLocation',
        label: 'Save downloads',
        type: 'choice',
        options: [{ value: 'ask', label: 'Ask each time' }, { value: 'downloads', label: 'To Downloads' }],
        default: 'ask',
      },
    ],
  },
  {
    id: 'passwords',
    title: 'Passwords',
    scope: 'profile',
    // Also lists every saved login and the sites never asked about (see
    // src/passwords.js), after the settings.
    list: 'passwords',
    listWords: 'Saved passwords logins usernames never saved',
    settings: [
      {
        key: 'savePasswords',
        label: 'Offer to save passwords',
        description: 'Asks after you sign in to a site, or change its password. Never in a private window.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'fillPasswords',
        label: 'Suggest saved passwords',
        description: 'Lists a site’s saved logins when you click its login fields. Nothing is filled until you pick one.',
        type: 'toggle',
        default: true,
      },
    ],
  },
  {
    id: 'autofill',
    title: 'Autofill',
    scope: 'profile',
    // Also lists every saved address and card (see src/autofill.js), to
    // add, change or remove, after the settings.
    list: 'autofill',
    listWords: 'Saved addresses cards credit debit payment methods shipping billing',
    settings: [
      {
        key: 'autofillAddresses',
        label: 'Save and fill addresses',
        description: 'Lists your addresses when you click a field of an address form, and offers to save a new one you send. Never saved from a private window.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'autofillCards',
        label: 'Save and fill cards',
        description: 'The same for credit and debit cards. A card’s security code is never saved.',
        type: 'toggle',
        default: true,
      },
      {
        key: 'autofillCardTouchID',
        label: 'Use Touch ID to fill cards',
        description: 'Asks before a card number goes into a page, on a Mac with Touch ID.',
        type: 'toggle',
        default: true,
      },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy & Security',
    scope: 'profile',
    // Also lists the sites given or refused a permission (see
    // src/permissions.js), after the settings, so under Sites.
    list: 'sitePermissions',
    listWords: 'Site permissions camera microphone location notifications clipboard ads trackers allow block',
    settings: [
      ...group('History', [
        {
          key: 'saveHistory',
          label: 'Save history',
          description: 'Pages you visit, and closed tabs to reopen. When off, neither is kept, and reopened windows keep only each tab’s page, not its back and forward history or what was typed into it.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Tracking', [
        {
          key: 'blockAds',
          label: 'Block ads and trackers',
          description: 'Stops requests to ad and tracking servers and hides the space ads leave, using Ghostery’s lists, which download the first time and refresh weekly. Reload open pages to show or hide their ads. The shield in the toolbar stops it on a site, for good or until you leave it.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'doNotTrack',
          label: 'Ask sites not to track me',
          description: 'Sends Do Not Track and Global Privacy Control with every request.',
          type: 'toggle',
          default: false,
        },
      ]),
      ...group('Sites', [
        {
          key: 'screenSharing',
          label: 'Let sites ask to share your screen',
          description: 'You choose the tab, window or screen each time. When off, sites are refused.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'securityKeys',
          label: 'Let sites ask for a security key',
          description: 'For USB security keys. Nothing shows while a site waits, so touch the key when the site says to. Passkeys don’t work in Lit yet; when this is off, sites offer another way to sign in. Takes effect the next time Lit opens. For every profile.',
          type: 'toggle',
          default: false,
          // Set as Lit starts, for all of its pages at once.
          shared: true,
        },
      ]),
    ],
  },
  {
    id: 'agents',
    title: 'Agents',
    scope: 'profile',
    lists: [
      { key: 'agentSetup', words: 'Other agents set up setup connect MCP server stdio bridge T3 Code Codex app CLI Claude Code Antigravity copy' },
      { key: 'agentGrants', words: 'Remembered agents external clients access permissions revoke connected profile MCP' },
    ],
    settings: [
      // The agent sidebar (src/chat-panel.js).
      ...group('Sidebar', [
        {
          key: 'chatAgent',
          label: 'Agent',
          description: 'Who you chat with in the agent sidebar, for new windows. You can switch there too.',
          type: 'choice',
          options: [{ value: 'claude', label: 'Claude Code' }, { value: 'codex', label: 'Codex' }],
          default: 'claude',
        },
        // Read as each message is sent (argsFor in src/chat.js).
        {
          key: 'chatClaudeModel',
          label: 'Claude Code model',
          description: 'The model Claude Code answers with in the agent sidebar: an alias such as opus or sonnet, or a model’s full name. Leave empty for the one Claude Code uses on its own. You can pick one in the sidebar’s model picker too. On some plans fable bills to usage credits, and here Claude Code doesn’t ask first.',
          type: 'text',
          placeholder: 'Claude Code’s default',
          default: '',
        },
        {
          key: 'chatCodexModel',
          label: 'Codex model',
          description: 'The model Codex answers with in the agent sidebar, by its name. Leave empty for the one Codex uses on its own. You can pick one in the sidebar’s model picker too.',
          type: 'text',
          placeholder: 'Codex’s default',
          default: '',
        },
        {
          key: 'chatBrowsing',
          label: 'Let agents browse for you',
          description: 'The agent can open tabs in its window, beside the chat, and read, click and type in them, signed in to sites as this profile. Never your other tabs, and never with your saved passwords, addresses or cards. It can leave result tabs open for you.',
          type: 'toggle',
          default: true,
        },
        {
          key: 'chatFolder',
          label: 'Working folder',
          description: 'The folder agents work in: whose files they can read, and change if their own settings let them. ~ is your home folder.',
          type: 'text',
          placeholder: 'Home folder',
          default: '',
        },
      ]),
      ...group('Questions', [
        {
          key: 'agentQuestionWait',
          label: 'Wait for answers',
          description: 'How long Lit leaves a question from a sidebar or external agent open. The agent may cancel sooner.',
          type: 'choice',
          options: WAITS.map((value) => ({ value, label: `${value} minutes` })),
          default: WAIT,
        },
      ]),
      ...group('Agent tabs', [
        // Read as an agent opens its first tab, and as it finishes; it can be
        // told otherwise for one task (`where` and `show` in
        // src/browser-tools.js).
        {
          key: 'agentPlace',
          label: 'While an agent works',
          description: 'Show its window, hide it, or open its tabs in the background of the window you already have open. While one works hidden, your windows say so, with a button to show it. You can ask an agent for another choice for one task. Agents in the sidebar always work beside the chat.',
          type: 'choice',
          options: [{ value: 'window', label: 'Show its window' }, { value: 'hidden', label: 'Hide its window' }, { value: 'existing', label: 'Use my window' }],
          default: 'window',
        },
        {
          key: 'agentDone',
          label: 'When an agent is done',
          description: 'Bring up the results it leaves, or hide its window until you choose Show Hidden Agent Windows in the Window menu. In your own window, that is whether you are taken to its result or its tab stays in the background. You can ask an agent for another choice for one task.',
          type: 'choice',
          options: [{ value: 'show', label: 'Show results' }, { value: 'hide', label: 'Hide results' }],
          default: 'show',
        },
        {
          key: 'closeAgentTabs',
          label: 'Close temporary agent tabs',
          description: 'When an agent finishes or disconnects, the tabs it opened close, except results it leaves for you and any you used, pinned or have in front of you. When you press Stop, they all stay. Turn this off to always keep them.',
          type: 'toggle',
          default: true,
        },
      ]),
      ...group('Other agents', [
        {
          key: 'allowAgents',
          label: 'Allow agents to control Lit',
          description: 'Coding agents on this Mac, such as Claude Code, Codex and T3 Code, can browse in Lit, signed in as the profile you pick when each first asks. Never in your other tabs or private windows, and never with your saved passwords, addresses or cards. For every profile.',
          type: 'toggle',
          default: false,
          // One socket serves every profile (src/agents.js).
          shared: true,
        },
      ]),
    ],
  },
  {
    id: 'cookies',
    title: 'Cookies',
    scope: 'profile',
    // Only the profile's cookies by site (src/cookies.js), to look at and
    // remove. Main sends them on their own, not with the settings.
    list: 'cookies',
    listWords: 'Cookies site data sign-ins remove delete clear',
    settings: [],
  },
  {
    id: 'extensions',
    title: 'Extensions',
    scope: 'profile',
    // Only the profile's Chrome extensions (src/extensions.js), to open
    // their options or remove them, the way to the Chrome Web Store, and
    // loading one unpacked from a folder.
    list: 'extensions',
    listWords: 'Extensions Chrome Web Store add-ons plugins install remove options load unpacked folder developer reload',
    settings: [],
  },
  {
    id: 'defaultBrowser',
    title: 'Default Browser',
    scope: 'profile',
    // Also makes Lit the Mac's default browser, after the settings.
    list: 'defaultBrowser',
    listWords: 'Default browser make default',
    settings: [
      {
        key: 'externalLinks',
        label: 'Open links from other apps in',
        description: 'In the profile used last, and never in a private window.',
        type: 'choice',
        options: [{ value: 'tab', label: 'New tab' }, { value: 'window', label: 'New window' }],
        default: 'tab',
      },
    ],
  },
  {
    id: 'profiles',
    title: 'Profiles',
    scope: 'profile',
    // Also the profiles themselves (src/profiles.js), to manage, after the
    // settings.
    list: 'profiles',
    listWords: 'Manage profiles name color new delete',
    settings: [
      {
        key: 'profilePicker',
        label: 'Choose a profile for new windows',
        description: 'A new window asks who’s browsing first: New Window, and Lit opening or its Dock icon clicked with no windows open. Only with more than one profile. For every profile.',
        type: 'toggle',
        default: true,
        // Read before any profile is chosen.
        shared: true,
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'Keyboard Shortcuts',
    settings: [
      ...group('Tabs and windows', [
        shortcut('newTab', 'New Tab', 'CmdOrCtrl+T'),
        shortcut('newWindow', 'New Window', 'CmdOrCtrl+N'),
        shortcut('newPrivateWindow', 'New Private Window', 'Shift+CmdOrCtrl+N'),
        shortcut('reopenTab', 'Reopen Closed Tab', 'Shift+CmdOrCtrl+T'),
        shortcut('closeTab', 'Close Tab', 'CmdOrCtrl+W'),
        shortcut('closeWindow', 'Close Window', 'Shift+CmdOrCtrl+W'),
        shortcut('snoozeTab', 'Snooze Tab', ''),
        shortcut('snoozedTabs', 'Snoozed Tabs', ''),
        shortcut('duplicateTab', 'Duplicate Tab', ''),
        shortcut('pinTab', 'Pin or Unpin Tab', ''),
        shortcut('muteTab', 'Mute or Unmute Tab', ''),
        shortcut('closeOtherTabs', 'Close Other Tabs', 'Alt+CmdOrCtrl+W'),
        shortcut('closeTabsToRight', 'Close Tabs to the Right', ''),
        shortcut('nextTab', 'Show Next Tab', 'Ctrl+Tab'),
        shortcut('previousTab', 'Show Previous Tab', 'Ctrl+Shift+Tab'),
        shortcut('tabSidebar', 'Show Tab Sidebar', 'CmdOrCtrl+B'),
        shortcut('agentSidebar', 'Show Agent Sidebar', 'Alt+CmdOrCtrl+A'),
        shortcut('askAgent', 'Ask Agent About This Page', ''),
        shortcut('splitView', 'Split View', 'Alt+CmdOrCtrl+S'),
        shortcut('leaveSplit', 'Remove from Split View', ''),
      ]),
      ...group('Page', [
        shortcut('openLocation', 'Open Location', 'CmdOrCtrl+L'),
        shortcut('reload', 'Reload', 'CmdOrCtrl+R'),
        shortcut('back', 'Back', 'CmdOrCtrl+['),
        shortcut('forward', 'Forward', 'CmdOrCtrl+]'),
        shortcut('translate', 'Translate Page', 'Alt+CmdOrCtrl+T'),
        shortcut('print', 'Print', 'CmdOrCtrl+P'),
        shortcut('zoomIn', 'Zoom In', 'CmdOrCtrl+='),
        shortcut('zoomOut', 'Zoom Out', 'CmdOrCtrl+-'),
        shortcut('resetZoom', 'Reset Zoom', 'CmdOrCtrl+0'),
        shortcut('pictureInPicture', 'Picture in Picture', 'Alt+CmdOrCtrl+P'),
        shortcut('devTools', 'Developer Tools', 'Alt+CmdOrCtrl+I'),
      ]),
      ...group('Find', [
        shortcut('find', 'Find', 'CmdOrCtrl+F'),
        shortcut('findNext', 'Find Next', 'CmdOrCtrl+G'),
        shortcut('findPrevious', 'Find Previous', 'Shift+CmdOrCtrl+G'),
      ]),
      ...group('Bookmarks, history and downloads', [
        shortcut('bookmarkPage', 'Bookmark This Page', 'CmdOrCtrl+D'),
        shortcut('bookmarkBar', 'Show Bookmark Bar', 'Shift+CmdOrCtrl+B'),
        shortcut('history', 'Show History', 'CmdOrCtrl+Y'),
        shortcut('downloads', 'Show Downloads', 'Alt+CmdOrCtrl+L'),
      ]),
      ...group('Lit', [
        shortcut('settings', 'Settings', 'CmdOrCtrl+,'),
        shortcut('commandPalette', 'Command Palette', 'Shift+CmdOrCtrl+P'),
        shortcut('profiles', 'Manage Profiles', 'Shift+CmdOrCtrl+M'),
        shortcut('newProfile', 'New Profile', ''),
        shortcut('extensions', 'Extensions', ''),
        shortcut('showHiddenAgents', 'Show Hidden Agent Windows', ''),
      ]),
    ],
  },
  {
    id: 'import',
    title: 'Import',
    // Only importing from other browsers (src/import.js), into the window's
    // profile.
    list: 'importBrowsers',
    listWords: 'Import from another browser Chrome Google Arc Brave Microsoft Edge Opera Vivaldi Chromium Firefox Safari bookmarks favorites reading list history passwords',
    settings: [],
  },
]

const SETTINGS = SECTIONS.flatMap((section) => section.settings)
const PROFILE_KEYS = new Set(SECTIONS.filter((section) => section.scope === 'profile').flatMap((section) => section.settings.filter((setting) => !setting.shared).map((setting) => setting.key)))
// Whether each profile has its own value for a setting.
const isProfile = (key) => PROFILE_KEYS.has(key)

// A profile's settings: its own values, and `shared`'s for the rest.
const combine = (own, shared) => Object.fromEntries(SETTINGS.map(({ key }) => [key, (isProfile(key) ? own : shared)[key]]))
// Only the values a profile has for itself, which its file holds. (The
// default profile's file holds every setting, so also the shared ones.)
const ownOf = (values) => Object.fromEntries(Object.entries(values).filter(([key]) => isProfile(key)))

// Why `value` cannot be saved for `setting`, or null if it can.
// `values` lets a shortcut check it is not taken by another command.
function problem(setting, value, values) {
  switch (setting.type) {
    case 'choice':
      return setting.options.some((option) => option.value === value) ? null : 'Not one of the options.'
    case 'toggle':
      return typeof value === 'boolean' ? null : 'Not on or off.'
    case 'text':
      return typeof value === 'string' && value.length <= 2048 ? null : 'Too long.'
    case 'image':
      return value === '' || background.isName(value) ? null : 'Not a background image.'
    case 'color':
      return setting.options.some((option) => option.value === value) || /^#[0-9a-f]{6}$/i.test(value) ? null : 'Not a color.'
    case 'size':
      return Number.isInteger(value) && value >= setting.min && value <= setting.max ? null : `Not from ${setting.min} to ${setting.max}.`
    case 'shortcut': {
      if (value === '') return null
      const reason = shortcuts.problem(value)
      if (reason) return reason
      const taken = SETTINGS.find((other) => other.type === 'shortcut' && other !== setting && values[other.key] === value)
      return taken ? `${shortcuts.label(value)} is used by ${taken.label}.` : null
    }
    default:
      return 'Unknown setting type.'
  }
}

// Defaults settings once had. A saved file keeps every value, so for anyone
// who never changed one it still holds the old default; they get the new one.
// Show Tab Sidebar was ⇧⌘L before ⌘B.
const FORMER_DEFAULTS = { 'shortcuts.tabSidebar': ['Shift+CmdOrCtrl+L'] }

// The defaults, overlaid with every saved value that is still a known
// setting, still valid (settings get renamed, options get removed) and not
// a former default.
function clean(given = {}) {
  const saved = Object.fromEntries(Object.entries(given).filter(([key, value]) => !FORMER_DEFAULTS[key]?.includes(value)))
  // Close window with its last tab, turned off, kept every window open; it
  // became Keep the last window open, which keeps only the last one.
  if (saved.closeWindowWithLastTab === false && !Object.hasOwn(saved, 'keepLastWindow')) saved.keepLastWindow = true
  const values = {}
  for (const setting of SETTINGS) {
    const value = Object.hasOwn(saved, setting.key) ? saved[setting.key] : setting.default
    values[setting.key] = problem(setting, value, {}) ? setting.default : value
  }
  // Two commands can end up on one shortcut (an edited file, or a saved
  // shortcut that is now another command's default). A shortcut someone
  // chose beats a default, so a new command never takes theirs; otherwise
  // the later command gets none.
  const used = new Set()
  const chosen = (setting) => Object.hasOwn(saved, setting.key) && saved[setting.key] === values[setting.key]
  const shortcutSettings = SETTINGS.filter((setting) => setting.type === 'shortcut')
  for (const setting of [...shortcutSettings.filter(chosen), ...shortcutSettings.filter((setting) => !chosen(setting))]) {
    if (!values[setting.key]) continue
    if (used.has(values[setting.key])) values[setting.key] = ''
    used.add(values[setting.key])
  }
  return values
}

// Settings every profile shared before each had its own. The first
// profile's file has always held them; the others' did not.
const ONCE_SHARED = [
  'newTabPosition', 'switchToNewTabs', 'tabAudio', 'verticalTabs', 'tabSidebar', 'sidebarWidth', 'sleepTabsAfter',
  'keepLastWindow', 'restoreSession', 'closedTabsLimit', 'externalLinks', 'quickSearch', 'quickSearchPrefix',
]

// A missing or unreadable file means every setting is at its default.
// Given `first`, the first profile's settings, a file without one of
// ONCE_SHARED takes the first profile's value for it and is saved with it
// at once, so each profile keeps what everyone shared, and from then on
// changes it apart. A new profile so starts with the first one's.
function load(file, first) {
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {}
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {}
  const missing = first ? ONCE_SHARED.filter((key) => !Object.hasOwn(saved, key)) : []
  const values = clean({ ...saved, ...Object.fromEntries(missing.map((key) => [key, first[key]])) })
  // Unsaved, the next launch takes them again.
  if (missing.length) try { save(file, ownOf(values)) } catch {}
  return values
}

// { values } with the change made, or { values, error } unchanged.
function update(values, key, value) {
  const setting = SETTINGS.find((item) => item.key === key)
  if (!setting) return { values, error: 'Unknown setting.' }
  if (typeof value === 'string' && setting.type === 'text') value = value.trim()
  const error = problem(setting, value, values)
  if (error) return { values, error }
  return { values: { ...values, [key]: value } }
}

// Writes JSON to a sibling file and renames it over the old one, so an
// interrupted write never leaves a half-written file. History uses it too.
function save(file, values) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(values, null, 2)}\n`)
  fs.renameSync(temporary, file)
}

module.exports = { SECTIONS, SETTINGS, isProfile, combine, ownOf, clean, load, update, save }
