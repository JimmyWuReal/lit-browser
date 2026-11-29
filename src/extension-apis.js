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
  // An ImageData, or one per size, as PNG data: URLs; undefined for none.
  async function iconData(data) {
    if (!data || typeof data !== 'object') return undefined
    const png = async (image) => {
      const canvas = new OffscreenCanvas(image.width, image.height)
      canvas.getContext('2d').putImageData(image, 0, 0)
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
      let text = ''
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return `data:image/png;base64,${btoa(text)}`
    }
    if (typeof ImageData !== 'undefined' && data instanceof ImageData) return png(data)
    const sizes = {}
    for (const [size, image] of Object.entries(data)) if (image && image.width) sizes[size] = await png(image)
    return sizes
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
    // APIs Electron has none of, for extensions that ask for them.
    const api = (namespace, names) => Object.fromEntries(names.map((name) => [name, call(`${namespace}.${name}`)]))
    const events = (namespace, names) => Object.fromEntries(names.map((name) => [name, new Event(`${namespace}.${name}`)]))
    if (permissions.has('bookmarks') && !chrome.bookmarks) {
      add('bookmarks', {
        ...api('bookmarks', ['get', 'getChildren', 'getRecent', 'getTree', 'getSubTree', 'search', 'create', 'move', 'update', 'remove', 'removeTree']),
        ...events('bookmarks', ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']),
        MAX_WRITE_OPERATIONS_PER_HOUR: 1000000,
        MAX_SUSTAINED_WRITE_OPERATIONS_PER_MINUTE: 1000000,
      })
    }
    if (permissions.has('history') && !chrome.history) {
      add('history', {
        ...api('history', ['search', 'getVisits', 'addUrl', 'deleteUrl', 'deleteRange', 'deleteAll']),
        ...events('history', ['onVisited', 'onVisitRemoved']),
      })
    }
    if (permissions.has('sessions') && !chrome.sessions) {
      add('sessions', { ...api('sessions', ['getRecentlyClosed', 'getDevices', 'restore']), ...events('sessions', ['onChanged']), MAX_SESSION_RESULTS: 25 })
    }
    if (permissions.has('search') && !chrome.search) add('search', { query: call('search.query') })
    // Lit has no tab groups: there are none to find, and none can be made.
    if (permissions.has('tabGroups') && !chrome.tabGroups) {
      const none = () => Promise.reject(new Error('Lit has no tab groups.'))
      add('tabGroups', {
        TAB_GROUP_ID_NONE: -1,
        Color: { BLUE: 'blue', CYAN: 'cyan', GREEN: 'green', GREY: 'grey', ORANGE: 'orange', PINK: 'pink', PURPLE: 'purple', RED: 'red', YELLOW: 'yellow' },
        query: (_info, callback) => (callback ? callback([]) : Promise.resolve([])),
        get: none,
        update: none,
        move: none,
        ...events('tabGroups', ['onCreated', 'onMoved', 'onRemoved', 'onUpdated']),
      })
    }
    if (permissions.has('identity') && !chrome.identity) {
      add('identity', {
        getRedirectURL: (path = '') => `https://${id}.chromiumapp.org/${String(path).replace(/^\//, '')}`,
        launchWebAuthFlow: call('identity.launchWebAuthFlow'),
        getAuthToken: (_details, callback) => {
          const error = new Error('Lit can’t sign in to Chrome.')
          if (!callback) return Promise.reject(error)
          setTimeout(() => callback())
          return undefined
        },
        removeCachedAuthToken: () => Promise.resolve(),
        clearAllCachedAuthTokens: () => Promise.resolve(),
        getProfileUserInfo: (_details, callback) => (callback ? callback({ email: '', id: '' }) : Promise.resolve({ email: '', id: '' })),
        onSignInChanged: new Event(),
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

  // What the library leaves out of its APIs, or only pretends to do.
  if (chrome.contextMenus) chrome.contextMenus.update = call('contextMenus.update')
  for (const action of new Set([chrome.action, chrome.browserAction].filter(Boolean))) {
    action.enable = call('browserAction.enable')
    action.disable = call('browserAction.disable')
    action.isEnabled = call('browserAction.isEnabled')
    action.setBadgeTextColor = call('browserAction.setBadgeTextColor')
    action.getBadgeTextColor = call('browserAction.getBadgeTextColor')
    // An icon drawn by the extension (ImageData) goes to main as a picture.
    const setIcon = call('browserAction.setIcon')
    action.setIcon = (details = {}, callback) => {
      const promise = iconData(details.imageData).then((imageData) => setIcon({ ...details, ...(imageData && { imageData }) }))
      if (!callback) return promise
      promise.then(() => callback(), () => callback())
      return undefined
    }
  }
  if (chrome.tabs) {
    for (const name of ['duplicate', 'move', 'highlight', 'captureVisibleTab', 'detectLanguage', 'discard', 'group', 'ungroup']) chrome.tabs[name] = call(`tabs.${name}`)
  }
  if (chrome.downloads && permissions.has('downloads')) {
    for (const name of ['download', 'search', 'pause', 'resume', 'cancel', 'erase', 'open', 'show', 'showDefaultFolder', 'removeFile', 'getFileIcon', 'setUiOptions', 'acceptDanger']) chrome.downloads[name] = call(`downloads.${name}`)
  }
  if (chrome.topSites) chrome.topSites.get = call('topSites.get')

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
