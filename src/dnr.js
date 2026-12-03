// Chrome's declarativeNetRequest rules, matched by Lit. Electron keeps an
// extension's rules but never applies them once Lit's own request handlers
// are on (it hands every request to those alone), and never loads the
// rulesets a manifest lists, so content blockers such as uBlock Origin Lite
// would block nothing. This is the matching, as Chrome does it: which rule of
// one extension's wins for a request (`evaluate`), and what its redirect or
// header changes come to. Plain JavaScript, tested in test/dnr.test.js;
// src/extension-requests.js keeps each extension's rules and applies them.
//
// A request, as `evaluate` takes it: { url, method, type (a DNR resource
// type), tabId, initiator (an origin, or undefined for one the person
// started), frames (the frames it is made from, nearest first, each { url,
// type, initiator }), responseHeaders (once they are in, { name: [values] }) }.
const { getDomain } = require('tldts-experimental')
const { wildcardMatches, globMatches, regexOf, free } = require('./patterns')

const RESOURCE_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other']
// Electron's names for a request's resource type, as DNR names them.
const TYPE_OF = { mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'csp_report', media: 'media', webSocket: 'websocket', other: 'other' }
const METHODS = ['connect', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'other']
// Of one extension's rules with the same priority, the first kind here wins.
const RANK = { allow: 0, allowAllRequests: 1, block: 2, upgradeScheme: 3, redirect: 4, modifyHeaders: 5 }
const DYNAMIC = '_dynamic'
const SESSION = '_session'
// Chrome's limits, which extensions read from the API's constants.
const LIMITS = {
  GUARANTEED_MINIMUM_STATIC_RULES: 30000,
  MAX_NUMBER_OF_STATIC_RULESETS: 100,
  MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
  MAX_NUMBER_OF_DYNAMIC_RULES: 30000,
  MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 5000,
  MAX_NUMBER_OF_SESSION_RULES: 5000,
  MAX_NUMBER_OF_UNSAFE_SESSION_RULES: 5000,
  MAX_NUMBER_OF_REGEX_RULES: 1000,
  // Static rules all extensions share, beyond each one's guaranteed minimum.
  GLOBAL_STATIC_RULES: 300000,
}
// Request headers an extension may add to rather than set, as in Chrome.
const APPENDABLE = new Set(['accept', 'accept-encoding', 'accept-language', 'access-control-request-headers', 'cache-control', 'connection', 'content-language', 'cookie', 'forwarded', 'if-match', 'if-none-match', 'keep-alive', 'range', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent', 'via', 'want-digest', 'x-forwarded-for'])

const isList = (value) => Array.isArray(value)
const lower = (list) => list.map((item) => String(item).toLowerCase())

// Whether `host` is one of `domains` or under one.
const inDomains = (host, domains) => domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}
// The part of a host its owner registered (news.example.co.uk -> example.co.uk).
const siteOf = (host) => (host && getDomain(host, { allowPrivateDomains: true })) || host

// regexFilter rules match with RE2, as in Chrome (see src/patterns.js), so
// no rule can stall Lit on an address.
// Why RE2 refuses a regular expression, as isRegexSupported says it, or
// null if it takes it.
function regexProblem(source) {
  if (typeof source !== 'string' || !source) return 'syntaxError'
  try {
    free(regexOf(source, true))
  } catch {
    return 'syntaxError'
  }
  return null
}
// Lets go of a ruleset's patterns, once nothing uses it (or a ruleset made
// from it with `without`).
function release(set) {
  for (const rule of set?.all || []) {
    free(rule.regex)
    // Let go, it matches nothing.
    if (rule.regex) rule.released = true
    rule.regex = null
  }
}

// A urlFilter (||ads.example^, |https://*/track, banner) as a matcher over a
// whole address: { test(url) }. Matched without regular expressions (see
// src/patterns.js), as every request is matched against an extension's
// filters, and a page can make its addresses long. `*` is any run of
// characters, and `^` a separator: anything but a letter, digit, _ - . or %,
// or the end of the address.
const separatorOrSame = (wanted, char) => (wanted === '^' ? !/[\w.%-]/.test(char) : wanted === char)
const isSeparator = (wanted) => wanted === '^'
function filterMatcher(filter, caseSensitive) {
  const hostAnchored = filter.startsWith('||')
  const start = hostAnchored ? 2 : filter.startsWith('|') ? 1 : 0
  const endAnchored = filter.length > start && filter.endsWith('|')
  const body = filter.slice(start, endAnchored ? -1 : undefined)
  // Unanchored, it can start or end anywhere.
  const pattern = `${start ? '' : '*'}${caseSensitive ? body : body.toLowerCase()}${endAnchored ? '' : '*'}`
  // A ||filter tries each start in the host, but only the part before its
  // first * depends on which: past that, the earliest start that fits is
  // enough, as the * can take whatever a later one skips. So the address is
  // gone through once however many labels its host has.
  const star = pattern.indexOf('*')
  const head = star === -1 ? pattern : pattern.slice(0, star)
  return {
    test(url) {
      const text = caseSensitive ? url : url.toLowerCase()
      if (!hostAnchored) return wildcardMatches(pattern, text, 0, separatorOrSame, isSeparator)
      let earliest = -1
      for (const start of hostStarts(text)) {
        const end = headEnd(head, text, start)
        // Without a *, the filter must end where the address does.
        if (end !== -1 && (star !== -1 || end === text.length) && (earliest === -1 || end < earliest)) earliest = end
      }
      if (earliest === -1) return false
      return star === -1 || wildcardMatches(pattern.slice(star), text, earliest, separatorOrSame, isSeparator)
    },
  }
}
// Where in `text` a filter's part without * ends when it matches at `start`,
// or -1 if it doesn't. A separator can match the end of the address.
function headEnd(head, text, start) {
  for (let i = 0; i < head.length; i++) {
    if (start + i >= text.length) return [...head.slice(i)].every(isSeparator) ? text.length : -1
    if (!separatorOrSame(head[i], text[start + i])) return -1
  }
  return start + head.length
}
// Where a ||filter can start in an address: at the start of its host, or of
// any label in it, after the scheme and any user name and password. As in
// the address's own terms, scheme://user:password@host.
function hostStarts(url) {
  const scheme = /^[a-z][a-z0-9+.-]*:/.exec(url)
  if (!scheme) return []
  const afterScheme = scheme[0].length
  const bases = url.startsWith('//', afterScheme) ? [afterScheme, afterScheme + 2] : [afterScheme]
  const starts = new Set()
  for (const base of bases) {
    const user = /^[^/?#@]*@/.exec(url.slice(base))
    for (const host of user ? [base, base + user[0].length] : [base]) {
      starts.add(host)
      for (let at = host; at < url.length && !'/?#:'.includes(url[at]); at++) if (url[at] === '.') starts.add(at + 1)
    }
  }
  return [...starts]
}

// The words of a urlFilter that any address it matches has whole (bounded
// on both sides by something other than a letter or digit), for the index.
function filterTokens(filter) {
  const text = filter.toLowerCase()
  const start = text.startsWith('||') ? 2 : text.startsWith('|') ? 1 : 0
  const end = text.length > start && text.endsWith('|') ? text.length - 1 : text.length
  const tokens = []
  for (const match of text.slice(0, end).matchAll(/[a-z0-9%]+/g)) {
    const from = match.index
    const to = from + match[0].length
    if (from < start) continue
    const leftBound = from === start ? start > 0 : text[from - 1] !== '*'
    const rightBound = to === end ? end < text.length : text[to] !== '*'
    if (leftBound && rightBound) tokens.push(match[0])
  }
  return tokens
}
// An address's words, as filterTokens finds them.
const urlTokens = (url) => url.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean)

// Checks a rule as Chrome does when it is added, and makes it ready to
// match: throws an Error saying what is wrong with it.
function compile(rule, rulesetId) {
  const fail = (what) => { throw new Error(`Rule with id ${rule?.id} ${what}.`) }
  if (!rule || typeof rule !== 'object') throw new Error('A rule must be an object.')
  if (!Number.isInteger(rule.id) || rule.id < 1) fail('must have an integer id of at least 1')
  if (rule.priority !== undefined && (!Number.isInteger(rule.priority) || rule.priority < 1)) fail('must have a priority of at least 1')
  const action = rule.action
  if (!action || !Object.hasOwn(RANK, action.type)) fail('has an invalid action type')
  const condition = rule.condition && typeof rule.condition === 'object' ? rule.condition : fail('has no condition')
  const { urlFilter, regexFilter } = condition
  if (urlFilter !== undefined && regexFilter !== undefined) fail('specifies both "condition.urlFilter" and "condition.regexFilter"')
  if (urlFilter !== undefined && (typeof urlFilter !== 'string' || !urlFilter || /[^\x00-\x7f]/.test(urlFilter) || urlFilter.startsWith('||*'))) fail('has an invalid "condition.urlFilter"')
  if (regexFilter !== undefined && regexProblem(regexFilter)) fail('specifies an invalid regular expression')
  for (const key of ['requestDomains', 'initiatorDomains', 'resourceTypes', 'requestMethods', 'tabIds']) {
    if (condition[key] !== undefined && (!isList(condition[key]) || !condition[key].length)) fail(`has an empty "condition.${key}" list`)
  }
  for (const key of ['excludedRequestDomains', 'excludedInitiatorDomains', 'excludedResourceTypes', 'excludedRequestMethods', 'excludedTabIds', 'responseHeaders', 'excludedResponseHeaders', 'domains', 'excludedDomains']) {
    if (condition[key] !== undefined && !isList(condition[key])) fail(`has an invalid "condition.${key}"`)
  }
  for (const key of ['resourceTypes', 'excludedResourceTypes']) {
    if ((condition[key] || []).some((type) => !RESOURCE_TYPES.includes(type))) fail(`has an invalid "condition.${key}"`)
  }
  for (const key of ['requestMethods', 'excludedRequestMethods']) {
    if ((condition[key] || []).some((method) => !METHODS.includes(method))) fail(`has an invalid "condition.${key}"`)
  }
  if (condition.domainType !== undefined && !['firstParty', 'thirdParty'].includes(condition.domainType)) fail('has an invalid "condition.domainType"')
  // Which types it applies to: those listed, else all but main_frame.
  const types = new Set(condition.resourceTypes || RESOURCE_TYPES.filter((type) => type !== 'main_frame' || condition.excludedResourceTypes))
  for (const type of condition.excludedResourceTypes || []) types.delete(type)
  if (!types.size) fail('applies to no resource types')
  if (action.type === 'allowAllRequests' && [...types].some((type) => type !== 'main_frame' && type !== 'sub_frame')) fail('with action "allowAllRequests" may only apply to "main_frame" and "sub_frame"')
  if (action.type === 'redirect') {
    const redirect = action.redirect
    if (!redirect || typeof redirect !== 'object') fail('does not specify the value for "action.redirect" key')
    if (redirect.url !== undefined && !/^[a-z][a-z0-9+.-]*:/i.test(redirect.url)) fail('specifies an invalid redirect url')
    if (redirect.extensionPath !== undefined && (typeof redirect.extensionPath !== 'string' || !redirect.extensionPath.startsWith('/'))) fail('specifies an "action.redirect.extensionPath" that doesn\'t start with "/"')
    if (redirect.regexSubstitution !== undefined && regexFilter === undefined) fail('specifies "action.redirect.regexSubstitution" without "condition.regexFilter"')
    if (![redirect.url, redirect.extensionPath, redirect.transform, redirect.regexSubstitution].some((value) => value !== undefined)) fail('does not specify where to redirect')
  }
  if (action.type === 'modifyHeaders') {
    const changes = [...(action.requestHeaders || []), ...(action.responseHeaders || [])]
    if (!changes.length) fail('with action "modifyHeaders" changes no headers')
    for (const change of changes) {
      if (!change || typeof change.header !== 'string' || !change.header || !['append', 'set', 'remove'].includes(change.operation)) fail('has an invalid header change')
      if (change.operation === 'remove' ? change.value !== undefined : typeof change.value !== 'string') fail(`has an invalid value for header "${change.header}"`)
    }
    for (const change of action.requestHeaders || []) {
      if (change.operation === 'append' && !APPENDABLE.has(change.header.toLowerCase())) fail(`may not append to request header "${change.header}"`)
    }
  }
  const caseSensitive = condition.isUrlFilterCaseSensitive === true
  // Old names for requestDomains' initiator counterparts.
  const initiatorDomains = condition.initiatorDomains || condition.domains
  const excludedInitiatorDomains = condition.excludedInitiatorDomains || condition.excludedDomains
  const headerConditions = (list) => (list ? list.map((each) => ({
    header: String(each.header).toLowerCase(),
    values: each.values ? each.values.map(String) : null,
    excludedValues: each.excludedValues ? each.excludedValues.map(String) : null,
  })) : null)
  return {
    id: rule.id,
    priority: rule.priority ?? 1,
    rulesetId,
    action,
    type: action.type,
    rank: RANK[action.type],
    rule,
    urlFilter: urlFilter ?? null,
    caseSensitive,
    regex: regexFilter !== undefined ? regexOf(regexFilter, caseSensitive) : null,
    matcher: null,
    types,
    requestDomains: condition.requestDomains ? lower(condition.requestDomains) : null,
    excludedRequestDomains: condition.excludedRequestDomains?.length ? lower(condition.excludedRequestDomains) : null,
    initiatorDomains: initiatorDomains ? lower(initiatorDomains) : null,
    excludedInitiatorDomains: excludedInitiatorDomains?.length ? lower(excludedInitiatorDomains) : null,
    methods: condition.requestMethods ? new Set(condition.requestMethods) : null,
    excludedMethods: condition.excludedRequestMethods?.length ? new Set(condition.excludedRequestMethods) : null,
    tabIds: condition.tabIds ? new Set(condition.tabIds) : null,
    excludedTabIds: condition.excludedTabIds?.length ? new Set(condition.excludedTabIds) : null,
    domainType: condition.domainType || null,
    responseHeaders: headerConditions(condition.responseHeaders),
    excludedResponseHeaders: headerConditions(condition.excludedResponseHeaders),
    seen: 0,
  }
}

// Rules ready to match quickly: each under the rarest word every address it
// matches has (from its urlFilter, else a domain it is limited to), or with
// those every request is checked against when it has none.
class Ruleset {
  constructor(id, rules, all = rules) {
    this.id = id
    this.rules = rules
    // Every rule, with those disabled (see without) too.
    this.all = all
    // Whether any rule waits for response headers.
    this.late = rules.some((rule) => rule.responseHeaders || rule.excludedResponseHeaders)
    this.byToken = new Map()
    this.generic = []
    const candidates = rules.map((rule) => {
      if (rule.urlFilter) {
        const tokens = filterTokens(rule.urlFilter)
        if (tokens.length) return [tokens]
      }
      // Limited to domains: a word of each, as the rule sits under all of them.
      if (rule.requestDomains) return rule.requestDomains.map((domain) => urlTokens(domain))
      return null
    })
    const counts = new Map()
    for (const sets of candidates) for (const tokens of sets || []) for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1)
    const rarest = (tokens) => tokens.reduce((best, token) => (!best || counts.get(token) < counts.get(best) || (counts.get(token) === counts.get(best) && token.length > best.length) ? token : best), null)
    rules.forEach((rule, i) => {
      const sets = candidates[i]
      if (!sets || sets.some((tokens) => !tokens.length)) return this.generic.push(rule)
      for (const token of new Set(sets.map(rarest))) {
        if (!this.byToken.has(token)) this.byToken.set(token, [])
        this.byToken.get(token).push(rule)
      }
    })
  }

  get size() {
    return this.rules.length
  }

  // The ruleset less the rules whose ids are in `ids` (a Set), as
  // updateStaticRules disables them.
  without(ids) {
    return new Ruleset(this.id, this.all.filter((rule) => !ids.has(rule.id)), this.all)
  }

  // Each rule that might match an address with these words, once.
  *candidates(tokens, stamp) {
    for (const rule of this.generic) yield rule
    for (const token of tokens) {
      const rules = this.byToken.get(token)
      if (!rules) continue
      for (const rule of rules) {
        if (rule.seen === stamp) continue
        rule.seen = stamp
        yield rule
      }
    }
  }
}

// Makes a ruleset of `rules`. Static rulesets drop the rules Chrome would
// refuse (`strict` false), as it does; dynamic and session rules are all
// checked first, and one bad rule refuses them all.
function ruleset(id, rules, { strict = true } = {}) {
  const compiled = []
  const ids = new Set()
  for (const rule of Array.isArray(rules) ? rules : []) {
    try {
      if (ids.has(rule?.id)) throw new Error(`Rule with id ${rule.id} is used more than once.`)
      compiled.push(compile(rule, id))
      ids.add(rule.id)
    } catch (error) {
      if (!strict) continue
      release({ all: compiled })
      throw error
    }
  }
  return new Ruleset(id, compiled)
}

// Whether a response header list ({ name: [values] }) passes a rule's
// header conditions. Values match case-insensitively, with * and ?.
function headersMatch(rule, headers) {
  if (!rule.responseHeaders && !rule.excludedResponseHeaders) return true
  if (!headers) return false
  const named = new Map()
  for (const [name, values] of Object.entries(headers)) {
    const key = name.toLowerCase()
    named.set(key, [...(named.get(key) || []), ...[values].flat().map(String)])
  }
  const glob = (pattern, value) => globMatches(pattern, value, { anyOne: true, ignoreCase: true })
  const passes = ({ header, values, excludedValues }) => {
    const found = named.get(header)
    if (!found) return false
    if (excludedValues && found.some((value) => excludedValues.some((pattern) => glob(pattern, value)))) return false
    return !values || found.some((value) => values.some((pattern) => glob(pattern, value)))
  }
  if (rule.responseHeaders && !rule.responseHeaders.some(passes)) return false
  return !rule.excludedResponseHeaders?.some(passes)
}

// Whether a rule's condition holds for a request (see the top). `facts`
// holds what is worked out once per request: { host, initiatorHost, url
// lowercased }.
function holds(rule, request, facts) {
  if (!rule.types.has(request.type)) return false
  const method = METHODS.includes(request.method) ? request.method : 'other'
  if (rule.methods && !rule.methods.has(method)) return false
  if (rule.excludedMethods?.has(method)) return false
  if (rule.tabIds && !rule.tabIds.has(request.tabId)) return false
  if (rule.excludedTabIds?.has(request.tabId)) return false
  if (rule.requestDomains && !inDomains(facts.host, rule.requestDomains)) return false
  if (rule.excludedRequestDomains && inDomains(facts.host, rule.excludedRequestDomains)) return false
  if (rule.initiatorDomains && !(facts.initiatorHost && inDomains(facts.initiatorHost, rule.initiatorDomains))) return false
  if (rule.excludedInitiatorDomains && facts.initiatorHost && inDomains(facts.initiatorHost, rule.excludedInitiatorDomains)) return false
  if (rule.domainType) {
    // A request with no initiator is the page's own.
    const third = Boolean(facts.initiatorHost) && siteOf(facts.host) !== siteOf(facts.initiatorHost)
    if ((rule.domainType === 'thirdParty') !== third) return false
  }
  if (rule.urlFilter !== null) {
    rule.matcher ||= filterMatcher(rule.urlFilter, rule.caseSensitive)
    if (!rule.matcher.test(request.url)) return false
  }
  if (rule.released || (rule.regex && !rule.regex.test(request.url))) return false
  if (rule.type === 'upgradeScheme' && !/^(http|ws):/i.test(request.url)) return false
  return true
}

let stamps = 0
// Facts about a request every rule's check uses.
function factsOf(request) {
  const initiatorHost = request.initiator ? hostOf(request.initiator) : ''
  return { host: hostOf(request.url), initiatorHost, tokens: urlTokens(request.url) }
}

// Every rule of `rulesets` that matches the request, of the kinds `wanted`
// says (a function of the rule; all if not given). Rules limited by response
// headers match only once those are in (`request.responseHeaders`).
function matching(rulesets, request, wanted = () => true) {
  const facts = factsOf(request)
  const found = []
  for (const set of rulesets) {
    const stamp = ++stamps
    for (const rule of set.candidates(facts.tokens, stamp)) {
      if (!wanted(rule)) continue
      if ((rule.responseHeaders || rule.excludedResponseHeaders) && !headersMatch(rule, request.responseHeaders)) continue
      if (holds(rule, request, facts)) found.push(rule)
    }
  }
  return found
}
// Of matching rules, the one that wins: highest priority, then by kind.
const winner = (rules) => rules.reduce((best, rule) => (!best || rule.priority > best.priority || (rule.priority === best.priority && rule.rank < best.rank) ? rule : best), null)

// What one extension's rules (`rulesets`, its enabled static rulesets and
// its dynamic and session ones) do with a request: { rule, the one that
// decides (or null), allowed (the priority up to which an allow rule, here
// or in a frame it is made from, lets it through; 0 if none), headers (its
// modifyHeaders rules that apply, highest priority first) }. With
// `responseHeaders` in the request, only what can change once they are in.
// Rules `usable` refuses (those the extension lacks the site for) count as
// not there, so they can't outrank one it may apply.
function evaluate(rulesets, request, usable = () => true) {
  const late = Boolean(request.responseHeaders)
  // A frame allowed with allowAllRequests allows what it loads, as far as
  // the rule's priority goes.
  let allowed = 0
  for (const frame of request.frames || []) {
    const rule = winner(matching(rulesets, { ...frame, method: 'get', tabId: request.tabId }, (each) => (each.type === 'allowAllRequests' || each.type === 'allow') && usable(each)))
    if (rule?.type === 'allowAllRequests') allowed = Math.max(allowed, rule.priority)
  }
  const rules = matching(rulesets, request, usable)
  const deciding = rules.filter((rule) => rule.type !== 'modifyHeaders' && (!late || rule.responseHeaders || rule.excludedResponseHeaders || rule.rank <= RANK.allowAllRequests))
  let rule = winner(deciding)
  if (rule && rule.priority <= allowed && rule.rank > RANK.allowAllRequests) rule = null
  if (rule && rule.rank <= RANK.allowAllRequests) allowed = Math.max(allowed, rule.priority)
  const headers = rules.filter((each) => each.type === 'modifyHeaders' && each.priority > allowed).sort((a, b) => b.priority - a.priority)
  return { rule, allowed, headers }
}

// Where a redirect rule sends `url`, or null if nowhere new.
function redirectTarget(rule, url, extensionId) {
  const redirect = rule.action.redirect
  let target = null
  if (redirect.url !== undefined) target = redirect.url
  else if (redirect.extensionPath !== undefined) target = `chrome-extension://${extensionId}${redirect.extensionPath}`
  else if (redirect.regexSubstitution !== undefined) {
    const found = rule.regex.exec(url)
    if (!found) return null
    const replaced = redirect.regexSubstitution.replace(/\\(\d)|\\\\/g, (whole, group) => (group === undefined ? '\\' : found[Number(group)] ?? ''))
    target = url.slice(0, found.index) + replaced + url.slice(found.index + found[0].length)
  } else if (redirect.transform) target = transform(url, redirect.transform)
  return target && target !== url ? target : null
}

// An address with a redirect's transform applied: its scheme, host, port,
// path, query (whole, or parameters taken out, added or replaced),
// fragment, username and password.
function transform(url, change) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (change.scheme) parsed.protocol = `${change.scheme}:`
  if (change.host !== undefined) parsed.hostname = change.host
  if (change.port !== undefined) parsed.port = change.port
  if (change.path !== undefined) parsed.pathname = change.path
  if (change.query !== undefined) parsed.search = change.query
  else if (change.queryTransform) {
    const { removeParams = [], addOrReplaceParams = [] } = change.queryTransform
    // Kept in their order, as text, so what is left alone stays as it was.
    let params = parsed.search.replace(/^\?/, '').split('&').filter(Boolean).map((pair) => {
      const at = pair.indexOf('=')
      return at < 0 ? [pair, null] : [pair.slice(0, at), pair.slice(at + 1)]
    })
    const name = (raw) => {
      try {
        return decodeURIComponent(raw.replace(/\+/g, ' '))
      } catch {
        return raw
      }
    }
    params = params.filter(([key]) => !removeParams.includes(name(key)))
    const replaced = new Set()
    for (const { key, value, replaceOnly } of addOrReplaceParams) {
      const at = params.findIndex(([each], i) => name(each) === key && !replaced.has(i))
      if (at >= 0) {
        params[at] = [params[at][0], encodeURIComponent(value)]
        replaced.add(at)
      } else if (!replaceOnly) {
        params.push([encodeURIComponent(key), encodeURIComponent(value)])
        replaced.add(params.length - 1)
      }
    }
    parsed.search = params.length ? `?${params.map(([key, value]) => (value === null ? key : `${key}=${value}`)).join('&')}` : ''
  }
  if (change.fragment !== undefined) parsed.hash = change.fragment
  if (change.username !== undefined) parsed.username = change.username
  if (change.password !== undefined) parsed.password = change.password
  return parsed.href
}

// Applies modifyHeaders rules, in the order given (each extension's
// highest priority first, the extension added last first), to headers
// ({ name: value } for a request's, { name: [values] } for a response's).
// The first rule to set or remove a header has the last word on it; one
// that appends lets later ones append too. Answers the headers changed, or
// null if none were, and the rules that changed something.
function applyHeaders(rules, headers, which) {
  const result = { ...headers }
  const key = (name) => Object.keys(result).find((each) => each.toLowerCase() === name.toLowerCase())
  const owner = new Map()
  const used = []
  for (const rule of rules) {
    let changed = false
    for (const { header, operation, value } of rule.action[which] || []) {
      const name = header.toLowerCase()
      const before = owner.get(name)
      if (before && (before !== 'append' || operation !== 'append')) continue
      owner.set(name, operation)
      const existing = key(header)
      if (operation === 'remove') {
        if (existing) delete result[existing]
      } else if (operation === 'set') {
        if (existing) delete result[existing]
        result[header] = which === 'responseHeaders' ? [value] : value
      } else if (which === 'responseHeaders') {
        result[existing || header] = [...(existing ? [result[existing]].flat() : []), value]
      } else {
        result[existing || header] = existing ? `${result[existing]}${name === 'cookie' ? '; ' : ', '}${value}` : value
      }
      changed = true
    }
    if (changed) used.push(rule)
  }
  return { headers: used.length ? result : null, used }
}

module.exports = { RESOURCE_TYPES, TYPE_OF, DYNAMIC, SESSION, LIMITS, regexProblem, release, compile, ruleset, evaluate, redirectTarget, applyHeaders, filterTokens, siteOf }
