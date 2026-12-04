// Importing from other browsers: what they share. Each browser's module
// (src/chrome.js for Chrome and the browsers built on Chromium, src/firefox.js,
// src/safari.js) reads its files into the shapes below, and these merge them
// into a Lit profile's. Plain Node, so it is tested in test/import.test.js;
// main asks for keys and saves what comes back.
//
// A browser is { id, name, profiles(), bookmarks(id), history(id, from),
// countHistory(id, now), logins(id)?, unlock(id)?, keychain, used(id) }, its
// profiles' ids being whatever it names them by. `logins` is missing for a
// browser whose passwords Lit can't read, and `unlock` answers a function
// that decrypts a login's copy, asking the Keychain first when `keychain` is
// true.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const bookmarkStore = require('./bookmarks')
const historyStore = require('./history')
const passwords = require('./passwords')

// How much history to import: pages last visited within `days`, or all.
const RANGES = [
  { value: 'week', label: 'Past week', days: 7 },
  { value: 'month', label: 'Past month', days: 30 },
  { value: 'quarter', label: 'Past 3 months', days: 90 },
  { value: 'all', label: 'All', days: null },
]
const DAY = 24 * 60 * 60 * 1000
// The oldest visit time (ms) a range takes in, or 0 for all.
const since = (range, now) => {
  const days = RANGES.find((item) => item.value === range)?.days
  return days ? now - days * DAY : 0
}

// The `WHERE` text for addresses Lit keeps in history, for a `column`.
const pagesIn = (column) => `(${column} LIKE 'http:%' OR ${column} LIKE 'https:%' OR ${column} LIKE 'file:%')`

// `SELECT` text counting the rows whose `time` (a SQL expression in ms) is in
// each range, as columns named by the ranges' values.
const rangeCounts = (time, now) => RANGES.map((range) => `COALESCE(SUM(${time} >= ${since(range.value, now)}), 0) AS "${range.value}"`).join(', ')
const countsOf = (row) => Object.fromEntries(RANGES.map((range) => [range.value, Number(row?.[range.value] ?? 0)]))
const noCounts = () => countsOf(null)

function readDatabase(file, read, options = {}) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(file, options)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

// Runs `read` on another browser's SQLite file. Returns `empty` when there is
// no such file. With the browser closed it reads the file itself, read-only.
// A running browser locks it, so then it reads a copy (with its journal or
// write-ahead log, so a write in the middle is rolled back or kept as it
// should be), deleted after. Copying while the browser writes can catch the
// files apart, so a copy that won't read is made once more.
function withCopy(file, empty, read) {
  if (!fs.existsSync(file)) return empty
  try {
    return readDatabase(file, read, { readOnly: true })
  } catch (error) {
    // macOS keeping Lit out (Safari's files) is no lock: a copy can't help.
    if (error.code === 'EPERM' || error.code === 'EACCES') throw error
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-import-'))
  try {
    const copy = path.join(folder, 'db')
    for (let tries = 2; ; tries--) {
      for (const suffix of ['', '-journal', '-wal']) {
        fs.rmSync(copy + suffix, { force: true })
        // A clone on APFS: instant, whatever the size.
        if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, copy + suffix, fs.constants.COPYFILE_FICLONE)
      }
      try {
        return readDatabase(copy, read)
      } catch (error) {
        if (tries === 1) throw error
      }
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

// When a file was last changed (ms), or 0.
function changed(file) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

// Bookmarks as every browser has them, a tree: pages { title, url } and
// folders { title, children }. `bar` is what is on the browser's bookmark bar,
// `folders` its other places ({ title, children }, such as Other bookmarks).
// In the shape Lit keeps them (without ids): pages { title, url } and folders
// { title, items: [page] }. Lit's folders are one level deep, so the bar's
// pages stay on the bar, each of its folders becomes a folder holding every
// page inside it, however deep, and each other place becomes a folder too.
// Pages Lit can't keep (javascript: bookmarklets, chrome:// pages) and
// folders left empty are dropped.
function flatten(bar, folders = []) {
  const text = (value) => (typeof value === 'string' ? value : '')
  const toPage = (node) => {
    const url = typeof node?.url === 'string' && bookmarkStore.address(node.url)
    return url ? { title: text(node.title), url } : null
  }
  const isFolder = (node) => Array.isArray(node?.children)
  const pagesOf = (nodes) => nodes.flatMap((node) => (isFolder(node) ? pagesOf(node.children) : toPage(node) || []))
  const folderOf = (title, nodes) => {
    const items = pagesOf(nodes)
    return items.length ? [{ title: text(title), items }] : []
  }
  return [
    ...bar.flatMap((node) => (isFolder(node) ? folderOf(node.title, node.children) : toPage(node) || [])),
    ...folders.flatMap((folder) => (isFolder(folder) ? folderOf(folder.title, folder.children) : [])),
  ]
}

// How many importing would add to an empty list: a page in two places, or
// twice in one folder, counts once.
const countBookmarks = (items) => mergeBookmarks([], items).added

// Adds imported bookmarks to Lit's `list`: pages to the end of the bar, and
// each folder's pages to the folder with its name, made if there is none.
// A page already where it would go is skipped, so importing again adds only
// what is new. Returns { list, added }.
function mergeBookmarks(list, imported) {
  let added = 0
  const addPages = (pages, folderId) => {
    for (const { title, url } of pages) {
      const there = folderId === null ? list.filter((item) => !bookmarkStore.isFolder(item)) : bookmarkStore.get(list, folderId).items
      if (there.some((item) => item.url === url)) continue
      list = bookmarkStore.add(list, bookmarkStore.page({ title, url }), folderId)
      added++
    }
  }
  for (const item of imported) {
    if (!bookmarkStore.isFolder(item)) {
      addPages([item], null)
      continue
    }
    let target = bookmarkStore.folders(list).find((each) => each.title === item.title)
    if (!target) {
      target = bookmarkStore.folder(item.title)
      list = bookmarkStore.add(list, target)
    }
    addPages(item.items, target.id)
  }
  return { list, added }
}

// History rows as Lit keeps them ({ url, title, time }), a missing title
// made empty.
const toEntries = (rows) => rows.map(({ url, title, time }) => ({ url, title: typeof title === 'string' ? title : '', time: Number(time) }))

// Imported pages join Lit's history. Lit's own pages all stay: a page Lit
// has too keeps the later visit, and its title if the other has none, and
// new pages, newest first, fill only the room left under Lit's limit.
// Returns { entries, added }, `added` being the pages new to Lit.
function mergeHistory(entries, imported) {
  const byUrl = new Map(entries.map((entry) => [entry.url, entry]))
  let room = historyStore.LIMIT - entries.length
  let added = 0
  for (const entry of [...imported].sort((a, b) => b.time - a.time)) {
    if (!historyStore.recordable(entry.url)) continue
    const old = byUrl.get(entry.url)
    if (!old) {
      if (room <= 0) continue
      room--
      added++
    }
    const newer = !old || entry.time > old.time ? entry : old
    const older = newer === entry ? old : entry
    byUrl.set(entry.url, { url: entry.url, title: newer.title || older?.title || '', time: newer.time })
  }
  return { entries: [...byUrl.values()].sort((a, b) => b.time - a.time), added }
}

// Saved passwords as each browser's module reads them: { logins: [{ site,
// username, copies }], never: [site] }, `copies` being the password as each of
// the browser's stores keeps it, still encrypted. Adds a login for the page
// at `url` to `logins`, or its `copy` to the one with its site and username.
// Only logins for web forms that Lit could fill.
function addLogin(logins, url, username, copy) {
  const site = passwords.siteOf(url)
  if (!site || !copy || !passwords.isText(username)) return
  const login = logins.find((each) => each.site === site && each.username === username)
  if (login) login.copies.push(copy)
  else logins.push({ site, username, copies: [copy] })
}

// How many logins, and sites never to save on.
const countLogins = ({ logins, never }) => ({ logins: logins.length, never: never.length })

// The imported logins Lit's password `store` has none for, by site and
// username: those that need the browser's key.
const newLogins = (store, logins) => logins.filter(({ site, username }) => !store.logins.some((login) => login.site === site && login.username === username))

// Adds imported logins to Lit's password `store`: each decrypted with
// `decrypt` (its first copy that can be) and encrypted again with Lit's
// `encrypt` (null when it can't). A login Lit already has for the site and
// username keeps Lit's password, and sites the browser never saves for are
// never saved for here either. Returns { store, added, unreadable }, or
// { error } when Lit can't encrypt.
function mergeLogins(store, imported, decrypt, encrypt) {
  let added = 0
  let unreadable = 0
  for (const { site, username, copies } of imported.logins) {
    if (store.logins.some((login) => login.site === site && login.username === username)) continue
    const password = copies.map((copy) => decrypt(copy)).find(Boolean)
    if (!password) {
      unreadable++
      continue
    }
    const secret = encrypt(password)
    if (secret === null) return { error: 'Couldn’t encrypt passwords with the Keychain.' }
    store = passwords.put(store, { site, username, secret })
    added++
  }
  for (const site of imported.never) {
    const origin = passwords.siteOf(site)
    if (origin) store = passwords.neverFor(store, origin)
  }
  return { store, added, unreadable }
}

// Every profile of `browsers` that holds anything, as [{ browser, id, name,
// denied?, used }], `denied` when macOS keeps Lit out (Safari without Full
// Disk Access) and `used` when the profile was last used (ms). Browsers come
// in the order they were last used, each with its profiles in its own order.
// A browser that can't be read is left out.
function listSources(browsers) {
  const found = browsers.flatMap((browser) => {
    try {
      return browser.profiles().map(({ id, name, denied }) => ({ browser, id, name, ...(denied && { denied: true }), used: denied ? 0 : browser.used(id) }))
    } catch {
      return []
    }
  })
  const latest = new Map()
  for (const source of found) latest.set(source.browser, Math.max(latest.get(source.browser) ?? 0, source.used))
  const order = [...latest.keys()].sort((a, b) => latest.get(b) - latest.get(a))
  return order.flatMap((browser) => found.filter((source) => source.browser === browser))
}

module.exports = {
  listSources,
  RANGES, since, pagesIn, rangeCounts, countsOf, noCounts, withCopy, changed,
  flatten, countBookmarks, mergeBookmarks,
  toEntries, mergeHistory,
  addLogin, countLogins, newLogins, mergeLogins,
}
