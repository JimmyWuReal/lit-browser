// The browsing sessions: each profile's (see openProfile in src/main.js),
// and each private window's, in memory only. `createSessions` takes the
// session handlers of permission requests (onPermissionRequest,
// onPermissionCheck, onDisplayMedia, onAppRedirect; see
// src/permission-requests.js), `trackDownload`, which follows a download into
// the Downloads list (src/download-list.js), and `adblock`, the ad blocker
// (src/adblock.js), once made; `session` is Electron's, given otherwise only
// by tests.
const path = require('node:path')
const electron = require('electron')
const { requests } = require('./requests')

// What runs in web pages.
const PAGE_PRELOAD = path.join(__dirname, 'page.js')
const FORMS_PRELOAD = path.join(__dirname, 'forms.js')
const PASSKEYS_PRELOAD = path.join(__dirname, 'passkeys.js')

function createSessions({ onPermissionRequest, onPermissionCheck, onDisplayMedia, onAppRedirect, trackDownload, adblock, session = electron.session }) {
  // What every session browsing pages needs: Lit's permission prompts, Do
  // Not Track, downloads followed into the Downloads list, and what runs in
  // its pages.
  function setUpSession(ses, profile, store) {
    ses.setPermissionRequestHandler((...args) => onPermissionRequest(store, ...args))
    ses.setPermissionCheckHandler((...args) => onPermissionCheck(store, ...args))
    ses.setDisplayMediaRequestHandler(onDisplayMedia)
    ses.on('will-download', (_event, item, contents) => trackDownload(item, ses, profile, contents))
    requests(ses).set('app-redirect', 'onBeforeRedirect', (details) => details.resourceType === 'mainFrame' && onAppRedirect(store, details))
    ses.registerPreloadScript({ type: 'frame', filePath: PAGE_PRELOAD })
    ses.registerPreloadScript({ type: 'frame', filePath: FORMS_PRELOAD })
    ses.registerPreloadScript({ type: 'frame', filePath: PASSKEYS_PRELOAD })
    applyDoNotTrack(ses, profile)
  }

  // Private windows' sessions, while their windows are open -> their profile.
  const privateSessions = new Map()

  // Each private window browses in a session of its own, in memory only (a
  // partition without "persist:"), so its cookies, cache and site storage
  // never reach disk, and no other window, private or not, sees them. It has
  // no HTTP cache at all, so pages it loads aren't kept even in memory.
  // Closing the window clears it (see forgetSession), as Electron keeps a
  // session object around until Lit quits.
  function privateSession(key, profile, store) {
    const ses = session.fromPartition(`private-${key}`, { cache: false })
    setUpSession(ses, profile, store)
    adblock().set(ses, profile.settings.blockAds)
    privateSessions.set(ses, profile)
    return ses
  }

  // Forgets a closed private window's session, or a deleted profile's.
  // Refuses everything a closing window's pages still ask for, waits until
  // they (`pages`, its WebContents) are gone, so none can write after the
  // clearing, then clears all the session holds, one step at a time. The
  // handlers stay, as Electron allows every permission without them; these
  // hold nothing of the window. A failure is logged without saying what the
  // window visited.
  async function forgetSession(ses, pages) {
    privateSessions.delete(ses)
    adblock().remove(ses)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.removeAllListeners('will-download')
    ses.on('will-download', (event) => event.preventDefault())
    requests(ses).clear()
    requests(ses).set('closed', 'onBeforeRequest', () => ({ cancel: true }))
    await Promise.all(pages.map((page) => !page || page.isDestroyed() || new Promise((resolve) => page.once('destroyed', resolve))))
    for (const [step, run] of [
      ['close connections', () => ses.closeAllConnections()],
      ['clear data', () => ses.clearData()],
      ['clear sign-ins', () => ses.clearAuthCache()],
      ['clear host lookups', () => ses.clearHostResolverCache()],
    ]) {
      try {
        await run()
      } catch {
        console.error(`Couldn’t ${step} of a closed private window or deleted profile.`)
      }
    }
  }

  // Do Not Track and Global Privacy Control headers, only while turned on.
  function applyDoNotTrack(ses, profile) {
    requests(ses).set('do-not-track', 'onBeforeSendHeaders', profile.settings.doNotTrack
      ? (details) => ({ requestHeaders: { ...details.requestHeaders, DNT: '1', 'Sec-GPC': '1' } })
      : null, { order: -1 })
  }

  // A profile's session, and those of its private windows.
  const sessionsOf = (profile) => [profile.session, ...[...privateSessions].filter(([, owner]) => owner === profile).map(([ses]) => ses)]

  return { setUpSession, privateSession, forgetSession, applyDoNotTrack, sessionsOf, isPrivateSession: (ses) => privateSessions.has(ses) }
}

module.exports = { createSessions }
