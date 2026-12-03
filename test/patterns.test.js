const test = require('node:test')
const assert = require('node:assert/strict')
const { globMatches, regexOf, free } = require('../src/patterns')

test('a glob matches the whole text, * any run of characters', () => {
  assert.equal(globMatches('*/news/*', 'https://a.example/news/1'), true)
  assert.equal(globMatches('*/news/*', 'https://a.example/sport/1'), false)
  assert.equal(globMatches('https://*.example/*', 'https://a.example/'), true)
  // Whole, not a part of it.
  assert.equal(globMatches('news', 'https://a.example/news/1'), false)
  assert.equal(globMatches('a*', 'ba'), false)
  // * can be empty, or everything.
  assert.equal(globMatches('a*b', 'ab'), true)
  assert.equal(globMatches('*', ''), true)
  assert.equal(globMatches('**', 'anything'), true)
  assert.equal(globMatches('', ''), true)
  assert.equal(globMatches('', 'a'), false)
  // Going back to the last * when the rest doesn't fit where it first took.
  assert.equal(globMatches('*ab*ab', 'aabxabab'), true)
  assert.equal(globMatches('*.js', 'a.js.map'), false)
})

test('? is one character with anyOne, else itself; nothing else is special', () => {
  assert.equal(globMatches('a?c', 'abc', { anyOne: true }), true)
  assert.equal(globMatches('a?c', 'ac', { anyOne: true }), false)
  assert.equal(globMatches('a?c', 'abc'), false)
  assert.equal(globMatches('/page?x=*', '/page?x=1'), true)
  assert.equal(globMatches('a.c', 'abc'), false)
  assert.equal(globMatches('[ab]+(c)$^', '[ab]+(c)$^'), true)
})

test('ignoreCase matches by lower case', () => {
  assert.equal(globMatches('TEXT/*', 'text/html', { ignoreCase: true }), true)
  assert.equal(globMatches('TEXT/*', 'text/html'), false)
})

test('a glob made to backtrack is still quick over a long text', () => {
  const started = Date.now()
  assert.equal(globMatches('*a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(5000), { anyOne: true }), false)
  assert.ok(Date.now() - started < 1000)
})

test('regular expressions match with RE2, refusing what it can\'t match without backtracking', () => {
  const regex = regexOf('zip$')
  assert.equal(regex.test('/Downloads/a.zip'), true)
  assert.equal(regex.test('/Downloads/a.ZIP'), false)
  free(regex)
  const anyCase = regexOf('zip$', false)
  assert.equal(anyCase.test('/Downloads/a.ZIP'), true)
  free(anyCase)
  assert.throws(() => regexOf('(a)\\1'))
  assert.throws(() => regexOf('a(?=b)'))
  // What would stall a JavaScript regular expression.
  const started = Date.now()
  const nested = regexOf('(a+)+$')
  assert.equal(nested.test(`${'a'.repeat(5000)}b`), false)
  free(nested)
  assert.ok(Date.now() - started < 1000)
})
