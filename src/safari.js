// Importing from Safari: reads its bookmarks and history, for src/import.js
// to merge. Plain Node, so it is tested in test/safari.test.js against a
// made-up Safari folder.
//
// Safari keeps them in ~/Library/Safari: Bookmarks.plist (a binary property
// list) and History.db (SQLite). macOS lets an app read that folder only
// with Full Disk Access, so without it reading fails with EPERM, which main
// turns into a button to System Settings. Passwords are in the Passwords
// app's Keychain, out of Lit's reach. Safari's profiles share its bookmarks;
// the history is that of its default profile.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const share = require('./import')
const historyStore = require('./history')

const ROOT = path.join(os.homedir(), 'Library', 'Safari')

// Apple counts time in seconds since 2001; this is 2001 in Unix seconds.
const APPLE_EPOCH = 978307200

// Reads a binary property list (bplist00): dictionaries, arrays, strings,
// numbers, booleans, dates (Date), data (Buffer) and null. Throws on
// anything else, and on a list nested deeper than `MAX_DEPTH`, which a
// list that holds itself would be.
const MAX_DEPTH = 256
function parsePlist(buffer) {
  if (buffer.subarray(0, 8).toString('latin1') !== 'bplist00' || buffer.length < 40) throw new Error('Not a binary property list.')
  const trailer = buffer.subarray(buffer.length - 32)
  const offsetSize = trailer[6]
  const refSize = trailer[7]
  const count = Number(trailer.readBigUInt64BE(8))
  const top = Number(trailer.readBigUInt64BE(16))
  const table = Number(trailer.readBigUInt64BE(24))
  const uint = (at, size) => {
    if (at + size > buffer.length) throw new Error('Bad property list.')
    let value = 0
    for (let i = 0; i < size; i++) value = value * 256 + buffer[at + i]
    return value
  }
  const read = (ref, depth) => {
    if (ref >= count || depth > MAX_DEPTH) throw new Error('Bad property list.')
    const at = uint(table + ref * offsetSize, offsetSize)
    const marker = buffer[at]
    const info = marker & 0x0f
    // How many items or bytes follow, and where they start.
    const sized = () => {
      if (info !== 0x0f) return [info, at + 1]
      const size = 1 << (buffer[at + 1] & 0x0f)
      return [uint(at + 2, size), at + 2 + size]
    }
    switch (marker >> 4) {
      case 0x0: return info === 0x08 ? false : info === 0x09 ? true : null
      case 0x1: return info === 3 ? Number(buffer.readBigInt64BE(at + 1)) : uint(at + 1, 1 << info)
      case 0x2: return info === 2 ? buffer.readFloatBE(at + 1) : buffer.readDoubleBE(at + 1)
      case 0x3: return new Date((buffer.readDoubleBE(at + 1) + APPLE_EPOCH) * 1000)
      case 0x4: {
        const [length, start] = sized()
        return buffer.subarray(start, start + length)
      }
      case 0x5: {
        const [length, start] = sized()
        return buffer.subarray(start, start + length).toString('latin1')
      }
      case 0x6: {
        const [length, start] = sized()
        return Buffer.from(buffer.subarray(start, start + length * 2)).swap16().toString('utf16le')
      }
      case 0xa: {
        const [length, start] = sized()
        return Array.from({ length }, (_, i) => read(uint(start + i * refSize, refSize), depth + 1))
      }
      case 0xd: {
        const [length, start] = sized()
        const dict = {}
        for (let i = 0; i < length; i++) {
          const key = read(uint(start + i * refSize, refSize), depth + 1)
          if (typeof key === 'string' && key !== '__proto__') dict[key] = read(uint(start + (length + i) * refSize, refSize), depth + 1)
        }
        return dict
      }
      default: throw new Error('Unsupported property list.')
    }
  }
  return read(top, 0)
}

// Bookmarks, in the shape Lit keeps them (see flatten in src/import.js):
// Favorites (Safari's bookmark bar) go on Lit's bar, and the Bookmarks
// Menu, the Reading List and any other folder into a folder each. Pages
// outside any folder go to Other bookmarks.
function readBookmarks(folder = ROOT) {
  let root
  try {
    root = parsePlist(fs.readFileSync(path.join(folder, 'Bookmarks.plist')))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const toNode = (item) => {
    if (item?.WebBookmarkType === 'WebBookmarkTypeLeaf') return { title: item.URIDictionary?.title, url: item.URLString }
    if (item?.WebBookmarkType === 'WebBookmarkTypeList') return { title: item.Title, children: childrenOf(item) }
    // Proxies stand for Safari's own lists, such as History.
    return null
  }
  const childrenOf = (item) => (Array.isArray(item?.Children) ? item.Children.map(toNode).filter(Boolean) : [])
  const top = Array.isArray(root?.Children) ? root.Children : []
  const named = (title) => top.find((item) => item?.Title === title)
  const special = { BookmarksBar: 'Favorites', BookmarksMenu: 'Bookmarks Menu', 'com.apple.ReadingList': 'Reading List' }
  const others = top.filter((item) => !Object.hasOwn(special, item?.Title))
  return share.flatten(childrenOf(named('BookmarksBar')), [
    { title: 'Bookmarks Menu', children: childrenOf(named('BookmarksMenu')) },
    ...others.filter((item) => item?.WebBookmarkType === 'WebBookmarkTypeList').map(toNode),
    { title: 'Other bookmarks', children: others.filter((item) => item?.WebBookmarkType === 'WebBookmarkTypeLeaf').map(toNode) },
    { title: 'Reading List', children: childrenOf(named('com.apple.ReadingList')) },
  ])
}

// Each page with its latest visit that loaded and stayed (not one that went
// on to redirect), its title being that visit's.
const VISITS = `SELECT i.url AS url, v.title AS title, MAX(v.visit_time) AS seconds
  FROM history_items i JOIN history_visits v ON v.history_item = i.id
  WHERE v.load_successful = 1 AND v.redirect_destination IS NULL AND ${share.pagesIn('i.url')}
  GROUP BY i.id`
const TIME = `CAST((seconds + ${APPLE_EPOCH}) * 1000 AS INTEGER)`

// Pages visited since `from` (ms), newest first, as Lit keeps history.
function readHistory(folder = ROOT, from = 0, limit = historyStore.LIMIT) {
  return share.withCopy(path.join(folder, 'History.db'), [], (db) => share.toEntries(db
    .prepare(`SELECT url, title, ${TIME} AS time FROM (${VISITS}) WHERE ${TIME} >= ? ORDER BY seconds DESC LIMIT ?`)
    .all(from, limit)))
}

// How many pages each range would import, before Lit's limit.
function countHistory(folder = ROOT, now = Date.now()) {
  return share.withCopy(path.join(folder, 'History.db'), share.noCounts(), (db) => share.countsOf(db
    .prepare(`SELECT ${share.rangeCounts(TIME, now)} FROM (${VISITS})`)
    .get()))
}

// Safari, if it has anything: [{ id: 'Default', name: 'Safari' }], or with
// `denied` when macOS keeps Lit out of its folder.
function profiles(folder = ROOT) {
  try {
    const files = fs.readdirSync(folder)
    return files.includes('Bookmarks.plist') || files.includes('History.db') ? [{ id: 'Default', name: 'Safari' }] : []
  } catch (error) {
    return error.code === 'EPERM' || error.code === 'EACCES' ? [{ id: 'Default', name: 'Safari', denied: true }] : []
  }
}

// Safari as src/import.js uses it: one profile, and no passwords.
const safari = {
  id: 'safari',
  name: 'Safari',
  keychain: false,
  profiles: () => profiles(),
  bookmarks: () => readBookmarks(),
  history: (id, from) => readHistory(ROOT, from),
  countHistory: (id, now) => countHistory(ROOT, now),
  used: () => share.changed(path.join(ROOT, 'History.db')),
}

module.exports = { ROOT, safari, parsePlist, readBookmarks, readHistory, countHistory, profiles }
