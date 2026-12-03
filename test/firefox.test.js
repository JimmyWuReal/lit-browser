const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const firefox = require('../src/firefox')
const share = require('../src/import')

const NOW = Date.UTC(2026, 10, 28)
const DAY = 24 * 60 * 60 * 1000

function fakeFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-firefox-test-'))
  test.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  return folder
}

// Firefox's places.sqlite, with only the columns Lit reads.
function makePlaces(folder, { pages = [], bookmarks = [] }) {
  const db = new DatabaseSync(path.join(folder, 'places.sqlite'))
  db.exec(`CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER DEFAULT 0, last_visit_date INTEGER);
    CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT)`)
  const page = db.prepare('INSERT INTO moz_places (url, title, hidden, last_visit_date) VALUES (?, ?, ?, ?)')
  for (const { url, title = null, time = null, hidden = 0 } of pages) page.run(url, title, hidden, time === null ? null : time * 1000)
  const mark = db.prepare('INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const placeOf = db.prepare('SELECT id FROM moz_places WHERE url = ?')
  for (const { id, type = 1, url, parent, position = 0, title = null, guid = `g${id}` } of bookmarks) {
    let fk = null
    if (url) {
      fk = placeOf.get(url)?.id
      if (!fk) fk = Number(page.run(url, null, 0, null).lastInsertRowid)
    }
    mark.run(id, type, fk, parent, position, title, guid)
  }
  db.close()
}

// ASN.1 DER, as NSS writes it.
function tlv(tag, body) {
  const length = body.length
  const head = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...head]), body])
}
const seq = (...items) => tlv(0x30, Buffer.concat(items))
const octets = (bytes) => tlv(0x04, bytes)
const int = (value) => tlv(0x02, value < 0x80 ? Buffer.from([value]) : Buffer.from([value >> 8, value & 0xff]))
function oid(text) {
  const [first, second, ...rest] = text.split('.').map(Number)
  const bytes = [first * 40 + second]
  for (const part of rest) {
    const chunk = []
    let value = part
    do {
      chunk.unshift(value & 0x7f)
      value = Math.floor(value / 128)
    } while (value)
    bytes.push(...chunk.map((byte, i) => (i < chunk.length - 1 ? byte | 0x80 : byte)))
  }
  return tlv(0x06, Buffer.from(bytes))
}
const encrypt = (name, key, iv, plain) => {
  const cipher = crypto.createCipheriv(name, key, iv)
  return Buffer.concat([cipher.update(plain), cipher.final()])
}

// NSS's PBES2 (PBKDF2 with SHA-256, AES-256-CBC), as Firefox 72 and later
// write key4.db.
function pbes2(plain, globalSalt, password = '') {
  const salt = crypto.randomBytes(32)
  const rounds = 1000
  const key = crypto.pbkdf2Sync(crypto.createHash('sha1').update(globalSalt).update(password).digest(), salt, rounds, 32, 'sha256')
  const iv = crypto.randomBytes(14)
  const data = encrypt('aes-256-cbc', key, Buffer.concat([Buffer.from([0x04, 0x0e]), iv]), plain)
  return seq(
    seq(oid('1.2.840.113549.1.5.13'), seq(
      seq(oid('1.2.840.113549.1.5.12'), seq(octets(salt), int(rounds), int(32), seq(oid('1.2.840.113549.2.9')))),
      seq(oid('2.16.840.1.101.3.4.1.42'), octets(iv)),
    )),
    octets(data),
  )
}

// NSS's older SHA-1 and Triple DES scheme.
function sha1TripleDes(plain, globalSalt, password = '') {
  const entrySalt = crypto.randomBytes(20)
  const hp = crypto.createHash('sha1').update(globalSalt).update(password).digest()
  const chp = crypto.createHash('sha1').update(hp).update(entrySalt).digest()
  const hmac = (data) => crypto.createHmac('sha1', chp).update(data).digest()
  const k = Buffer.concat([hmac(Buffer.concat([entrySalt, entrySalt])), hmac(Buffer.concat([hmac(entrySalt), entrySalt]))])
  const data = encrypt('des-ede3-cbc', k.subarray(0, 24), k.subarray(-8), plain)
  return seq(seq(oid('1.2.840.113549.1.12.5.1.3'), seq(octets(entrySalt), int(1))), octets(data))
}

const TRIPLE_DES_ID = Buffer.from('f8000000000000000000000000000001', 'hex')
const AES_ID = Buffer.from('f8000000000000000000000000000002', 'hex')
const TRIPLE_DES_KEY = crypto.randomBytes(24)
const AES_KEY = crypto.randomBytes(32)

// key4.db holding both keys, readable without a password unless `password`.
function makeKeys(folder, { password = '', scheme = pbes2 } = {}) {
  const globalSalt = crypto.randomBytes(20)
  const db = new DatabaseSync(path.join(folder, 'key4.db'))
  db.exec('CREATE TABLE metaData (id PRIMARY KEY UNIQUE ON CONFLICT REPLACE, item1, item2); CREATE TABLE nssPrivate (id PRIMARY KEY UNIQUE ON CONFLICT ABORT, a11, a102)')
  db.prepare("INSERT INTO metaData VALUES ('password', ?, ?)").run(globalSalt, scheme(Buffer.from('password-check'), globalSalt, password))
  const key = db.prepare('INSERT INTO nssPrivate (a11, a102) VALUES (?, ?)')
  key.run(scheme(TRIPLE_DES_KEY, globalSalt, password), TRIPLE_DES_ID)
  key.run(scheme(AES_KEY, globalSalt, password), AES_ID)
  db.close()
}

// One of logins.json's values, encrypted as Firefox does: with Triple DES,
// or AES-256 as Firefox 144 and later.
function secret(text, aes = false) {
  const iv = crypto.randomBytes(aes ? 16 : 8)
  const data = aes ? encrypt('aes-256-cbc', AES_KEY, iv, text) : encrypt('des-ede3-cbc', TRIPLE_DES_KEY, iv, text)
  return seq(octets(aes ? AES_ID : TRIPLE_DES_ID), seq(oid(aes ? '2.16.840.1.101.3.4.1.42' : '1.2.840.113549.3.7'), octets(iv)), octets(data)).toString('base64')
}

function makeLogins(folder, logins, never = []) {
  fs.writeFileSync(path.join(folder, 'logins.json'), JSON.stringify({
    nextId: logins.length + 1,
    logins: logins.map(({ url, username, password, realm = null, aes = false }) => ({
      hostname: url,
      httpRealm: realm,
      formSubmitURL: realm ? null : url,
      encryptedUsername: secret(username, aes),
      encryptedPassword: secret(password, aes),
      encType: 1,
    })),
  }))
  const db = new DatabaseSync(path.join(folder, 'permissions.sqlite'))
  db.exec('CREATE TABLE moz_perms (id INTEGER PRIMARY KEY, origin TEXT, type TEXT, permission INTEGER)')
  const insert = db.prepare('INSERT INTO moz_perms (origin, type, permission) VALUES (?, ?, ?)')
  for (const site of never) insert.run(site, 'login-saving', 2)
  insert.run('https://allowed.com', 'login-saving', 1)
  insert.run('https://camera.com', 'camera', 2)
  db.close()
}

test('profiles: those profiles.ini lists with data, the install’s default first', () => {
  const root = fakeFolder()
  for (const name of ['a.default', 'b.default-release', 'c.empty', 'd.work']) fs.mkdirSync(path.join(root, 'Profiles', name), { recursive: true })
  for (const name of ['a.default', 'b.default-release']) fs.writeFileSync(path.join(root, 'Profiles', name, 'places.sqlite'), '')
  fs.writeFileSync(path.join(root, 'Profiles', 'd.work', 'logins.json'), '{}')
  const elsewhere = fakeFolder()
  fs.writeFileSync(path.join(elsewhere, 'places.sqlite'), '')
  fs.writeFileSync(path.join(root, 'profiles.ini'), [
    '[General]', 'StartWithLastProfile=1', '',
    '[Profile0]', 'Name=default', 'IsRelative=1', 'Path=Profiles/a.default', 'Default=1', '',
    '[Profile1]', 'Name=default-release', 'IsRelative=1', 'Path=Profiles/b.default-release', '',
    '[Profile2]', 'Name=Empty', 'IsRelative=1', 'Path=Profiles/c.empty', '',
    '[Profile3]', 'Name=default', 'IsRelative=1', 'Path=Profiles/d.work', '',
    '[Profile4]', 'Name=Moved', 'IsRelative=0', `Path=${elsewhere}`, '',
    '[Profile5]', 'Name=Sneaky', 'IsRelative=0', 'Path=relative/path', '',
    '[Install4F96D1932A9F858E]', 'Default=Profiles/b.default-release', 'Locked=1',
  ].join('\n'))
  assert.deepEqual(firefox.profiles(root), [
    { id: 'Profiles/b.default-release', name: 'default-release', folder: path.join(root, 'Profiles/b.default-release') },
    { id: 'Profiles/a.default', name: 'default (a.default)', folder: path.join(root, 'Profiles/a.default') },
    { id: 'Profiles/d.work', name: 'default (d.work)', folder: path.join(root, 'Profiles/d.work') },
    { id: elsewhere, name: 'Moved', folder: elsewhere },
  ])
  assert.deepEqual(firefox.profiles(path.join(os.tmpdir(), 'no-such-firefox')), [])
})

test('readBookmarks: the toolbar on the bar, the menu, unfiled and mobile as folders, no tags', () => {
  const folder = fakeFolder()
  makePlaces(folder, {
    bookmarks: [
      { id: 1, type: 2, parent: 0, guid: 'root________' },
      { id: 2, type: 2, parent: 1, guid: 'menu________', title: 'menu' },
      { id: 3, type: 2, parent: 1, guid: 'toolbar_____', title: 'toolbar' },
      { id: 4, type: 2, parent: 1, guid: 'tags________', title: 'tags' },
      { id: 5, type: 2, parent: 1, guid: 'unfiled_____', title: 'unfiled' },
      { id: 6, type: 2, parent: 1, guid: 'mobile______', title: 'mobile' },
      { id: 10, url: 'https://a.com/', parent: 3, position: 1, title: 'A' },
      { id: 11, type: 2, parent: 3, position: 0, title: 'Work' },
      { id: 12, url: 'https://b.com/', parent: 11, position: 0, title: 'B' },
      { id: 13, type: 3, parent: 11, position: 1 },
      { id: 14, type: 2, parent: 11, position: 2, title: 'Deeper' },
      { id: 15, url: 'https://c.com/', parent: 14, position: 0, title: 'C' },
      { id: 16, url: 'place:sort=8&maxResults=10', parent: 3, position: 2, title: 'Most Visited' },
      { id: 20, url: 'https://menu.com/', parent: 2, title: 'Menu page' },
      { id: 30, type: 2, parent: 4, title: 'some tag' },
      { id: 31, url: 'https://a.com/', parent: 30 },
      { id: 40, url: 'https://unfiled.com/', parent: 5, title: null },
    ],
  })
  assert.deepEqual(firefox.readBookmarks(folder), [
    { title: 'Work', items: [{ title: 'B', url: 'https://b.com/' }, { title: 'C', url: 'https://c.com/' }] },
    { title: 'A', url: 'https://a.com/' },
    { title: 'Bookmarks Menu', items: [{ title: 'Menu page', url: 'https://menu.com/' }] },
    { title: 'Other bookmarks', items: [{ title: '', url: 'https://unfiled.com/' }] },
  ])
  assert.deepEqual(firefox.readBookmarks(fakeFolder()), [])
})

test('readHistory and countHistory: visited pages, newest first', () => {
  const folder = fakeFolder()
  makePlaces(folder, {
    pages: [
      { url: 'https://old.com/', title: 'Old', time: NOW - 40 * DAY },
      { url: 'https://new.com/', title: 'New', time: NOW - DAY },
      { url: 'https://mid.com/', time: NOW - 10 * DAY },
      { url: 'https://hidden.com/', time: NOW - DAY, hidden: 1 },
      { url: 'https://never.com/' },
      { url: 'about:config', time: NOW - DAY },
    ],
  })
  assert.deepEqual(firefox.readHistory(folder, share.since('month', NOW)), [
    { url: 'https://new.com/', title: 'New', time: NOW - DAY },
    { url: 'https://mid.com/', title: '', time: NOW - 10 * DAY },
  ])
  assert.equal(firefox.readHistory(folder).length, 3)
  assert.deepEqual(firefox.countHistory(folder, NOW), { week: 1, month: 2, quarter: 3, all: 3 })
  assert.deepEqual(firefox.countHistory(fakeFolder(), NOW), { week: 0, month: 0, quarter: 0, all: 0 })
})

test('der and oid read what NSS writes', () => {
  const long = Buffer.alloc(300, 7)
  const { value } = firefox.der(seq(octets(long), int(1000), oid('1.2.840.113549.1.5.13')))
  assert.deepEqual(value[0].value, long)
  assert.equal(value[1].value.readUIntBE(0, value[1].value.length), 1000)
  assert.equal(firefox.oid(value[2].value), '1.2.840.113549.1.5.13')
  assert.throws(() => firefox.der(Buffer.from([0x30, 0x05, 0x04])))
})

for (const [label, scheme] of [['PBKDF2 and AES', pbes2], ['older Triple DES', sha1TripleDes]]) {
  test(`readLogins and unlock read logins with a key4.db of ${label}`, async () => {
    const folder = fakeFolder()
    makeKeys(folder, { scheme })
    makeLogins(folder, [
      { url: 'https://a.com', username: 'me', password: 'hunter2 ✓' },
      { url: 'https://a.com', username: 'me', password: 'again' },
      { url: 'https://b.com:8443', username: '', password: 'nameless', aes: true },
      { url: 'https://basic.com', username: 'x', password: 'x', realm: 'Admin' },
      { url: 'chrome://FirefoxAccounts', username: 'x', password: 'x' },
    ], ['https://never.com', 'https://never.com'])
    const read = firefox.readLogins(folder)
    assert.deepEqual(read.logins.map(({ site, username, copies }) => [site, username, copies.length]), [
      ['https://a.com', 'me', 2],
      ['https://b.com:8443', '', 1],
    ])
    assert.deepEqual(read.never, ['https://never.com'])
    assert.equal(read.locked, 0)
    assert.equal(read.unreadable, 0)
    const keys = firefox.readKeys(folder)
    assert.deepEqual(read.logins.map(({ copies }) => copies.map((copy) => firefox.decryptValue(copy, keys))), [['hunter2 ✓', 'again'], ['nameless']])
    assert.equal(firefox.decryptValue('not der', keys), null)
    assert.equal(firefox.decryptValue(secret('x'), new Map()), null)
  })
}

test('readLogins: a Primary Password locks the logins, but not the sites never to save on', () => {
  const folder = fakeFolder()
  makeKeys(folder, { password: 'primary' })
  makeLogins(folder, [{ url: 'https://a.com', username: 'me', password: 'p' }], ['https://never.com'])
  assert.deepEqual(firefox.readLogins(folder), { logins: [], never: ['https://never.com'], locked: 1, unreadable: 0 })
  assert.throws(() => firefox.readKeys(folder), { code: 'LOCKED' })
})

test('readLogins counts the logins it can’t read, as without key4.db', () => {
  const folder = fakeFolder()
  makeLogins(folder, [{ url: 'https://a.com', username: 'me', password: 'p' }, { url: 'https://b.com', username: 'you', password: 'q' }], ['https://never.com'])
  assert.deepEqual(firefox.readLogins(folder), { logins: [], never: ['https://never.com'], locked: 0, unreadable: 2 })
})

test('readLogins: nothing without logins.json, and no key needed for none', () => {
  assert.deepEqual(firefox.readLogins(fakeFolder()), { logins: [], never: [], locked: 0, unreadable: 0 })
})

test('parseIni reads sections, skipping comments', () => {
  assert.deepEqual(firefox.parseIni('; note\n[A]\nx = 1\n# more\ny=a=b\n\n[B]\nz='), { A: { x: '1', y: 'a=b' }, B: { z: '' } })
})
