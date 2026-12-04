// Search suggestions for the address bar, from the chosen search engine:
// what to ask (suggestionsUrl), whether to ask at all (wanted), and the
// searches its answer holds (parse). Every engine answers in the OpenSearch
// suggestions format, [typed, [suggestion, ...], ...]. Plain Node, so it is
// tested in test/search-suggestions.test.js; src/suggestion-list.js does
// the fetching.
const { engineOf, isAddress } = require('./url')

// How many searches the list shows at most, after bookmarks and history.
const LIMIT = 4

const suggestionsUrl = (text, engine) => `${engineOf(engine).suggest}${encodeURIComponent(text.trim().toWellFormed())}`

// Only words: an address being typed, which can hold a token or a private
// host, is not sent to the engine. Rather than tell every kind of address
// apart (example.com?token=1, intranet/reset, [::1]:8080, 例子.台灣, me@host),
// a single word is held back when it has an address's punctuation, or ends
// in a dot and letters like a domain. A fragment's # counts, but not a
// trailing one, so c# is still asked about.
function wanted(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (!trimmed || isAddress(trimmed)) return false
  if (/\s/.test(trimmed)) return true
  return !/[/\\?@:[\]]|#./.test(trimmed) && !/\.\p{L}{2,}$/u.test(trimmed)
}

// The searches in an engine's answer `body`, each once (ignoring case),
// without what was typed itself, which the field already searches for.
// Anything malformed gives none.
function parse(body, text, limit = LIMIT) {
  let list
  try { list = JSON.parse(body)?.[1] } catch { return [] }
  if (!Array.isArray(list)) return []
  const seen = new Set([text.trim().toLowerCase()])
  return list
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item && item.length <= 2048 && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()))
    .slice(0, limit)
}

module.exports = { suggestionsUrl, wanted, parse, LIMIT }
