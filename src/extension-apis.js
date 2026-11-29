// The chrome.* APIs Lit answers itself, in extensions' own pages and service
// workers. Main registers this file twice around electron-chrome-extensions'
// preload (see setUpExtensions in src/main.js): that one fills `chrome` with
// the APIs Electron lacks and then freezes it, so the first run adds whole
// APIs the library doesn't know, and the second, finding `chrome` frozen,
// mends the library's own (the frozen object's APIs are plain objects still).
// Calls go to main through the library's router ('crx-msg'); events come
// back the library's way ('crx-<name>'), or for chrome.webRequest as
// 'lit-webRequest' with the listeners each is for.
//
// Chromium also gives extensions `browser` apart from `chrome`, and the
// library fills in `chrome` only; an extension that uses `browser` when it is
// there, as uBlock Origin Lite does, would find the library's APIs missing,
// so `browser` becomes `chrome`, as in Chrome.
const { contextBridge, ipcRenderer } = require('electron')

if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  // What the page's own world may ask of main, handed over once and taken
  // back (see the main world script's first lines).
  const listening = new Set()
  const bridge = {
    invoke: (extensionId, name, ...args) => ipcRenderer.invoke('crx-msg', extensionId, name, ...args).catch((error) => {
      throw new Error(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }),
    // Main's events for `name`, which the router sends once something listens.
    listen: (extensionId, name, listener) => {
      if (listening.has(name)) return
      listening.add(name)
      ipcRenderer.send('crx-add-listener', extensionId, name)
      ipcRenderer.on(`crx-${name}`, (_event, ...args) => listener(...args))
    },
    onRequest: (listener) => ipcRenderer.on('lit-webRequest', (_event, ...args) => listener(...args)),
  }
  const key = `__litExtensionApis${Math.random().toString(36).slice(2)}`
  try {
    contextBridge.exposeInMainWorld(key, bridge)
    contextBridge.executeInMainWorld({ func: mainWorld, args: [key] })
  } catch (error) {
    console.error('Lit couldn’t add its extension APIs:', error)
  }
}

// Runs in the extension's own world: `key` names the bridge above.
function mainWorld(key) {
  const bridge = globalThis[key]
  delete globalThis[key]
  const chrome = globalThis.chrome
  if (!chrome?.runtime?.id) return
  const id = chrome.runtime.id
  const manifest = chrome.runtime.getManifest?.() || {}
  const permissions = new Set([...(manifest.permissions || []), ...(manifest.optional_permissions || [])])

  // A function as Chrome's take both a callback and a promise: errors reach
  // a callback as chrome.runtime.lastError.
  const call = (name) => (...args) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : null
    const promise = bridge.invoke(id, name, ...args)
    if (!callback) return promise
    promise.then((result) => callback(result), (error) => {
      const runtime = globalThis.chrome.runtime
      try {
        runtime.lastError = { message: error.message }
      } catch {}
      try {
        callback()
      } finally {
        try {
          runtime.lastError = undefined
        } catch {}
      }
    })
    return undefined
  }
  // An event main sends as `name`, or one that never fires (no name).
  class Event {
    constructor(name) {
      this.name = name
      this.listeners = []
    }
    addListener(listener) {
      if (typeof listener !== 'function' || this.listeners.includes(listener)) return
      this.listeners.push(listener)
      if (this.name) bridge.listen(id, this.name, (...args) => this.dispatch(...args))
    }
    removeListener(listener) {
      this.listeners = this.listeners.filter((each) => each !== listener)
    }
    hasListener(listener) {
      return this.listeners.includes(listener)
    }
    hasListeners() {
      return this.listeners.length > 0
    }
    dispatch(...args) {
      for (const listener of [...this.listeners]) {
        try {
          listener(...args)
        } catch (error) {
          console.error(error)
        }
      }
    }
  }
  // The constants of one of Chromium's own APIs, kept as they are.
  const constants = (api) => {
    const kept = {}
    for (const name in api || {}) if (typeof api[name] !== 'function' && !(api[name] instanceof Object && 'addListener' in api[name])) kept[name] = api[name]
    return kept
  }

  if (!Object.isFrozen(chrome)) {
    // Before electron-chrome-extensions: whole APIs.
    const add = (name, api) => Object.defineProperty(chrome, name, { value: api, enumerable: true, configurable: true, writable: true })
    if (chrome.declarativeNetRequest) {
      const dnr = (name) => call(`declarativeNetRequest.${name}`)
      add('declarativeNetRequest', {
        ...constants(chrome.declarativeNetRequest),
        updateDynamicRules: dnr('updateDynamicRules'),
        getDynamicRules: dnr('getDynamicRules'),
        updateSessionRules: dnr('updateSessionRules'),
        getSessionRules: dnr('getSessionRules'),
        updateEnabledRulesets: dnr('updateEnabledRulesets'),
        getEnabledRulesets: dnr('getEnabledRulesets'),
        updateStaticRules: dnr('updateStaticRules'),
        getDisabledRuleIds: dnr('getDisabledRuleIds'),
        getAvailableStaticRuleCount: dnr('getAvailableStaticRuleCount'),
        getMatchedRules: dnr('getMatchedRules'),
        setExtensionActionOptions: dnr('setExtensionActionOptions'),
        isRegexSupported: dnr('isRegexSupported'),
        testMatchOutcome: dnr('testMatchOutcome'),
        onRuleMatchedDebug: new Event(),
      })
    }
    return
  }

  // After electron-chrome-extensions: mending its APIs.
  // Main redirects to files the extension lets pages load only by its id
  // for this run (see hostFor in src/extension-requests.js).
  if (chrome.runtime.dynamicId) bridge.invoke(id, 'lit.dynamicId', chrome.runtime.dynamicId).catch(() => {})
  if (globalThis.browser !== chrome) {
    Object.defineProperty(globalThis, 'browser', { value: chrome, configurable: true, enumerable: true, writable: true })
  }
  // The library's events can't take a listener away (and throw for one that
  // isn't a function), so they become Lit's, which main feeds the same way.
  for (const api of Object.values(chrome)) {
    if (!api || typeof api !== 'object') continue
    for (const [name, value] of Object.entries(api)) {
      if (value?.constructor?.name === 'ExtensionEvent' && typeof value.name === 'string') api[name] = new Event(value.name)
    }
  }

  // chrome.webRequest: each listener's filter goes to main, which sends a
  // request to the listeners whose filters it passes (by key).
  if (chrome.webRequest && permissions.has('webRequest')) {
    const events = {}
    bridge.onRequest((name, keys, details) => events[name]?.deliver(keys, details))
    const keyOf = (filter, spec) => JSON.stringify([filter, spec || []])
    for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onAuthRequired', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) {
      const listeners = []
      const event = {
        addListener(listener, filter, spec) {
          if (typeof listener !== 'function') throw new TypeError('A listener must be a function.')
          if (!filter || !Array.isArray(filter.urls)) throw new TypeError('A webRequest listener needs a filter with urls.')
          const key = keyOf(filter, spec)
          listeners.push({ listener, key })
          bridge.invoke(id, 'webRequest.addListener', name, key, filter, spec).catch((error) => console.error(error))
        },
        removeListener(listener) {
          const gone = listeners.filter((each) => each.listener === listener)
          for (const each of gone) listeners.splice(listeners.indexOf(each), 1)
          for (const { key } of gone) if (!listeners.some((each) => each.key === key)) bridge.invoke(id, 'webRequest.removeListener', name, key).catch(() => {})
        },
        hasListener: (listener) => listeners.some((each) => each.listener === listener),
        hasListeners: () => listeners.length > 0,
        deliver(keys, details) {
          for (const { listener, key } of [...listeners]) {
            if (!keys.includes(key)) continue
            try {
              listener(structuredClone(details))
            } catch (error) {
              console.error(error)
            }
          }
        },
      }
      events[name] = event
      chrome.webRequest[name] = event
    }
    chrome.webRequest.handlerBehaviorChanged = call('webRequest.handlerBehaviorChanged')
  }
}
