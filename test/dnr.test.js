const test = require('node:test')
const assert = require('node:assert/strict')
const { ruleset, compile, evaluate, redirectTarget, applyHeaders, filterTokens, regexProblem } = require('../src/dnr')

const rule = (id, action, condition = {}, priority) => ({ id, ...(priority && { priority }), action: typeof action === 'string' ? { type: action } : action, condition })
const request = (url, extra = {}) => ({ url, method: 'get', type: 'script', tabId: 1, initiator: 'https://news.example', ...extra })
// The id of the rule that decides, or null.
const decides = (rules, req) => evaluate([ruleset('r', rules)], req).rule?.id ?? null

test('urlFilter anchors, wildcards and separators match as in Chrome', () => {
  const rules = [rule(1, 'block', { urlFilter: '||ads.example^' })]
  assert.equal(decides(rules, request('https://ads.example/x.js')), 1)
  assert.equal(decides(rules, request('https://cdn.ads.example/x.js')), 1)
  assert.equal(decides(rules, request('https://badads.example/x.js')), null)
  assert.equal(decides(rules, request('https://ads.example.com/x.js')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: '|https://*/track|' })], request('https://a.example/track')), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: '|https://*/track|' })], request('https://a.example/track?x')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'banner' })], request('https://a.example/img/BANNER.png')), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'banner', isUrlFilterCaseSensitive: true })], request('https://a.example/img/BANNER.png')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'ad.js^' })], request('https://a.example/ad.js')), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'ad.js^' })], request('https://a.example/ad.jsx')), null)
})

test('a ||filter starts at the host or a label in it, past a user name and password', () => {
  const rules = [rule(1, 'block', { urlFilter: '||ads.example/*.js|' })]
  assert.equal(decides(rules, request('https://me:pw@cdn.ads.example/a/b.js')), 1)
  assert.equal(decides(rules, request('https://ads.example/a.js?x')), null)
  assert.equal(decides(rules, request('https://a.example/ads.example/a.js')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: '||example^' })], request('https://example:8080/')), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: '||ads' })], request('not an address ads')), null)
})

test('a urlFilter with many wildcards is still quick over a long address', () => {
  const started = Date.now()
  assert.equal(decides([rule(1, 'block', { urlFilter: 'a*a*a*a*a*a*a*a*a*b' })], request(`https://x.example/${'a'.repeat(20000)}`)), null)
  // A host of many labels, each a place a ||filter could start.
  assert.equal(decides([rule(1, 'block', { urlFilter: '||a.*b' })], request(`https://${'a.'.repeat(100000)}example/${'a'.repeat(100000)}`)), null)
  assert.ok(Date.now() - started < 1000)
})

test('filterTokens keeps only words an address the filter matches has whole', () => {
  assert.deepEqual(filterTokens('||ads.example^'), ['ads', 'example'])
  assert.deepEqual(filterTokens('||ads.example'), ['ads'])
  assert.deepEqual(filterTokens('/banner/*.gif'), ['banner'])
  assert.deepEqual(filterTokens('banner'), [])
  assert.deepEqual(filterTokens('|https://x'), ['https'])
})

test('conditions: types, domains, initiators, party, methods, tabs', () => {
  assert.equal(decides([rule(1, 'block', { urlFilter: 'x', resourceTypes: ['image'] })], request('https://a.example/x')), null)
  // Without resourceTypes, all but main_frame.
  assert.equal(decides([rule(1, 'block', { urlFilter: 'x' })], request('https://a.example/x', { type: 'main_frame' })), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'x', excludedResourceTypes: ['script'] })], request('https://a.example/x', { type: 'main_frame' })), 1)
  assert.equal(decides([rule(1, 'block', { requestDomains: ['tracker.example'] })], request('https://cdn.tracker.example/p')), 1)
  assert.equal(decides([rule(1, 'block', { requestDomains: ['tracker.example'], excludedRequestDomains: ['ok.tracker.example'] })], request('https://ok.tracker.example/p')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', initiatorDomains: ['other.example'] })], request('https://x.example/p')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', initiatorDomains: ['news.example'] })], request('https://x.example/p')), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', excludedInitiatorDomains: ['news.example'] })], request('https://x.example/p')), null)
  // A page the person opened has no initiator, so initiatorDomains never match it.
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', initiatorDomains: ['news.example'] })], request('https://x.example/p', { initiator: undefined })), null)
  const third = [rule(1, 'block', { urlFilter: 'p', domainType: 'thirdParty' })]
  assert.equal(decides(third, request('https://cdn.news.example/p')), null)
  assert.equal(decides(third, request('https://other.example/p')), 1)
  assert.equal(decides(third, request('https://other.example/p', { initiator: undefined })), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', requestMethods: ['post'] })], request('https://a.example/p')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', excludedRequestMethods: ['get'] })], request('https://a.example/p', { method: 'post' })), 1)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', tabIds: [2] })], request('https://a.example/p')), null)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p', excludedTabIds: [1] })], request('https://a.example/p')), null)
  assert.equal(decides([rule(1, 'block', { regexFilter: '^https://a\\.example/p\\d+$' })], request('https://a.example/p12')), 1)
})

test('the highest priority wins, then allow, allowAllRequests, block, upgradeScheme, redirect', () => {
  const url = 'http://a.example/p'
  const redirect = { type: 'redirect', redirect: { url: 'https://b.example/' } }
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p' }), rule(2, 'allow', { urlFilter: 'p' })], request(url)), 2)
  assert.equal(decides([rule(1, 'block', { urlFilter: 'p' }, 2), rule(2, 'allow', { urlFilter: 'p' })], request(url)), 1)
  assert.equal(decides([rule(1, redirect, { urlFilter: 'p' }), rule(2, 'upgradeScheme', { urlFilter: 'p' }), rule(3, 'block', { urlFilter: 'p' })], request(url)), 3)
  assert.equal(decides([rule(1, redirect, { urlFilter: 'p' }), rule(2, 'upgradeScheme', { urlFilter: 'p' })], request(url)), 2)
  // upgradeScheme only matches what isn't secure yet.
  assert.equal(decides([rule(2, 'upgradeScheme', { urlFilter: 'p' })], request('https://a.example/p')), null)
})

test('allowAllRequests on a frame lets what it loads through, up to its priority', () => {
  const allowAll = rule(1, 'allowAllRequests', { requestDomains: ['shop.example'], resourceTypes: ['main_frame'] }, 2)
  const frames = [{ url: 'https://shop.example/', type: 'main_frame' }]
  assert.equal(decides([allowAll, rule(2, 'block', { urlFilter: 'ads' })], request('https://cdn.example/ads.js', { frames })), null)
  assert.equal(decides([allowAll, rule(2, 'block', { urlFilter: 'ads' }, 3)], request('https://cdn.example/ads.js', { frames })), 2)
  assert.equal(decides([allowAll, rule(2, 'block', { urlFilter: 'ads' })], request('https://cdn.example/ads.js', { frames: [{ url: 'https://other.example/', type: 'main_frame' }] })), 2)
  assert.throws(() => compile(rule(1, 'allowAllRequests', { urlFilter: 'x' })), /may only apply/)
})

test('modifyHeaders rules apply above the priority any allow reached, highest first', () => {
  const set = (id, value, priority) => rule(id, { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Test', operation: 'set', value }] }, { urlFilter: 'p' }, priority)
  const result = evaluate([ruleset('r', [set(1, 'low', 1), set(2, 'high', 3), rule(3, 'allow', { urlFilter: 'p' }, 2)])], request('https://a.example/p'))
  assert.equal(result.rule.id, 3)
  assert.deepEqual(result.headers.map(({ id }) => id), [2])
  const { headers } = applyHeaders(evaluate([ruleset('r', [set(1, 'low', 1), set(2, 'high', 3)])], request('https://a.example/p')).headers, { 'x-test': 'old', Accept: '*/*' }, 'requestHeaders')
  assert.deepEqual(headers, { Accept: '*/*', 'X-Test': 'high' })
})

test('applyHeaders: set and remove have the last word, appends add up', () => {
  const change = (id, which, header, operation, value) => compile(rule(id, { type: 'modifyHeaders', [which]: [{ header, operation, ...(value !== undefined && { value }) }] }))
  const response = applyHeaders([
    change(1, 'responseHeaders', 'set-cookie', 'remove'),
    change(2, 'responseHeaders', 'Set-Cookie', 'append', 'a=1'),
    change(3, 'responseHeaders', 'X-Frame', 'append', 'a'),
    change(4, 'responseHeaders', 'x-frame', 'append', 'b'),
  ], { 'Set-Cookie': ['s=1'], 'Content-Type': ['text/html'] }, 'responseHeaders')
  assert.deepEqual(response.headers, { 'Content-Type': ['text/html'], 'X-Frame': ['a', 'b'] })
  assert.deepEqual(response.used.map(({ id }) => id), [1, 3, 4])
  assert.deepEqual(applyHeaders([change(1, 'requestHeaders', 'Cookie', 'append', 'b=2')], { cookie: 'a=1' }, 'requestHeaders').headers, { cookie: 'a=1; b=2' })
  assert.equal(applyHeaders([change(1, 'responseHeaders', 'x', 'set', 'y')], {}, 'requestHeaders').headers, null)
  assert.throws(() => change(1, 'requestHeaders', 'X-Custom', 'append', 'v'), /may not append/)
})

test('redirects: a url, an extension path, a regex substitution, a transform', () => {
  const target = (redirect, url, condition = { urlFilter: 'x' }) => redirectTarget(compile(rule(1, { type: 'redirect', redirect }, condition)), url, 'ext')
  assert.equal(target({ url: 'https://b.example/' }, 'https://a.example/x'), 'https://b.example/')
  assert.equal(target({ extensionPath: '/web/noop.js' }, 'https://a.example/x'), 'chrome-extension://ext/web/noop.js')
  assert.equal(target({ regexSubstitution: 'https://\\1.example/\\2' }, 'https://a.example/go?to=bar/baz', { regexFilter: '^https://a\\.example/go\\?to=(\\w+)/(\\w+)' }), 'https://bar.example/baz')
  assert.equal(target({ transform: { scheme: 'https', queryTransform: { removeParams: ['utm_source'], addOrReplaceParams: [{ key: 'a', value: '9' }, { key: 'new', value: 'v w' }] } } }, 'http://a.example/x?utm_source=s&a=1&keep=%20'),
    'https://a.example/x?a=9&keep=%20&new=v%20w')
  assert.equal(target({ transform: { query: '', fragment: '#top', host: 'c.example' } }, 'https://a.example/x?q=1'), 'https://c.example/x#top')
  // Nowhere new: no redirect.
  assert.equal(target({ url: 'https://a.example/x' }, 'https://a.example/x'), null)
})

test('response header conditions match only once headers are in', () => {
  const rules = [rule(1, 'block', { urlFilter: 'p', responseHeaders: [{ header: 'content-type', values: ['text/*'] }] })]
  assert.equal(decides(rules, request('https://a.example/p')), null)
  assert.equal(decides(rules, request('https://a.example/p', { responseHeaders: { 'Content-Type': ['text/html'] } })), 1)
  assert.equal(decides(rules, request('https://a.example/p', { responseHeaders: { 'Content-Type': ['image/png'] } })), null)
  // Once headers are in, rules decided before don't decide again.
  assert.equal(decides([rule(2, 'block', { urlFilter: 'p' })], request('https://a.example/p', { responseHeaders: {} })), null)
})

test('rulesets refuse bad rules, or for static ones drop them', () => {
  assert.throws(() => ruleset('d', [rule(1, 'block', { urlFilter: 'a' }), rule(1, 'block', { urlFilter: 'b' })]), /more than once/)
  assert.throws(() => ruleset('d', [rule(1, 'teleport', {})]), /invalid action/)
  assert.throws(() => ruleset('d', [rule(1, 'block', { urlFilter: 'a', regexFilter: 'b' })]), /both/)
  assert.throws(() => ruleset('d', [rule(1, 'block', { requestDomains: [] })]), /empty/)
  assert.throws(() => ruleset('d', [rule(1, { type: 'redirect' }, {})]), /action.redirect/)
  assert.equal(ruleset('s', [rule(1, 'block', { urlFilter: 'a' }), rule(2, 'teleport', {})], { strict: false }).size, 1)
  assert.equal(regexProblem('a(?=b)'), 'syntaxError')
  assert.equal(regexProblem('^https?://a+'), null)
})

test('a large ruleset still finds the one rule for an address', () => {
  const rules = Array.from({ length: 50000 }, (_, i) => rule(i + 1, 'block', { urlFilter: `||tracker${i}.example^` }))
  const set = ruleset('big', rules)
  const started = process.hrtime.bigint()
  for (let i = 0; i < 1000; i++) evaluate([set], request(`https://tracker${i * 7}.example/p.js`))
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  assert.equal(evaluate([set], request('https://tracker4242.example/p.js')).rule.id, 4243)
  assert.equal(evaluate([set], request('https://fine.example/p.js')).rule, null)
  assert.ok(ms < 500, `1000 requests took ${ms}ms`)
})

test('rules the extension may not apply don\'t outrank one it may', () => {
  const redirect = rule(1, { type: 'redirect', redirect: { url: 'https://b.example/' } }, { urlFilter: 'p' }, 5)
  const block = rule(2, 'block', { urlFilter: 'p' })
  const set = [ruleset('r', [redirect, block])]
  assert.equal(evaluate(set, request('https://a.example/p')).rule.id, 1)
  assert.equal(evaluate(set, request('https://a.example/p'), (each) => each.type !== 'redirect').rule.id, 2)
})

test('regexFilter matches with RE2, so no pattern can stall on an address', () => {
  const rules = [rule(1, 'block', { regexFilter: '(a+)+$' })]
  const started = Date.now()
  assert.equal(decides(rules, request(`https://a.example/${'a'.repeat(5000)}b`)), null)
  assert.ok(Date.now() - started < 200)
  assert.equal(decides([rule(1, 'block', { regexFilter: '^https://A\\.example/' })], request('https://a.example/x')), 1)
  assert.equal(decides([rule(1, 'block', { regexFilter: '^https://A\\.example/', isUrlFilterCaseSensitive: true })], request('https://a.example/x')), null)
  assert.equal(regexProblem('(?<name>x)\\k<name>'), 'syntaxError')
})
