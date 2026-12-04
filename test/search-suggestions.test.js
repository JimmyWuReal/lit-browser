const test = require('node:test')
const assert = require('node:assert/strict')
const { suggestionsUrl, wanted, parse } = require('../src/search-suggestions')

test('asks the chosen engine, falling back to Google', () => {
  assert.equal(suggestionsUrl(' café au lait ', 'google'), 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=caf%C3%A9%20au%20lait')
  assert.equal(suggestionsUrl('a&b', 'duckduckgo'), 'https://duckduckgo.com/ac/?type=list&q=a%26b')
  assert.equal(suggestionsUrl('lit', 'bing'), 'https://www.bing.com/osjson.aspx?form=OSDJAS&query=lit')
  assert.equal(suggestionsUrl('lit', 'constructor'), 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=lit')
  // Half an emoji becomes U+FFFD instead of throwing.
  assert.equal(suggestionsUrl('hi \uD83D'), 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=hi%20%EF%BF%BD')
})

test('asks only for words, not addresses', () => {
  assert.equal(wanted('lit browser'), true)
  assert.equal(wanted('  '), false)
  assert.equal(wanted('example.com/path'), false)
  assert.equal(wanted('https://example.com'), false)
  assert.equal(wanted('localhost:5173'), false)
  // Nor a word that only looks like one, though it would be searched for.
  for (const text of ['example.com?token=abc', 'localhost:3000?token=abc', 'example.com#a', 'me@example.com', 'me@intranet.corp/x',
    '10.0.0.1?a', 'mailto:me', 'node.js', 'example.com:99999', '[::1]:8080/?token=abc', '例子.台灣/?token=abc', '例子.台灣',
    'intranet/reset?token=abc', 'intranet\\reset', 'page#section'])
    assert.equal(wanted(text), false, text)
  for (const text of ['hello.world tour', 'v1.2', 'e.g. kiwi', '10:30 pm', 'what is node.js', 'c#', 'c++', 'AT&T', 'kiwi'])
    assert.equal(wanted(text), true, text)
})

test('reads the searches from an OpenSearch answer', () => {
  const body = JSON.stringify(['kiwi', ['kiwi', ' Kiwi fruit ', 'kiwi FRUIT', 7, '', 'kiwi bird', 'kiwi tart', 'kiwi jam', 'kiwi pie'], [], {}])
  assert.deepEqual(parse(body, 'Kiwi '), ['Kiwi fruit', 'kiwi bird', 'kiwi tart', 'kiwi jam'])
  assert.deepEqual(parse(body, 'kiwi', 2), ['Kiwi fruit', 'kiwi bird'])
})

test('reads nothing from a malformed answer', () => {
  for (const body of ['', 'nope', 'null', '{}', '["kiwi"]', '["kiwi", "fruit"]']) assert.deepEqual(parse(body, 'kiwi'), [])
})
