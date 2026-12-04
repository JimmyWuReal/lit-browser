const test = require('node:test')
const assert = require('node:assert/strict')
const { createPermissionRequests, siteFor } = require('../src/permission-requests')

// Stand-ins for a page and the windows that ask on its tab: just what the
// handlers use.
const SITE = 'https://meet.example'
const fakePage = (url = `${SITE}/room`) => ({
  getURL: () => url,
  isDestroyed: () => false,
  mainFrame: { origin: SITE, frameTreeNodeId: 1, framesInSubtree: [] },
})
// A window holding `tabs`, which records what it was asked; `takes` says
// whether it puts up the prompt.
function fakeWindow(tabs, { takes = true, agentPages = [] } = {}) {
  const asked = []
  return {
    asked,
    hasTab: (page) => tabs.includes(page),
    isAgentPage: (page) => agentPages.includes(page),
    startedByFrame: () => false,
    askPermission: (page, site, kinds, callback) => {
      if (!takes || !tabs.includes(page)) return false
      asked.push({ site, kinds, callback })
      return true
    },
    askShare: () => false,
  }
}
const storeOf = (entries = []) => ({ sites: new Map(entries) })
const answer = () => {
  const answers = []
  return { answers, callback: (allowed) => answers.push(allowed) }
}

test('siteFor takes only the origin of the page in the address bar', () => {
  const page = fakePage()
  assert.equal(siteFor(page, `${SITE}/room`), SITE)
  assert.equal(siteFor(page, 'https://ads.example/frame'), null)
  assert.equal(siteFor(null, 'https://worker.example/sw.js'), 'https://worker.example')
  assert.equal(siteFor(page, `${SITE}/x`, 'https://other.example'), null)
})

test('a saved choice answers a request without asking', () => {
  const page = fakePage()
  const win = fakeWindow([page])
  const { onPermissionRequest } = createPermissionRequests({ windows: () => [win] })
  const allowed = answer()
  onPermissionRequest(storeOf([[SITE, { location: 'allow' }]]), page, 'geolocation', allowed.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(allowed.answers, [true])
  const blocked = answer()
  onPermissionRequest(storeOf([[SITE, { location: 'block' }]]), page, 'geolocation', blocked.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(blocked.answers, [false])
  assert.equal(win.asked.length, 0)
})

test('an undecided request asks on the tab, and is refused with no tab to ask', () => {
  const page = fakePage()
  const win = fakeWindow([page])
  const { onPermissionRequest } = createPermissionRequests({ windows: () => [fakeWindow([page], { takes: false }), win] })
  const asked = answer()
  onPermissionRequest(storeOf(), page, 'notifications', asked.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.equal(win.asked.length, 1)
  assert.equal(win.asked[0].site, SITE)
  assert.deepEqual(win.asked[0].kinds, ['notifications'])
  assert.deepEqual(asked.answers, [])

  const orphan = answer()
  createPermissionRequests({ windows: () => [] }).onPermissionRequest(storeOf(), page, 'notifications', orphan.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(orphan.answers, [false])
})

test('a frame is refused what only pages are asked, and permissions Lit leaves alone are allowed', () => {
  const page = fakePage()
  const { onPermissionRequest } = createPermissionRequests({ windows: () => [fakeWindow([page])] })
  const framed = answer()
  onPermissionRequest(storeOf([[SITE, { location: 'allow' }]]), page, 'geolocation', framed.callback, { isMainFrame: false, requestingUrl: `${SITE}/frame` })
  assert.deepEqual(framed.answers, [false])
  const fullscreen = answer()
  onPermissionRequest(storeOf(), page, 'fullscreen', fullscreen.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(fullscreen.answers, [true])
})

test('a page given the camera is remembered as using media', () => {
  const page = fakePage()
  const win = fakeWindow([page])
  const { onPermissionRequest, mediaPages } = createPermissionRequests({ windows: () => [win] })
  const asked = answer()
  onPermissionRequest(storeOf(), page, 'media', asked.callback, { isMainFrame: true, securityOrigin: SITE, mediaTypes: ['video'] })
  assert.equal(mediaPages.has(page), false)
  win.asked[0].callback(true)
  assert.deepEqual(asked.answers, [true])
  assert.equal(mediaPages.has(page), true)
})

test('only a tab may open another app, whatever was saved', () => {
  const page = fakePage()
  const { onPermissionRequest } = createPermissionRequests({ windows: () => [fakeWindow([])] })
  const asked = answer()
  onPermissionRequest(storeOf([[SITE, { 'app:zoommtg': 'allow' }]]), page, 'openExternal', asked.callback, { isMainFrame: true, requestingUrl: `${SITE}/room`, externalURL: 'zoommtg://join' })
  assert.deepEqual(asked.answers, [false])
})

test('checks read as allowed only once the site was allowed', () => {
  const page = fakePage()
  const { onPermissionCheck } = createPermissionRequests({ windows: () => [] })
  const allowed = storeOf([[SITE, { notifications: 'allow' }]])
  assert.equal(onPermissionCheck(storeOf(), page, 'notifications', SITE, { isMainFrame: true }), false)
  assert.equal(onPermissionCheck(allowed, page, 'notifications', SITE, { isMainFrame: true }), true)
  assert.equal(onPermissionCheck(allowed, page, 'notifications', SITE, { isMainFrame: false }), false)
  assert.equal(onPermissionCheck(storeOf(), page, 'fullscreen', SITE, { isMainFrame: true }), true)
})

test('an agent’s tab is refused what Lit guards, whatever the site was allowed', () => {
  const page = fakePage()
  const win = fakeWindow([page], { agentPages: [page] })
  const { onPermissionRequest, onPermissionCheck } = createPermissionRequests({ windows: () => [win] })
  const store = storeOf([[SITE, { clipboard: 'allow', location: 'allow', camera: 'allow', notifications: 'allow' }]])
  for (const permission of ['clipboard-read', 'geolocation', 'notifications', 'display-capture']) {
    const got = answer()
    onPermissionRequest(store, page, permission, got.callback, { isMainFrame: true, requestingUrl: `${SITE}/room`, mediaTypes: [] })
    assert.deepEqual(got.answers, [false], permission)
  }
  const media = answer()
  onPermissionRequest(store, page, 'media', media.callback, { isMainFrame: true, requestingUrl: `${SITE}/room`, mediaTypes: ['video'] })
  assert.deepEqual(media.answers, [false])
  assert.equal(win.asked.length, 0)
  assert.equal(onPermissionCheck(store, page, 'clipboard-read', SITE, { isMainFrame: true }), false)
  assert.equal(onPermissionCheck(store, page, 'notifications', SITE, { isMainFrame: true }), false)
  const write = answer()
  onPermissionRequest(store, page, 'clipboard-sanitized-write', write.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(write.answers, [false])
  // What Lit doesn't guard, it still has.
  const full = answer()
  onPermissionRequest(store, page, 'fullscreen', full.callback, { isMainFrame: true, requestingUrl: `${SITE}/room` })
  assert.deepEqual(full.answers, [true])
  assert.equal(onPermissionCheck(store, page, 'fullscreen', SITE, { isMainFrame: true }), true)
  // The same page, not an agent's, has what the site was allowed.
  const { onPermissionCheck: plainCheck } = createPermissionRequests({ windows: () => [fakeWindow([page])] })
  assert.equal(plainCheck(store, page, 'clipboard-read', SITE, { isMainFrame: true }), true)
})

test('screen capture goes only to the page being granted it', () => {
  const page = fakePage()
  const { onDisplayMedia, grantShare, mediaPages } = createPermissionRequests({ windows: () => [] })
  const frame = { top: { frameTreeNodeId: 1 } }
  const outside = []
  onDisplayMedia({ frame, securityOrigin: SITE }, (streams) => outside.push(streams))
  assert.deepEqual(outside, [null])

  const streams = { video: { id: 'screen:1' } }
  const given = []
  grantShare(page, SITE, (allowed) => {
    assert.equal(allowed, true)
    onDisplayMedia({ frame: { top: { frameTreeNodeId: 2 } }, securityOrigin: SITE }, (each) => given.push(each))
    onDisplayMedia({ frame, securityOrigin: SITE }, (each) => given.push(each))
  }, streams)
  assert.deepEqual(given, [null, streams])
  assert.equal(mediaPages.has(page), true)
})
