// Importing from Google Chrome and the browsers built on Chromium (Arc,
// Brave, Edge, Opera, Vivaldi and Chromium itself), which keep their files
// alike: reads a profile's bookmarks, history and saved passwords, for
// src/import.js to merge. Plain Node, so it is tested in test/chrome.test.js
// against a made-up Chrome folder.
//
// Each keeps its profiles in folders ("Default", "Profile 2") under its root:
// `Bookmarks` and `AccountBookmarks` (those kept in the Google account) are
// JSON, while `History`, `Login Data` and `Login Data For Account` (passwords
// kept in the Google account) are SQLite databases that a running browser
// holds locked, so they are read from a copy. Arc keeps its bookmarks in its
// sidebar instead (see arcBookmarks).
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const share = require('./import')
const historyStore = require('./history')
const passwords = require('./passwords')

const SUPPORT = path.join(os.homedir(), 'Library', 'Application Support')

// Chrome counts time in microseconds since 1601; this is 1970 in its
// milliseconds. In SQL, `last_visit_time / 1000 - EPOCH` is a Unix time in
// milliseconds, which (unlike the raw value) fits in a JavaScript number.
const EPOCH = 11644473600000

// Only Chromium's own profile folders, so an id sent back from Settings can't
// name any other folder.
const isProfileId = (id) => typeof id === 'string' && /^(Default|Profile \d+)$/.test(id)
const hasData = (folder) => ['Bookmarks', 'AccountBookmarks', 'History', 'Login Data'].some((file) => fs.existsSync(path.join(folder, file)))
// What Chromium calls a profile no one named.
const UNNAMED = new Set(['Your Chromium', 'Person 1'])

// The profiles under `root` that hold anything, as [{ id, name }]: Default
// first, then in the order they were made. Names come from the browser's Local
// State; a profile it doesn't name is called by its folder, and one whose name
// another has too gets its folder after it, so the two can be told apart.
// Opera before version 102 kept its one profile in `root` itself: that is
// the profile '' (named Default) while there is no Default folder with data.
function profiles(root) {
  let names = {}
  try {
    names = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8'))?.profile?.info_cache || {}
  } catch {}
  let folders = []
  try {
    folders = fs.readdirSync(root).filter(isProfileId)
  } catch {
    return []
  }
  const order = (id) => (id === 'Default' ? 0 : Number(id.slice('Profile '.length)))
  const nameOf = (id) => {
    const name = typeof names[id]?.name === 'string' ? names[id].name.trim() : ''
    return name && !UNNAMED.has(name) ? name : id
  }
  const found = folders
    .filter((id) => hasData(path.join(root, id)))
    .sort((a, b) => order(a) - order(b))
    .map((id) => ({ id, name: nameOf(id) }))
  if (!found.some((each) => each.id === 'Default') && hasData(root)) found.unshift({ id: '', name: 'Default' })
  const shared = (name) => found.filter((each) => each.name === name).length > 1
  return found.map(({ id, name }) => ({ id, name: shared(name) ? `${name} (${id})` : name }))
}

// Bookmarks from both of a profile's files, the Google account's first, in
// the shape Lit keeps them (see flatten in src/import.js): the bookmark bar's,
// then Other bookmarks and Mobile bookmarks as a folder each.
function readBookmarks(folder) {
  return ['AccountBookmarks', 'Bookmarks'].flatMap((file) => {
    try {
      return bookmarksIn(JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))?.roots)
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  })
}
function bookmarksIn(roots) {
  const toNode = (node) => (node?.type === 'folder'
    ? { title: node.name, children: childrenOf(node) }
    : { title: node?.name, url: node?.type === 'url' ? node.url : null })
  const childrenOf = (node) => (Array.isArray(node?.children) ? node.children.map(toNode) : [])
  return share.flatten(childrenOf(roots?.bookmark_bar), [
    { title: 'Other bookmarks', children: childrenOf(roots?.other) },
    { title: 'Mobile bookmarks', children: childrenOf(roots?.synced) },
  ])
}

// Arc's bookmarks are its sidebar, kept for every profile in one file,
// StorableSidebar.json, beside its root: Favorites (the icons at the top)
// go on Lit's bookmark bar, and each space's pinned tabs into a folder
// named after the space, with the tabs in its folders. Only `profile`'s
// spaces and favorites. Its items are listed as [id, item, id, item…].
function arcBookmarks(file, profile) {
  let sidebar
  try {
    sidebar = JSON.parse(fs.readFileSync(file, 'utf8'))?.sidebar
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const container = (Array.isArray(sidebar?.containers) ? sidebar.containers : []).find((each) => Array.isArray(each?.items))
  if (!container) return []
  const objects = (list) => (Array.isArray(list) ? list.filter((each) => each && typeof each === 'object') : [])
  const items = new Map(objects(container.items).map((item) => [item.id, item]))
  // A space's or favorites' profile: { default: true } or { custom: { _0: {
  // directoryBasename } } }.
  // (`default` has also been seen as an empty object.)
  const isMine = (owner) => (profile === 'Default' && (owner?.default === true || (typeof owner?.default === 'object' && owner.default !== null))) || owner?.custom?._0?.directoryBasename === profile
  const seen = new Set()
  const toNode = (id) => {
    const item = items.get(id)
    // An item twice, or inside itself, is taken once.
    if (!item || seen.has(id)) return null
    seen.add(id)
    const tab = item.data?.tab
    if (tab) return { title: item.title || tab.savedTitle, url: tab.savedURL }
    return { title: item.title, children: childrenOf(item) }
  }
  const childrenOf = (item) => (Array.isArray(item?.childrenIds) ? item.childrenIds.map(toNode).filter(Boolean) : [])
  // [owner, id, owner, id…]: the item holding each profile's favorites.
  const favorites = container.topAppsContainerIDs
  const bar = Array.isArray(favorites)
    ? favorites.flatMap((owner, i) => (i % 2 === 0 && isMine(owner) ? childrenOf(items.get(favorites[i + 1])) : []))
    : []
  // The item holding a space's pinned tabs: after { pinned: {} } in its
  // newContainerIDs, or after 'pinned' in the older containerIDs, each
  // [kind, id, kind, id].
  const pinnedOf = (space) => {
    for (const [ids, isPinned] of [[space.newContainerIDs, (kind) => Boolean(kind?.pinned)], [space.containerIDs, (kind) => kind === 'pinned']]) {
      const at = Array.isArray(ids) ? ids.findIndex((kind, i) => i % 2 === 0 && isPinned(kind)) : -1
      if (at >= 0) return items.get(ids[at + 1])
    }
    return null
  }
  const spaces = objects(container.spaces)
    .filter((space) => isMine(space.profile))
    .map((space) => ({ title: typeof space.title === 'string' && space.title.trim() ? space.title : 'Space', children: childrenOf(pinnedOf(space)) }))
  return share.flatten(bar, spaces)
}

// Web and file pages, as `WHERE` text for the urls table. Chromium also keeps
// pages it never showed in its history (`hidden`), such as frames.
const PAGES = `hidden = 0 AND ${share.pagesIn('url')}`
const TIME = `last_visit_time / 1000 - ${EPOCH}`

// Pages visited since `from` (ms), newest first, as Lit keeps history
// ({ url, title, time }), at most Lit's limit.
function readHistory(folder, from = 0, limit = historyStore.LIMIT) {
  return share.withCopy(path.join(folder, 'History'), [], (db) => share.toEntries(db
    .prepare(`SELECT url, title, ${TIME} AS time FROM urls WHERE ${PAGES} AND ${TIME} >= ? ORDER BY last_visit_time DESC LIMIT ?`)
    .all(from, limit)))
}

// How many pages each range would import: { week, month, quarter, all },
// before Lit's limit.
function countHistory(folder, now = Date.now()) {
  return share.withCopy(path.join(folder, 'History'), share.noCounts(), (db) => share.countsOf(db
    .prepare(`SELECT ${share.rangeCounts(TIME, now)} FROM urls WHERE ${PAGES}`)
    .get()))
}

// Saved passwords from both of a profile's stores, the Google account's
// first: { logins: [{ site, username, copies }], never: [site] }, each copy
// still encrypted (a Buffer). Only logins for web forms (scheme 0).
function readLogins(folder) {
  const read = (file) => share.withCopy(path.join(folder, file), [], (db) => db
    .prepare('SELECT origin_url, username_value, password_value, blacklisted_by_user FROM logins WHERE scheme = 0')
    .all())
  const rows = [...read('Login Data For Account'), ...read('Login Data')]
  const logins = []
  const never = new Set()
  for (const row of rows) {
    if (row.blacklisted_by_user) {
      const site = passwords.siteOf(row.origin_url)
      if (site) never.add(site)
      continue
    }
    const username = typeof row.username_value === 'string' ? row.username_value : ''
    const encrypted = row.password_value?.length ? Buffer.from(row.password_value) : null
    share.addLogin(logins, row.origin_url, username, encrypted)
  }
  return { logins, never: [...never] }
}

// Chromium on a Mac encrypts each password with AES-128-CBC under a key made
// from its "… Safe Storage" password in the Keychain, marked "v10".
const deriveKey = (secret) => crypto.pbkdf2Sync(secret, 'saltysalt', 1003, 16, 'sha1')
function decrypt(encrypted, key) {
  if (encrypted.subarray(0, 3).toString() !== 'v10') return null
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
    return Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

// A browser's key, from its Keychain item `service`, which macOS first asks
// the person whether Lit may read. Rejects when they don't allow it, or the
// browser never saved one.
function keychainKey(service) {
  return new Promise((resolve, reject) => {
    execFile('security', ['find-generic-password', '-w', '-s', service], { timeout: 5 * 60 * 1000 }, (error, stdout) => {
      const secret = stdout?.trim()
      if (error || !secret) reject(error || new Error('No key.'))
      else resolve(deriveKey(secret))
    })
  })
}

// The key from the first of `services` that gives one. An item that isn't
// there fails at once, without asking, so trying the next costs nothing.
async function firstKey(services, read = keychainKey) {
  let failure = new Error('No key.')
  for (const service of services) {
    try {
      return await read(service)
    } catch (error) {
      failure = error
    }
  }
  throw failure
}

// One browser built on Chromium, as src/import.js uses them: its `root`
// under Application Support and the Keychain items its key may be in, by
// their service. `sidebar` is Arc's sidebar file, where its bookmarks are.
function browser({ id, name, root, services = [`${name} Safe Storage`], sidebar = null }) {
  const folder = (profile) => path.join(SUPPORT, root, profile)
  return {
    id,
    name,
    keychain: true,
    services,
    profiles: () => profiles(path.join(SUPPORT, root)),
    bookmarks: (profile) => (sidebar ? arcBookmarks(path.join(SUPPORT, sidebar), profile) : readBookmarks(folder(profile))),
    history: (profile, from) => readHistory(folder(profile), from),
    countHistory: (profile, now) => countHistory(folder(profile), now),
    logins: (profile) => readLogins(folder(profile)),
    unlock: async () => {
      const key = await firstKey(services)
      return (copy) => decrypt(copy, key)
    },
    used: (profile) => share.changed(path.join(folder(profile), 'History')),
  }
}

const BROWSERS = [
  browser({ id: 'chrome', name: 'Chrome', root: 'Google/Chrome' }),
  browser({ id: 'arc', name: 'Arc', root: 'Arc/User Data', sidebar: 'Arc/StorableSidebar.json' }),
  // Sources differ on Brave's item's name, so both are tried.
  browser({ id: 'brave', name: 'Brave', root: 'BraveSoftware/Brave-Browser', services: ['Brave Safe Storage', 'Brave Browser Safe Storage'] }),
  browser({ id: 'edge', name: 'Microsoft Edge', root: 'Microsoft Edge' }),
  browser({ id: 'opera', name: 'Opera', root: 'com.operasoftware.Opera' }),
  browser({ id: 'vivaldi', name: 'Vivaldi', root: 'Vivaldi' }),
  browser({ id: 'chromium', name: 'Chromium', root: 'Chromium' }),
]

module.exports = {
  BROWSERS, isProfileId, profiles,
  readBookmarks, arcBookmarks, readHistory, countHistory,
  readLogins, deriveKey, decrypt, keychainKey, firstKey,
}
