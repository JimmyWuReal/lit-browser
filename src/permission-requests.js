// Sites asking for what Lit guards (the camera, location, notifications,
// another app, the screen): each session's permission handlers, answered
// from the saved choices (src/permissions.js) or by a prompt on the tab that
// asked. `createPermissionRequests` takes `windows`, which lists the open
// windows' controls (see createWindow in src/window.js), where tabs ask.
const { desktopCapturer, shell, systemPreferences } = require('electron')
const permissions = require('./permissions')

// The site a request or check is for: the origin that asked, but only when
// it is the page in the address bar, so a choice always belongs to the site
// people see. A frame from another site gets null, and is refused, as is a
// page with no origin. Without a page (a service worker), the origin that
// asked stands alone. A check can also name the origin embedding the
// frame (`embedding`), even without a page; it has to match too.
function siteFor(contents, asking, embedding) {
  const site = permissions.originOf(asking)
  const page = contents && !contents.isDestroyed() ? contents.getURL() : ''
  if (!site || (page && permissions.originOf(page) !== site)) return null
  return embedding && permissions.originOf(embedding) !== site ? null : site
}

// The page's own frames: those on its origin, the only ones that can ask.
const ownFrames = (contents) => contents.mainFrame.framesInSubtree.filter((frame) => frame.origin === contents.mainFrame.origin)

// Whether macOS lets Lit see windows and screens. Tabs need no permission.
const canCaptureScreen = () => process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted'

// Opens where macOS grants that. Trying to list them first is what puts Lit
// on the list there.
function openScreenPermission() {
  desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => {})
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture').catch(() => {})
}

// Checks (Notification.permission, navigator.permissions.query, device
// labels) say yes only once a site was allowed. Electron has no "not asked
// yet", so until then they read as denied; asking still prompts. A frame
// reads as its requests are answered: its site's camera and microphone
// choices, and no for the rest. A check names the frame's real origin
// (`requestingOrigin`). A service worker (no page) reads its site's choice.
function onPermissionCheck(store, contents, permission, requestingOrigin, details) {
  const kinds = permissions.checkKindsOf(permission, details.mediaType)
  if (!kinds) return true
  if (contents && !details.isMainFrame && permission !== 'media') return false
  const site = siteFor(contents, requestingOrigin, details.embeddingOrigin)
  return Boolean(site) && kinds.length > 0 && permissions.status(store.sites, site, kinds) === 'allow'
}

function createPermissionRequests({ windows }) {
  // An agent's tab (see src/agents.js) is refused everything Lit guards,
  // whatever the site was allowed: what the agent reads of the page (its
  // snapshots and screenshots) could hold the clipboard, the camera's
  // picture or where the person is.
  const isAgentPage = (contents) => Boolean(contents) && [...windows()].some((controls) => controls.isAgentPage?.(contents))

  // Pages given a camera, a microphone or a screen since they loaded, which
  // may be in a call, so their tabs never go to sleep. Electron can't say
  // when a page stops using them; a new page in the tab starts again.
  const mediaPages = new WeakSet()

  // Answers `site`'s request for `kinds` from its choices, or asks on the tab.
  // Only a tab opens apps, whatever was saved.
  function answerRequest(store, contents, site, kinds, callback) {
    if (!site || !kinds.length) return callback(false)
    if (permissions.isApp(kinds[0]) && ![...windows()].some((controls) => controls.hasTab(contents))) return callback(false)
    const answer = permissions.status(store.sites, site, kinds)
    if (answer !== 'ask') return callback(answer === 'allow')
    for (const controls of windows()) {
      if (controls.askPermission(contents, site, kinds, callback)) return
    }
    callback(false)
  }

  // A page's redirect to another app, `redirectURL`. Electron would ask for the
  // page the link was on, so a site allowed to open an app would vouch for every
  // address it links to. Lit asks itself instead, for the site that redirects
  // (`url`), which could as well load and open the app from its own page. Only
  // the network request knows that site, so it asks from here, and the
  // navigation is stopped (will-redirect). A service worker's redirect makes no
  // request, so it is only stopped.
  function onAppRedirect(store, { webContents: page, url, redirectURL }) {
    if (!page || !permissions.opensApp(redirectURL) || isAgentPage(page)) return
    // One a frame started is refused, as its other requests are.
    if ([...windows()].some((controls) => controls.startedByFrame(page))) return
    answerRequest(store, page, permissions.originOf(url), permissions.kindsOf('openExternal', [], redirectURL), (allowed) => {
      if (allowed) shell.openExternal(permissions.escapeAppURL(redirectURL)).catch(() => {})
    })
  }

  // Requests for a kind Lit asks about are answered from the saved choices,
  // or by a prompt on the tab that asked, for the kinds not yet decided.
  // A frame from the page's own site is treated like the page for the camera
  // and microphone, whose requests carry the frame's real origin
  // (`securityOrigin`). Other requests carry only the frame's address, which a
  // sandboxed frame keeps without the origin, so frames are refused those.
  // The prompt names the site, not the frame, so its answer stays right even
  // if the frame has gone. A link to another app is always a page's: Lit
  // itself loads only Chromium's own schemes (toUrl, bookmarks), and a restored
  // or duplicated tab, not yet on a page, has no site. Anything not from a tab (Lit's own pages, a
  // service worker) is refused too. `store` is the session's choices.
  function onPermissionRequest(store, contents, permission, callback, details) {
    if (permission === 'display-capture') return isAgentPage(contents) ? callback(false) : onShareRequest(contents, callback, details)
    // Nor does a page an agent works in write to the person's clipboard.
    if (permission === 'clipboard-sanitized-write' && isAgentPage(contents)) return callback(false)
    const kinds = permissions.kindsOf(permission, details.mediaTypes, details.externalURL)
    if (!kinds) return callback(true)
    if (isAgentPage(contents)) return callback(false)
    const site = siteFor(contents, details.securityOrigin ?? details.requestingUrl)
    if (!details.isMainFrame && !details.securityOrigin) return callback(false)
    const usesMedia = kinds.includes('camera') || kinds.includes('microphone')
    answerRequest(store, contents, site, kinds, !usesMedia ? callback : (allowed) => {
      if (allowed && contents) mediaPages.add(contents)
      callback(allowed)
    })
  }

  // A site wants to share the screen (getDisplayMedia, as Meet and Zoom do).
  // Asked each time, in the picker of the tab that asked; the page or a frame
  // of its own site, as for the camera.
  function onShareRequest(contents, callback, details) {
    const site = siteFor(contents, details.securityOrigin ?? details.requestingUrl)
    if (site) {
      for (const controls of windows()) {
        if (controls.askShare(contents, site, details, callback)) return
      }
    }
    callback(false)
  }

  // What grantShare is granting, for onDisplayMedia, which Electron calls from
  // within `callback(true)`.
  // getUserMedia with chromeMediaSource makes the very same request, but then
  // captures whatever the page names, without onDisplayMedia. It can't be refused
  // beforehand: Electron's handler gets identical details for both, and only
  // picks the way after the answer (MediaAccessAllowed in its
  // web_contents_permission_helper.cc, as of 45). So the page is held still
  // (SIGSTOP) while it is granted, which is done within this call, and goes on
  // only if the choice was taken; else it is killed, having run nothing since and
  // so having seen nothing. Site isolation keeps a process to one site, so at
  // most that same site's other tabs go with it.
  // A page that can't be held is refused.
  let granting = null
  function grantShare(contents, site, callback, streams) {
    const held = []
    const release = (name) => {
      for (const pid of held) {
        try {
          process.kill(pid, name)
        } catch {
          // Already gone.
        }
      }
    }
    try {
      for (const pid of new Set(ownFrames(contents).map((frame) => frame.osProcessId))) {
        process.kill(pid, 'SIGSTOP')
        held.push(pid)
      }
    } catch {
      release('SIGCONT')
      return callback(false)
    }
    let taken = false
    granting = { contents, site, streams, take: () => { taken = true; mediaPages.add(contents) } }
    try {
      callback(true)
    } finally {
      granting = null
      release(taken ? 'SIGCONT' : 'SIGKILL')
    }
  }

  // Captures only what grantShare is granting, to the page and site it is for.
  // A request from anywhere else leaves the grant alone, and is refused.
  function onDisplayMedia({ frame, securityOrigin }, callback) {
    const grant = granting
    const top = grant && !grant.contents.isDestroyed() ? grant.contents.mainFrame : null
    if (!frame || !top || frame.top?.frameTreeNodeId !== top.frameTreeNodeId || permissions.originOf(securityOrigin) !== grant.site) return callback(null)
    granting = null
    grant.take()
    callback(grant.streams)
  }

  // Checks from an agent's tab read as refused too.
  function onAgentPermissionCheck(store, contents, permission, requestingOrigin, details) {
    if (isAgentPage(contents) && permissions.checkKindsOf(permission, details.mediaType)) return false
    return onPermissionCheck(store, contents, permission, requestingOrigin, details)
  }

  return { mediaPages, onAppRedirect, onPermissionRequest, onPermissionCheck: onAgentPermissionCheck, onDisplayMedia, grantShare }
}

module.exports = { createPermissionRequests, siteFor, ownFrames, canCaptureScreen, openScreenPermission }
