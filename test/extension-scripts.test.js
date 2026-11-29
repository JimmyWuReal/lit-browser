const test = require('node:test')
const assert = require('node:assert/strict')
const { scriptMatches, checkScript } = require('../src/extension-scripts')

const script = (extra) => ({ id: 's', matches: ['https://*.example/*'], js: [{ code: '1' }], ...extra })

test('a user script matches by pattern, less exclusions, within globs', () => {
  assert.equal(scriptMatches(script(), 'https://a.example/page'), true)
  assert.equal(scriptMatches(script(), 'https://example.org/'), false)
  assert.equal(scriptMatches(script({ excludeMatches: ['https://b.example/*'] }), 'https://b.example/x'), false)
  assert.equal(scriptMatches(script({ includeGlobs: ['*/news/*'] }), 'https://a.example/news/1'), true)
  assert.equal(scriptMatches(script({ includeGlobs: ['*/news/*'] }), 'https://a.example/shop'), false)
  assert.equal(scriptMatches(script({ excludeGlobs: ['*?print*'] }), 'https://a.example/x?print=1'), false)
  // Frames in a page only with allFrames.
  assert.equal(scriptMatches(script(), 'https://a.example/', false), false)
  assert.equal(scriptMatches(script({ allFrames: true }), 'https://a.example/', false), true)
})

test('user scripts are checked as Chrome checks them', () => {
  assert.doesNotThrow(() => checkScript(script({ runAt: 'document_start', world: 'MAIN' })))
  assert.throws(() => checkScript(script({ id: '_private' })), /Invalid user script id/)
  assert.throws(() => checkScript(script({ matches: [] })), /at least one match/)
  assert.throws(() => checkScript(script({ js: [{ code: '1', file: 'a.js' }] })), /exactly one/)
  assert.throws(() => checkScript(script({ js: [] })), /at least one js/)
  assert.throws(() => checkScript(script({ runAt: 'whenever' })), /runAt/)
  assert.throws(() => checkScript(script({ world: 'ISOLATED' })), /world/)
  // An update names only what changes.
  assert.doesNotThrow(() => checkScript({ id: 's', runAt: 'document_end' }, { partial: true }))
})
