// Browsing history: one entry per address, newest visit first, saved to
// history.json in the app's data folder. Plain Node, so it is tested in
// test/history.test.js, as are the rules for which navigations count as
// visits (afterCommit); main records them only while the Save history
// setting is on.
const fs = require('node:fs')
const { save } = require('./settings')

// Enough for months of browsing while the file stays small.
const LIMIT = 5000
// How many pages the address bar suggests at most.
const SUGGESTIONS = 6

// Only real pages; not about:blank, data: URLs or Chromium's own pages.
const recordable = (url) => /^(https?|file):/i.test(url)

// The entry for `url` moves to the top with its new visit time. A title is
// kept until the page reports a new one.
function visit(entries, { url, title = '', time }) {
  if (!recordable(url)) return entries
  const old = entries.find((entry) => entry.url === url)
  const next = { url, title: title || old?.title || '', time }
  return [next, ...entries.filter((entry) => entry !== old)].slice(0, LIMIT)
}

// Takes back a visit whose page turned out to be a step on the way to
// another (a redirect, or an address the page replaced). `previous` is the
// entry the visit replaced, which comes back in its place by time. Does
// nothing once the page has been visited again since.
function unvisit(entries, { url, time, previous }) {
  const index = entries.findIndex((entry) => entry.url === url)
  if (index === -1 || entries[index].time !== time) return entries
  const rest = entries.filter((_, i) => i !== index)
  if (!previous) return rest
  const at = rest.findIndex((entry) => entry.time < previous.time)
  return at === -1 ? [...rest, previous] : [...rest.slice(0, at), previous, ...rest.slice(at)]
}

function retitle(entries, url, title) {
  const index = entries.findIndex((entry) => entry.url === url)
  if (index === -1 || !title || entries[index].title === title) return entries
  return entries.map((entry, i) => (i === index ? { ...entry, title } : entry))
}

const remove = (entries, url) => entries.filter((entry) => entry.url !== url)

// How soon after loading a page that loads another by itself, untouched,
// counts as redirecting rather than as a page someone read.
const REDIRECT_AFTER = 5000

// A page's address without its #fragment, to tell a jump within a page
// from a new page.
const withoutHash = (url) => url.split('#')[0]

// History follows the back/forward list, as in other browsers, and records
// a page only once it has settled:
// - A page is recorded when its tab stops loading, so the addresses it
//   passes through while loading (redirects in the page, an address it
//   swaps for another) never show. An address a page moves to after it has
//   loaded (a web app's pushState) is recorded right away.
// - A page that moves on by itself (loading another page, or replacing its
//   own address) within REDIRECT_AFTER of loading, with no click, key press
//   or scroll on it, is redirecting: that takes back the visit it recorded.
//   Moves you prompt, or that come later, keep it, and so does a pushState,
//   which keeps both addresses in the back list.
// - A page left before it finished loading is recorded when you left it (a
//   link clicked, an address typed, Back, closing it), as you saw it.
// - A jump within the page (#section) is not a new visit.
// What a page committing at `url` in a tab means for that: null for a jump
// within the page, else { redirected, takeBack }: whether the page moved on
// by itself, so the one it left (`left`) is not recorded now if it hasn't
// been, and whether to take back the visit the tab recorded last (`visit`,
// { url, time }). `before` and `after` are the tab's back/forward list then
// and now, { length, index, next }, `next` being the address after the
// current one; `sameDocument` says the page moved within itself (pushState,
// #section), and `unprompted` that it did so, or started the load, with no
// click, key press or scroll on it since its last page.
function afterCommit({ before, after, url, left, sameDocument, unprompted, visit, now }) {
  if (sameDocument && withoutHash(url) === withoutHash(left)) return null
  const replaced = before?.length === after.length && before.index === after.index
  // A new entry after the current one, dropping any after it; going
  // Forward to the entry that was there looks the same in numbers.
  const added = Boolean(before) && after.index === before.index + 1 && after.length === after.index + 1 &&
    !(after.length === before.length && url === before.next)
  const redirected = (replaced || (added && !sameDocument)) && unprompted
  const takeBack = redirected && url !== left && Boolean(visit) && now - visit.time < REDIRECT_AFTER && withoutHash(visit.url) === withoutHash(left)
  return { redirected, takeBack }
}

// The address without its scheme and www., as people type it.
const bare = (url) => url.toLowerCase().replace(/^[a-z]+:\/\/(www\.)?/, '')

// Pages for the address bar: every typed word must be in the title or the
// address. Addresses that start with what was typed come first, then pages
// where a word starts one of the title's or address's words, then the
// rest; newest first within each.
function rankedMatches(entries, query, limit) {
  if (limit <= 0) return []
  const text = query.trim().toLowerCase()
  const words = text.split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const typed = bare(text)
  const ranked = [[], [], []]
  for (const entry of entries) {
    const url = entry.url.toLowerCase()
    const address = bare(url)
    const title = entry.title.toLowerCase()
    if (!words.every((word) => url.includes(word) || title.includes(word))) continue
    const startsWord = (haystack) => words.some((word) => haystack.startsWith(word) || haystack.includes(` ${word}`) || haystack.includes(`.${word}`) || haystack.includes(`/${word}`))
    const rank = address.startsWith(typed) ? 0 : startsWord(title) || startsWord(address) ? 1 : 2
    ranked[rank].push(entry)
    // Nothing can outrank a full first group.
    if (ranked[0].length === limit) break
  }
  return ranked.flat().slice(0, limit)
}

function suggest(entries, query, limit = SUGGESTIONS) {
  return rankedMatches(entries, query, limit).map(({ url, title }) => ({ url, title }))
}

// One row per address. A bookmark or history title can also match an
// open tab whose title has changed, so offer to switch there too.
function suggestPages({ tabs, bookmarks, entries }, query, limit = SUGGESTIONS) {
  const open = new Map()
  for (const { url, id } of tabs) if (!open.has(url)) open.set(url, id)
  const rows = new Map()
  function add({ url, title, id }, kind) {
    if (rows.has(url) || rows.size >= limit) return
    const tabId = kind === 'tab' ? id : open.get(url)
    if (tabId != null) rows.set(url, { url, title, kind: 'tab', id: tabId })
    else if (kind === 'bookmark') rows.set(url, { url, title, bookmarked: true })
    else rows.set(url, { url, title })
  }
  for (const tab of rankedMatches(tabs, query, tabs.length)) add(tab, 'tab')
  for (const page of suggest(bookmarks, query, bookmarks.length)) add(page, 'bookmark')
  if (rows.size < limit) {
    const remaining = entries.filter(({ url }) => !rows.has(url))
    for (const page of suggest(remaining, query, limit - rows.size)) add(page, 'history')
  }
  return [...rows.values()]
}

// Only well-formed entries survive a hand-edited or older file.
function load(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(saved)) return []
    return saved
      .filter((entry) => entry && typeof entry.url === 'string' && recordable(entry.url) && Number.isFinite(entry.time))
      .map(({ url, title, time }) => ({ url, title: typeof title === 'string' ? title : '', time }))
      .sort((a, b) => b.time - a.time)
      .slice(0, LIMIT)
  } catch {
    return []
  }
}

module.exports = { LIMIT, recordable, visit, unvisit, retitle, remove, REDIRECT_AFTER, afterCommit, suggest, suggestPages, load, save }
