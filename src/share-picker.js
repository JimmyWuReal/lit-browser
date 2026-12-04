// Screen sharing: a site's getDisplayMedia request, asked in a window's
// picker (src/share.html), which offers the tabs, windows and screens to
// share. `createSharePicker` takes the window's `profile`, session (`ses`)
// and `popups` (its popup views by name); `openWindows`, every window's
// controls; `tabOf`, the window's tab showing a page; `activeId` and
// `popupOpen`, its active tab and the popup open; `openPopup` and
// `closePopup`, as in createWindow (src/window.js); and `grantShare`, which
// gives the page what was picked (src/permission-requests.js).
const { desktopCapturer } = require('electron')
const permissions = require('./permissions')
const shareStore = require('./share')
const { ownFrames, canCaptureScreen } = require('./permission-requests')

// Names each request, across windows, so the picker's answers count only
// for the request it was shown for.
let nextShareId = 1

function createSharePicker({ profile, ses, openWindows, popups, tabOf, activeId, popupOpen, openPopup, closePopup, grantShare }) {
  // The tab's request waiting in the picker: { id, tab, site, audio,
  // callback, frames, sources, shown }, `audio` being whether it wants sound
  // too, `frames` the frames that may have asked (none if the page did
  // itself), `shown` the tabs last sent to the picker, as text, and `sources`
  // the windows and screens, null until listed. One at a time, for the tab on
  // show; others are refused, as is one while another popup is open. Closing
  // the picker, however that comes about, refuses it.
  let share = null
  function askShare(contents, site, { mediaTypes = [], isMainFrame, requestingUrl }, callback) {
    const tab = tabOf(contents)
    if (!tab) return false
    if (!profile.settings.screenSharing || share || popupOpen() || tab.id !== activeId()) {
      callback(false)
      return true
    }
    const asked = share = {
      id: nextShareId++,
      tab, site, callback,
      audio: mediaTypes.includes('audio'),
      frames: isMainFrame ? [] : ownFrames(contents).filter((frame) => frame.url === requestingUrl).map((frame) => frame.frameToken),
      allowed: canCaptureScreen(),
      sources: null,
    }
    openPopup('share')
    const listed = asked.allowed
      ? desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 340, height: 212 }, fetchWindowIcons: true })
      : Promise.resolve([])
    listed.catch(() => []).then((sources) => {
      if (share !== asked) return
      asked.sources = shareStore.sourceRows(sources)
      popups.share.webContents.send('share-changed', shareState())
    })
    return true
  }
  const dropShare = () => {
    if (!share) return
    const { callback } = share
    share = null
    callback(false)
  }
  // The tabs a share can be of: those of the windows on the same session (so
  // never across profiles, or in and out of private windows), but for the one
  // asking, which would show itself.
  const shareTabs = () => [...openWindows].filter((c) => c.session === ses).flatMap((c) => c.shareableTabs()).filter((tab) => tab !== share?.tab)
  const shareRows = () => shareTabs().map(({ id, pageId, title, url, favicon }) => ({ id, page: `${pageId} ${url}`, name: title || url, icon: favicon }))
  // A tab changed somewhere, which the picker follows.
  function shareTabsChanged() {
    if (!share) return
    const shown = JSON.stringify(shareRows())
    if (shown === share.shown) return
    share.shown = shown
    popups.share?.webContents.send('share-changed', shareState())
  }
  const shareState = () => share && {
    id: share.id,
    site: permissions.label(share.site),
    audio: share.audio,
    allowed: share.allowed,
    tabs: shareRows(),
    windows: share.sources && share.sources.windows,
    screens: share.sources && share.sources.screens,
  }
  // Shares what was picked. A tab is picked as the page the picker showed
  // (`page`): one that moved on meanwhile isn't it. A window or screen is looked
  // for again, as they may have gone while the picker was open; by id, since a
  // window's title can change all the time. What has gone is taken off the
  // picker, to choose again. A later choice replaces one still being looked for.
  // A frame that asked and has gone can't be given anything; all Electron says
  // of it is its address, so any with that one that has gone refuses it.
  async function chooseShare(kind, id, audio, page) {
    if (!share) return
    const asked = share
    const { tab, site, callback, audio: wantsAudio, frames } = asked
    const choice = asked.choice = {}
    let streams = null
    if (kind === 'tabs') {
      const picked = shareTabs().find((each) => each.id === id)
      if (picked && !shareRows().some((row) => row.id === id && row.page === page)) return shareTabsChanged()
      const frame = picked?.page.mainFrame
      if (frame && !frame.isDestroyed()) streams = shareStore.tabStreams(frame, wantsAudio && audio === true)
    } else if (kind === 'windows' || kind === 'screens') {
      const now = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => [])
      if (share !== asked || asked.choice !== choice) return
      const source = asked.sources?.[kind].find((each) => each.id === id)
      if (source && !now.some((each) => each.id === id)) {
        asked.sources = shareStore.stillThere(asked.sources, now)
        return popups.share?.webContents.send('share-changed', shareState())
      }
      if (source) streams = shareStore.sourceStreams(source)
    }
    const own = new Set(ownFrames(tab.page).map((frame) => frame.frameToken))
    if (!streams || !frames.every((token) => own.has(token))) return closePopup()
    share = null
    closePopup()
    grantShare(tab.page, site, callback, streams)
  }

  return {
    askShare,
    dropShare,
    shareTabsChanged,
    shareState,
    chooseShare,
    // Whether a request waits in the picker; the tab asking; the request `id`.
    sharing: () => Boolean(share),
    asksToShare: (tab) => share?.tab === tab,
    isSharing: (id) => Boolean(share) && share.id === id,
  }
}

module.exports = { createSharePicker }
