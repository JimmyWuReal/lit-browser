const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const quickSearch = require('../src/quicksearch')
const { parse, resolve, complete, list, forSettings, urlFor, put, setOn, remove, clean, load, save, SITES, PREFIXES, EMPTY } = quickSearch
const os = require('node:os')

test('a shortcut at the start searches its site', () => {
  assert.equal(resolve('!yt lofi beats'), 'https://www.youtube.com/results?search_query=lofi%20beats')
  assert.equal(resolve('  !wiki   Taiwan '), 'https://en.wikipedia.org/w/index.php?search=Taiwan')
  assert.equal(resolve('!YT Theo'), 'https://www.youtube.com/results?search_query=Theo')
})

test('a shortcut at the end works too', () => {
  assert.equal(resolve('react hooks !gh'), 'https://github.com/search?q=react%20hooks')
  assert.deepEqual(parse('react !gh').query, 'react')
})

test('the search keeps its spacing, and dots survive in Maps', () => {
  assert.equal(parse('!gh "a  b"').query, '"a  b"')
  assert.equal(parse('"a  b"  !gh').query, '"a  b"')
  assert.equal(resolve('!maps ..'), 'https://www.google.com/maps/search/?api=1&query=..')
})

test('a shortcut alone opens the site', () => {
  assert.equal(resolve('!yt'), 'https://www.youtube.com/')
  assert.equal(resolve('!maps '), 'https://maps.google.com/')
})

test('anything else is not a quick search', () => {
  assert.equal(resolve('youtube lofi'), null)
  assert.equal(resolve('!nope lofi'), null)
  assert.equal(resolve('lofi !yt beats'), null)
  assert.equal(resolve('!'), null)
  assert.equal(resolve(''), null)
  assert.equal(resolve(42), null)
  assert.equal(resolve('!constructor x'), null)
})

test('uses the chosen prefix only', () => {
  assert.equal(resolve('@yt lofi', '@'), 'https://www.youtube.com/results?search_query=lofi')
  assert.equal(resolve('!yt lofi', '@'), null)
  assert.equal(resolve('?yt lofi', '?'), null)
})

test('encodes the search, even half an emoji', () => {
  assert.equal(resolve('!g a&b=c #1'), 'https://www.google.com/search?q=a%26b%3Dc%20%231')
  assert.equal(urlFor(SITES[0], 'hi \uD83D'), 'https://www.youtube.com/results?search_query=hi%20%EF%BF%BD')
})

test('completes a half-typed shortcut, exact alias first', () => {
  // `!y` is Yahoo's whole alias, so it comes before YouTube's `yt`.
  assert.deepEqual(complete('!y').map((site) => [site.id, site.alias]), [['yahoo', 'y'], ['youtube', 'yt']])
  assert.equal(complete('!y')[0].icon.startsWith('data:image/svg+xml;base64,'), true)
  // `!g` is Google exactly, ahead of GitHub's `gh`, and Gemini, Grok.
  assert.deepEqual(complete('!g').map((site) => site.id).slice(0, 2), ['google', 'github'])
  assert.equal(complete('!').length, 6)
  assert.equal(complete('!', '!', EMPTY, 50).length, SITES.length)
})

test('searches music on Spotify and Apple Music', () => {
  assert.equal(resolve('!sp lofi beats'), 'https://open.spotify.com/search/lofi%20beats')
  assert.equal(resolve('周杰倫 !am'), 'https://music.apple.com/search?term=%E5%91%A8%E6%9D%B0%E5%80%AB')
  assert.equal(resolve('!spotify'), 'https://open.spotify.com/')
  assert.equal(resolve('!applemusic'), 'https://music.apple.com/')
})

test('completes nothing once a search follows, or without the prefix', () => {
  assert.deepEqual(complete('!yt lofi'), [])
  assert.deepEqual(complete('yt'), [])
  assert.deepEqual(complete('!zzz'), [])
  assert.deepEqual(complete('!y', '?'), [])
})

test('every site has a unique id and aliases, a search, and an icon', () => {
  const aliases = SITES.flatMap((site) => site.aliases)
  assert.equal(new Set(aliases).size, aliases.length)
  assert.equal(new Set(SITES.map((site) => site.id)).size, SITES.length)
  for (const site of SITES) {
    assert.match(site.search, /^https:\/\/.+%s/)
    assert.match(site.home, /^https:\/\//)
    for (const alias of site.aliases) assert.match(alias, /^[a-z]+$/)
  }
  assert.equal(list().length, SITES.length)
  for (const file of fs.readdirSync(path.join(__dirname, '../src/sites'))) {
    assert.ok(SITES.some((site) => `${site.icon || site.id}.svg` === file), `${file} is used`)
  }
  assert.ok(PREFIXES.includes('!'))
})

const MDN = { name: 'MDN', aliases: '!mdn Docs', search: 'https://developer.mozilla.org/search?q=%s' }
const added = (store) => store.sites.find((site) => site.name === 'MDN')

test('a site added searches like a built-in one, after them', () => {
  const { store, id } = put(EMPTY, null, MDN)
  // Shortcuts lose their prefix and case as typed.
  assert.deepEqual(added(store), { id, name: 'MDN', aliases: ['mdn', 'docs'], search: MDN.search })
  assert.equal(resolve('!mdn fetch api', '!', store), 'https://developer.mozilla.org/search?q=fetch%20api')
  assert.equal(resolve('flexbox !docs', '!', store), 'https://developer.mozilla.org/search?q=flexbox')
  assert.equal(resolve('!mdn', '!', store), 'https://developer.mozilla.org/')
  assert.deepEqual(complete('!md', '!', store).map((site) => site.name), ['MDN'])
  assert.equal(list(store).at(-1).id, id)
  // Its icon is the first letter of its name.
  const icon = forSettings(store).at(-1).icon
  assert.match(Buffer.from(icon.split(',')[1], 'base64').toString(), /<svg[^]*>M<\/text><\/svg>$/)
  assert.deepEqual(forSettings(store).at(-1), { id, name: 'MDN', aliases: ['mdn', 'docs'], search: MDN.search, icon, builtIn: false, changed: false, on: true })
  // Every %s gets the search; the store it came from is unchanged.
  const twice = put(EMPTY, null, { name: 'Two', aliases: 'two', search: 'https://a.com/?q=%s&again=%s' }).store
  assert.equal(resolve('!two $&', '!', twice), 'https://a.com/?q=%24%26&again=%24%26')
  assert.equal(resolve('!mdn x'), null)
})

test('a built-in site can change, and goes back as it comes', () => {
  const zh = { name: '維基百科', aliases: 'wiki w zh', search: 'https://zh.wikipedia.org/w/index.php?search=%s' }
  const { store } = put(EMPTY, 'wikipedia', zh)
  assert.equal(resolve('!zh 台灣', '!', store), 'https://zh.wikipedia.org/w/index.php?search=%E5%8F%B0%E7%81%A3')
  // Moved to another site, its shortcut alone opens that site.
  assert.equal(resolve('!w', '!', store), 'https://zh.wikipedia.org/')
  const site = forSettings(store).find((each) => each.id === 'wikipedia')
  assert.deepEqual([site.name, site.builtIn, site.changed], ['維基百科', true, true])
  // It keeps its place and icon.
  assert.equal(forSettings(store)[1].id, 'wikipedia')
  assert.equal(site.icon, forSettings(EMPTY)[1].icon)
  // Staying on its site, it keeps its home page.
  assert.equal(resolve('!m', '!', put(EMPTY, 'maps', { name: 'Maps', aliases: 'm', search: 'https://www.google.com/maps/search/?q=%s' }).store), 'https://maps.google.com/')
  // Set back by hand or with remove, it is no longer saved as changed.
  assert.deepEqual(put(store, 'wikipedia', { name: 'Wikipedia', aliases: 'wiki w', search: SITES[1].search }).store.sites, [])
  assert.deepEqual(remove(store, 'wikipedia').sites, [])
  // Set back, it stays off if it was.
  assert.deepEqual(remove(setOn(store, 'wikipedia', false), 'wikipedia'), { sites: [], off: ['wikipedia'] })
})

test('a site turned off is listed but reaches nothing', () => {
  const store = setOn(EMPTY, 'youtube', false)
  assert.equal(resolve('!yt lofi', '!', store), null)
  assert.deepEqual(complete('!yt', '!', store), [])
  assert.ok(!list(store).some((site) => site.id === 'youtube'))
  assert.equal(forSettings(store)[0].on, false)
  assert.deepEqual(setOn(store, 'youtube', true).off, [])
  // Unknown ones change nothing.
  assert.equal(setOn(EMPTY, 'nope', false), EMPTY)
  // Turned off, it still keeps its shortcuts from other sites.
  assert.equal(put(store, null, { ...MDN, aliases: 'yt' }).error, '“yt” is already a shortcut for YouTube.')
  // Removing an added site forgets it was off.
  const { store: withMdn, id } = put(EMPTY, null, MDN)
  assert.deepEqual(remove(setOn(withMdn, id, false), id), { sites: [], off: [] })
})

test('what Settings sends is checked', () => {
  const error = (values, id = null, store = EMPTY) => put(store, id, values).error
  assert.equal(error({ ...MDN, name: ' ' }), 'Give the site a name.')
  assert.match(error({ ...MDN, name: 'x'.repeat(41) }), /up to 40/)
  assert.match(error({ ...MDN, aliases: ' !! ' }), /Give the site a shortcut/)
  assert.match(error({ ...MDN, aliases: 'a b c d e f' }), /up to 5 shortcuts/)
  assert.match(error({ ...MDN, aliases: 'a?b' }), /“a\?b” can’t be a shortcut/)
  assert.match(error({ ...MDN, aliases: 'a'.repeat(25) }), /can’t be a shortcut/)
  assert.match(error({ ...MDN, search: 'https://developer.mozilla.org/' }), /Put %s/)
  assert.match(error({ ...MDN, search: 'javascript:alert(%s)' }), /https:\/\//)
  assert.match(error({ ...MDN, search: 'not a url %s' }), /https:\/\//)
  // %s in the site itself would leave no site to open.
  for (const search of ['https://%s/?q=1', 'https://%s.example.com/?q=%s']) {
    assert.match(error({ ...MDN, search }), /after the site’s address/, search)
  }
  assert.match(error({ ...MDN, search: 'https://example.com:%s/' }), /https:\/\//)
  assert.deepEqual(clean({ sites: [{ id: 'a', name: 'A', aliases: ['a'], search: 'https://%s/?q=1' }] }), EMPTY)
  assert.equal(error(MDN, 'gone'), 'That site was removed.')
  assert.equal(error(null), 'Give the site a name.')
  // A site keeps its own shortcuts when changed.
  const { store, id } = put(EMPTY, null, MDN)
  assert.equal(error({ ...MDN, name: 'MDN Web Docs' }, id, store), undefined)
  assert.equal(error({ ...MDN, name: 'Other' }, null, store), '“mdn” is already a shortcut for MDN.')
  // Letters of any script make a shortcut.
  assert.deepEqual(added(put(EMPTY, null, { ...MDN, aliases: '維基 café' }).store).aliases, ['維基', 'café'])
  // Marks too, matched however the text is composed.
  const hindi = put(EMPTY, null, { ...MDN, aliases: 'हिन्दी cafe\u0301' }).store
  assert.deepEqual(added(hindi).aliases, ['हिन्दी', 'café'])
  assert.equal(resolve('!café x', '!', hindi), 'https://developer.mozilla.org/search?q=x')
  assert.equal(resolve('!हिन्दी x', '!', hindi), 'https://developer.mozilla.org/search?q=x')
  assert.match(error({ ...MDN, aliases: '\u0301a' }), /can’t be a shortcut/)
})

test('a shortcut given to a site is taken from a built-in one left as it comes', () => {
  // As when Lit adds a built-in site with a shortcut someone already gave theirs.
  const store = clean({ sites: [{ id: 'mine', name: 'Mine', aliases: ['yt'], search: 'https://a.com/?q=%s' }] })
  assert.equal(resolve('!yt x', '!', store), 'https://a.com/?q=x')
  assert.deepEqual(forSettings(store)[0].aliases, ['youtube'])
})

test('a saved file keeps only what makes sense', () => {
  assert.equal(clean(null), EMPTY)
  assert.equal(clean({ sites: 'x', off: 'y' }), EMPTY)
  const store = clean({
    sites: [
      { id: 'a', name: 'A', aliases: ['one'], search: 'https://a.com/?q=%s' },
      { id: 'a', name: 'Again', aliases: ['two'], search: 'https://a.com/?q=%s' },
      { id: 'b', name: 'B', aliases: ['one', 'three'], search: 'https://b.com/?q=%s' },
      { id: 'c', name: 'C', aliases: ['one'], search: 'https://c.com/?q=%s' },
      { name: 'No id', aliases: ['four'], search: 'https://d.com/?q=%s' },
      { id: 'e', name: 'E', aliases: ['five'], search: 'https://e.com/' },
      null,
    ],
    off: ['a', 'youtube', 'youtube', 'gone', 7],
  })
  assert.deepEqual(store.sites.map((site) => [site.id, site.aliases]), [['a', ['one']], ['b', ['three']]])
  assert.deepEqual(store.off, ['a', 'youtube'])
})

test('sites are saved and read back, and a file Lit can’t read is kept aside', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-quick-'))
  const file = path.join(folder, 'quick-search.json')
  assert.equal(load(file), EMPTY)
  const { store } = put(setOn(EMPTY, 'x', false), null, MDN)
  save(file, store)
  assert.deepEqual(load(file), store)
  fs.writeFileSync(file, '{ nope')
  assert.equal(load(file), EMPTY)
  assert.ok(fs.existsSync(`${file}.bad`))
  fs.rmSync(folder, { recursive: true })
})
