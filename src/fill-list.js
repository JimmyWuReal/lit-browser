// The list under the field someone is in (src/fill.html): the site's saved
// logins (`kind` 'login', for src/page.js), or the saved addresses or cards
// ('address', 'card', for src/forms.js), then Manage…. One per window, in a
// view of its own like the suggestions (src/suggestion-list.js); the page
// keeps focus, and the window hands the list the keys (fillListKey).
// `createFillList` takes the window's `win` and `profile`; `overlay(name)`,
// which makes a transparent view over the window for one of its popups;
// `activeId`, `popupOpen` and `pageTop`: the window's active tab, the popup
// open, and where its pages start; and `active`, `show` and `openPopup`, as
// in createWindow (src/window.js).
const { dialog, systemPreferences } = require('electron')
const path = require('node:path')
const passwords = require('./passwords')
const autofill = require('./autofill')
const { decrypt } = require('./keychain')
const { SUGGESTION_ROW, SUGGESTIONS_PAD, SUGGESTIONS_FADE } = require('./suggestion-list')

// The list: the suggestions' rows, with a header, and Manage… after a gap;
// keep in sync with fill.html. Addresses and cards have more to say, so their
// list is wider.
const FILL_HEADER = 26
const FILL_MANAGE_GAP = 5
const FILL_WIDTH = 240
const FILL_WIDE = 320
// The most rows before it scrolls.
const FILL_ROWS = 6

function createFillList({ win, profile, overlay, activeId, popupOpen, pageTop, active, show, openPopup }) {
  // `fillList` is the list on show, or null: { kind, tab, frame, site,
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
    if (tab.id !== activeId() || tab.error || popupOpen() || !win.isFocused()) return hideFillList()
    if (!fillView) {
      fillView = overlay('fill')
      fillView.setVisible(false)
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
    const below = pageTop() + Math.round(y * tab.zoom) + 4
    const above = pageTop() + Math.round(fieldTop * tab.zoom) - 4 - height
    const top = below + height > bounds.height && above >= pageTop() ? above : Math.max(pageTop(), Math.min(below, bounds.height - height))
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
      if (win.isDestroyed() || !still() || !find() || tab.id !== activeId()) return
    }
    const number = decrypt(find().secret)
    if (number === null) {
      dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t read this card', detail: 'The Keychain didn’t unlock its number. You can remove it in Settings and add it again.' }).catch(() => {})
      return
    }
    tab.page.focus()
    frame.send('autofill-fill', { request, site, values: autofill.cardValues(find(), number) })
  }

  // A page's field lost focus: a login field (`login`) or an address or card
  // one. Its list fades, if it is that tab's and that kind's.
  function fieldLeft(tab, login) {
    if (fillList?.tab === tab && (fillList.kind === 'login') === login) hideFillList(true)
  }

  // Settings changed: a list left with nothing to fill goes.
  function fillSettingsChanged() {
    if (fillList && !fillItems(fillList.kind, fillList.site).length) hideFillList()
  }

  // The window closed.
  function closeFillList() {
    clearTimeout(fillHide)
    fillView?.webContents.close()
  }

  return { showFillList, hideFillList, hideFillListOf, fillListKey, pickFill, fieldLeft, fillSettingsChanged, fillPage: () => fillView?.webContents, closeFillList }
}

module.exports = { createFillList }
