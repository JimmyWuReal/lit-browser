// The note at the bottom right of the pages (src/toast.html) that says a tab
// opened in the background, as a ⌘-clicked link's does, which would
// otherwise open out of sight. Clicking it switches to that tab. More tabs
// opened while it shows count up in the same note, which then points to the
// last of them. It goes after a few seconds (longer while the pointer is on
// it), or once its tab is shown or closed. The Note background tabs setting
// turns it off.
// One per window, in a view of its own over the pages, made on first use;
// the page keeps focus until the note is clicked.
// `createTabToast` takes the window's `win` and `profile`; `overlay(name)`,
// which makes a transparent view over the window for one of its popups;
// `area()`, where the pages are ({ x, y, width, height }); and `tabs`,
// `activeId()` and `activate(id)`, as in createWindow (src/window.js).
const path = require('node:path')

// The note's size, and how far in from the pages' corner it sits; keep in
// sync with toast.html.
const TOAST_WIDTH = 320
const TOAST_HEIGHT = 56
const TOAST_MARGIN = 12
// How long it takes to fade out; keep in sync with .toast in toast.html.
const TOAST_FADE = 200

// Where the note goes in the pages' `area`: its bottom right corner, made to
// fit a narrow one.
function toastBounds(area) {
  const width = Math.max(Math.min(TOAST_WIDTH, area.width - 2 * TOAST_MARGIN), 1)
  const height = Math.max(Math.min(TOAST_HEIGHT, area.height - 2 * TOAST_MARGIN), 1)
  return {
    x: area.x + Math.max(area.width - width - TOAST_MARGIN, 0),
    y: area.y + Math.max(area.height - height - TOAST_MARGIN, 0),
    width,
    height,
  }
}

function createTabToast({ win, profile, overlay, area, tabs, activeId, activate }) {
  let view = null
  // Whether its page has loaded, and so hears what it is sent.
  let ready = false
  // The note on show, or null: { tab, count }, `tab` the last tab it is
  // about and `count` how many opened while it showed. `generation` tells
  // the page's messages about an older note from this one's.
  let shown = null
  let generation = 0
  let fading = null
  // What was last sent, so a tab's updates resend only what changed.
  let sent = ''

  // Says `tab` just opened in the background.
  function note(tab) {
    if (!profile.settings.noteBackgroundTabs || win.isDestroyed()) return
    if (!view) {
      view = overlay('toast')
      view.setVisible(false)
      view.webContents.on('did-finish-load', () => { ready = true; reveal() })
      view.webContents.loadFile(path.join(__dirname, 'toast.html'))
    }
    clearTimeout(fading)
    shown = { tab, count: (shown?.count ?? 0) + 1 }
    generation++
    reveal()
  }

  // Shows the note, once its page has loaded: until then the view would be
  // an empty one over the page, in the way of its clicks.
  function reveal() {
    if (!shown || !ready || win.isDestroyed()) return
    sent = ''
    view.setBounds(toastBounds(area()))
    // Re-adding a view moves it to the top, over the tab just added.
    win.contentView.addChildView(view)
    view.setVisible(true)
    send()
  }

  function send() {
    if (!shown || !ready) return
    const { title, url, favicon, loading } = shown.tab.forToolbar()
    const message = { generation, count: shown.count, title: title || url || '', url: url || '', favicon, loading }
    const json = JSON.stringify(message)
    if (json === sent) return
    sent = json
    view.webContents.send('toast-show', message)
  }

  // Fades the note out; `stale` is a generation it must be, else it stays.
  function hide(stale = generation) {
    if (!shown || stale !== generation) return
    shown = null
    view.webContents.send('toast-hide')
    clearTimeout(fading)
    fading = setTimeout(() => { if (!win.isDestroyed()) view.setVisible(false) }, TOAST_FADE)
  }

  // The tabs changed: the note goes once its tab is shown or closed, else
  // follows its title and icon.
  function changed() {
    if (!shown) return
    if (!tabs.includes(shown.tab) || shown.tab.id === activeId()) return hide()
    send()
  }

  // The note was clicked: its tab comes to the front, which hides it.
  function open(stale) {
    if (!shown || stale !== generation) return
    const { tab } = shown
    hide()
    if (tabs.includes(tab)) activate(tab.id)
  }

  // The window moved its pages.
  function place() {
    if (shown) view.setBounds(toastBounds(area()))
  }

  // A view was added over it: it goes back on top while it shows.
  function raise() {
    if (shown) win.contentView.addChildView(view)
  }

  return {
    note,
    changed,
    place,
    raise,
    // The page's own timer ran out.
    expire: (stale) => hide(stale),
    open,
    toastPage: () => view?.webContents,
    // The window is closing.
    close() {
      shown = null
      clearTimeout(fading)
      view?.webContents.close()
    },
  }
}

module.exports = { createTabToast, toastBounds, TOAST_WIDTH, TOAST_HEIGHT, TOAST_MARGIN }
