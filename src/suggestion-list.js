// Address bar suggestions (src/suggestions.html), in a view of their own
// sized to the list and laid over the page just under the address field,
// since the toolbar's page ends above the tabs. The toolbar keeps focus and
// handles the keys; the view only draws the list and reports a click.
// `createSuggestionList` takes the window's `win`, session (`ses`), `profile`
// and `isPrivate`; `overlay(name)`, which makes a transparent view over the
// window for one of its popups; `popupOpen`, the popup open; and `active`,
// `show`, `navigate` and `search`, as in createWindow (src/window.js).
const path = require('node:path')
const quickSearch = require('./quicksearch')
const historyStore = require('./history')
const searchSuggestions = require('./search-suggestions')
const bookmarkStore = require('./bookmarks')

// Keep in sync with .menu padding and .row height in suggestions.html.
const SUGGESTION_ROW = 38
const SUGGESTIONS_PAD = 5
// How long the list takes to fade out (its opacity transition).
const SUGGESTIONS_FADE = 160

function createSuggestionList({ win, ses, profile, isPrivate, overlay, popupOpen, active, otherTabs, activate, show, navigate, search }) {
  // A click arrives while the list fades out (the toolbar closes it on
  // losing focus to the click), so the list is kept until it is hidden.
  let suggestionsView = null
  let suggestions = []
  // What was typed for them, which the list marks in each.
  let suggestionsText = ''
  let suggestionsOpen = false
  let suggestionsHide = null
  // Counts each list shown; a click names the list it was on, so a click
  // on a list that has since changed opens nothing.
  let suggestionsGeneration = 0
  // Aborts the search engine's suggestions on their way, if any.
  let searchLookup = null

  // `grown` is the open list with the engine's searches added after it:
  // the rows already there stay as they were, so it counts as the same
  // list, and a click or selection on one still holds.
  function showSuggestions(items, text, { x, y, width }, grown = false) {
    if (!suggestionsView) {
      suggestionsView = overlay('suggestions')
      suggestionsView.setVisible(false)
      // The first list is sent before the page can hear it; send it again.
      suggestionsView.webContents.on('did-finish-load', () => {
        if (suggestionsOpen) suggestionsView.webContents.send('suggestions-show', { items: suggestions, text: suggestionsText, generation: suggestionsGeneration })
      })
      suggestionsView.webContents.loadFile(path.join(__dirname, 'suggestions.html'))
    }
    clearTimeout(suggestionsHide)
    suggestions = items
    suggestionsText = text
    const { width: windowWidth, height: windowHeight } = win.getContentBounds()
    const left = Math.max(0, Math.min(Math.round(x), windowWidth - 1))
    const top = Math.max(0, Math.round(y))
    suggestionsView.setBounds({
      x: left,
      y: top,
      width: Math.max(1, Math.min(Math.round(width), windowWidth - left)),
      height: Math.max(1, Math.min(items.length * SUGGESTION_ROW + SUGGESTIONS_PAD * 2, windowHeight - top)),
    })
    // Re-adding moves it over the tabs.
    if (!suggestionsView.getVisible()) win.contentView.addChildView(suggestionsView)
    suggestionsView.setVisible(true)
    suggestionsOpen = true
    if (!grown) suggestionsGeneration++
    suggestionsView.webContents.send('suggestions-show', { items, text, generation: suggestionsGeneration })
  }

  // `blur` is the toolbar closing the list as the address field loses
  // focus, which a click on the list does too, so that click still counts
  // while the list fades. Any other close (Escape, a tab switch, opening a
  // page) ends clicks on it at once.
  function hideSuggestions(blur = false) {
    searchLookup?.abort()
    searchLookup = null
    if (!blur) suggestionsGeneration++
    if (!suggestionsOpen) return
    suggestionsOpen = false
    suggestionsView.webContents.send('suggestions-hide')
    clearTimeout(suggestionsHide)
    suggestionsHide = setTimeout(() => {
      suggestions = []
      if (win.isDestroyed()) return
      // A click on the list's edge leaves focus on it; give it back.
      const hadFocus = suggestionsView.webContents.isFocused()
      suggestionsView.setVisible(false)
      const tab = active()
      if (hadFocus && tab) show(tab)
    }, SUGGESTIONS_FADE)
  }

  // What to list under the field at `rect` ({ x, y, width }, in the
  // window) for what is typed: the quick search sites a half-typed
  // shortcut could be ({ kind: 'site', id, name, alias, icon, shortcut },
  // `shortcut` being `!yt`), else
  // other tabs, bookmarks and pages from history (no history in a
  // private window). Answers with the items shown; the
  // search engine's suggestions follow later (see suggestSearches).
  function suggest(text, rect) {
    const fits = rect && ['x', 'y', 'width'].every((key) => Number.isFinite(rect[key]))
    const ok = fits && !popupOpen() && typeof text === 'string' && text.length <= 2048
    const sites = ok && profile.settings.quickSearch
      ? quickSearch.complete(text, profile.settings.quickSearchPrefix, profile.quickSearch).map((site) => ({ kind: 'site', ...site, shortcut: profile.settings.quickSearchPrefix + site.alias }))
      : []
    const { addressSuggestions, tabSuggestions } = profile.settings
    const items = !ok || sites.length ? sites : historyStore.suggestPages({
      tabs: tabSuggestions ? otherTabs().filter((tab) => historyStore.recordable(tab.url)) : [],
      bookmarks: addressSuggestions ? bookmarkStore.pages(profile.bookmarks) : [],
      entries: addressSuggestions && !isPrivate ? profile.visited : [],
    }, text)
    // The last lookup was for text that is gone.
    searchLookup?.abort()
    searchLookup = null
    if (items.length) showSuggestions(items, text, rect)
    else hideSuggestions()
    if (ok && !sites.length && !isPrivate && profile.settings.searchSuggestions && searchSuggestions.wanted(text)) suggestSearches(text, rect, items)
    return items
  }

  // Asks the search engine what it suggests for `text` and adds its
  // searches ({ kind: 'search', text }) after `items`, the list shown for
  // it, then tells the toolbar the whole list. Without cookies, so the
  // engine can't tie what is typed to an account. Anything that changes or
  // closes the list first aborts it.
  async function suggestSearches(text, rect, items) {
    const lookup = new AbortController()
    searchLookup = lookup
    let found = []
    try {
      const response = await ses.fetch(searchSuggestions.suggestionsUrl(text, profile.settings.searchEngine), {
        credentials: 'omit',
        signal: AbortSignal.any([lookup.signal, AbortSignal.timeout(3000)]),
      })
      if (response.ok) found = searchSuggestions.parse(await response.text(), text)
    } catch {}
    if (searchLookup !== lookup || win.isDestroyed()) return
    searchLookup = null
    if (!found.length) return
    const all = [...items, ...found.map((search) => ({ kind: 'search', text: search }))]
    showSuggestions(all, text, rect, items.length > 0)
    win.webContents.send('suggestions-grown', { text, items: all })
  }

  function pickSuggestion(index, generation) {
    const item = generation === suggestionsGeneration && suggestions[index]
    if (!item) return
    hideSuggestions()
    // A site goes back to the address field as its chip, to type a search.
    if (item.kind === 'site') {
      win.webContents.focus()
      win.webContents.send('quick-search-pick', { id: item.id, alias: item.alias })
    } else if (item.kind === 'search') search(item.text)
    else if (item.kind === 'tab') activate(item.id)
    else navigate(item.url)
  }

  // The toolbar's arrow keys pick a row.
  function selectSuggestion(index) {
    if (suggestionsOpen) suggestionsView.webContents.send('suggestions-select', index)
  }

  // The window closed.
  function closeSuggestions() {
    clearTimeout(suggestionsHide)
    suggestionsView?.webContents.close()
  }

  return { suggest, pickSuggestion, selectSuggestion, hideSuggestions, suggestionsPage: () => suggestionsView?.webContents, closeSuggestions }
}

module.exports = { createSuggestionList, SUGGESTION_ROW, SUGGESTIONS_PAD, SUGGESTIONS_FADE }
