// The bookmarks popup (src/bookmarks.html), which the bookmark bar, the star
// and the new tab's shortcuts share, and their right-click menus. The popup
// shows one of two things: a list, what is in a folder or the bookmarks that
// don't fit the bar; or a form, to add or edit a bookmark, a folder or a
// shortcut (src/tiles.js).
// `createBookmarkPopup` takes the window's `win`, session (`ses`), `profile`,
// `isPrivate`, `tabs` and `popups` (its popup views by name); `active`, its
// active tab, and `popupOpen`, the popup open; `openPopup`, `closePopup`,
// `navigate`, `addTab`, `popup` (a right-click menu) and `createWindow`, as in
// src/window.js; `underStar`, where a form goes when the pointer didn't
// say; `changeSetting` and `toggleBookmarkBar`, as in main; and
// setBookmarks, setTiles, changeBookmarks, changeTiles, addIcon and
// findTileIcon (src/profile-data.js).
const { clipboard, dialog } = require('electron')
const bookmarkStore = require('./bookmarks')
const tileStore = require('./tiles')
const { bookmarkMenu, tileMenu } = require('./menus')

function createBookmarkPopup({ win, ses, profile, isPrivate, tabs, popups, active, popupOpen, openPopup, closePopup, navigate, addTab, popup, createWindow, underStar, changeSetting, toggleBookmarkBar, setBookmarks, setTiles, changeBookmarks, changeTiles, addIcon, findTileIcon }) {
  // Bookmarks. The popup shows one of two things at `at` ({ x, y } in the
  // window): { kind: 'list', folderId | ids }, what is in a folder or the
  // bookmarks that don't fit the bar; or { kind: 'form', id, folder, values
  // }, to edit one (`id` null to add it) or to say it was just added. The
  // same form, with `tile` set, edits the new tab's shortcuts.
  let bookmarksView = null

  function bookmarksState() {
    const view = bookmarksView
    if (!view) return null
    if (view.kind === 'list') {
      const folder = view.folderId && bookmarkStore.get(profile.bookmarks, view.folderId)
      const items = folder ? folder.items : profile.bookmarks.filter((item) => view.ids?.includes(item.id))
      return { kind: 'list', at: view.at, folderId: folder ? folder.id : null, title: folder ? folder.title : 'More bookmarks', items }
    }
    const { kind, at, id, folder, heading, values, tile = false } = view
    const folders = tile ? [] : bookmarkStore.folders(profile.bookmarks).map(({ id, title }) => ({ id, title }))
    return { kind, at, id, folder, tile, heading, values, folders }
  }

  function openBookmarks(view) {
    bookmarksView = view
    openPopup('bookmarks')
  }

  function editBookmark(id, at = underStar(), heading) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item) return
    const folder = bookmarkStore.isFolder(item)
    openBookmarks({
      kind: 'form', at, id, folder, heading: heading || (folder ? 'Rename folder' : 'Edit bookmark'),
      values: { title: item.title, url: item.url, folderId: bookmarkStore.folderOf(profile.bookmarks, id) },
    })
  }

  // The star or ⌘D: bookmarks the page at the end of the bar and offers to
  // change its name or folder; a page already bookmarked just opens that.
  function bookmarkPage() {
    const tab = active()
    const url = tab?.started && !tab.signInPage() ? bookmarkStore.address(tab.url) : null
    if (!url) return
    const existing = bookmarkStore.pages(profile.bookmarks).find((item) => item.url === url)
    if (existing) return editBookmark(existing.id)
    const item = bookmarkStore.page({ title: tab.title || url, url })
    if (!changeBookmarks(profile, win, bookmarkStore.add(profile.bookmarks, item))) return
    addIcon(profile, url, tab.favicon, ses)
    editBookmark(item.id, undefined, 'Bookmark added')
  }

  function newBookmark(folder, at) {
    const tab = active()
    const url = !folder && tab?.started ? bookmarkStore.address(tab.url) : null
    openBookmarks({
      kind: 'form', at, id: null, folder, heading: folder ? 'Add folder' : 'Add page',
      values: { title: url ? tab.title : '', url: url || '', folderId: null },
    })
  }

  // Done in the form. Answers { error }, or closes it.
  function saveBookmark(values) {
    const view = bookmarksView
    if (popupOpen() !== 'bookmarks' || view?.kind !== 'form') return {}
    if (view.tile) return saveTile(view, values)
    const title = String(values?.title ?? '').trim().slice(0, 1024)
    const folderId = values?.folderId || null
    let next
    let url
    // Removed in another window while it was edited here.
    if (view.id && !bookmarkStore.get(profile.bookmarks, view.id)) return { error: `This ${view.folder ? 'folder' : 'bookmark'} was removed.` }
    if (view.folder) {
      if (!title) return { error: 'Give the folder a name.' }
      next = view.id ? bookmarkStore.update(profile.bookmarks, view.id, { title }) : bookmarkStore.add(profile.bookmarks, bookmarkStore.folder(title))
    } else {
      url = bookmarkStore.address(values?.url)
      if (!url) return { error: 'Enter a web address.' }
      const old = view.id && bookmarkStore.get(profile.bookmarks, view.id)
      const target = bookmarkStore.folders(profile.bookmarks).some((each) => each.id === folderId) ? folderId : null
      if (!old) next = bookmarkStore.add(profile.bookmarks, bookmarkStore.page({ title, url }), target)
      else {
        // Another address is another site's icon.
        next = bookmarkStore.update(profile.bookmarks, old.id, { title, url, icon: url === old.url ? old.icon : '' })
        if (target !== bookmarkStore.folderOf(profile.bookmarks, old.id)) next = bookmarkStore.move(next, old.id, target)
      }
    }
    if (!setBookmarks(profile, next)) return { error: 'Couldn’t save bookmarks.' }
    if (url) for (const tab of tabs) if (tab.url === url) addIcon(profile, url, tab.favicon, ses)
    closePopup()
    return {}
  }

  // The new tab's shortcuts (src/tiles.js), edited in the bookmark form
  // without its folder, which opens at `at`.
  const getTile = (id) => profile.tiles.find((item) => item.id === id)

  // Private windows don't show them, so they don't change them either.
  function addTile(at) {
    if (isPrivate || profile.tiles.length >= tileStore.MAX) return
    openBookmarks({ kind: 'form', tile: true, at, id: null, folder: false, heading: 'Add shortcut', values: { title: '', url: '' } })
  }

  function editTile(id, at) {
    const item = !isPrivate && getTile(id)
    if (item) openBookmarks({ kind: 'form', tile: true, at, id, folder: false, heading: 'Edit shortcut', values: { title: item.title, url: item.url } })
  }

  // One address gets one shortcut; a site can have several, one per page
  // (github.com/me, github.com/work).
  function saveTile(view, values) {
    const title = String(values?.title ?? '').trim().slice(0, 1024)
    const url = bookmarkStore.address(values?.url)
    if (!url) return { error: 'Enter a web address.' }
    const old = view.id && getTile(view.id)
    if (view.id && !old) return { error: 'This shortcut was removed.' }
    if (profile.tiles.some((item) => item.url === url && item.id !== view.id)) return { error: 'There’s a shortcut to this address already.' }
    if (!old && profile.tiles.length >= tileStore.MAX) return { error: `There’s room for ${tileStore.MAX} shortcuts.` }
    const item = old || bookmarkStore.page({ title, url })
    // Another address is another site's icon.
    const next = old ? bookmarkStore.update(profile.tiles, old.id, { title, url, icon: url === old.url ? old.icon : '' }) : [...profile.tiles, item]
    if (!setTiles(profile, next)) return { error: 'Couldn’t save shortcuts.' }
    // Without one it keeps its letter.
    findTileIcon(profile, item.id, ses, tabs).catch(() => {})
    closePopup()
    return {}
  }

  function openTile(id, newTab) {
    const item = getTile(id)
    if (!item) return
    if (newTab) openInTabs([item.url])
    else navigate(item.url)
  }

  // The menu opens at `at`, and Edit's form at `formAt`.
  function showTileMenu(id, at, formAt) {
    const item = getTile(id)
    if (!item) return
    popup(tileMenu(), (command) => {
      switch (command) {
        case 'openInNewTab': return openTile(id, true)
        case 'openInNewWindow': return createWindow({ profile, url: item.url })
        case 'openInPrivateWindow': return createWindow({ profile, url: item.url, isPrivate: true })
        case 'copyAddress': return clipboard.writeText(item.url)
        case 'edit': return editTile(id, formAt)
        case 'delete': return changeTiles(profile, win, profile.tiles.filter((each) => each.id !== id))
        case 'hide': return changeSetting(profile, 'newTabShortcuts', false)
      }
    }, at)
  }

  // A folder with pages in it asks first, as it takes them with it.
  function deleteBookmark(id) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item) return
    if (bookmarkStore.isFolder(item) && item.items.length) {
      const count = item.items.length
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Delete', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: `Delete “${item.title}”?`,
        detail: count === 1 ? 'The bookmark in it is deleted too.' : `The ${count} bookmarks in it are deleted too.`,
      })
      if (choice !== 0) return
    }
    changeBookmarks(profile, win, bookmarkStore.remove(profile.bookmarks, id))
  }

  function openBookmark(id, newTab) {
    const item = bookmarkStore.get(profile.bookmarks, id)
    if (!item || bookmarkStore.isFolder(item)) return
    closePopup()
    if (newTab) openInTabs([item.url])
    else navigate(item.url)
  }

  // New tabs next to the current one, in order, like ⌘-clicked links.
  function openInTabs(urls) {
    const index = active() ? tabs.indexOf(active()) + 1 : tabs.length
    urls.forEach((url, i) => addTab({ url, index: index + i, background: i > 0 || !profile.settings.switchToNewTabs, note: true }))
  }

  function showBookmarkMenu(id, at) {
    const item = id === null ? null : bookmarkStore.get(profile.bookmarks, id)
    if (id !== null && !item) return
    const folder = Boolean(item && bookmarkStore.isFolder(item))
    popup(bookmarkMenu({ kind: item && (folder ? 'folder' : 'page'), count: folder ? item.items.length : 0, key: profile.settings['shortcuts.bookmarkBar'] }), (command) => {
      switch (command) {
        case 'openInNewTab': return openBookmark(id, true)
        case 'openInNewWindow': return createWindow({ profile, url: item.url })
        case 'openInPrivateWindow': return createWindow({ profile, url: item.url, isPrivate: true })
        case 'openAll': closePopup(); return openInTabs(item.items.map((each) => each.url))
        case 'copyAddress': return clipboard.writeText(item.url)
        case 'edit': return editBookmark(id, at)
        case 'delete': return deleteBookmark(id)
        case 'addPage': return newBookmark(false, at)
        case 'addFolder': return newBookmark(true, at)
        case 'hideBar': closePopup(); return toggleBookmarkBar(profile)
      }
    })
  }

  // The bookmarks changed: a list follows, and closes once nothing is left
  // to list; a form keeps what is typed in it.
  function bookmarkListChanged() {
    if (popupOpen() !== 'bookmarks' || bookmarksView.kind !== 'list') return
    const gone = bookmarksView.folderId && !bookmarkStore.get(profile.bookmarks, bookmarksView.folderId)
    const state = bookmarksState()
    if (gone || (!bookmarksView.folderId && !state.items.length)) closePopup()
    else popups.bookmarks.webContents.send('bookmarks-changed', state)
  }

  return {
    bookmarksState,
    bookmarkPage,
    saveBookmark,
    openBookmark,
    showBookmarkMenu,
    listBookmarks: (view) => openBookmarks({ kind: 'list', ...view }),
    moveBookmark: (id, folderId, beforeId) => changeBookmarks(profile, win, bookmarkStore.move(profile.bookmarks, id, folderId, beforeId)),
    // The form's Delete.
    removeBookmark() {
      const { id, tile } = bookmarksView ?? {}
      closePopup()
      if (id && tile) changeTiles(profile, win, profile.tiles.filter((item) => item.id !== id))
      else if (id) deleteBookmark(id)
    },
    bookmarkListChanged,
    addTile,
    openTile,
    showTileMenu,
    moveTile: (id, beforeId) => changeTiles(profile, win, bookmarkStore.move(profile.tiles, id, null, beforeId)),
  }
}

module.exports = { createBookmarkPopup }
