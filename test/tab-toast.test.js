const test = require('node:test')
const assert = require('node:assert/strict')
const { createTabToast, toastBounds, TOAST_WIDTH, TOAST_HEIGHT, TOAST_MARGIN } = require('../src/tab-toast')

// A window with the note's view, which records what it is sent and whether
// it shows, and tabs that say what the toolbar would show of them.
// `loads`: whether its page loads at once, else when `load` is called.
function toastOf(settings = {}, loads = true) {
  const sent = []
  let loaded = null
  const view = {
    visible: false,
    bounds: null,
    webContents: { send: (channel, value) => sent.push([channel, value]), on: (event, listener) => { if (event === 'did-finish-load') loaded = listener }, loadFile() { if (loads) loaded() }, close() {} },
    setVisible(visible) { this.visible = visible },
    setBounds(bounds) { this.bounds = bounds },
  }
  const raised = []
  const win = { isDestroyed: () => false, contentView: { addChildView: (added) => raised.push(added) } }
  const tabs = []
  let activeId = 0
  const activated = []
  const area = { x: 6, y: 82, width: 1000, height: 600 }
  const toast = createTabToast({
    win,
    profile: { settings: { noteBackgroundTabs: true, ...settings } },
    overlay: () => view,
    area: () => area,
    tabs,
    activeId: () => activeId,
    activate: (id) => { activated.push(id); activeId = id },
  })
  const tab = (id, title = '', url = '') => {
    const made = { id, title, url, forToolbar: () => ({ title: made.title, url: made.url, favicon: null, loading: false }) }
    tabs.push(made)
    return made
  }
  return { toast, view, sent, tabs, tab, activated, area, raised, setActive: (id) => { activeId = id }, load: () => loaded() }
}
const shows = (sent) => sent.filter(([channel]) => channel === 'toast-show').map(([, value]) => value)

test('the note sits in the pages’ bottom right corner, fitting a narrow window', () => {
  assert.deepEqual(toastBounds({ x: 6, y: 82, width: 1000, height: 600 }), {
    x: 6 + 1000 - TOAST_WIDTH - TOAST_MARGIN, y: 82 + 600 - TOAST_HEIGHT - TOAST_MARGIN, width: TOAST_WIDTH, height: TOAST_HEIGHT,
  })
  const narrow = toastBounds({ x: 0, y: 40, width: 200, height: 600 })
  assert.equal(narrow.x, TOAST_MARGIN)
  assert.equal(narrow.width, 200 - 2 * TOAST_MARGIN)
  assert.deepEqual(toastBounds({ x: 0, y: 0, width: 0, height: 0 }), { x: 0, y: 0, width: 1, height: 1 })
})

test('a background tab shows the note, and more count up in it', () => {
  const { toast, view, sent, tab } = toastOf()
  toast.note(tab(1, 'Alpha', 'https://a.com/'))
  assert.equal(view.visible, true)
  assert.deepEqual(shows(sent).map(({ count, title }) => [count, title]), [[1, 'Alpha']])
  toast.note(tab(2, '', 'https://b.com/'))
  assert.deepEqual(shows(sent).at(-1), { generation: 2, count: 2, title: 'https://b.com/', url: 'https://b.com/', favicon: null, loading: false })
})

test('the note follows its tab’s title, sending only changes', () => {
  const { toast, sent, tab } = toastOf()
  const opened = tab(1, '', 'https://a.com/')
  toast.note(opened)
  toast.changed()
  assert.equal(shows(sent).length, 1)
  opened.title = 'Alpha'
  toast.changed()
  assert.deepEqual(shows(sent).map(({ title }) => title), ['https://a.com/', 'Alpha'])
})

test('the note goes once its tab shows or closes, or its time runs out', () => {
  const { toast, sent, tabs, tab, setActive } = toastOf()
  toast.note(tab(1))
  setActive(1)
  toast.changed()
  assert.equal(sent.at(-1)[0], 'toast-hide')

  toast.note(tab(2))
  assert.equal(shows(sent).at(-1).count, 1)
  tabs.splice(tabs.findIndex((each) => each.id === 2), 1)
  toast.changed()
  assert.equal(sent.at(-1)[0], 'toast-hide')

  toast.note(tab(3))
  // An older note's time running out leaves this one.
  toast.expire(1)
  assert.equal(sent.at(-1)[0], 'toast-show')
  toast.expire(3)
  assert.equal(sent.at(-1)[0], 'toast-hide')
})

test('clicking the note shows its tab', () => {
  const { toast, sent, tab, activated } = toastOf()
  toast.note(tab(1))
  toast.note(tab(2))
  toast.open(1)
  assert.deepEqual(activated, [])
  toast.open(2)
  assert.deepEqual(activated, [2])
  assert.equal(sent.at(-1)[0], 'toast-hide')
})

test('the note follows the pages as they move', () => {
  const { toast, view, tab, area } = toastOf()
  toast.place()
  assert.equal(view.bounds, null)
  toast.note(tab(1))
  area.width = 500
  toast.place()
  assert.equal(view.bounds.x, 6 + 500 - TOAST_WIDTH - TOAST_MARGIN)
})

test('the note goes back on top of a view added over it, only while it shows', () => {
  const { toast, view, tab, raised, setActive } = toastOf()
  toast.raise()
  assert.deepEqual(raised, [])
  toast.note(tab(1))
  toast.raise()
  assert.deepEqual(raised, [view, view])
  setActive(1)
  toast.changed()
  toast.raise()
  assert.equal(raised.length, 2)
})

test('the note shows once its page has loaded, with what opened meanwhile', () => {
  const { toast, view, sent, tab, load } = toastOf({}, false)
  toast.note(tab(1))
  toast.note(tab(2, 'Beta'))
  assert.equal(view.visible, false)
  assert.deepEqual(sent, [])
  load()
  assert.equal(view.visible, true)
  assert.deepEqual(shows(sent).map(({ count, title }) => [count, title]), [[2, 'Beta']])
})

test('the setting turns the note off', () => {
  const { toast, view, sent, tab } = toastOf({ noteBackgroundTabs: false })
  toast.note(tab(1))
  assert.equal(view.visible, false)
  assert.deepEqual(sent, [])
})
