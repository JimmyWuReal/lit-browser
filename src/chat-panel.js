// A window's agent sidebar: src/chat.html in a view at the right of its
// pages, where the person chats with Claude Code or Codex (src/chat.js).
// It keeps the window's conversation with each agent, so switching agents
// and back loses neither, and runs the agents: each message is one run,
// in the Working folder setting's folder, told the page on show only when
// the person adds it to that message, and, while Let agents browse for you
// is on, with Lit's browser tools by a door of the run's own
// (openDoor in src/agents.js), so its tabs open in this window. A window
// closing stops its runs. Never in a private window, as the agents keep
// their own history of each conversation.
// `createChatPanel` takes what it needs of its window (see createWindow in
// src/window.js):
// - win, profile, overlay(name): the window, its profile, and a new view
//   for one of its own pages, whose messages main answers for this window
//   (src/messages.js, fromPopup('chat', ...)).
// - controls(): the window's controls, for an agent's door; active(): its
//   active tab; addTab(options): opens a tab; layout(): lays the window
//   out again, the panel's view with it (see place); raise(): puts the
//   popups back over everything; focusPage(): gives the active tab focus.
// - agentSetup (src/agent-setup.js), agents (src/agents.js), bridge: {
//   command, args }, how Lit's MCP bridge runs, and changeSetting,
//   openSettings(section), popup(items, run, at): as in main and the window.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const chat = require('./chat')

// How wide the panel is, at most half the pages' width.
const PANEL_WIDTH = 380
// How often, at most, a streaming reply is sent to the page, in milliseconds.
const SEND_EVERY = 40
// How long the model menu waits for the agent to say which models it has,
// in milliseconds.
const MENU_WAIT = 1000

// The folder a run works in: the Working folder setting's, ~ for the home
// folder, or the home folder when it is empty.
function workingFolder(setting, home = os.homedir()) {
  const chosen = setting.trim()
  if (!chosen) return home
  if (chosen === '~') return home
  return chosen.startsWith('~/') ? path.join(home, chosen.slice(2)) : path.resolve(home, chosen)
}

// The page on show the person can add to a message: a web page's title
// and address.
const shareable = (tab) => (tab && /^https?:/i.test(tab.url) && !tab.error ? { title: tab.title, url: tab.url } : null)

function createChatPanel({ win, profile, isPrivate, overlay, controls, active, addTab, layout, raise, focusPage, agentSetup, agents, bridge, changeSetting, openSettings, popup }) {
  let view = null
  let shown = false
  // The agent chatted with, the window's conversation with each, and each
  // one's run while it answers: { handle }, its handle null until it starts.
  let current = profile.settings.chatAgent
  const conversations = Object.fromEntries(Object.keys(chat.AGENTS).map((id) => [id, chat.conversation(id)]))
  const runs = new Map()
  // Each agent's { path, signedIn }, from agentSetup, or null until known;
  // whether it is being looked for; and the last setup error.
  let status = null
  // The models each installed agent offers, once it has said.
  const offered = {}
  let checking = false
  let problem = null
  let closed = false
  // Whether the model menu is waiting to open.
  let menuPending = false

  const settings = () => profile.settings
  const browsing = () => settings().chatBrowsing
  const page = () => shareable(active())
  // The model `id` answers with ('' for its own default), and the models
  // it offers, once known.
  const modelOf = (id) => settings()[chat.AGENTS[id].modelSetting].trim()
  const modelsOf = (id) => offered[id] ?? []

  // What the page draws (see onChatState in src/preload.js).
  function state() {
    return {
      agent: current,
      agents: Object.entries(chat.AGENTS).map(([id, { name }]) => ({
        id,
        name,
        installed: status ? Boolean(status[id]?.path) : null,
        signedIn: status ? status[id]?.signedIn ?? null : null,
        running: conversations[id].running,
      })),
      checking,
      problem,
      browsing: browsing(),
      model: { id: modelOf(current), name: chat.modelName(modelsOf(current), modelOf(current)) },
      page: page(),
      messages: conversations[current].messages,
      running: conversations[current].running,
    }
  }

  let sendTimer = null
  function send() {
    if (!view || sendTimer || closed) return
    sendTimer = setTimeout(() => {
      sendTimer = null
      if (!closed && !view.webContents.isDestroyed()) view.webContents.send('chat-state', state())
    }, SEND_EVERY)
  }

  // Looks for the agents again; `fresh` reads the shell's PATH again too.
  async function check(fresh = false) {
    if (checking) return
    checking = true
    send()
    try {
      status = await agentSetup.status(fresh)
    } catch {
      status = null
    }
    checking = false
    send()
    loadModels(fresh)
  }
  // Then the models each installed agent offers, which can take longer to
  // say; asked again on opening while one hasn't said.
  // Answers once they all have.
  function loadModels(fresh = false) {
    return Promise.all(Object.entries(status ?? {}).map(([id, { path: file }]) => {
      if (!file || (!fresh && offered[id]?.length)) return null
      return agentSetup.models(id, file, fresh).then((models) => {
        if (closed || status?.[id]?.path !== file) return
        offered[id] = models
        send()
      }, () => {})
    }))
  }
  const ready = (id) => Boolean(status?.[id]?.path) && status[id].signedIn !== false

  function viewOf() {
    if (view) return view
    view = overlay('chat')
    view.webContents.on('did-finish-load', send)
    // Links in replies open as tabs of the window (openLink); nothing else
    // leaves the page.
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', (event) => event.preventDefault())
    view.webContents.loadFile(path.join(__dirname, 'chat.html'))
    return view
  }

  function open() {
    if (isPrivate || closed) return
    const panel = viewOf()
    if (!shown) {
      shown = true
      win.contentView.addChildView(panel)
      raise()
      layout()
    }
    panel.webContents.focus()
    panel.webContents.send('chat-focus')
    if (!status || !ready(current)) check(Boolean(status))
    else loadModels()
    send()
  }

  function close() {
    if (!shown) return
    shown = false
    win.contentView.removeChildView(view)
    layout()
    focusPage()
  }

  // Where the panel goes, given the pages' room { x, y, width, height }:
  // answers the room left for the pages. `framed` pages leave `gap` between.
  function place(area, { framed, gap, radius, hidden }) {
    if (!shown) return area
    view.setVisible(!hidden)
    if (hidden) return area
    const width = Math.min(PANEL_WIDTH, Math.round(area.width / 2))
    const between = framed ? gap : 0
    const left = Math.max(area.width - width - between, 0)
    view.setBounds({ x: area.x + left + between, y: area.y, width, height: area.height })
    view.setBorderRadius(framed ? radius : 0)
    return { ...area, width: left }
  }

  // Sends `text`, with the page on show when `withPage` is its address, as
  // the sidebar showed it; a page since changed isn't added.
  async function ask(text, withPage = null) {
    const id = current
    const shown = page()
    const attached = withPage && shown?.url === withPage ? shown : null
    const conversation = conversations[id]
    text = typeof text === 'string' ? text.trim() : ''
    if (!text || conversation.running || closed) return
    conversation.running = true
    chat.addMessage(conversation, 'user', text, attached)
    const reply = chat.addMessage(conversation, 'agent')
    // The run, once it has started; until then, stop() ends it here.
    const entry = { handle: null, door: null }
    runs.set(id, entry)
    const mine = () => runs.get(id) === entry
    send()
    const fail = (message) => {
      if (!mine()) return
      runs.delete(id)
      chat.apply(conversation, { type: 'error', message })
      chat.apply(conversation, { type: 'done' })
      send()
    }
    const file = status?.[id]?.path ?? (await agentSetup.locate(id))
    if (!file) {
      check(true)
      return fail(`${chat.AGENTS[id].name} isn’t installed on this Mac. Set it up above, then try again.`)
    }
    const cwd = workingFolder(settings().chatFolder)
    if (!fs.existsSync(cwd)) return fail(`Lit can’t find the working folder ${cwd}. Change it in Settings › Agents.`)
    let door = null
    if (browsing()) {
      try {
        door = await agents.openDoor({ profile, controls: controls() })
      } catch {
        // It can still answer, without browsing.
      }
    }
    const env = await agentSetup.runEnv()
    // Stopped, or the window closed, while it got ready.
    if (!mine() || closed) {
      door?.close()
      return
    }
    // Browsing turned off while it got ready.
    if (door && !browsing()) {
      door.close()
      door = null
    }
    entry.door = door
    // A session belongs to the folder it ran in; Claude Code can't resume
    // it from another.
    if (conversation.cwd !== cwd) conversation.session = null
    conversation.cwd = cwd
    const lit = door && { command: bridge.command, args: bridge.args, env: { ELECTRON_RUN_AS_NODE: '1', LIT_AGENT_SOCKET: door.socketPath } }
    entry.handle = chat.run({
      agent: id,
      path: file,
      prompt: chat.promptFor(text, attached),
      cwd,
      env,
      session: conversation.session,
      lit,
      model: modelOf(id),
      onEvent(event) {
        chat.apply(conversation, event)
        if (event.type === 'done') {
          if (mine()) runs.delete(id)
          door?.close()
          // An error may be that it isn't signed in (any more).
          if (reply.error) check()
        }
        send()
      },
    })
  }

  // Stops `id`'s run, the current agent's by default. It can't browse from
  // then on, however long it takes to end.
  function stop(id = current) {
    const entry = runs.get(id)
    if (!entry) return
    entry.door?.close()
    if (entry.handle) return entry.handle.stop()
    runs.delete(id)
    chat.apply(conversations[id], { type: 'done', stopped: true })
    send()
  }

  return {
    isOpen: () => shown,
    open,
    close,
    toggle: () => (shown ? close() : open()),
    place,
    ask,
    stop,
    // Stop, in the strip: every run here.
    stopAll() {
      for (const id of [...runs.keys()]) stop(id)
    },
    // A new conversation with the current agent.
    reset() {
      stop()
      conversations[current] = chat.conversation(current)
      send()
    },
    choose(id) {
      if (!chat.AGENTS[id] || id === current) return
      current = id
      // New windows start with it too.
      if (settings().chatAgent !== id) changeSetting(profile, 'chatAgent', id)
      if (!ready(id)) check(Boolean(status))
      send()
    },
    check: () => check(true),
    // The model picker's menu, with the chosen one at `at` ({ x, y }, in
    // the sidebar's page): picking one sets the agent's model setting, for
    // its next message in every window. While the agent is still saying
    // which models it has, the menu waits for that a moment (agentSetup
    // asks once), then shows what it knows; clicks meanwhile do nothing.
    async modelMenu(at) {
      if (!view || !shown || menuPending) return
      const id = current
      const file = status?.[id]?.path
      if (file && !offered[id]) {
        menuPending = true
        await Promise.race([loadModels(), new Promise((resolve) => setTimeout(resolve, MENU_WAIT))])
        menuPending = false
        if (closed || !shown || current !== id) return
      }
      const bounds = view.getBounds()
      const items = chat.modelMenu(id, modelsOf(id), modelOf(id))
      popup(items, (command, value) => {
        if (command === 'settings') openSettings('agents')
        else if (command === 'model' && chat.AGENTS[id]) changeSetting(profile, chat.AGENTS[id].modelSetting, value)
      }, { x: bounds.x + at.x, y: bounds.y + at.y, item: items.findIndex((item) => item.checked) })
    },
    async setUp(id) {
      if (!chat.AGENTS[id]) return
      problem = await agentSetup.setUp(id)
      send()
    },
    openLink(url) {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) addTab({ url })
    },
    openSettings: () => openSettings('agents'),
    // The window came to the front: back from setting up an agent in
    // Terminal, maybe.
    windowFocused() {
      if (shown && status && !ready(current)) check(true)
    },
    // The tab on show, or a setting, changed. Browsing turned off, runs
    // going on can't browse from then on.
    changed() {
      if (!browsing()) for (const entry of runs.values()) entry.door?.close()
      send()
    },
    // Whether the person is in the sidebar, as when typing to an agent.
    hasFocus: () => Boolean(view && !view.webContents.isDestroyed() && view.webContents.isFocused()),
    // The window closed: its runs stop, and its page closes.
    closeWindow() {
      closed = true
      clearTimeout(sendTimer)
      for (const id of [...runs.keys()]) stop(id)
      view?.webContents.close()
    },
  }
}

module.exports = { createChatPanel, workingFolder, PANEL_WIDTH }
