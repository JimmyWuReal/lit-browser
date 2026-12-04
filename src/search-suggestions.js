// Search suggestions for the address bar, from the chosen search engine:
// what to ask (suggestionsUrl), whether to ask at all (wanted), and the
// searches its answer holds (parse). Every engine answers in the OpenSearch
// suggestions format, [typed, [suggestion, ...], ...]. Plain Node, so it is
// tested in test/search-suggestions.test.js; main does the fetching.
const { engineOf, isAddress } = require('./url')

// How many searches the list shows at most, after bookmarks and history.
const LIMIT = 4

const suggestionsUrl = (text, engine) => `${engineOf(engine).suggest}${encodeURIComponent(text.trim().toWellFormed())}`

// What starts like an address, even one that would not open as one
// (example.com?token=1, localhost:3000#a, me@example.com, a scheme): a
// host and then a port, path, query or fragment, or nothing more.
const ADDRESS_LIKE = /^(?:[a-z][\w+.-]*:\S|(?:[^\s/?#@]+@)?(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[^\s/?#@:]+\.[a-z]{2,})(?:[:/?#]|$))/i

// Only words: an address being typed, which can hold a token or a private
// host, is not sent to the engine.
const wanted = (text) => typeof text === 'string' && text.trim() !== '' && !isAddress(text) && !ADDRESS_LIKE.test(text.trim())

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
