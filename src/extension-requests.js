// What extensions do with a profile's web requests: their
// declarativeNetRequest rules (matched by src/dnr.js) and their
// chrome.webRequest events. Electron would do both itself, but stops as
// soon as Lit has a request handler of its own, which it always has (see
// src/requests.js), and never loads the rulesets a manifest lists. So Lit
// keeps each extension's rules and answers the API's calls (through
// electron-chrome-extensions' router, from src/extension-apis.js in the
// extension), applies them in the profile's request hub after its own
// handlers, and tells extensions of requests as Chrome would.
//
// What it keeps of each extension, in the profile's `Extension Rules`
// folder as <id>.json: its dynamic rules, and which static rulesets and
// rules it turned on or off (for the version that did; an update starts
// from its manifest again, as in Chrome). Session rules last until the
// extension stops.
const fs = require('node:fs')
const path = require('node:path')
const dnr = require('./dnr')
const { matches, rightsOf } = require('./extensions')
const { globMatches } = require('./patterns')
const { requests } = require('./requests')

const RULES_FOLDER = 'Extension Rules'
// How long getMatchedRules remembers a rule matched outside any tab, as Chrome.
const MATCH_MEMORY = 5 * 60 * 1000
// Redirects one request may take from extensions, so two can't bounce it forever.
const MAX_REDIRECTS = 5
const WEB_SCHEMES = /^(https?|wss?):/i
// Headers Chrome shows a webRequest listener only with extraHeaders.
const EXTRA_REQUEST_HEADERS = new Set(['accept-encoding', 'accept-language', 'cookie', 'referer'])
const EXTRA_RESPONSE_HEADERS = new Set(['set-cookie'])
const EVENTS = ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onAuthRequired', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']

// An origin of an address, or undefined for one without (about:blank, data:).
function originOf(url) {
  try {
    const { origin } = new URL(url)
    return origin && origin !== 'null' ? origin : undefined
  } catch {
    return undefined
  }
}
// A frame's own origin, which for about:blank is its parent's.
const frameOrigin = (frame) => (frame.origin && frame.origin !== 'null' ? frame.origin : originOf(frame.url))

// Sets up a profile's: `ses` its session, `router` electron-chrome-extensions'
// router, `folder` the profile's folder, `tabOf(webContents)` its tab as
// extensions know it ({ tabId, windowId }) or null, `setBadge(extension,
// tabId, text)` an action's badge for a tab.
function createExtensionRequests({ ses, router, folder, tabOf, setBadge }) {
  const rightsFor = rightsOf(router)
  const rulesFolder = path.join(folder, RULES_FOLDER)
  // Extension id -> its state while loaded: { extension, ready (a promise
  // until its rules are in), static (ruleset id -> Ruleset, the enabled
  // ones), enabled, disabled (ruleset id -> Set of rule ids), dynamic,
  // session, matched, counts (tab id -> number), showCount }.
  const loaded = new Map()
  // The order extensions are asked, the one added last first, as in Chrome.
  const order = () => [...loaded.values()].reverse()

  // Saving, one write at a time per extension, always the latest state.
  const saving = new Map()
  function save(state) {
    const file = path.join(rulesFolder, `${state.extension.id}.json`)
    const data = JSON.stringify({
      version: state.extension.version,
      enabled: state.enabled ? [...state.enabled] : null,
      disabled: Object.fromEntries([...state.disabled].map(([id, ids]) => [id, [...ids]])),
      dynamic: state.dynamic.all.map((rule) => rule.rule),
    })
    const previous = saving.get(file) || Promise.resolve()
    const next = previous.then(async () => {
      await fs.promises.mkdir(rulesFolder, { recursive: true })
      await fs.promises.writeFile(`${file}.tmp`, data)
      await fs.promises.rename(`${file}.tmp`, file)
    }).catch((error) => console.error('Couldn’t save an extension’s rules:', error.message))
    saving.set(file, next)
    return next
  }

  // The rulesets a manifest lists: [{ id, enabled, path }].
  const resourcesOf = (extension) => {
    const list = extension.manifest.declarative_net_request?.rule_resources
    return Array.isArray(list) ? list.filter((each) => each && typeof each.id === 'string' && typeof each.path === 'string') : []
  }
  async function readRuleset(extension, resource) {
    const file = path.resolve(extension.path, resource.path.replace(/^\//, ''))
    if (!file.startsWith(extension.path + path.sep)) return dnr.ruleset(resource.id, [])
    try {
      return dnr.ruleset(resource.id, JSON.parse(await fs.promises.readFile(file, 'utf8')), { strict: false })
    } catch (error) {
      console.error(`Couldn’t read ruleset ${resource.id} of extension ${extension.id}:`, error.message)
      return dnr.ruleset(resource.id, [])
    }
  }
  // The ruleset as it applies: less the rules turned off in it.
  const applied = (state, set) => (state.disabled.get(set.id)?.size ? set.without(state.disabled.get(set.id)) : set)
  // The static rulesets `ids` names, as a new map: those already in use as
  // they are, the rest read now. Nothing in use changes until the caller
  // puts it in place.
  async function staticFor(state, ids) {
    const next = new Map()
    for (const resource of resourcesOf(state.extension)) {
      if (!ids.has(resource.id)) continue
      next.set(resource.id, state.static.get(resource.id) || applied(state, await readRuleset(state.extension, resource)))
    }
    return next
  }
  // Every ruleset an extension holds, to let go of when it is done with them.
  const releaseAll = (state) => { for (const set of rulesetsOf(state)) dnr.release(set) }
  const enabledIds = (state) => state.enabled || new Set(resourcesOf(state.extension).filter((each) => each.enabled).map((each) => each.id))

  async function load(extension) {
    const state = {
      extension,
      static: new Map(),
      enabled: null,
      disabled: new Map(),
      dynamic: dnr.ruleset(dnr.DYNAMIC, []),
      session: dnr.ruleset(dnr.SESSION, []),
      matched: [],
      counts: new Map(),
      showCount: false,
    }
    loaded.set(extension.id, state)
    state.ready = (async () => {
      let saved = null
      try {
        saved = JSON.parse(await fs.promises.readFile(path.join(rulesFolder, `${extension.id}.json`), 'utf8'))
      } catch {}
      if (saved) {
        try {
          state.dynamic = dnr.ruleset(dnr.DYNAMIC, saved.dynamic, { strict: false })
        } catch {}
        // Which rulesets and rules are on is the version's that chose it.
        if (saved.version === extension.version) {
          const known = new Set(resourcesOf(extension).map((each) => each.id))
          if (Array.isArray(saved.enabled)) state.enabled = new Set(saved.enabled.filter((id) => known.has(id)))
          for (const [id, ids] of Object.entries(saved.disabled || {})) if (known.has(id) && Array.isArray(ids)) state.disabled.set(id, new Set(ids))
        }
      }
      state.static = await staticFor(state, enabledIds(state))
      state.ready = null
    })()
    await state.ready
  }

  ses.extensions.on('extension-loaded', (_event, extension) => {
    if (!hasRules(extension) && !wantsRequests(extension)) return
    load(extension)
    sync()
  })
  ses.extensions.on('extension-unloaded', (_event, extension) => {
    const state = loaded.get(extension.id)
    loaded.delete(extension.id)
    if (state) releaseAll(state)
    activeTabs.delete(extension.id)
    for (const [key, listener] of listeners) if (listener.extensionId === extension.id) listeners.delete(key)
    sync()
  })
  const hasRules = (extension) => ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess'].some((name) => extension.manifest.permissions?.includes(name))
  const wantsRequests = (extension) => extension.manifest.permissions?.includes('webRequest')

  // Each extension's id for this run (chrome.runtime.dynamicId), which its
  // pages tell main (see src/extension-apis.js). A file it lets pages load
  // only by that id (use_dynamic_url) is redirected to by it.
  const dynamicIds = new Map()
  router.handle('lit.dynamicId', (event, dynamicId) => {
    if (typeof dynamicId === 'string' && /^[0-9a-f-]{36}$/i.test(dynamicId)) dynamicIds.set(event.extension.id, dynamicId)
  })
  function hostFor(extension, rule) {
    const file = rule.action.redirect?.extensionPath?.replace(/^\//, '').split(/[?#]/)[0]
    const dynamicId = dynamicIds.get(extension.id)
    if (!file || !dynamicId) return extension.id
    // A resource's glob (* any run), with or without its leading /.
    const glob = (pattern) => globMatches(String(pattern).replace(/^\//, ''), file)
    const entries = Array.isArray(extension.manifest.web_accessible_resources) ? extension.manifest.web_accessible_resources : []
    return entries.some((entry) => entry?.use_dynamic_url && Array.isArray(entry.resources) && entry.resources.some(glob)) ? dynamicId : extension.id
  }

  // The rulesets that apply, enabled static ones and dynamic and session ones.
  const rulesetsOf = (state) => [state.session, state.dynamic, ...state.static.values()]
  // Whether an extension may act on a request: never on another extension's,
  // and only with the site (and its initiator's) unless its rules need none.
  function mayAct(state, request, needsSite) {
    const initiator = request.initiator
    if (initiator?.startsWith('chrome-extension://') && initiator !== `chrome-extension://${state.extension.id}`) return false
    if (!needsSite) return true
    // Where a request came from must be known to show it to one that may
    // only see some sites: one the person started has none.
    if (request.initiatorKnown === false) return false
    const rights = rightsFor(state.extension)
    const reaches = (url) => rights.origins.some((pattern) => matches(pattern, url))
    return reaches(request.url) && (!initiator || initiator.startsWith('chrome-extension://') || reaches(`${initiator}/`))
  }
  // Blocking, allowing and upgrading need no site unless the extension only
  // has declarativeNetRequestWithHostAccess; redirects and headers always do.
  const needsSite = (state, type) => ['redirect', 'modifyHeaders'].includes(type) || !state.extension.manifest.permissions?.includes('declarativeNetRequest')

  // A request as src/dnr.js takes it, from Electron's details.
  // Each tab's page load as it starts: its address and the origin of the
  // frame that started it (null for one the person started), so a page's
  // own load knows where it came from, which its referrer may not say.
  const navigations = new WeakMap()
  const committed = new Map()
  require('electron').app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== ses) return
    contents.on('did-start-navigation', (navigation) => {
      if (!navigation.isMainFrame || navigation.isSameDocument) return
      // A frame started it whose origin can't be read: unknown.
      let initiator = null
      let known = true
      try {
        if (navigation.initiator) {
          initiator = frameOrigin(navigation.initiator) ?? null
          known = Boolean(initiator)
        }
      } catch {
        known = false
      }
      navigations.set(contents, { url: navigation.url, initiator, known })
    })
    // The address each frame's document loaded at, which allowAllRequests
    // rules match (the page may change its address later, with pushState).
    contents.on('did-frame-navigate', (_event, url, _code, _status, _main, processId, routingId) => {
      committed.set(`${processId}:${routingId}`, url)
      if (committed.size > 5000) committed.delete(committed.keys().next().value)
    })
    // A tab that commits a page of another origin takes back activeTab.
    contents.on('did-navigate', (_event, url) => {
      for (const grants of activeTabs.values()) {
        if (grants.has(contents.id) && grants.get(contents.id) !== originOf(url)) grants.delete(contents.id)
      }
    })
  })

  // `before` is what was worked out for the request before a redirect.
  function describe(details, before) {
    const type = dnr.TYPE_OF[details.resourceType] || 'other'
    let frame = null
    try {
      frame = details.frame || null
    } catch {}
    const contents = details.webContents && !details.webContents.isDestroyed() ? details.webContents : null
    const tab = contents ? tabOf(contents) : null
    const frames = []
    let initiator
    // Unknown until something says where it came from.
    let initiatorKnown = false
    let frameId = -1
    let parentFrameId = -1
    // A frame can go as its request is looked at; then it has none.
    try {
      // A frame's own load is made from its parent; anything else from its frame.
      const from = type === 'main_frame' ? null : type === 'sub_frame' ? frame?.parent : frame
      const navigation = type === 'main_frame' && contents ? navigations.get(contents) : null
      if (before) ({ initiator, initiatorKnown } = before)
      else if (navigation?.url === details.url) {
        // Started by a frame of that origin, or by the person (none).
        initiator = navigation.initiator ?? undefined
        initiatorKnown = navigation.known
      } else if (from) {
        initiator = frameOrigin(from)
        initiatorKnown = Boolean(initiator)
      } else {
        // Nothing else says: the referrer, if it has one.
        initiator = originOf(details.referrer)
        initiatorKnown = Boolean(initiator)
      }
      for (let each = from; each; each = each.parent) {
        frames.push({ url: committed.get(`${each.processId}:${each.routingId}`) ?? each.url, type: each.parent ? 'sub_frame' : 'main_frame', initiator: each.parent ? frameOrigin(each.parent) : undefined })
      }
      if (frame) {
        frameId = frame.parent ? frame.frameTreeNodeId : 0
        parentFrameId = frame.parent ? (frame.parent.parent ? frame.parent.frameTreeNodeId : 0) : -1
      }
    } catch {
      frames.length = 0
    }
    return {
      url: details.url,
      method: String(details.method || 'GET').toLowerCase(),
      type,
      tabId: tab ? tab.tabId : -1,
      windowId: tab ? tab.windowId : -1,
      initiator,
      initiatorKnown,
      frames,
      frameId,
      parentFrameId,
    }
  }

  // Tabs each extension was given with activeTab, by extension id: tab id ->
  // the origin its page had then. The grant holds while the tab stays on that
  // origin, whatever else is watching its requests.
  const activeTabs = new Map()
  const tabOrigin = (tabId) => {
    const page = require('electron').webContents.fromId(tabId)
    return page && !page.isDestroyed() && page.session === ses ? originOf(page.getURL()) : undefined
  }
  const hasActiveTab = (extensionId, tabId) => {
    const origin = activeTabs.get(extensionId)?.get(tabId)
    return Boolean(origin) && origin === tabOrigin(tabId)
  }

  // What extensions' rules made of each request, by its id, until it ends.
  const seen = new Map()
  const remember = (id, value) => {
    seen.set(id, value)
    if (seen.size > 5000) seen.delete(seen.keys().next().value)
  }
  function record(state, rule, request) {
    state.matched.push({ rule: { ruleId: rule.id, rulesetId: rule.rulesetId }, tabId: request.tabId, timeStamp: Date.now() })
    if (state.matched.length > 5000) state.matched.splice(0, state.matched.length - 5000)
  }
  // An action count went up for a tab: its badge says so, if the extension asked.
  function count(state, tabId, by = 1) {
    if (tabId < 0) return
    const total = Math.max(0, (state.counts.get(tabId) || 0) + by)
    state.counts.set(tabId, total)
    if (state.showCount) setBadge(state.extension, tabId, total ? String(total) : '')
  }
  // A tab opened a new page: what matched in it before is forgotten.
  function newPage(tabId) {
    for (const state of loaded.values()) {
      state.matched = state.matched.filter((each) => each.tabId !== tabId)
      if (state.counts.has(tabId)) {
        state.counts.delete(tabId)
        if (state.showCount) setBadge(state.extension, tabId, '')
      }
    }
  }

  async function beforeRequest(details) {
    if (!WEB_SCHEMES.test(details.url)) return undefined
    const request = describe(details, seen.get(details.id)?.request)
    if (request.type === 'main_frame' && request.tabId >= 0) newPage(request.tabId)
    const before = seen.get(details.id)
    const results = []
    let blocked = null
    let redirect = null
    for (const state of order()) {
      if (state.ready) await state.ready
      if (!loaded.has(state.extension.id) || !mayAct(state, request, false)) continue
      // Without the site, rules that need it don't count.
      const siteAllowed = mayAct(state, request, true)
      const result = dnr.evaluate(rulesetsOf(state), request, siteAllowed ? undefined : (each) => !needsSite(state, each.type))
      results.push({ state, result })
      const { rule } = result
      if (!rule) continue
      if (rule.type === 'block') blocked ||= { state, rule }
      else if (rule.type === 'redirect' || rule.type === 'upgradeScheme') {
        const target = rule.type === 'redirect' ? dnr.redirectTarget(rule, request.url, hostFor(state.extension, rule)) : request.url.replace(/^http:/i, 'https:').replace(/^ws:/i, 'wss:')
        // Across extensions, an upgrade beats a redirect; among each, the
        // extension added last wins.
        const better = !redirect || (rule.type === 'upgradeScheme' && redirect.rule.type === 'redirect')
        if (target && better && (before?.redirects || 0) < MAX_REDIRECTS) redirect = { state, rule, target }
      } else record(state, rule, request)
    }
    remember(details.id, { request, results, redirects: (before?.redirects || 0) + (redirect && !blocked ? 1 : 0) })
    if (blocked) {
      record(blocked.state, blocked.rule, request)
      count(blocked.state, request.tabId)
      return { cancel: true }
    }
    if (redirect) {
      record(redirect.state, redirect.rule, request)
      count(redirect.state, request.tabId)
      return { redirectURL: redirect.target }
    }
    return undefined
  }

  // The modifyHeaders rules for a request's headers of `which` kind, in the
  // order they apply, each extension's own counted where it changed one.
  // `late` holds what rules decided once response headers came in, by
  // extension state, over what they decided before.
  function changeHeaders(details, which, headers, late = new Map()) {
    const known = seen.get(details.id)
    if (!known) return undefined
    const rules = []
    const owners = new Map()
    for (const { state, result: early } of known.results) {
      const result = late.get(state) || early
      if (!loaded.has(state.extension.id) || !mayAct(state, known.request, true)) continue
      for (const rule of result.headers) {
        if (!rule.action[which]) continue
        rules.push(rule)
        owners.set(rule, state)
      }
    }
    if (!rules.length) return undefined
    const { headers: changed, used } = dnr.applyHeaders(rules, headers, which)
    const counted = new Set()
    for (const rule of used) {
      const state = owners.get(rule)
      record(state, rule, known.request)
      if (!counted.has(state)) count(state, known.request.tabId)
      counted.add(state)
    }
    return changed
  }

  function headersReceived(details) {
    const known = seen.get(details.id)
    if (!known) return undefined
    // Rules that wait for the response's headers decide now: whether it is
    // blocked, and which header changes apply (an allow now can stop them).
    // As before the request went: a block from any extension wins, then an
    // upgrade, then a redirect, the extension added last first.
    const late = new Map()
    let blocked = null
    let redirect = null
    for (const { state } of known.results) {
      if (!loaded.has(state.extension.id) || !rulesetsOf(state).some((set) => set.late)) continue
      const siteAllowed = mayAct(state, known.request, true)
      const result = dnr.evaluate(rulesetsOf(state), { ...known.request, responseHeaders: details.responseHeaders || {} }, siteAllowed ? undefined : (each) => !needsSite(state, each.type))
      late.set(state, result)
      const { rule } = result
      if (rule?.type === 'block') blocked ||= { state, rule }
      // A redirect that waited for the headers sends the response on as one.
      else if ((rule?.type === 'redirect' || rule?.type === 'upgradeScheme') && (rule.responseHeaders || rule.excludedResponseHeaders)) {
        const target = rule.type === 'redirect' ? dnr.redirectTarget(rule, known.request.url, hostFor(state.extension, rule)) : known.request.url.replace(/^http:/i, 'https:').replace(/^ws:/i, 'wss:')
        if (target && (!redirect || (rule.type === 'upgradeScheme' && redirect.rule.type === 'redirect'))) redirect = { state, rule, target }
      }
    }
    for (const decided of [blocked, redirect]) {
      if (!decided) continue
      record(decided.state, decided.rule, known.request)
      count(decided.state, known.request.tabId)
      return decided === blocked ? { cancel: true } : { statusLine: 'HTTP/1.1 307 Internal Redirect', responseHeaders: { Location: [decided.target] } }
    }
    const responseHeaders = changeHeaders(details, 'responseHeaders', details.responseHeaders || {}, late)
    return responseHeaders ? { responseHeaders } : undefined
  }

  // chrome.webRequest: each extension's listeners, by a key the extension
  // gives each one ({ extensionId, event, key, filter, spec, target }).
  const listeners = new Map()
  const watchedTargets = new WeakSet()
  const targetKey = (event) => (event.type === 'frame' ? `frame:${event.sender.id}` : 'worker')
  router.handle('webRequest.addListener', (event, name, key, filter, spec) => {
    const extension = event.extension
    if (!extension.manifest.permissions?.includes('webRequest')) throw new Error('You do not have permission to use webRequest.')
    if (!EVENTS.includes(name)) throw new Error(`No webRequest event ${name}.`)
    // Requests go to a page's top frame (see tell), so only it may listen.
    if (event.type === 'frame' && event.senderFrame !== event.sender.mainFrame) throw new Error('Only an extension page\'s top frame can listen to webRequest.')
    if (!filter || !Array.isArray(filter.urls)) throw new Error('A webRequest listener needs a filter with urls.')
    const id = `${extension.id}|${name}|${key}|${targetKey(event)}`
    if (!listeners.has(id)) {
      const target = event.type === 'frame' ? event.sender : null
      listeners.set(id, { extensionId: extension.id, event: name, key, filter, spec: Array.isArray(spec) ? spec : [], target })
      if (target && !watchedTargets.has(target)) {
        // A page's listeners go with it: when it closes, or another page loads in its place.
        watchedTargets.add(target)
        const drop = () => {
          for (const [each, listener] of listeners) if (listener.target === target) listeners.delete(each)
          sync()
        }
        target.once('destroyed', drop)
        target.on('did-start-navigation', (navigation) => { if (navigation.isMainFrame && !navigation.isSameDocument) drop() })
      }
    }
    sync()
  })
  router.handle('webRequest.removeListener', (event, name, key) => {
    listeners.delete(`${event.extension.id}|${name}|${key}|${targetKey(event)}`)
    sync()
  })
  router.handle('webRequest.handlerBehaviorChanged', () => undefined)

  // A request as chrome.webRequest describes it, for one listener's spec.
  function chromeDetails(name, details, request, spec) {
    const out = {
      requestId: String(details.id),
      url: details.url,
      method: String(details.method || 'GET').toUpperCase(),
      frameId: request.frameId,
      parentFrameId: request.parentFrameId,
      frameType: request.frameId === 0 ? 'outermost_frame' : 'sub_frame',
      documentLifecycle: 'active',
      tabId: request.tabId,
      type: request.type,
      timeStamp: details.timestamp ?? Date.now(),
      ...(request.initiator && { initiator: request.initiator }),
    }
    if (request.frameId < 0) delete out.frameType
    if (details.statusCode !== undefined) out.statusCode = details.statusCode
    if (details.statusLine !== undefined) out.statusLine = details.statusLine
    if (details.ip !== undefined) out.ip = details.ip
    if (details.fromCache !== undefined) out.fromCache = details.fromCache
    if (name === 'onBeforeRedirect') out.redirectUrl = details.redirectURL
    if (name === 'onErrorOccurred') out.error = details.error
    // As in Chrome, some headers only go to listeners that ask for extraHeaders.
    const shown = (hidden) => ([key]) => spec.includes('extraHeaders') || !hidden.has(key.toLowerCase())
    if (spec.includes('requestHeaders') && details.requestHeaders) {
      out.requestHeaders = Object.entries(details.requestHeaders).filter(shown(EXTRA_REQUEST_HEADERS)).map(([key, value]) => ({ name: key, value: String(value) }))
    }
    if (spec.includes('responseHeaders') && details.responseHeaders) {
      out.responseHeaders = Object.entries(details.responseHeaders).filter(shown(EXTRA_RESPONSE_HEADERS)).flatMap(([key, values]) => [values].flat().map((value) => ({ name: key, value: String(value) })))
    }
    return out
  }
  const passes = (filter, request) => filter.urls.some((pattern) => matches(pattern, request.url))
    && (!Array.isArray(filter.types) || filter.types.includes(request.type))
    && (typeof filter.tabId !== 'number' || filter.tabId === request.tabId)
    && (typeof filter.windowId !== 'number' || filter.windowId === request.windowId)
  // Tells each extension listening of a request, as it may see it: only
  // with the webRequest permission and the site (and its initiator's).
  // `request` is what was worked out for this hop, if it is newer than
  // what is kept for the request.
  function tell(name, details, request = seen.get(details.id)?.request || describe(details)) {
    if (!WEB_SCHEMES.test(details.url)) return
    const byTarget = new Map()
    for (const listener of listeners.values()) {
      if (listener.event !== name) continue
      const state = { extension: ses.extensions.getExtension(listener.extensionId) }
      if (!state.extension || !mayAct(state, request, true) || !passes(listener.filter, request)) continue
      // One message per page or worker and options, so each listener gets
      // only the headers its own options show.
      const where = listener.target || listener.extensionId
      const spec = [...new Set(listener.spec)].sort()
      const group = `${typeof where === 'string' ? where : `frame:${where.id}`}|${listener.extensionId}|${spec.join(',')}`
      if (!byTarget.has(group)) byTarget.set(group, { where, keys: [], spec, extensionId: listener.extensionId })
      byTarget.get(group).keys.push(listener.key)
    }
    for (const { where, keys, spec, extensionId } of byTarget.values()) {
      const sent = chromeDetails(name, details, request, spec)
      if (typeof where === 'string') {
        ses.serviceWorkers.startWorkerForScope(`chrome-extension://${where}/`).then((worker) => worker.send('lit-webRequest', name, keys, sent), () => {})
      } else if (!where.isDestroyed() && originOf(where.getURL()) === `chrome-extension://${extensionId}`) where.send('lit-webRequest', name, keys, sent)
    }
  }

  // The request hub hears requests while an extension cares.
  const hub = requests(ses)
  const ended = (details) => { seen.delete(details.id) }
  function sync() {
    const any = loaded.size > 0
    const heard = new Set([...listeners.values()].map((listener) => listener.event))
    const set = (event, handler, on) => hub.set('extensions', event, on ? handler : null, { order: 10, always: true })
    set('onBeforeRequest', async (details) => {
      // Lit's own blocking decided it already: extensions only hear of it.
      // Checked against where it goes now, not the hop before a redirect.
      if (details.decided) return tell('onBeforeRequest', details, describe(details, seen.get(details.id)?.request))
      const answer = await beforeRequest(details)
      // Listeners hear of it even when a rule blocks or redirects it.
      tell('onBeforeRequest', details)
      return answer
    }, any || heard.has('onBeforeRequest'))
    set('onBeforeSendHeaders', (details) => {
      const requestHeaders = changeHeaders(details, 'requestHeaders', details.requestHeaders || {})
      // Listeners see the headers as they go, rules' changes and all.
      tell('onBeforeSendHeaders', requestHeaders ? { ...details, requestHeaders } : details)
      return requestHeaders ? { requestHeaders } : undefined
    }, any || heard.has('onBeforeSendHeaders'))
    set('onHeadersReceived', (details) => {
      const answer = headersReceived(details)
      // Listeners hear of the headers as they came even if a rule now blocks it.
      tell('onHeadersReceived', answer?.responseHeaders && !answer.statusLine ? { ...details, responseHeaders: answer.responseHeaders } : details)
      return answer
    }, any || heard.has('onHeadersReceived'))
    for (const event of ['onSendHeaders', 'onResponseStarted', 'onBeforeRedirect']) set(event, (details) => tell(event, details), heard.has(event))
    for (const event of ['onCompleted', 'onErrorOccurred']) {
      set(event, (details) => {
        tell(event, details)
        ended(details)
      }, any || heard.has(event))
    }
  }
  // Extensions loaded before this was set up (none, as main sets it up first).
  for (const extension of ses.extensions.getAllExtensions()) if (hasRules(extension) || wantsRequests(extension)) load(extension)
  sync()

  // The declarativeNetRequest API, for the extension that calls.
  const stateOf = async (extension) => {
    if (!hasRules(extension)) throw new Error('You do not have permission to use declarativeNetRequest.')
    let state = loaded.get(extension.id)
    if (!state) {
      await load(extension)
      state = loaded.get(extension.id)
    }
    if (state.ready) await state.ready
    return state
  }
  // One call at a time per extension, so an update reads what the one
  // before it left.
  const handle = (name, callback) => router.handle(`declarativeNetRequest.${name}`, async (event, ...args) => {
    const state = await stateOf(event.extension)
    const turn = (state.queue || Promise.resolve()).then(() => callback(state, ...args))
    state.queue = turn.catch(() => {})
    return turn
  })
  // Rules after an update: the ones before, less those removed, plus those
  // added, all checked before any is taken.
  function updated(set, id, { removeRuleIds = [], addRules = [] } = {}, limit) {
    const removing = new Set(Array.isArray(removeRuleIds) ? removeRuleIds : [])
    const kept = set.all.filter((rule) => !removing.has(rule.id)).map((rule) => rule.rule)
    const next = dnr.ruleset(id, [...kept, ...(Array.isArray(addRules) ? addRules : [])])
    if (next.size > limit) throw new Error(`The number of rules exceeds the limit of ${limit}.`)
    if (next.all.filter((rule) => rule.regex).length > dnr.LIMITS.MAX_NUMBER_OF_REGEX_RULES) throw new Error('The number of regex rules exceeds the limit.')
    return next
  }
  const filterIds = (rules, filter) => (Array.isArray(filter?.ruleIds) ? rules.filter((rule) => filter.ruleIds.includes(rule.id)) : rules)
  handle('updateDynamicRules', async (state, options) => {
    const old = state.dynamic
    state.dynamic = updated(old, dnr.DYNAMIC, options, dnr.LIMITS.MAX_NUMBER_OF_DYNAMIC_RULES)
    dnr.release(old)
    await save(state)
  })
  handle('getDynamicRules', (state, filter) => filterIds(state.dynamic.all.map((rule) => rule.rule), filter))
  handle('updateSessionRules', (state, options) => {
    const old = state.session
    state.session = updated(old, dnr.SESSION, options, dnr.LIMITS.MAX_NUMBER_OF_SESSION_RULES)
    dnr.release(old)
  })
  handle('getSessionRules', (state, filter) => filterIds(state.session.all.map((rule) => rule.rule), filter))
  handle('getEnabledRulesets', (state) => [...enabledIds(state)])
  // Static rules in use, by every extension in the profile.
  const staticCount = (state) => [...state.static.values()].reduce((sum, set) => sum + set.all.length, 0)
  // How many static rules an extension may have on: its guaranteed share,
  // and what of the shared pool others don't use.
  function allowance(state) {
    const { GUARANTEED_MINIMUM_STATIC_RULES: own, GLOBAL_STATIC_RULES: shared } = dnr.LIMITS
    const othersShared = [...loaded.values()].filter((each) => each !== state).reduce((sum, each) => sum + Math.max(0, staticCount(each) - own), 0)
    return own + Math.max(0, shared - othersShared)
  }
  handle('getAvailableStaticRuleCount', (state) => Math.max(0, allowance(state) - staticCount(state)))
  handle('updateEnabledRulesets', async (state, { disableRulesetIds = [], enableRulesetIds = [] } = {}) => {
    const known = new Set(resourcesOf(state.extension).map((each) => each.id))
    for (const id of [...disableRulesetIds, ...enableRulesetIds]) if (!known.has(id)) throw new Error(`Invalid ruleset id: ${id}.`)
    const next = new Set(enabledIds(state))
    for (const id of disableRulesetIds) next.delete(id)
    for (const id of enableRulesetIds) next.add(id)
    if (next.size > dnr.LIMITS.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS) throw new Error('The number of enabled static rulesets exceeds the limit.')
    // Read first, then checked against the limit, then switched at once.
    const before = state.static
    const candidate = await staticFor(state, next)
    const count = (sets) => [...sets.values()].reduce((sum, set) => sum + set.all.length, 0)
    const dropped = (from, to) => [...from].filter(([id, set]) => to.get(id) !== set).map(([, set]) => set)
    if (count(candidate) > count(before) && count(candidate) > allowance(state)) {
      for (const set of dropped(candidate, before)) dnr.release(set)
      throw new Error('The number of enabled static rules exceeds the limit.')
    }
    state.static = candidate
    for (const set of dropped(before, candidate)) dnr.release(set)
    state.enabled = next
    await save(state)
  })
  handle('updateStaticRules', async (state, { rulesetId, disableRuleIds = [], enableRuleIds = [] } = {}) => {
    if (!resourcesOf(state.extension).some((each) => each.id === rulesetId)) throw new Error(`Invalid ruleset id: ${rulesetId}.`)
    const ids = new Set(state.disabled.get(rulesetId))
    for (const id of disableRuleIds) ids.add(id)
    for (const id of enableRuleIds) ids.delete(id)
    if (ids.size > 5000) throw new Error('The number of disabled static rules exceeds the limit.')
    state.disabled.set(rulesetId, ids)
    const set = state.static.get(rulesetId)
    if (set) state.static.set(rulesetId, set.without(ids))
    await save(state)
  })
  handle('getDisabledRuleIds', (state, { rulesetId } = {}) => {
    if (!resourcesOf(state.extension).some((each) => each.id === rulesetId)) throw new Error(`Invalid ruleset id: ${rulesetId}.`)
    return [...(state.disabled.get(rulesetId) || [])]
  })
  // With only activeTab, an extension sees what matched in a tab it was
  // given (a click on its button or its shortcut there), until the tab
  // opens another page or closes.
  handle('getMatchedRules', (state, filter = {}) => {
    const permissions = rightsFor(state.extension).permissions
    const given = permissions.includes('activeTab') && Number.isInteger(filter.tabId) && hasActiveTab(state.extension.id, filter.tabId)
    if (!permissions.includes('declarativeNetRequestFeedback') && !given) throw new Error('getMatchedRules needs the declarativeNetRequestFeedback permission, or activeTab for the tab.')
    const now = Date.now()
    state.matched = state.matched.filter((each) => each.tabId >= 0 || now - each.timeStamp < MATCH_MEMORY)
    return {
      rulesMatchedInfo: state.matched.filter((each) => (typeof filter.tabId !== 'number' || each.tabId === filter.tabId) && (typeof filter.minTimeStamp !== 'number' || each.timeStamp >= filter.minTimeStamp)),
    }
  })
  handle('setExtensionActionOptions', (state, { displayActionCountAsBadgeText, tabUpdate } = {}) => {
    if (typeof displayActionCountAsBadgeText === 'boolean') {
      state.showCount = displayActionCountAsBadgeText
      for (const [tabId, total] of state.counts) setBadge(state.extension, tabId, state.showCount && total ? String(total) : '')
    }
    if (tabUpdate && Number.isInteger(tabUpdate.tabId) && Number.isInteger(tabUpdate.increment)) count(state, tabUpdate.tabId, tabUpdate.increment)
  })
  handle('isRegexSupported', (_state, { regex } = {}) => {
    const reason = dnr.regexProblem(regex)
    return reason ? { isSupported: false, reason } : { isSupported: true }
  })
  handle('testMatchOutcome', (state, request = {}) => {
    const { rule, headers } = dnr.evaluate(rulesetsOf(state), {
      url: request.url,
      type: request.type || 'other',
      method: request.method || 'get',
      tabId: request.tabId ?? -1,
      initiator: request.initiator,
      responseHeaders: request.responseHeaders,
    })
    return { matchedRules: [rule, ...headers].filter(Boolean).map((each) => ({ ruleId: each.id, rulesetId: each.rulesetId })) }
  })

  return {
    // A tab closed: what matched in it goes.
    tabClosed(tabId) {
      for (const grants of activeTabs.values()) grants.delete(tabId)
      for (const state of loaded.values()) {
        state.matched = state.matched.filter((each) => each.tabId !== tabId)
        state.counts.delete(tabId)
      }
    },
    // The person used an extension on a tab (activeTab).
    hasActiveTab,
    grantActiveTab(extensionId, tabId) {
      const origin = Number.isInteger(tabId) && tabId >= 0 ? tabOrigin(tabId) : undefined
      if (!origin) return
      if (!activeTabs.has(extensionId)) activeTabs.set(extensionId, new Map())
      activeTabs.get(extensionId).set(tabId, origin)
    },
    // An extension was removed for good: its saved rules go too.
    forget(id) {
      return fs.promises.rm(path.join(rulesFolder, `${id}.json`), { force: true })
    },
  }
}

module.exports = { createExtensionRequests, RULES_FOLDER }
