// The new tab's shortcuts: sites you save, drawn as tiles under the search
// box, saved to tiles.json in the profile's folder. They are bookmarks
// without folders, { id, title, url, icon }, so src/bookmarks.js adds,
// changes, moves and checks them; this only keeps the list flat and short.
// Plain Node, so it is tested in test/tiles.test.js.
const bookmarks = require('./bookmarks')

// Three rows of seven, the last place being the Add shortcut tile.
const MAX = 20

// A hand-edited file may hold folders or too many; those are dropped.
const clean = (saved) => bookmarks.clean(saved).filter((item) => !bookmarks.isFolder(item)).slice(0, MAX)
const load = (file) => clean(bookmarks.load(file))

// What a tile says under its icon: its name, or else its site
// (www.github.com → github.com).
function label({ title, url }) {
  if (title.trim()) return title.trim()
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

// Where to look for a new shortcut's icon, best first: the icons its page
// (`html`, from `pageUrl`) links to, the biggest first (a picture that
// scales, SVG or "any", counting as biggest), then its touch icons, then
// /favicon.ico, where most sites keep one whatever their page says. [] for
// a file.
function iconAddresses(html, pageUrl) {
  const page = new URL(pageUrl)
  if (!/^https?:$/.test(page.protocol)) return []
  const icons = []
  const touch = []
  for (const [tag] of String(html).matchAll(/<link\b[^>]*>/gi)) {
    const attrs = {}
    for (const [, name, ...value] of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) attrs[name.toLowerCase()] = value.find((each) => each !== undefined)
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/)
    const href = (attrs.href || '').replace(/&amp;/g, '&').trim()
    if (!href || !URL.canParse(href, page)) continue
    const url = new URL(href, page).href
    if (rel.includes('icon')) {
      const sizes = (attrs.sizes || '').toLowerCase()
      const scales = sizes === 'any' || /svg/i.test(attrs.type || '') || /\.svg(\?|$)/i.test(href)
      // Reduced, not spread: the page decides how long the list is.
      icons.push({ url, size: scales ? Infinity : sizes.split(/\s+/).reduce((most, each) => Math.max(most, parseInt(each, 10) || 0), 0) })
    } else if (rel.some((each) => each.startsWith('apple-touch-icon'))) touch.push(url)
  }
  const ranked = icons.sort((a, b) => b.size - a.size).map(({ url }) => url)
  return [...new Set([...ranked, ...touch, `${page.origin}/favicon.ico`])]
}

// Whether a page at `pageUrl` can give its icon to the tile for `url`: any
// page of the same site, as sites often move their home page (x.com to
// x.com/home).
function sameSite(url, pageUrl) {
  try {
    return /^https?:$/.test(new URL(url).protocol) && new URL(url).origin === new URL(pageUrl).origin
  } catch {
    return false
  }
}

module.exports = { MAX, clean, load, label, iconAddresses, sameSite, save: bookmarks.save }
