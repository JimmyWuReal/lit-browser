// What a profile saves of what is done in it: its history, bookmarks, the
// new tab's shortcuts, saved passwords, addresses and cards, quick search
// sites, each saved to
// its file (see openProfile in src/main.js) and sent to the profile's windows,
// and the icons its bookmarks and shortcuts get. `createProfileData` takes
// `windowsOf`, which lists a profile's open windows' controls.
const { dialog, nativeImage } = require('electron')
const historyStore = require('./history')
const bookmarkStore = require('./bookmarks')
const tileStore = require('./tiles')
const passwords = require('./passwords')
const autofill = require('./autofill')
const quickSearch = require('./quicksearch')
const icons = require('./icons')
const extensionHost = require('./extension-host')

function createProfileData({ windowsOf }) {
  // History is saved a moment after a visit, so a burst of navigations writes
  // once; removing pages saves right away, so they can't come back after a
  // crash. Returns whether the write worked.
  function saveVisited(profile) {
    clearTimeout(profile.historySave)
    profile.historySave = null
    try {
      historyStore.save(profile.files.history, profile.visited)
      return true
    } catch {
      return false
    }
  }

  // `now` saves right away and keeps the old list if that fails, so a page
  // someone removed never comes back after a restart. Returns whether the
  // change was made.
  function setVisited(profile, next, { now = false } = {}) {
    if (next === profile.visited) return true
    if (profile.deleted) return false
    const before = profile.visited
    profile.visited = next
    if (now && !saveVisited(profile)) {
      profile.visited = before
      return false
    }
    // Extensions hear of pages taken out of history (chrome.history).
    const kept = new Set(next.map((entry) => entry.url))
    const gone = before.filter((entry) => !kept.has(entry.url)).map((entry) => entry.url)
    if (gone.length) profile.extensions?.ctx.router.sendEvent(undefined, 'history.onVisitRemoved', { allHistory: next.length === 0, urls: gone })
    if (!now) {
      clearTimeout(profile.historySave)
      profile.historySave = setTimeout(() => saveVisited(profile), 1000)
    }
    for (const controls of windowsOf(profile)) controls.historyChanged()
    return true
  }

  // Records a visit and returns what unvisit needs to take it back, or
  // null when nothing was recorded (Save history is off, or not a real page).
  // Which navigations count as visits is up to the tab (see committed in
  // src/tab.js).
  // Each visit gets its own time, so unvisit never mistakes one for another.
  let lastVisitTime = 0
  function recordVisit(profile, url, title) {
    if (!profile.settings.saveHistory || !historyStore.recordable(url)) return null
    const previous = profile.visited.find((entry) => entry.url === url) || null
    const time = lastVisitTime = Math.max(Date.now(), lastVisitTime + 1)
    setVisited(profile, historyStore.visit(profile.visited, { url, title, time }))
    const entry = profile.visited.find((each) => each.url === url)
    if (entry) profile.extensions?.ctx.router.sendEvent(undefined, 'history.onVisited', { id: entry.url, url: entry.url, title: entry.title, lastVisitTime: entry.time, visitCount: 1, typedCount: 0 })
    return { url, time, previous }
  }

  // Visits taken back after the same page was visited again (by another
  // tab), by time: one taken back later must not bring them back as its
  // `previous`, so it goes past them to theirs.
  const takenBack = new Map()
  function takeBack(profile, visit) {
    let previous = visit.previous
    while (previous && takenBack.has(previous.time)) previous = takenBack.get(previous.time).previous
    const next = historyStore.unvisit(profile.visited, { ...visit, previous })
    if (next === profile.visited) takenBack.set(visit.time, { ...visit, previous })
    else setVisited(profile, next)
  }

  // Saved first, so a failed write keeps the old list. Returns whether the
  // change was made.
  function setBookmarks(profile, next) {
    if (next === profile.bookmarks) return true
    if (profile.deleted) return false
    try {
      bookmarkStore.save(profile.files.bookmarks, next)
    } catch {
      return false
    }
    const before = profile.bookmarks
    profile.bookmarks = next
    for (const controls of windowsOf(profile)) controls.bookmarksChanged()
    // Extensions hear what changed (chrome.bookmarks).
    for (const [name, ...args] of extensionHost.bookmarkEvents(before, next)) profile.extensions?.ctx.router.sendEvent(undefined, name, ...args)
    return true
  }

  // The same for the new tab's shortcuts.
  function setTiles(profile, next) {
    if (next === profile.tiles) return true
    if (profile.deleted) return false
    try {
      tileStore.save(profile.files.tiles, next)
    } catch {
      return false
    }
    profile.tiles = next
    for (const controls of windowsOf(profile)) controls.tilesChanged()
    return true
  }

  // The same for saved passwords.
  function setPasswords(profile, next) {
    if (profile.deleted) return false
    try {
      passwords.save(profile.files.passwords, next)
    } catch {
      return false
    }
    profile.passwords = next
    for (const controls of windowsOf(profile)) controls.settingsChanged()
    return true
  }

  // The same for saved addresses and cards.
  function setAutofill(profile, next) {
    if (profile.deleted) return false
    try {
      autofill.save(profile.files.autofill, next)
    } catch {
      return false
    }
    profile.autofill = next
    for (const controls of windowsOf(profile)) controls.settingsChanged()
    return true
  }

  // The same for the quick search sites, which the toolbar gets with the
  // settings.
  function setQuickSearch(profile, next) {
    if (profile.deleted) return false
    try {
      quickSearch.save(profile.files['quick-search'], next)
    } catch {
      return false
    }
    profile.quickSearch = next
    for (const controls of windowsOf(profile)) controls.settingsChanged()
    return true
  }

  // The same, for changes with nowhere of their own to show a failure.
  function changeBookmarks(profile, win, next) {
    if (setBookmarks(profile, next)) return true
    if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t save bookmarks', detail: 'Nothing was changed.' }).catch(() => {})
    return false
  }

  function changeTiles(profile, win, next) {
    if (setTiles(profile, next)) return true
    if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t save shortcuts', detail: 'Nothing was changed.' }).catch(() => {})
    return false
  }

  // A site's icon as a data: URL, from its address (see src/icons.js), scaled
  // to `size` px when Electron can read the picture.
  const fetchIcon = (url, ses, size = 32) => icons.fetchIcon(url, ses, (data) => {
    const image = nativeImage.createFromBuffer(data)
    return image.isEmpty() ? '' : image.resize({ width: size, height: size, quality: 'best' }).toDataURL()
  })

  // Gives `url`'s bookmarks without an icon theirs, from a page showing it.
  async function addIcon(profile, url, favicon, ses) {
    const missing = () => bookmarkStore.pages(profile.bookmarks).filter((item) => item.url === url && !item.icon)
    if (!favicon || !missing().length) return
    const icon = await fetchIcon(favicon, ses)
    if (icon) setBookmarks(profile, missing().reduce((list, item) => bookmarkStore.update(list, item.id, { icon }), profile.bookmarks))
  }

  // The same for the shortcuts to `url`'s site, at their own size. Never from
  // a private window, so browsing there changes nothing saved.
  async function addTileIcon(profile, url, favicon, ses) {
    const missing = () => profile.tiles.filter((item) => !item.icon && tileStore.sameSite(item.url, url))
    if (!favicon || !missing().length) return
    const icon = await fetchIcon(favicon, ses, TILE_ICON_SIZE)
    if (icon && missing().length) setTiles(profile, missing().reduce((list, item) => bookmarkStore.update(list, item.id, { icon }), profile.tiles))
  }

  // A shortcut's icon shows at 24px, so it is kept sharp at twice that.
  const TILE_ICON_SIZE = 48

  // A new shortcut's icon, before its site is visited: from a tab showing
  // the site, or else the first of the icons the site's home page names (or
  // /favicon.ico) that can be had; never the saved address itself, which
  // may hold more than the site. Kept only while the shortcut still has
  // that address and no icon.
  async function findTileIcon(profile, id, ses, tabs) {
    const tile = () => profile.tiles.find((item) => item.id === id)
    const { url, icon: had } = tile() || {}
    if (!url || had) return
    const tab = tabs.find((each) => each.favicon && tileStore.sameSite(url, each.url))
    let icon = tab ? await fetchIcon(tab.favicon, ses, TILE_ICON_SIZE) : ''
    if (!icon && /^https?:/.test(url)) {
      const home = `${new URL(url).origin}/`
      const page = await icons.fetchPageHead(home, ses)
      for (const address of tileStore.iconAddresses(page?.html ?? '', page?.url ?? home).slice(0, 4)) {
        icon = await fetchIcon(address, ses, TILE_ICON_SIZE)
        if (icon) break
      }
    }
    if (icon && tile()?.url === url && !tile().icon) setTiles(profile, bookmarkStore.update(profile.tiles, id, { icon }))
  }

  return { saveVisited, setVisited, recordVisit, takeBack, setBookmarks, setTiles, setPasswords, setAutofill, setQuickSearch, changeBookmarks, changeTiles, addIcon, addTileIcon, findTileIcon }
}

module.exports = { createProfileData }
