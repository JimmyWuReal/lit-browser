// Quick search: type a shortcut such as `!yt` with your search to search
// that site instead of the search engine (`!yt lofi`, or `lofi !yt`). A
// shortcut alone opens the site. Plain Node, tested in
// test/quicksearch.test.js. Each built-in site's icon is an SVG in
// src/sites/; a site someone adds gets its first letter instead.
//
// Each profile can change the sites, saved to quick-search.json in its
// folder as { sites, off }:
// - sites: [{ id, name, aliases, search }], the sites added (any id) and
//   the built-in ones changed (a built-in id), in the order added.
// - off: ids of the sites turned off, built-in or added.
// Every function that reads sites takes that store; without one it is the
// built-in sites as they come.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

// The prefixes Settings offers; a shortcut is the prefix and an alias.
const PREFIXES = ['!', '@', '#', ':', '/']

// In the order they are suggested. `search` has %s where the encoded
// search goes; `home` opens when there is nothing to search.
const SITES = [
  { id: 'youtube', name: 'YouTube', aliases: ['yt', 'youtube'], home: 'https://www.youtube.com/', search: 'https://www.youtube.com/results?search_query=%s' },
  { id: 'wikipedia', name: 'Wikipedia', aliases: ['wiki', 'w'], home: 'https://wikipedia.org/', search: 'https://en.wikipedia.org/w/index.php?search=%s' },
  { id: 'google', name: 'Google', aliases: ['g', 'google'], home: 'https://www.google.com/', search: 'https://www.google.com/search?q=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', aliases: ['ddg', 'duck'], home: 'https://duckduckgo.com/', search: 'https://duckduckgo.com/?q=%s' },
  { id: 'github', name: 'GitHub', aliases: ['gh', 'github'], home: 'https://github.com/', search: 'https://github.com/search?q=%s' },
  { id: 'maps', name: 'Google Maps', aliases: ['maps', 'map'], home: 'https://maps.google.com/', search: 'https://www.google.com/maps/search/?api=1&query=%s', icon: 'google-maps' },
  { id: 'reddit', name: 'Reddit', aliases: ['r', 'reddit'], home: 'https://www.reddit.com/', search: 'https://www.reddit.com/search/?q=%s' },
  { id: 'x', name: 'X', aliases: ['x', 'twitter'], home: 'https://x.com/', search: 'https://x.com/search?q=%s' },
  { id: 'chatgpt', name: 'ChatGPT', aliases: ['gpt', 'chatgpt'], home: 'https://chatgpt.com/', search: 'https://chatgpt.com/?q=%s' },
  { id: 'claude', name: 'Claude', aliases: ['claude'], home: 'https://claude.ai/new', search: 'https://claude.ai/new?q=%s' },
  { id: 'perplexity', name: 'Perplexity', aliases: ['pplx', 'perplexity'], home: 'https://www.perplexity.ai/', search: 'https://www.perplexity.ai/search/new?q=%s' },
  { id: 'gemini', name: 'Gemini', aliases: ['gemini'], home: 'https://gemini.google.com/app', search: 'https://www.google.com/search?udm=50&aep=11&q=%s' },
  { id: 'grok', name: 'Grok', aliases: ['grok'], home: 'https://x.com/i/grok', search: 'https://x.com/i/grok?text=%s' },
  { id: 'stackoverflow', name: 'Stack Overflow', aliases: ['so', 'stack'], home: 'https://stackoverflow.com/', search: 'https://stackoverflow.com/search?q=%s', icon: 'stack-overflow' },
  { id: 'npm', name: 'npm', aliases: ['npm'], home: 'https://www.npmjs.com/', search: 'https://www.npmjs.com/search?q=%s' },
  { id: 'linkedin', name: 'LinkedIn', aliases: ['li', 'linkedin'], home: 'https://www.linkedin.com/', search: 'https://www.linkedin.com/search/results/all/?keywords=%s' },
  { id: 'amazon', name: 'Amazon', aliases: ['amz', 'amazon'], home: 'https://www.amazon.com/', search: 'https://www.amazon.com/s?k=%s' },
  { id: 'imdb', name: 'IMDb', aliases: ['imdb', 'movie'], home: 'https://www.imdb.com/', search: 'https://www.imdb.com/find/?q=%s' },
  { id: 'spotify', name: 'Spotify', aliases: ['sp', 'spotify'], home: 'https://open.spotify.com/', search: 'https://open.spotify.com/search/%s' },
  // No storefront (/us/) in the address: Apple Music sends it on to yours.
  { id: 'applemusic', name: 'Apple Music', aliases: ['am', 'applemusic'], home: 'https://music.apple.com/', search: 'https://music.apple.com/search?term=%s', icon: 'apple-music' },
  { id: 'news', name: 'Google News', aliases: ['news'], home: 'https://news.google.com/', search: 'https://news.google.com/search?q=%s', icon: 'google-news' },
  { id: 'yahoo', name: 'Yahoo', aliases: ['y', 'yahoo'], home: 'https://www.yahoo.com/', search: 'https://search.yahoo.com/search?p=%s' },
]

const BUILT_IN = new Map(SITES.map((site) => [site.id, site]))
const EMPTY = Object.freeze({ sites: Object.freeze([]), off: Object.freeze([]) })

// What a site's name, shortcuts and search address may be.
const MAX_NAME = 40
const MAX_ALIASES = 5
const MAX_ALIAS = 24
// Letters may carry marks (Devanagari's vowel signs, say); shortcuts are
// kept and matched in NFC, as typed text may come either way.
const ALIAS = /^[\p{L}\p{N}._-][\p{L}\p{M}\p{N}._-]*$/u
const aliasOf = (text) => text.normalize('NFC').toLowerCase()

// Each built-in site's icon as a data: URL, so Lit's pages can show it
// under their content security policies. Read once, on first use.
let icons = null
function builtInIcon(site) {
  if (!icons) {
    icons = new Map(SITES.map((item) => {
      const svg = fs.readFileSync(path.join(__dirname, 'sites', `${item.icon || item.id}.svg`))
      return [item.id, `data:image/svg+xml;base64,${svg.toString('base64')}`]
    }))
  }
  return icons.get(site.id)
}

// An added site's icon: its name's first letter, white on a color picked
// by the name, so each site keeps its own.
const COLORS = ['#e5484d', '#e54d2e', '#d6409f', '#8e4ec6', '#6e56cf', '#3e63dd', '#0d74ce', '#12a594', '#2b9a66', '#a35829']
function letterIcon(name) {
  const first = new Intl.Segmenter().segment(name.trim())[Symbol.iterator]().next().value?.segment ?? '?'
  const letter = first.toLocaleUpperCase().replace(/[&<>"']/g, (char) => `&#${char.codePointAt(0)};`)
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${COLORS[hash % COLORS.length]}"/>`
    + `<text x="8" y="8.6" text-anchor="middle" dominant-baseline="middle" font-family="-apple-system, system-ui, sans-serif" font-size="10" font-weight="600" fill="#fff">${letter}</text></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

const originOf = (search) => `${new URL(search.replaceAll('%s', '')).origin}/`

// Every site, built-in ones first in SITES order, then the ones added, each
// { id, name, aliases, search, home, icon, builtIn, changed, on }.
// A shortcut someone gave a site is taken from a built-in one they didn't
// change, so a site Lit adds later never takes theirs. Worked out once per
// store, as stores are never changed, only replaced.
const memo = new WeakMap()
function sitesOf(store = EMPTY) {
  if (memo.has(store)) return memo.get(store)
  const own = new Map(store.sites.map((site) => [site.id, site]))
  const taken = new Set(store.sites.flatMap((site) => site.aliases))
  const off = new Set(store.off)
  const builtIn = SITES.map((site) => {
    const changed = own.get(site.id)
    if (!changed) return { ...site, aliases: site.aliases.filter((alias) => !taken.has(alias)), icon: builtInIcon(site), builtIn: true, changed: false }
    // A search moved to another site (a Wikipedia in another language)
    // opens that site's home page alone.
    const home = originOf(changed.search) === originOf(site.search) ? site.home : originOf(changed.search)
    return { ...site, name: changed.name, aliases: changed.aliases, search: changed.search, home, icon: builtInIcon(site), builtIn: true, changed: true }
  })
  const added = store.sites.filter((site) => !BUILT_IN.has(site.id))
    .map((site) => ({ ...site, home: originOf(site.search), icon: letterIcon(site.name), builtIn: false, changed: false }))
  const sites = [...builtIn, ...added].map((site) => ({ ...site, on: !off.has(site.id) }))
  memo.set(store, sites)
  return sites
}
// The sites a shortcut can reach.
const active = (store) => sitesOf(store).filter((site) => site.on && site.aliases.length)
const siteFor = (alias, store) => active(store).find((site) => site.aliases.includes(aliasOf(alias)))

// The site's search for `query`, or its home page when there is none.
// toWellFormed keeps half an emoji from throwing, as in src/url.js.
function urlFor(site, query = '') {
  const text = query.trim()
  if (!text) return site.home
  const encoded = encodeURIComponent(text.toWellFormed())
  return site.search.replaceAll('%s', () => encoded)
}

// { site, alias, query } when `input` starts or ends with a shortcut
// (`!yt lofi`, `lofi !yt`, or `!yt` alone), else null.
function parse(input, prefix = '!', store = EMPTY) {
  if (typeof input !== 'string' || !PREFIXES.includes(prefix)) return null
  const text = input.trim()
  const [first] = text.split(/\s/, 1)
  const last = text.match(/\S*$/)[0]
  const shortcut = (word) => word.length > prefix.length && word.startsWith(prefix) && siteFor(word.slice(prefix.length), store)
  // The search keeps its own spacing.
  for (const [word, query] of [[first, text.slice(first.length)], [last, text.slice(0, text.length - last.length)]]) {
    const site = shortcut(word)
    if (site) return { site, alias: aliasOf(word.slice(prefix.length)), query: query.trim() }
  }
  return null
}

// Where `input` goes, or null when it has no shortcut.
function resolve(input, prefix = '!', store = EMPTY) {
  const found = parse(input, prefix, store)
  return found && urlFor(found.site, found.query)
}

// While a shortcut is half typed (`!`, `!y`, no space yet), the sites it
// could be, for the address bar to suggest: { id, name, alias, icon }, an
// exact alias first, then in order, each named by its first alias that
// fits.
function complete(input, prefix = '!', store = EMPTY, limit = 6) {
  if (typeof input !== 'string' || !PREFIXES.includes(prefix) || !input.startsWith(prefix)) return []
  const typed = aliasOf(input.slice(prefix.length))
  if (/\s/.test(typed)) return []
  const found = []
  for (const site of active(store)) {
    const alias = site.aliases.find((item) => item === typed) || site.aliases.find((item) => item.startsWith(typed))
    if (alias) found.push({ site, alias, exact: alias === typed })
  }
  return found
    .sort((a, b) => b.exact - a.exact)
    .slice(0, limit)
    .map(({ site, alias }) => ({ id: site.id, name: site.name, alias, icon: site.icon }))
}

// What the toolbar needs to turn a shortcut into a chip: every site a
// shortcut reaches, with its aliases and icon.
const list = (store) => active(store).map(({ id, name, aliases, icon }) => ({ id, name, aliases, icon }))

// What Settings lists: every site, to change, turn off or on, and remove
// (one added) or set back (a built-in one changed).
const forSettings = (store) => sitesOf(store).map(({ id, name, aliases, search, icon, builtIn, changed, on }) => ({ id, name, aliases, search, icon, builtIn, changed, on }))

// A site from what Settings sends, { name, aliases, search } (aliases as
// typed, split by spaces or commas, with or without a prefix), as
// { entry } or { error }.
function entryOf(values) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  const name = text(values?.name)
  if (!name) return { error: 'Give the site a name.' }
  if (name.length > MAX_NAME) return { error: `Use a name of up to ${MAX_NAME} characters.` }
  const typed = Array.isArray(values.aliases) ? values.aliases.join(' ') : text(values.aliases)
  const aliases = [...new Set(typed.split(/[\s,]+/).filter(Boolean).map((alias) => aliasOf(alias.replace(/^[!@#:/]+/, ''))).filter(Boolean))]
  if (!aliases.length) return { error: 'Give the site a shortcut, such as mdn.' }
  if (aliases.length > MAX_ALIASES) return { error: `Use up to ${MAX_ALIASES} shortcuts.` }
  const wrong = aliases.find((alias) => !ALIAS.test(alias) || alias.length > MAX_ALIAS)
  if (wrong) return { error: `“${wrong}” can’t be a shortcut. Use up to ${MAX_ALIAS} letters, numbers, dots, dashes or underscores, starting with a letter or number.` }
  const search = text(values.search)
  if (!search.includes('%s')) return { error: 'Put %s in the address where the search goes, as in https://example.com/search?q=%s.' }
  // The site stays the same whatever is searched: %s goes after it, never
  // in it (`https://%s/` would be no site at all with nothing searched).
  let url, bare
  try {
    url = new URL(search.replaceAll('%s', 'x'))
    bare = new URL(search.replaceAll('%s', ''))
  } catch {}
  if (!url || !/^https?:$/.test(url.protocol) || search.length > 2048) return { error: 'Use a web address that starts with https://.' }
  if (url.origin !== bare?.origin) return { error: 'Put %s after the site’s address, as in https://example.com/search?q=%s.' }
  return { entry: { name, aliases, search } }
}

// The store with site `id` changed to `values`, or a new site added for id
// null: { store, id } or { error }. A shortcut another site has, on or off,
// is refused, so each one reaches one site. A built-in site changed back to
// how it comes is no longer saved as changed.
function put(store, id, values) {
  const sites = sitesOf(store)
  if (id !== null && !sites.some((site) => site.id === id)) return { error: 'That site was removed.' }
  const { entry, error } = entryOf(values)
  if (error) return { error }
  for (const alias of entry.aliases) {
    const other = sites.find((site) => site.id !== id && site.aliases.includes(alias))
    if (other) return { error: `“${alias}” is already a shortcut for ${other.name}.` }
  }
  const siteId = id ?? randomUUID()
  const builtIn = BUILT_IN.get(siteId)
  const same = builtIn && entry.name === builtIn.name && entry.search === builtIn.search && entry.aliases.join(' ') === builtIn.aliases.join(' ')
  const next = { id: siteId, ...entry }
  const kept = store.sites.filter((site) => site.id !== siteId)
  const at = store.sites.findIndex((site) => site.id === siteId)
  const changed = same ? kept : at < 0 ? [...kept, next] : store.sites.map((site) => (site.id === siteId ? next : site))
  return { store: { sites: changed, off: store.off }, id: siteId }
}

// The store with site `id` turned on or off.
function setOn(store, id, on) {
  if (!sitesOf(store).some((site) => site.id === id)) return store
  const off = store.off.filter((each) => each !== id)
  return { sites: store.sites, off: on ? off : [...off, id] }
}

// The store without site `id`: one added is gone, a built-in one is back to
// how it comes, still on or off as it was.
const remove = (store, id) => ({ sites: store.sites.filter((site) => site.id !== id), off: BUILT_IN.has(id) ? store.off : store.off.filter((each) => each !== id) })

// A store from a file, keeping what makes sense: each site that is valid,
// with only shortcuts no earlier one has, and off ids of sites there are.
function clean(saved) {
  if (!saved || typeof saved !== 'object') return EMPTY
  const sites = []
  const taken = new Set()
  for (const each of Array.isArray(saved.sites) ? saved.sites : []) {
    const { entry } = entryOf(each || {})
    const id = typeof each?.id === 'string' && each.id && each.id.length <= 64 ? each.id : null
    if (!entry || !id || sites.some((site) => site.id === id)) continue
    entry.aliases = entry.aliases.filter((alias) => !taken.has(alias))
    if (!entry.aliases.length) continue
    entry.aliases.forEach((alias) => taken.add(alias))
    sites.push({ id, ...entry })
  }
  const known = (id) => BUILT_IN.has(id) || sites.some((site) => site.id === id)
  const off = [...new Set(Array.isArray(saved.off) ? saved.off.filter(known) : [])]
  return sites.length || off.length ? { sites, off } : EMPTY
}

// A file Lit can't read is kept as quick-search.json.bad, since the next
// save replaces it.
function load(file) {
  try {
    return clean(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch (error) {
    if (error.code !== 'ENOENT') try { fs.renameSync(file, `${file}.bad`) } catch {}
    return EMPTY
  }
}

// Written the way settings are. Required here, as src/settings.js needs
// PREFIXES before it is done loading.
const save = (file, store) => require('./settings').save(file, store)

module.exports = { PREFIXES, SITES, EMPTY, parse, resolve, urlFor, complete, list, forSettings, put, setOn, remove, clean, load, save }
