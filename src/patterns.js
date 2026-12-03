// Patterns extensions write, matched without backtracking. Extensions write
// the patterns and any page can make the text long (its address, a header),
// and both are matched in Lit's main process, where a JavaScript regular
// expression that backtracks would stall every window. Plain Node, so it is
// tested in test/patterns.test.js.
const { RE2 } = require('re2-wasm')

// Whether `pattern` matches all of `text` from `start` on. In the pattern `*`
// matches any run of characters, and every other character one character
// it is `one` with; those `atEnd` says can also match nothing once the text
// has ended. Each `*` takes as little as it can, and a mismatch goes back
// only to the last one, which is enough when every other character matches
// exactly one: it never takes longer than the pattern's length times the
// text's, whatever the pattern.
function wildcardMatches(pattern, text, start, one, atEnd = () => false) {
  let at = 0
  let from = start
  // The last * met, and where in the text it took up to; -1 for none yet.
  let star = -1
  let taken = 0
  while (from < text.length) {
    if (pattern[at] === '*') {
      star = at++
      taken = from
    } else if (at < pattern.length && one(pattern[at], text[from])) {
      at++
      from++
    } else if (star !== -1) {
      // The last * takes one more character, and the rest goes again.
      at = star + 1
      from = ++taken
    } else {
      return false
    }
  }
  while (at < pattern.length && (pattern[at] === '*' || atEnd(pattern[at]))) at++
  return at === pattern.length
}

// Whether a glob matches the whole of `text`: `*` matches any run of
// characters, and, with `anyOne`, `?` any one; everything else matches only
// itself (`ignoreCase` by its lower case).
function globMatches(pattern, text, { anyOne = false, ignoreCase = false } = {}) {
  const glob = ignoreCase ? String(pattern).toLowerCase() : String(pattern)
  const string = ignoreCase ? String(text).toLowerCase() : String(text)
  return wildcardMatches(glob, string, 0, (wanted, char) => wanted === char || (anyOne && wanted === '?'))
}

// A regular expression matched with RE2, as Chrome matches extensions' (with
// Google's own RE2, built for WebAssembly): it takes the same patterns,
// refuses the same (lookaround, backreferences) by throwing, and never
// backtracks. 'u' is required by this build; 'i' unless case matters.
const regexOf = (source, caseSensitive = true) => new RE2(source, caseSensitive ? 'u' : 'iu')
// Its memory isn't JavaScript's, so one no longer used is let go.
const free = (regex) => regex?.wrapper?.delete?.()

module.exports = { wildcardMatches, globMatches, regexOf, free }
