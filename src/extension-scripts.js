// User scripts (chrome.userScripts), which Electron lacks: the scripts
// managers such as Tampermonkey and Violentmonkey run, and content blockers'
// custom filters. An extension registers them here; each page's frames ask
// for the ones that match them as they start (src/user-scripts.js, a page
// preload), and run them in a world of the extension's own, or the page's.
// From its own world a script may message the extension
// (runtime.onUserScriptMessage and onUserScriptConnect), through main.
//
// A profile's extensions keep their scripts and worlds in its `Extension
// Scripts` folder, as <id>.json, across restarts and updates, as in Chrome.
// Scripts only run on sites the extension may reach. The matching is plain,
// tested in test/extension-scripts.test.js.
const fs = require('node:fs')
const path = require('node:path')
const { ipcMain, webContents } = require('electron')
const { matches, rightsOf } = require('./extensions')
const { globMatches } = require('./patterns')

const SCRIPTS_FOLDER = 'Extension Scripts'
const RUN_AT = ['document_start', 'document_end', 'document_idle']
const WORLDS = ['USER_SCRIPT', 'MAIN']

// Each profile's handlers for its pages' messages, by session. Electron
// takes one handler per channel, so these few serve every profile.
const bySession = new Map()
let listening = false
function listen() {
  if (listening) return
  listening = true
  const of = (event) => bySession.get(event.sender.session)
  // A frame asks synchronously, so it always gets an answer.
  ipcMain.on('lit-user-scripts', (event, url) => {
    let scripts = []
    try {
      scripts = of(event)?.forFrame(event, url) || []
    } catch {}
    event.returnValue = scripts
  })
  ipcMain.on('lit-user-script-ran', (event, ...args) => of(event)?.ran(event, ...args))
  ipcMain.on('lit-user-script-port', (event, ...args) => of(event)?.portMessage(event, ...args))
  const refuse = () => { throw new Error('This script can’t message its extension.') }
  ipcMain.handle('lit-user-script-message', (event, ...args) => (of(event)?.message || refuse)(event, ...args))
  ipcMain.handle('lit-user-script-connect', (event, ...args) => (of(event)?.connect || refuse)(event, ...args))
}

// A glob (* any run, ? one character) over a whole address.
const globOver = (glob, url) => globMatches(glob, url, { anyOne: true })

// Whether a registered script runs in a frame at `url` (`top` for a tab's
// own page rather than a frame in it).
function scriptMatches(script, url, top = true) {
  if (!top && !script.allFrames) return false
  if (!script.matches.some((pattern) => matches(pattern, url))) return false
  if (script.excludeMatches?.some((pattern) => matches(pattern, url))) return false
  if (script.includeGlobs?.length && !script.includeGlobs.some((glob) => globOver(glob, url))) return false
  if (script.excludeGlobs?.some((glob) => globOver(glob, url))) return false
  return true
}

// Checks scripts as Chrome does when they are registered or updated (all
// of them, before any is taken), throwing what is wrong.
function checkScript(script, { partial = false } = {}) {
  if (!script || typeof script !== 'object') throw new Error('A user script must be an object.')
  if (typeof script.id !== 'string' || !script.id || script.id.startsWith('_')) throw new Error(`Invalid user script id: "${script?.id}".`)
  const lists = ['matches', 'excludeMatches', 'includeGlobs', 'excludeGlobs']
  for (const key of lists) {
    if (script[key] !== undefined && (!Array.isArray(script[key]) || script[key].some((each) => typeof each !== 'string'))) throw new Error(`User script "${script.id}" has an invalid ${key}.`)
  }
  if (!partial && !script.matches?.length) throw new Error(`User script "${script.id}" must specify at least one match.`)
  if (script.js !== undefined) {
    if (!Array.isArray(script.js) || !script.js.length) throw new Error(`User script "${script.id}" must specify at least one js source.`)
    for (const source of script.js) {
      if (!source || (typeof source.code === 'string') === (typeof source.file === 'string')) throw new Error(`User script "${script.id}" must give each js source exactly one of code and file.`)
    }
  } else if (!partial) throw new Error(`User script "${script.id}" must specify at least one js source.`)
  if (script.runAt !== undefined && !RUN_AT.includes(script.runAt)) throw new Error(`User script "${script.id}" has an invalid runAt.`)
  if (script.world !== undefined && !WORLDS.includes(script.world)) throw new Error(`User script "${script.id}" has an invalid world.`)
  if (script.worldId !== undefined && (typeof script.worldId !== 'string' || script.worldId.startsWith('_'))) throw new Error(`User script "${script.id}" has an invalid worldId.`)
}
// A script as getScripts answers it, with Chrome's defaults filled in.
const described = (script) => ({ allFrames: false, runAt: 'document_idle', world: 'USER_SCRIPT', ...script })

// Sets up a profile's user scripts: `ses` its session, `router` the
// library's router, `folder` the profile's, `tabOf(webContents)` whether a
// page is one of its tabs (an object) or not (null), and `tabDetails(extension,
// webContents)` the tab as the extension may see it.
function createUserScripts({ ses, router, folder, tabOf, tabDetails }) {
  const rightsFor = rightsOf(router)
  const scriptsFolder = path.join(folder, SCRIPTS_FOLDER)
  // Extension id -> { scripts: Map id -> script, worlds: Map worldId ('' the
  // default) -> { csp, messaging } }, read on first use.
  const state = new Map()
  const fileOf = (id) => path.join(scriptsFolder, `${id}.json`)
  function stateOf(id) {
    if (!state.has(id)) {
      let saved = {}
      try {
        saved = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'))
      } catch {}
      const scripts = new Map()
      for (const script of Array.isArray(saved.scripts) ? saved.scripts : []) {
        try {
          checkScript(script)
          scripts.set(script.id, script)
        } catch {}
      }
      const worlds = new Map(Object.entries(saved.worlds && typeof saved.worlds === 'object' ? saved.worlds : {}))
      state.set(id, { scripts, worlds })
    }
    return state.get(id)
  }
  function save(id) {
    const { scripts, worlds } = stateOf(id)
    try {
      fs.mkdirSync(scriptsFolder, { recursive: true })
      fs.writeFileSync(`${fileOf(id)}.tmp`, JSON.stringify({ scripts: [...scripts.values()], worlds: Object.fromEntries(worlds) }))
      fs.renameSync(`${fileOf(id)}.tmp`, fileOf(id))
    } catch (error) {
      console.error('Couldn’t save an extension’s user scripts:', error.message)
    }
  }

  const handle = (name, callback) => router.handle(`userScripts.${name}`, (event, ...args) => {
    const extension = event.extension
    if (!extension.manifest.permissions?.includes('userScripts')) throw new Error('This extension doesn\'t have the "userScripts" permission.')
    return callback(extension, ...args)
  })
  const pick = (list, filter) => (Array.isArray(filter?.ids) ? list.filter((script) => filter.ids.includes(script.id)) : list)
  handle('register', ({ id }, scripts = []) => {
    const own = stateOf(id).scripts
    const ids = new Set()
    for (const script of scripts) {
      checkScript(script)
      if (own.has(script.id) || ids.has(script.id)) throw new Error(`Duplicate script id "${script.id}".`)
      ids.add(script.id)
    }
    for (const script of scripts) own.set(script.id, { ...script })
    save(id)
  })
  handle('update', ({ id }, scripts = []) => {
    const own = stateOf(id).scripts
    const next = scripts.map((script) => {
      if (!own.has(script?.id)) throw new Error(`Script with ID '${script?.id}' does not exist or is not fully registered.`)
      checkScript(script, { partial: true })
      const merged = { ...own.get(script.id), ...script }
      checkScript(merged)
      return merged
    })
    for (const script of next) own.set(script.id, script)
    save(id)
  })
  handle('unregister', ({ id }, filter) => {
    const own = stateOf(id).scripts
    for (const script of pick([...own.values()], filter)) own.delete(script.id)
    save(id)
  })
  handle('getScripts', ({ id }, filter) => pick([...stateOf(id).scripts.values()], filter).map(described))
  handle('configureWorld', ({ id }, { worldId = '', csp, messaging } = {}) => {
    stateOf(id).worlds.set(worldId, { ...(typeof csp === 'string' && { csp }), messaging: messaging === true })
    save(id)
  })
  handle('getWorldConfigurations', ({ id }) => [...stateOf(id).worlds].map(([worldId, world]) => ({ ...(worldId && { worldId }), ...world })))
  handle('resetWorldConfiguration', ({ id }, worldId = '') => {
    stateOf(id).worlds.delete(worldId)
    save(id)
  })

  // Isolated worlds, numbered for Electron, one per extension and worldId.
  // Keep 1000–1999 for Lit's own checks, video, page text and translation.
  const firstUserWorld = 2000
  const worldNumbers = new Map()
  const worldNumber = (id, worldId = '') => {
    const key = `${id}\n${worldId}`
    if (!worldNumbers.has(key)) worldNumbers.set(key, firstUserWorld + worldNumbers.size)
    return worldNumbers.get(key)
  }
  const world = (id, worldId = '') => stateOf(id).worlds.get(worldId) || stateOf(id).worlds.get('') || {}
  // A script's code, its sources joined: files from the extension's folder.
  function codeOf(extension, script) {
    return script.js.map((source) => {
      if (typeof source.code === 'string') return source.code
      const file = path.resolve(extension.path, source.file.replace(/^\//, ''))
      if (!file.startsWith(extension.path + path.sep)) return ''
      try {
        return fs.readFileSync(file, 'utf8')
      } catch {
        return ''
      }
    }).join('\n;\n')
  }
  const reaches = (extension, url) => rightsFor(extension).origins.some((pattern) => matches(pattern, url))
  // What runs in a frame at `url`, for the frame's preload: [{ extensionId,
  // world (an Electron world number, or 0 for the page's own), name, code,
  // runAt, messaging, csp }].
  function forFrame(url, top) {
    const found = []
    for (const extension of ses.extensions.getAllExtensions()) {
      if (!extension.manifest.permissions?.includes('userScripts') || !reaches(extension, url)) continue
      for (const script of stateOf(extension.id).scripts.values()) {
        if (!scriptMatches(script, url, top)) continue
        const main = script.world === 'MAIN'
        const config = main ? {} : world(extension.id, script.worldId)
        found.push({
          extensionId: extension.id,
          world: main ? 0 : worldNumber(extension.id, script.worldId),
          name: `${extension.name} user scripts`,
          code: codeOf(extension, script),
          runAt: script.runAt || 'document_idle',
          messaging: !main && config.messaging === true,
          csp: config.csp,
        })
      }
    }
    return found
  }

  // Frames ask as they start, before their page runs: only a tab's.
  const frameScripts = (event, url) => {
    const frame = event.senderFrame
    return tabOf(event.sender) && typeof url === 'string' && frame ? forFrame(url, !frame.parent) : []
  }

  // userScripts.execute: scripts run once in a tab's frames now.
  handle('execute', async (extension, { target = {}, js, world: inWorld = 'USER_SCRIPT', worldId } = {}) => {
    checkScript({ id: 'execute', matches: ['<all_urls>'], js, world: inWorld, worldId })
    const page = Number.isInteger(target.tabId) ? webContents.fromId(target.tabId) : null
    if (!page || page.isDestroyed() || page.session !== ses || !tabOf(page)) throw new Error(`No tab with id: ${target.tabId}.`)
    const frames = page.mainFrame.framesInSubtree.filter((frame) => (Array.isArray(target.frameIds)
      ? target.frameIds.includes(frame === frame.top ? 0 : frame.frameTreeNodeId)
      : target.allFrames || frame === frame.top))
    const code = codeOf(extension, { js })
    return Promise.all(frames.filter((frame) => reaches(extension, frame.url)).map(async (frame) => {
      const frameId = frame === frame.top ? 0 : frame.frameTreeNodeId
      const config = world(extension.id, worldId)
      try {
        const result = await runInFrame(frame, { extensionId: extension.id, world: inWorld === 'MAIN' ? 0 : worldNumber(extension.id, worldId), name: `${extension.name} user scripts`, code, messaging: inWorld !== 'MAIN' && config.messaging === true, csp: config.csp })
        return { frameId, documentId: '', result }
      } catch (error) {
        return { frameId, documentId: '', error: error.message }
      }
    }))
  })
  // Runs a script in one frame now, through its preload; answers its result.
  let runs = 0
  const running = new Map()
  const ran = (event, run, error, result) => {
    const waiting = running.get(run)
    if (!waiting) return
    running.delete(run)
    if (error) waiting.reject(new Error(error))
    else waiting.resolve(result)
  }
  function runInFrame(frame, script) {
    return new Promise((resolve, reject) => {
      const run = ++runs
      running.set(run, { resolve, reject })
      frame.send('lit-user-script-run', run, script)
      setTimeout(() => {
        if (running.delete(run)) reject(new Error('The script didn’t finish.'))
      }, 30_000)
    })
  }

  // Messages from scripts (runtime.sendMessage in their world), answered
  // by the extension's runtime.onUserScriptMessage listeners.
  let requests = 0
  const answers = new Map()
  const senderOf = async (extension, event, worldNumberIn) => {
    const frame = event.senderFrame
    const url = frame?.url || event.sender.getURL()
    const worldId = [...worldNumbers].find(([, number]) => number === worldNumberIn)?.[0].split('\n')[1]
    return {
      id: extension.id,
      url,
      origin: (() => { try { return new URL(url).origin } catch { return undefined } })(),
      frameId: frame && frame !== frame.top ? frame.frameTreeNodeId : 0,
      tab: await tabDetails(extension, event.sender).catch(() => undefined),
      ...(worldId && { userScriptWorldId: worldId }),
    }
  }
  // The extension a script's message is for, if its world may message it.
  const messagingExtension = (event, extensionId, number) => {
    if (!tabOf(event.sender)) return null
    const extension = ses.extensions.getExtension(extensionId)
    const worldId = [...worldNumbers].find(([key, each]) => each === number && key.startsWith(`${extensionId}\n`))?.[0].split('\n')[1]
    if (!extension || worldId === undefined || world(extensionId, worldId).messaging !== true) return null
    return extension
  }
  const hasListener = (extensionId, name) => (router.listeners.get(name) || []).some((listener) => listener.extensionId === extensionId)
  const message = async (event, extensionId, number, sent) => {
    const extension = messagingExtension(event, extensionId, number)
    if (!extension) throw new Error('This script can’t message its extension.')
    if (!hasListener(extensionId, 'runtime.onUserScriptMessage')) throw new Error('Could not establish connection. Receiving end does not exist.')
    const request = ++requests
    // Every page and worker of the extension listening hears it; the first to
    // answer does, and only when none will is the script told so.
    const listening = (router.listeners.get('runtime.onUserScriptMessage') || []).filter((listener) => listener.extensionId === extensionId).length
    const answer = new Promise((resolve, reject) => answers.set(request, { resolve, reject, extensionId, waiting: Math.max(1, listening) }))
    router.sendEvent(extensionId, 'runtime.onUserScriptMessage', request, sent, await senderOf(extension, event, number))
    return answer
  }
  router.handle('userScripts.respond', (event, request, response, none) => {
    const waiting = answers.get(request)
    // Only the extension asked answers.
    if (!waiting || waiting.extensionId !== event.extension.id) return
    if (none && --waiting.waiting > 0) return
    answers.delete(request)
    if (none) waiting.reject(new Error('The message port closed before a response was received.'))
    else waiting.resolve(response)
  })

  // Ports (runtime.connect in a script's world): messages both ways, by id.
  let ports = 0
  const open = new Map()
  const connect = async (event, extensionId, number, name) => {
    const extension = messagingExtension(event, extensionId, number)
    if (!extension) throw new Error('This script can’t connect to its extension.')
    if (!hasListener(extensionId, 'runtime.onUserScriptConnect')) throw new Error('Could not establish connection. Receiving end does not exist.')
    const port = ++ports
    const frame = event.senderFrame
    open.set(port, { extensionId, frame, contents: event.sender })
    event.sender.once('destroyed', () => closePort(port, 'frame'))
    router.sendEvent(extensionId, 'runtime.onUserScriptConnect', port, String(name ?? ''), await senderOf(extension, event, number))
    return port
  }
  function closePort(port, from) {
    const entry = open.get(port)
    if (!entry) return
    open.delete(port)
    if (from !== 'frame') {
      try {
        entry.frame?.send('lit-user-script-port', port, 'disconnect')
      } catch {}
    }
    if (from !== 'extension') router.sendEvent(entry.extensionId, 'lit.userScriptPort', port, 'disconnect')
  }
  const portMessage = (event, port, kind, sent) => {
    const entry = open.get(port)
    if (!entry || entry.contents !== event.sender) return
    if (kind === 'disconnect') closePort(port, 'frame')
    else router.sendEvent(entry.extensionId, 'lit.userScriptPort', port, 'message', sent)
  }
  router.handle('userScripts.portMessage', (event, port, kind, message) => {
    const entry = open.get(port)
    if (!entry || entry.extensionId !== event.extension.id) return
    if (kind === 'disconnect') closePort(port, 'extension')
    else {
      try {
        entry.frame?.send('lit-user-script-port', port, 'message', message)
      } catch {
        closePort(port, 'frame')
      }
    }
  })

  listen()
  bySession.set(ses, { forFrame: frameScripts, ran, message, connect, portMessage })

  // Pages ask for scripts only while an extension can have them.
  let preload = null
  const syncPreload = () => {
    const wanted = ses.extensions.getAllExtensions().some((extension) => extension.manifest.permissions?.includes('userScripts'))
    if (wanted && !preload) preload = ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'user-scripts.js') })
    else if (!wanted && preload) {
      ses.unregisterPreloadScript(preload)
      preload = null
    }
  }
  ses.extensions.on('extension-loaded', syncPreload)
  ses.extensions.on('extension-unloaded', () => setImmediate(syncPreload))

  ses.extensions.on('extension-unloaded', (_event, extension) => {
    state.delete(extension.id)
    for (const [port, entry] of open) if (entry.extensionId === extension.id) closePort(port, 'extension')
  })

  return {
    // An extension removed for good: its scripts go too.
    forget(id) {
      state.delete(id)
      return fs.promises.rm(fileOf(id), { force: true })
    },
  }
}

module.exports = { createUserScripts, scriptMatches, checkScript, SCRIPTS_FOLDER }
