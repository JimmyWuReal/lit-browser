// Each session's requests, as Electron's webRequest gives them, shared by
// whatever in Lit wants them. Electron keeps one handler per event per
// session, so the ad blocker, Do Not Track, extensions' rules and the rest
// each set theirs here, under a name, and this runs them in turn.
//
// Handlers of the three events that can change a request answer as
// Electron's callbacks take it, or nothing (maybe through a promise):
// - onBeforeRequest: { cancel } or { redirectURL }; the first to answer
//   one decides, and the rest aren't asked, but those set `always` hear of
//   it (with `decided`), as extensions' listeners must.
// - onBeforeSendHeaders: { requestHeaders } or { cancel }; each sees the
//   headers the ones before it left.
// - onHeadersReceived: { responseHeaders, statusLine } or { cancel }, the
//   same way.
// The rest (onSendHeaders, onResponseStarted, onBeforeRedirect, onCompleted,
// onErrorOccurred) only hear of the request. A handler that throws is
// skipped, so a request never hangs on one. Tested in test/requests.test.js.
const CHANGING = ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']
const HEARING = ['onSendHeaders', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']

const hubs = new WeakMap()
// The hub of `ses` (an Electron Session, or anything with its webRequest).
function requests(ses) {
  if (!hubs.has(ses)) hubs.set(ses, createHub(ses.webRequest))
  return hubs.get(ses)
}

function createHub(webRequest) {
  // Event -> [{ name, handler, order }], in the order they run.
  const handlers = new Map()
  const run = async (handler, details) => {
    try {
      return await handler(details)
    } catch (error) {
      console.error('A request handler failed:', error)
      return undefined
    }
  }
  const listeners = {
    onBeforeRequest: async (details, callback) => {
      let decided = null
      for (const { handler, always } of handlers.get('onBeforeRequest') || []) {
        // Once one decides, only those that hear of every request are told,
        // with `decided` set, and their answers don't count.
        if (decided) {
          if (always) run(handler, { ...details, decided: true })
          continue
        }
        const answer = await run(handler, details)
        if (answer?.cancel) decided = { cancel: true }
        else if (answer?.redirectURL) decided = { redirectURL: answer.redirectURL }
      }
      callback(decided || {})
    },
    onBeforeSendHeaders: async (details, callback) => {
      let requestHeaders = details.requestHeaders
      let changed = false
      for (const { handler } of handlers.get('onBeforeSendHeaders') || []) {
        const answer = await run(handler, { ...details, requestHeaders })
        if (answer?.cancel) return callback({ cancel: true })
        if (answer?.requestHeaders) {
          requestHeaders = answer.requestHeaders
          changed = true
        }
      }
      callback(changed ? { requestHeaders } : {})
    },
    onHeadersReceived: async (details, callback) => {
      let { responseHeaders, statusLine } = details
      let changed = false
      for (const { handler } of handlers.get('onHeadersReceived') || []) {
        const answer = await run(handler, { ...details, responseHeaders, statusLine })
        if (answer?.cancel) return callback({ cancel: true })
        if (answer?.responseHeaders) {
          responseHeaders = answer.responseHeaders
          changed = true
        }
        if (answer?.statusLine) {
          statusLine = answer.statusLine
          changed = true
        }
      }
      callback(changed ? { responseHeaders, ...(statusLine !== details.statusLine && { statusLine }) } : {})
    },
  }
  for (const event of HEARING) {
    listeners[event] = (details) => {
      for (const { handler } of handlers.get(event) || []) run(handler, details)
    }
  }
  // Electron hears an event only while something here wants it.
  const sync = (event) => webRequest[event](handlers.get(event)?.length ? listeners[event] : null)

  return {
    // Sets the handler named `name` for `event`, in place of the one before
    // of that name; null takes it away. Lower `order`s run first. One that
    // is `always` told of a request hears of it even after another decided.
    set(name, event, handler, { order = 0, always = false } = {}) {
      if (!listeners[event]) throw new Error(`No request event ${event}.`)
      const list = (handlers.get(event) || []).filter((each) => each.name !== name)
      if (handler) list.push({ name, handler, order, always })
      list.sort((a, b) => a.order - b.order)
      if (list.length) handlers.set(event, list)
      else handlers.delete(event)
      sync(event)
    },
    // Takes every handler away, from every event.
    clear() {
      const events = [...handlers.keys()]
      handlers.clear()
      for (const event of events) sync(event)
    },
  }
}

module.exports = { requests, CHANGING, HEARING }
