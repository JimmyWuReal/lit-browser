// Importing from Firefox: reads a profile's bookmarks, history and saved
// passwords, for src/import.js to merge. Plain Node, so it is tested in
// test/firefox.test.js against a made-up Firefox folder.
//
// Firefox lists its profiles in profiles.ini. Each profile's folder has
// places.sqlite (bookmarks and history), logins.json (passwords, encrypted
// with a key kept in key4.db) and permissions.sqlite (sites never to save
// passwords on). A running Firefox holds places.sqlite locked, so it is read
// from a copy.
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const share = require('./import')
const historyStore = require('./history')
const passwords = require('./passwords')

const ROOT = path.join(os.homedir(), 'Library', 'Application Support', 'Firefox')

// profiles.ini's sections, as { name: { key: value } }.
function parseIni(text) {
  const sections = {}
  let section = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith(';') || line.startsWith('#')) continue
    const head = /^\[(.+)\]$/.exec(line)
    if (head) {
      section = sections[head[1]] = {}
    } else if (section) {
      const at = line.indexOf('=')
      if (at > 0) section[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  }
  return sections
}

// Firefox's profiles that hold anything, as [{ id, name, folder }], the one
// Firefox opens first first. The id is the profile's Path in profiles.ini;
// a name two profiles share gets the folder's name after it.
function profiles(root = ROOT) {
  let sections
  try {
    sections = parseIni(fs.readFileSync(path.join(root, 'profiles.ini'), 'utf8'))
  } catch {
    return []
  }
  // The install's default ([Install…] Default=), else the one marked Default=1.
  const defaults = Object.entries(sections).filter(([name]) => name.startsWith('Install')).map(([, values]) => values.Default)
  const found = Object.entries(sections)
    .filter(([name, values]) => /^Profile\d+$/.test(name) && values.Path)
    .map(([, values]) => ({
      id: values.Path,
      name: values.Name || path.basename(values.Path),
      folder: values.IsRelative === '0' ? values.Path : path.join(root, values.Path),
      first: defaults.includes(values.Path) ? 0 : values.Default === '1' ? 1 : 2,
    }))
    .filter(({ folder }) => path.isAbsolute(folder) && ['places.sqlite', 'logins.json'].some((file) => fs.existsSync(path.join(folder, file))))
    .sort((a, b) => a.first - b.first)
  const shared = (name) => found.filter((each) => each.name === name).length > 1
  return found.map(({ id, name, folder }) => ({ id, name: shared(name) ? `${name} (${path.basename(id)})` : name, folder }))
}

// Bookmarks, in the shape Lit keeps them (see flatten in src/import.js): the
// toolbar's, then the Bookmarks Menu, Other Bookmarks and Mobile Bookmarks
// as a folder each. Tags are left out: they only list bookmarks again.
function readBookmarks(folder) {
  const rows = share.withCopy(path.join(folder, 'places.sqlite'), [], (db) => db
    .prepare('SELECT b.id, b.type, b.parent, b.title, b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position')
    .all())
  const children = new Map()
  for (const row of rows) {
    if (!children.has(row.parent)) children.set(row.parent, [])
    children.get(row.parent).push(row)
  }
  const seen = new Set()
  const childrenOf = (id) => (children.get(id) || []).flatMap((row) => {
    if (seen.has(row.id)) return []
    seen.add(row.id)
    // 1 is a bookmark, 2 a folder, 3 a separator.
    if (row.type === 1) return [{ title: row.title, url: row.url }]
    if (row.type === 2) return [{ title: row.title, children: childrenOf(row.id) }]
    return []
  })
  const root = (guid) => childrenOf(rows.find((row) => row.guid === guid)?.id)
  return share.flatten(root('toolbar_____'), [
    { title: 'Bookmarks Menu', children: root('menu________') },
    { title: 'Other bookmarks', children: root('unfiled_____') },
    { title: 'Mobile bookmarks', children: root('mobile______') },
  ])
}

// Firefox counts time in microseconds since 1970.
const TIME = 'last_visit_date / 1000'
const PAGES = `hidden = 0 AND last_visit_date IS NOT NULL AND ${share.pagesIn('url')}`

// Pages visited since `from` (ms), newest first, as Lit keeps history.
function readHistory(folder, from = 0, limit = historyStore.LIMIT) {
  return share.withCopy(path.join(folder, 'places.sqlite'), [], (db) => share.toEntries(db
    .prepare(`SELECT url, title, ${TIME} AS time FROM moz_places WHERE ${PAGES} AND ${TIME} >= ? ORDER BY last_visit_date DESC LIMIT ?`)
    .all(from, limit)))
}

// How many pages each range would import, before Lit's limit.
function countHistory(folder, now = Date.now()) {
  return share.withCopy(path.join(folder, 'places.sqlite'), share.noCounts(), (db) => share.countsOf(db
    .prepare(`SELECT ${share.rangeCounts(TIME, now)} FROM moz_places WHERE ${PAGES}`)
    .get()))
}

// Firefox's encryption (that of NSS, its security library) wraps everything
// in ASN.1 DER. Reads one value at `at`: { tag, value, end }, `value` being a
// Buffer, or for a SEQUENCE the list of what it holds.
function der(buffer, at = 0) {
  const tag = buffer[at]
  let length = buffer[at + 1]
  let start = at + 2
  if (length & 0x80) {
    const bytes = length & 0x7f
    if (!bytes || bytes > 4) throw new Error('Bad DER length.')
    length = buffer.readUIntBE(start, bytes)
    start += bytes
  }
  const end = start + length
  if (tag === undefined || end > buffer.length) throw new Error('Bad DER.')
  const body = buffer.subarray(start, end)
  if (tag !== 0x30) return { tag, value: body, end }
  const items = []
  for (let next = 0; next < body.length;) {
    const item = der(body, next)
    items.push(item)
    next = item.end
  }
  return { tag, value: items, end }
}
// An OBJECT IDENTIFIER as dotted text.
function oid(bytes) {
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40]
  let value = 0
  for (const byte of bytes.subarray(1)) {
    value = value * 128 + (byte & 0x7f)
    if (!(byte & 0x80)) {
      parts.push(value)
      value = 0
    }
  }
  return parts.join('.')
}
const OID = {
  pbes2: '1.2.840.113549.1.5.13',
  pbkdf2: '1.2.840.113549.1.5.12',
  sha1TripleDes: '1.2.840.113549.1.12.5.1.3',
  hmacSha256: '1.2.840.113549.2.9',
  tripleDes: '1.2.840.113549.3.7',
  aes256: '2.16.840.1.101.3.4.1.42',
}
const CIPHERS = { [OID.tripleDes]: ['des-ede3-cbc', 24], [OID.aes256]: ['aes-256-cbc', 32] }

// `padded` false keeps the padding: key4.db's keys are cut to their size.
function decipher(name, key, iv, data, padded = true) {
  const it = crypto.createDecipheriv(name, key, iv)
  it.setAutoPadding(padded)
  return Buffer.concat([it.update(data), it.final()])
}
const int = (bytes) => bytes.readUIntBE(0, bytes.length)

// Decrypts what key4.db keeps encrypted with its global salt and the
// profile's Primary Password ('' when there is none): { algorithm, data }
// in DER. Answers the bytes with their padding; wrong with a wrong password.
function decryptPbe(encoded, globalSalt, password = '') {
  const [{ value: [{ value: algorithm }, params] }, { value: data }] = der(encoded).value
  const kind = oid(algorithm)
  if (kind === OID.pbes2) {
    // PBKDF2 with SHA-256 for the key, then AES-256-CBC, as Firefox has done
    // since version 72 (2020).
    const [{ value: [, { value: [{ value: salt }, { value: rounds }] }] }, { value: [{ value: cipher }, { value: iv }] }] = params.value
    const [name, size] = CIPHERS[oid(cipher)] || []
    if (!name) throw new Error('Unknown cipher.')
    const secret = crypto.createHash('sha1').update(globalSalt).update(password).digest()
    const key = crypto.pbkdf2Sync(secret, salt, int(rounds), size, 'sha256')
    // NSS keeps the IV's DER header in it, leaving 14 of its 16 bytes.
    const fullIv = iv.length === 14 ? Buffer.concat([Buffer.from([0x04, 0x0e]), iv]) : iv
    return decipher(name, key, fullIv, data, false)
  }
  if (kind === OID.sha1TripleDes) {
    // Older profiles: NSS's SHA-1 and Triple DES scheme.
    const [{ value: entrySalt }] = params.value
    const hp = crypto.createHash('sha1').update(globalSalt).update(password).digest()
    const pes = Buffer.concat([entrySalt, Buffer.alloc(Math.max(0, 20 - entrySalt.length))])
    const chp = crypto.createHash('sha1').update(hp).update(entrySalt).digest()
    const hmac = (data) => crypto.createHmac('sha1', chp).update(data).digest()
    const k1 = hmac(Buffer.concat([pes, entrySalt]))
    const k2 = hmac(Buffer.concat([hmac(pes), entrySalt]))
    const k = Buffer.concat([k1, k2])
    return decipher('des-ede3-cbc', k.subarray(0, 24), k.subarray(-8), data, false)
  }
  throw new Error('Unknown encryption.')
}

// The keys passwords are encrypted with, from key4.db, by their id (hex).
// Throws { code: 'LOCKED' } when a Primary Password guards them.
function readKeys(folder) {
  return share.withCopy(path.join(folder, 'key4.db'), new Map(), (db) => {
    const meta = db.prepare("SELECT item1, item2 FROM metaData WHERE id = 'password'").get()
    if (!meta) return new Map()
    const globalSalt = Buffer.from(meta.item1)
    let check = null
    try {
      check = decryptPbe(Buffer.from(meta.item2), globalSalt).toString('latin1')
    } catch {}
    if (!check?.startsWith('password-check')) throw Object.assign(new Error('Locked by a Primary Password.'), { code: 'LOCKED' })
    const keys = new Map()
    for (const row of db.prepare('SELECT a11, a102 FROM nssPrivate').all()) {
      if (!row.a11 || !row.a102) continue
      try {
        keys.set(Buffer.from(row.a102).toString('hex'), decryptPbe(Buffer.from(row.a11), globalSalt))
      } catch {}
    }
    return keys
  })
}

// Decrypts one of logins.json's values (base64 DER: the key's id, the cipher
// with its IV, and the encrypted text) with `keys`, or null.
function decryptValue(text, keys) {
  try {
    const [{ value: keyId }, { value: [{ value: cipher }, { value: iv }] }, { value: data }] = der(Buffer.from(text, 'base64')).value
    const [name, size] = CIPHERS[oid(cipher)] || []
    const key = keys.get(Buffer.from(keyId).toString('hex'))
    if (!name || !key || key.length < size) return null
    return decipher(name, key.subarray(0, size), iv, data).toString('utf8')
  } catch {
    return null
  }
}

// Sites never to save passwords on, from permissions.sqlite.
function readNever(folder) {
  return share.withCopy(path.join(folder, 'permissions.sqlite'), [], (db) => db
    // 2 is Block.
    .prepare("SELECT origin FROM moz_perms WHERE type = 'login-saving' AND permission = 2")
    .all()
    .map((row) => passwords.siteOf(row.origin))
    .filter(Boolean))
}

// Saved passwords: { logins: [{ site, username, copies }], never: [site],
// locked, unreadable }. Firefox's key needs no asking, so usernames are read
// here, and each copy is the password still encrypted (logins.json's text).
// Without the Primary Password nothing can be read: `locked` is then how
// many logins there are, and `logins` is empty. `unreadable` counts those
// whose username won't decrypt (key4.db missing or not theirs). Only logins
// for web forms, not for a server's own sign-in (httpRealm).
function readLogins(folder) {
  let saved = []
  try {
    saved = JSON.parse(fs.readFileSync(path.join(folder, 'logins.json'), 'utf8'))?.logins
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const forms = (Array.isArray(saved) ? saved : []).filter((login) => login && !login.httpRealm && typeof login.encryptedPassword === 'string')
  const never = [...new Set(readNever(folder))]
  let keys
  try {
    keys = forms.length ? readKeys(folder) : new Map()
  } catch (error) {
    if (error.code === 'LOCKED') return { logins: [], never, locked: forms.length, unreadable: 0 }
    throw error
  }
  const logins = []
  let unreadable = 0
  for (const login of forms) {
    const username = typeof login.encryptedUsername === 'string' ? decryptValue(login.encryptedUsername, keys) : ''
    if (username === null) unreadable++
    else share.addLogin(logins, login.hostname, username, login.encryptedPassword)
  }
  return { logins, never, locked: 0, unreadable }
}

// Firefox as src/import.js uses it. Its key needs no asking, so unlocking
// reads it again from key4.db.
const firefox = {
  id: 'firefox',
  name: 'Firefox',
  keychain: false,
  profiles: () => profiles().map(({ id, name }) => ({ id, name })),
  bookmarks: (id) => readBookmarks(folderOf(id)),
  history: (id, from) => readHistory(folderOf(id), from),
  countHistory: (id, now) => countHistory(folderOf(id), now),
  logins: (id) => readLogins(folderOf(id)),
  unlock: async (id) => {
    const keys = readKeys(folderOf(id))
    return (copy) => decryptValue(copy, keys)
  },
  used: (id) => share.changed(path.join(folderOf(id), 'places.sqlite')),
}
// A profile's folder; main has checked the id is one profiles() lists.
function folderOf(id) {
  const found = profiles().find((profile) => profile.id === id)
  if (!found) throw new Error('No such Firefox profile.')
  return found.folder
}

module.exports = { ROOT, firefox, parseIni, profiles, readBookmarks, readHistory, countHistory, der, oid, decryptPbe, readKeys, decryptValue, readLogins }
