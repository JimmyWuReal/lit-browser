const test = require('node:test')
const assert = require('node:assert/strict')
const settingsStore = require('../src/settings')
const { createAppMenu } = require('../src/app-menu')

// Two profiles with the default settings, and what the menu did in Lit.
function menuOf({ settings = {}, closed = [], commands = [], hidden = [] } = {}) {
  const defaults = settingsStore.load('/nonexistent/settings.json')
  const personal = { id: 'default', name: 'Personal', closed, settings: { ...defaults, ...settings } }
  const work = { id: 'work', name: 'Work', closed: [], settings: defaults }
  const did = []
  const state = { current: personal, picker: null, windows: new Map() }
  const menu = createAppMenu({
    appName: () => 'Lit',
    controlsOf: (win) => state.windows.get(win),
    openWindows: new Set(),
    hiddenWindows: () => hidden,
    profiles: () => [personal, work],
    currentProfile: () => state.current,
    picker: () => state.picker,
    createWindow: (options) => { did.push(['createWindow', options]); return { openPopup: (...args) => did.push(['openPopup', ...args]) } },
    newWindow: (profile) => did.push(['newWindow', profile?.id]),
    switchProfile: (profile) => did.push(['switchProfile', profile.id]),
    addProfile: async () => {},
    reopenClosed: (controls) => did.push(['reopenClosed', controls]),
    toggleTabSidebar: (profile) => did.push(['toggleTabSidebar', profile.id]),
    toggleBookmarkBar: (profile) => did.push(['toggleBookmarkBar', profile.id]),
    extensionCommands: () => commands,
    runExtensionCommand: (...args) => did.push(['runExtensionCommand', ...args.slice(0, 3)]),
  })
  return { menu, did, state, personal, work }
}
// The item labelled `label` in the template, in any submenu, visible or not.
const items = (template) => template.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])])
const find = (template, label) => items(template).filter((item) => item.label === label)

test('the menu holds the profile’s shortcuts', () => {
  const { menu } = menuOf({ settings: { 'shortcuts.newTab': 'Alt+CmdOrCtrl+T', 'shortcuts.devTools': '' } })
  const template = menu.menuTemplate()
  assert.equal(template[0].label, 'Lit')
  assert.equal(find(template, 'New Tab')[0].accelerator, 'Alt+CmdOrCtrl+T')
  // No shortcut, none in the menu.
  assert.equal(find(template, 'Developer Tools')[0].accelerator, undefined)
  // ⌘1–⌘9 are hidden, fixed items.
  assert.deepEqual(find(template, 'Select Tab 9').map(({ accelerator, visible }) => ({ accelerator, visible })), [{ accelerator: 'CmdOrCtrl+9', visible: false }])
})

test('⌘+ zooms in too, unless Zoom In moved or another command has ⇧⌘=', () => {
  assert.equal(find(menuOf().menu.menuTemplate(), 'Zoom In').length, 2)
  assert.equal(find(menuOf({ settings: { 'shortcuts.zoomIn': 'CmdOrCtrl+I' } }).menu.menuTemplate(), 'Zoom In').length, 1)
  assert.equal(find(menuOf({ settings: { 'shortcuts.history': 'Shift+CmdOrCtrl+=' } }).menu.menuTemplate(), 'Zoom In').length, 1)
})

test('Reopen Closed Tab is grayed out with nothing to reopen', () => {
  assert.equal(find(menuOf().menu.menuTemplate(), 'Reopen Closed Tab')[0].enabled, false)
  assert.equal(find(menuOf({ closed: [{}] }).menu.menuTemplate(), 'Reopen Closed Tab')[0].enabled, true)
})

test('Show Hidden Agent Windows shows them all, and is grayed out with none', () => {
  assert.equal(find(menuOf().menu.menuTemplate(), 'Show Hidden Agent Windows')[0].enabled, false)
  const shown = []
  const hidden = ['one', 'two'].map((name) => ({ reveal: () => shown.push(name) }))
  const [item] = find(menuOf({ hidden }).menu.menuTemplate(), 'Show Hidden Agent Windows')
  assert.equal(item.enabled, true)
  item.click()
  assert.deepEqual(shown, ['one', 'two'])
})

test('menu items act on the focused window, or open one', () => {
  const { menu, did, state } = menuOf()
  const told = []
  const win = { name: 'win' }
  state.windows.set(win, { newTab: () => told.push('newTab'), popupOpen: () => null, closePopup: () => told.push('closePopup'), closeTab: () => told.push('closeTab'), profile: state.current })
  const template = menu.menuTemplate()
  find(template, 'New Tab')[0].click(undefined, win)
  find(template, 'New Tab')[0].click(undefined, undefined)
  assert.deepEqual(told, ['newTab'])
  assert.deepEqual(did, [['createWindow', undefined]])
  find(template, 'Close Tab')[0].click(undefined, win)
  assert.deepEqual(told, ['newTab', 'closeTab'])
  // With the profile picker in front, closing closes it.
  let closed = false
  state.picker = { close: () => { closed = true } }
  find(template, 'Close Window')[0].click(undefined, state.picker)
  assert.equal(closed, true)
  find(template, 'Show Bookmark Bar')[0].click(undefined, undefined)
  assert.deepEqual(did.at(-1), ['toggleBookmarkBar', 'default'])
})

test('the profiles menu checks the current profile and switches to another', () => {
  const { menu, did, personal, work } = menuOf()
  const profileItems = menu.profileItems(work)
  assert.deepEqual(profileItems.filter((item) => item.type === 'radio').map(({ label, checked }) => [label, checked]), [['Personal', false], ['Work', true]])
  profileItems[0].click()
  assert.deepEqual(did, [['switchProfile', personal.id]])
  assert.equal(profileItems.at(-1).accelerator, work.settings['shortcuts.profiles'] || undefined)
})

test('extensions’ shortcuts are hidden items that run their command', () => {
  const extension = { id: 'abc', name: 'Tool', manifest: {} }
  const commands = [{ extension, commands: [{ name: 'go', description: 'Go', accelerator: 'Alt+G' }, { name: 'none', accelerator: '' }] }]
  const { menu, did, personal } = menuOf({ commands })
  const [item] = find(menu.menuTemplate(), 'Tool: Go')
  assert.deepEqual([item.accelerator, item.visible], ['Alt+G', false])
  assert.equal(find(menu.menuTemplate(), 'Tool: none').length, 0)
  item.click(undefined, undefined)
  assert.deepEqual(did, [['runExtensionCommand', personal, 'abc', 'go']])
})
