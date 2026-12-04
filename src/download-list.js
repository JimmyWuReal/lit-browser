// This run's downloads, newest first, in memory only: { id, item, session,
// path, state, received, total, speed } (see src/downloads.js). One joins
// the list once it has somewhere to go, so a save dialog someone cancels
// never shows. A window shows the downloads of its browsing session: every
// normal window of a profile the same ones, a private window only its own, which go
// (cancelled if still on their way) when it closes.
// `createDownloadList` takes `isPrivate`, whether a session is a private
// window's, and `changed`, which tells every window the list changed.
const fs = require('node:fs')
const path = require('node:path')
const { app } = require('electron')
const downloadsStore = require('./downloads')
const extensionHost = require('./extension-host')

// Progress arrives many times a second; windows hear about it at most
// this often, while a download starting or ending is sent right away.
const DOWNLOADS_EVERY = 250

function createDownloadList({ isPrivate, changed }) {
  const downloads = []
  let nextDownloadId = 1
  let downloadsTimer = null

  function downloadsChanged(now = false) {
    if (downloadsTimer && !now) return
    clearTimeout(downloadsTimer)
    const send = () => {
      downloadsTimer = null
      changed()
    }
    if (now) send()
    else downloadsTimer = setTimeout(send, DOWNLOADS_EVERY)
  }

  const downloadsOf = (ses) => downloads.filter((download) => download.session === ses)
  const downloadsSummary = (ses) => downloadsStore.summary(downloadsOf(ses))

  // What the Downloads popup draws. A finished file someone has since moved
  // or deleted says so, and can no longer be shown in Finder.
  function downloadsState(ses) {
    return {
      downloads: downloadsOf(ses).map((download) => downloadsStore.row({
        ...download,
        missing: download.state === 'completed' && !fs.existsSync(download.path),
      })),
    }
  }

  // Takes `gone` off the list (Clear in Downloads, chrome.downloads.erase).
  function removeDownloads(gone) {
    if (!gone.length) return
    downloads.splice(0, downloads.length, ...downloads.filter((download) => !gone.includes(download)))
    downloadsChanged(true)
  }

  // Follows one download from will-download to done. Saving straight to
  // Downloads, when Settings says so; otherwise Electron asks where to save.
  // A private window always asks, so no site there writes a file unasked.
  // Paths of unfinished downloads count as taken, so two same-name downloads
  // never share one.
  const downloading = new Set()
  // Every download not done yet, listed or still in its save dialog, so
  // closing a private window can cancel all of its own.
  const unfinished = new Set()
  const askWhereToSave = (ses, profile) => profile.settings.downloadLocation !== 'downloads' || isPrivate(ses)
  function trackDownload(item, ses, profile, contents) {
    let file = null
    // One an extension started (chrome.downloads.download) goes where it said.
    // Matched by the address asked for, before any redirect.
    const asked = takeExtensionDownload(ses, item.getURLChain()[0] || item.getURL(), contents)
    const parts = asked?.options.filename ? asked.options.filename.split(/[\\/]+/).filter(Boolean) : []
    const named = parts.length ? parts : null
    const ask = asked
      ? asked.options.conflictAction === 'prompt' || (typeof asked.options.saveAs === 'boolean' ? asked.options.saveAs : askWhereToSave(ses, profile))
      : askWhereToSave(ses, profile)
    if (!ask) {
      const folder = named ? path.join(app.getPath('downloads'), ...named.slice(0, -1)) : app.getPath('downloads')
      const name = named ? named.at(-1) : item.getFilename()
      const overwrite = asked?.options.conflictAction === 'overwrite'
      if (asked) try {
        // A link in Downloads can't take an extension's file elsewhere: what
        // of its folder is there already is checked before anything is made,
        // and the folder again after. Nor can overwriting follow one.
        const downloadsFolder = fs.realpathSync(app.getPath('downloads'))
        const inside = (where) => { const real = fs.realpathSync(where); return real === downloadsFolder || real.startsWith(downloadsFolder + path.sep) }
        if (named) {
          let there = folder
          while (!fs.existsSync(there)) there = path.dirname(there)
          if (!inside(there)) throw new Error('Outside Downloads.')
          fs.mkdirSync(folder, { recursive: true })
          if (!inside(folder)) throw new Error('Outside Downloads.')
        }
        if (overwrite && fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('A link.')
      } catch {
        // Somewhere it can't go (a file in the way, a link out): no download.
        item.cancel()
        asked.reject(new Error('Invalid filename.'))
        return
      }
      // Overwriting a file another download is still writing would lose one:
      // then it gets a name of its own instead.
      file = overwrite && !downloading.has(path.join(folder, name))
        ? path.join(folder, name)
        : downloadsStore.uniquePath(folder, name, (candidate) => downloading.has(candidate) || fs.existsSync(candidate))
      downloading.add(file)
      item.setSavePath(file)
    }
    const download = { id: nextDownloadId++, item, session: ses, path: '', state: 'progressing', received: 0, total: 0, speed: 0, url: item.getURL(), mime: item.getMimeType(), startTime: Date.now(), extensionId: asked?.extension.id }
    asked?.resolve(download.id)
    const read = (state) => {
      download.state = state
      download.path = item.getSavePath()
      download.received = item.getReceivedBytes()
      download.total = item.getTotalBytes()
      download.speed = state === 'progressing' ? item.getCurrentBytesPerSecond() : 0
      // Listed once it has a place: right away, or after the save dialog;
      // never again once its private window has dropped it.
      if (!download.path || download.dropped || downloads.includes(download)) return false
      downloads.unshift(download)
      return true
    }
    // Extensions hear of the profile's downloads (chrome.downloads).
    const told = { item: null }
    const tell = () => {
      if (isPrivate(ses) || !download.path || download.dropped) return
      const now = extensionHost.downloadItem(download)
      const router = profile.extensions?.ctx.router
      if (!told.item) router?.sendEvent(undefined, 'downloads.onCreated', now)
      else {
        const delta = { id: download.id }
        for (const key of ['url', 'finalUrl', 'filename', 'state', 'paused', 'canResume', 'error', 'endTime', 'totalBytes', 'fileSize', 'exists', 'mime']) {
          if (told.item[key] !== now[key]) delta[key] = { ...(told.item[key] !== undefined && { previous: told.item[key] }), ...(now[key] !== undefined && { current: now[key] }) }
        }
        if (Object.keys(delta).length > 1) router?.sendEvent(undefined, 'downloads.onChanged', delta)
      }
      told.item = now
    }
    item.on('updated', (_event, state) => { downloadsChanged(read(state)); tell() })
    item.once('done', (_event, state) => {
      unfinished.delete(download)
      if (file) downloading.delete(file)
      download.endTime = Date.now()
      read(state === 'interrupted' ? 'failed' : state)
      tell()
      // Done with Electron's item; the list keeps what it last said.
      download.item = null
      // The Dock's Downloads stack is shared, so a private one doesn't bounce it.
      if (state === 'completed' && !isPrivate(ses) && !download.dropped) app.dock?.downloadFinished(download.path)
      downloadsChanged(true)
    })
    unfinished.add(download)
    if (read('progressing')) downloadsChanged(true)
    tell()
  }

  // Downloads extensions asked for, by session: each started one by its
  // address, waiting for Electron's item, and the ones asked for the same
  // address after it, which start once it has its item. Only a download with
  // no page behind it (session.downloadURL's) can be an extension's, and one
  // address is on its way at a time, so each finds its own item.
  const extensionDownloads = new Map()
  function extensionDownloadsOf(ses) {
    if (!extensionDownloads.has(ses)) extensionDownloads.set(ses, { started: new Map(), queued: new Map() })
    return extensionDownloads.get(ses)
  }
  function startExtensionDownload(ses, asked) {
    const { started } = extensionDownloadsOf(ses)
    started.set(asked.url, asked)
    // A download that never starts (the server refuses it) is an error.
    asked.timer = setTimeout(() => {
      if (started.get(asked.url) !== asked) return
      started.delete(asked.url)
      asked.reject(new Error('The download didn’t start.'))
      startNextExtensionDownload(ses, asked.url)
    }, 30_000)
    const headers = Array.isArray(asked.options.headers) ? Object.fromEntries(asked.options.headers.filter((each) => each && typeof each.name === 'string').map(({ name, value }) => [name, String(value ?? '')])) : undefined
    ses.downloadURL(asked.url, headers ? { headers } : undefined)
  }
  function startNextExtensionDownload(ses, url) {
    const { queued } = extensionDownloadsOf(ses)
    const next = queued.get(url)?.shift()
    if (!queued.get(url)?.length) queued.delete(url)
    if (next) startExtensionDownload(ses, next)
  }
  function takeExtensionDownload(ses, url, contents) {
    if (contents) return null
    const { started } = extensionDownloadsOf(ses)
    const asked = started.get(url)
    if (!asked) return null
    started.delete(url)
    clearTimeout(asked.timer)
    startNextExtensionDownload(ses, url)
    return asked
  }
  // chrome.downloads.download: the download's id once it starts.
  function downloadForExtension(profile, extension, options) {
    return new Promise((resolve, reject) => {
      const ses = profile.session
      const asked = { url: options.url, extension, options, resolve, reject }
      const { started, queued } = extensionDownloadsOf(ses)
      if (!started.has(asked.url)) return startExtensionDownload(ses, asked)
      if (!queued.has(asked.url)) queued.set(asked.url, [])
      queued.get(asked.url).push(asked)
    })
  }

  // A session going away takes its downloads with it, those on their way (or in
  // their save dialog) cancelled; files already saved stay where they were
  // saved. A dropped download never joins the list again.
  function dropDownloads(ses) {
    for (const download of unfinished) {
      if (download.session !== ses) continue
      download.dropped = true
      download.item?.cancel()
    }
    downloads.splice(0, downloads.length, ...downloads.filter((download) => download.session !== ses))
    downloadsChanged(true)
  }

  return { downloadsOf, downloadsSummary, downloadsState, downloadsChanged, removeDownloads, askWhereToSave, trackDownload, downloadForExtension, dropDownloads }
}

module.exports = { createDownloadList }
