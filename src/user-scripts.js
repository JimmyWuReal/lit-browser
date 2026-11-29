// Runs in a tab's frames as they start (a page preload, registered while an
// extension in the profile can have user scripts; see
// src/extension-scripts.js): asks main for the user scripts that match the
// frame and runs each when its runAt says, in its extension's own world
// (with chrome.runtime to message it, if the extension allows), or in the
// page's. Main can also run one now (userScripts.execute).
const { contextBridge, ipcRenderer, webFrame } = require('electron')

if (/^https?:/i.test(location.href)) {
  // Each world set up once: its name, CSP, and what it may call.
  const prepared = new Set()
  // Each world's port traffic, by world: (port, kind, message) from main.
  const portListeners = new Map()
  const portWorlds = new Map()
  ipcRenderer.on('lit-user-script-port', (_event, id, kind, message) => portListeners.get(portWorlds.get(id))?.(id, kind, message))
  // What a world's own code may call, as plain functions: the bridge
  // freezes what it hands over, and managers wrap runtime's calls, so the
  // world builds its chrome.runtime from these (see WORLD_SETUP).
  function bridgeFor({ extensionId, world, messaging }) {
    if (!messaging) return { id: extensionId }
    return {
      id: extensionId,
      send: (message) => ipcRenderer.invoke('lit-user-script-message', extensionId, world, message),
      open: async (name) => {
        const id = await ipcRenderer.invoke('lit-user-script-connect', extensionId, world, name)
        portWorlds.set(id, world)
        return id
      },
      post: (id, message) => ipcRenderer.send('lit-user-script-port', id, 'message', message),
      close: (id) => {
        portWorlds.delete(id)
        ipcRenderer.send('lit-user-script-port', id, 'disconnect')
      },
      onPort: (listener) => { portListeners.set(world, listener) },
    }
  }
  // A world's chrome.runtime, made in it from the bridge under `key`:
  // sendMessage and connect when it may message its extension, and
  // onMessage and onConnect, which never fire (messages the extension sends
  // a tab reach its content scripts) but managers listen to.
  const WORLD_SETUP = (key) => `(() => {
    const bridge = globalThis[${JSON.stringify(key)}]
    try { delete globalThis[${JSON.stringify(key)}] } catch {}
    const event = () => {
      const listeners = new Set()
      return {
        addListener: (listener) => { if (typeof listener === 'function') listeners.add(listener) },
        removeListener: (listener) => { listeners.delete(listener) },
        hasListener: (listener) => listeners.has(listener),
        hasListeners: () => listeners.size > 0,
        fire: (...args) => { for (const listener of [...listeners]) { try { listener(...args) } catch (error) { console.error(error) } } },
      }
    }
    const runtime = { id: bridge.id, onMessage: event(), onConnect: event() }
    if (bridge.send) {
      runtime.sendMessage = (...args) => {
        const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null
        if (args.length > 1 && typeof args[0] === 'string' && /^[a-p]{32}$/.test(args[0])) args.shift()
        const answer = bridge.send(args[0])
        if (!callback) return answer
        answer.then((response) => callback(response), () => callback())
      }
      const ports = new Map()
      bridge.onPort((id, kind, message) => {
        const port = ports.get(id)
        if (!port) return
        if (kind === 'disconnect') { ports.delete(id); port.gone = true; port.onDisconnect.fire(port) }
        else port.onMessage.fire(message, port)
      })
      runtime.connect = (...args) => {
        const info = args.find((arg) => arg && typeof arg === 'object') || {}
        let id = null
        const queued = []
        const port = {
          name: typeof info.name === 'string' ? info.name : '',
          gone: false,
          onMessage: event(),
          onDisconnect: event(),
          postMessage(message) {
            if (port.gone) throw new Error('Attempting to use a disconnected port object')
            if (id === null) queued.push(message)
            else bridge.post(id, message)
          },
          disconnect() {
            if (port.gone) return
            port.gone = true
            if (id !== null) { ports.delete(id); bridge.close(id) }
          },
        }
        bridge.open(port.name).then((opened) => {
          if (port.gone) return bridge.close(opened)
          id = opened
          ports.set(id, port)
          for (const message of queued.splice(0)) bridge.post(id, message)
        }, () => { port.gone = true; port.onDisconnect.fire(port) })
        return port
      }
    }
    const chrome = globalThis.chrome || (globalThis.chrome = {})
    Object.defineProperty(chrome, 'runtime', { value: runtime, configurable: true, enumerable: true, writable: true })
    if (!globalThis.browser) globalThis.browser = chrome
  })()`
  const key = `__litUserScripts${Math.random().toString(36).slice(2)}`
  function prepare(script) {
    if (!script.world || prepared.has(script.world)) return
    prepared.add(script.world)
    webFrame.setIsolatedWorldInfo(script.world, { name: script.name, ...(script.csp && { securityOrigin: location.origin, csp: script.csp }) })
    contextBridge.exposeInIsolatedWorld(script.world, key, bridgeFor(script))
    webFrame.executeJavaScriptInIsolatedWorld(script.world, [{ code: WORLD_SETUP(key) }]).catch((error) => console.error(`${script.name}:`, error))
  }
  function run(script) {
    prepare(script)
    return script.world
      ? webFrame.executeJavaScriptInIsolatedWorld(script.world, [{ code: script.code }])
      : webFrame.executeJavaScript(script.code)
  }
  const runSafely = (script) => { run(script).catch((error) => console.error(`${script.name}:`, error)) }

  // At document_start now, before the page's own scripts; document_end once
  // the page is parsed; document_idle soon after, or once it has loaded.
  let scripts = []
  try {
    scripts = ipcRenderer.sendSync('lit-user-scripts', location.href) || []
  } catch {}
  const at = (when) => scripts.filter((script) => script.runAt === when)
  // As in Chrome, document_start is once the page's root element is there,
  // before anything in it runs.
  const whenRoot = (callback) => {
    if (document.documentElement) return callback()
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return
      observer.disconnect()
      callback()
    })
    observer.observe(document, { childList: true })
  }
  if (at('document_start').length) whenRoot(() => { for (const script of at('document_start')) runSafely(script) })
  const parsed = () => {
    for (const script of at('document_end')) runSafely(script)
    let idle = false
    const whenIdle = () => {
      if (idle) return
      idle = true
      for (const script of at('document_idle')) runSafely(script)
    }
    window.addEventListener('load', whenIdle, { once: true })
    setTimeout(whenIdle, 200)
  }
  if (scripts.length) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', parsed, { once: true })
    else parsed()
  }

  ipcRenderer.on('lit-user-script-run', async (_event, id, script) => {
    try {
      const result = await run(script)
      let cloned
      try {
        cloned = structuredClone(result)
      } catch {}
      ipcRenderer.send('lit-user-script-ran', id, null, cloned)
    } catch (error) {
      ipcRenderer.send('lit-user-script-ran', id, String(error?.message || error))
    }
  })
}
