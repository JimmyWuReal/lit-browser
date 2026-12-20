// A window's agent sidebar: src/chat.html in a view at the right of its
// pages, where the person chats with Claude Code or Codex (src/chat.js).
// It keeps the window's tasks with each agent (src/chat-tasks.js), which
// go on out of sight, and the one selected for each, so switching agents
// and back loses neither. It runs the agents: each message is one run, in
// in the Working folder setting's folder, told of the window's open pages
// only those the person adds to that message (the paperclip's picker, or
// Ask in a page's right-click menu): the text they selected on the page on
// show, or else a page's text, read from their tab (src/page-text.js).
// Adding a page tells the agent what it says, never more: the agent gets
// no hold of the tab. And, while Let agents browse for you
// is on, with Lit's browser tools by a door of the run's own
// (openDoor in src/agents.js), so its tabs open in this window. A window
// closing stops its runs. Never in a private window, as the agents keep
// their own history of each conversation.
// `createChatPanel` takes what it needs of its window (see createWindow in
// src/window.js):
// - win, profile, overlay(name): the window, its profile, and a new view
//   for one of its own pages, whose messages main answers for this window
//   (src/messages.js, fromPopup('chat', ...)).
// - controls(): the window's controls, for an agent's door; tabs and
//   active(): its tabs and its active tab; addTab(options): opens a tab;
//   layout(): lays the window
//   out again, the panel's view with it (see place); raise(): puts the
//   popups back over everything; focusPage(): gives the active tab focus.
// - agentSetup (src/agent-setup.js), agents (src/agents.js), bridge: {
//   command, args }, how Lit's MCP bridge runs, and changeSetting: as in
//   main.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const chat = require('./chat')
const chatTasks = require('./chat-tasks')
const pageText = require('./page-text')
const { runInFrame } = require('./frames')

// How wide the panel is, at most half the pages' width.
const PANEL_WIDTH = 380
// How often, at most, a streaming reply is sent to the page, in milliseconds.
const SEND_EVERY = 40
// How many open pages one message can go with, and how much of their text
// all told, in characters: each page gets an even share, but never more
// than one page alone would (MAX_TEXT in src/page-text.js).
const MAX_PAGES = 6
const ALL_TEXT = 60_000
const shareOf = (count) => Math.min(pageText.MAX_TEXT, Math.floor(ALL_TEXT / Math.max(count, 1)))

// The folder a run works in: the Working folder setting's, ~ for the home
// folder, or the home folder when it is empty.
function workingFolder(setting, home = os.homedir()) {
  const chosen = setting.trim()
  if (!chosen) return home
  if (chosen === '~') return home
  return chosen.startsWith('~/') ? path.join(home, chosen.slice(2)) : path.resolve(home, chosen)
}

// Only a committed web page in this window. Never wake a tab to read it.
// Bound metadata too, since titles and addresses go in the CLI prompt.
function shareable(tab) {
  return tab && !tab.agent && !tab.error && !tab.leaving && !tab.asleep && !tab.sleeping &&
    tab.pageId && /^https?:\/\//i.test(tab.url) && tab.url.length <= 4096 &&
    !tab.page.isDestroyed() && tab.page.getURL() === tab.url
}

function openPages(tabs, active) {
  return tabs.filter(shareable)
    .sort((a, b) => (b === active) - (a === active) || b.seen - a.seen)
    .map((tab) => ({ pageId: tab.pageId, title: tab.title.slice(0, 256), url: tab.url, active: tab === active }))
}

function createChatPanel({ win, profile, isPrivate, overlay, controls, tabs, active, addTab, layout, raise, focusPage, agentSetup, agents, bridge, changeSetting }) {
  let view = null
  let shown = false
  // The window's tasks with each agent, and those of the one chatted with.
  // Runs, while they answer, by their task's id: { conversation, handle,
  // door }, the handle null until it starts.
  const histories = Object.fromEntries(Object.keys(chat.AGENTS).map((id) => [id, chatTasks.create(id)]))
  let tasks = histories[profile.settings.chatAgent]
  const runs = new Map()
  // Each agent's { path, signedIn }, from agentSetup, once known; the
  // check of it going on, if any; and the last setup error.
  const status = {}
  const checking = {}
  // The models each installed agent offers, once it has said.
  const offered = {}
  let problem = null
  let closed = false
  // What the next message goes with, as the person added it, in order:
  // at most one entry a tab, { id, tab, pageId, url, selection }, the page
  // at `url` in the tab `tab`, the one it loaded as `pageId` (see
  // src/tab.js), and `selection`, the text they selected on it, or null for
  // its whole text, read from that tab as the message goes. Only while that
  // tab, still in this window, awake and the person's, is on that very
  // page (live): the page loaded again, or another, may hold other things
  // typed. `reading` holds an entry for each tab whose selection is being
  // read, so a read that ends after the tab was added again or taken out
  // is dropped.
  let attached = []
  let nextAttached = 0
  const reading = new Map()

  const settings = () => profile.settings
  // The agent chatted with.
  const agentNow = () => tasks.current.agent
  const browsing = () => settings().chatBrowsing
  // The model `id` answers with ('' for its own default), and the models
  // it offers, once known.
  const modelOf = (id) => settings()[chat.AGENTS[id].modelSetting].trim()
  const modelsOf = (id) => offered[id] ?? []

  // What the page draws (see onChatState in src/preload.js).
  function state() {
    const current = agentNow()

    const pages = openPages(tabs, active())
    return {
      agent: current,
      agents: Object.entries(chat.AGENTS).map(([id, { name }]) => ({
        id,
        name,
        installed: status[id] ? Boolean(status[id].path) : null,
        signedIn: status[id]?.signedIn ?? null,
        running: [...runs.values()].some(({ conversation }) => conversation.agent === id),
        model: modelOf(id),
        models: offered[id] ?? null,
      })),
      checking: Boolean(checking[current]),
      problem,
      browsing: browsing(),
      model: { id: modelOf(current), name: chat.modelName(modelsOf(current), modelOf(current)) },
      page: pages.find((page) => page.active),
      // The open pages the picker offers (openPages), and what the next
      // message goes with: { id, pageId, title, url, quote }, `quote` an
      // excerpt of the text selected, or null for the whole page.
      pages,
      attached: attached.filter(live).map(({ id, pageId, title, url, selection }) => ({ id, pageId, title, url, quote: selection ? pageText.excerpt(selection) : null })),
      maxPages: MAX_PAGES,
      task: tasks.current.id,
      tasks: tasks.summary(),
      full: tasks.full,
      taskIds: Object.values(histories).flatMap((history) => history.ids()),
      messages: tasks.current.messages,
      running: tasks.current.running,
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

  // Looks for `id` again, apart from the other agent, which may take long
  // to answer or never do. `fresh` reads the shell's environment again too,
  // and overtakes a check going on, whose answer is then dropped.
  async function check(id, fresh = false) {
    if (checking[id] && !fresh) return
    const request = agentSetup.status(id, fresh)
    checking[id] = request
    send()
    const found = await request.catch(() => null)
    if (closed || checking[id] !== request) return
    delete checking[id]
    if (status[id]?.path !== found?.path) delete offered[id]
    status[id] = found
    send()
    loadModels(id)
  }

  // Then the models it offers, which can take longer to say; the ones
  // known stay if it can't say now. Dropped if it was checked again since.
  async function loadModels(id) {
    const found = status[id]
    if (!found?.path || checking[id]) return
    const models = await agentSetup.models(id, found.path).catch(() => [])
    if (closed || status[id] !== found) return
    if (models.length || !offered[id]) offered[id] = models
    send()
  }
  const live = (entry) => tabs.includes(entry.tab) && shareable(entry.tab) && entry.tab.pageId === entry.pageId && entry.tab.url === entry.url
  // Drop attachments and pending selections when their document changes.
  function prune() {
    attached = attached.filter(live)
    for (const [tab, entry] of reading) if (!live(entry)) reading.delete(tab)
  }
  // Adds `entry` in place of its tab's, or after the rest while there is
  // room; answers whether it was.
  function put(entry) {
    prune()
    const at = attached.findIndex((each) => each.tab === entry.tab)
    if (at >= 0) attached[at] = entry
    else if (attached.length < MAX_PAGES) attached.push(entry)
    else return false
    send()
    return true
  }
  const entryFor = (tab, selection = null) => ({ id: ++nextAttached, tab, title: tab.title.slice(0, 256), pageId: tab.pageId, url: tab.url, selection })

  // Adds a picked page to the next message: its whole text when
  // `whole`, else the text selected on it, if any, in `frame` or the
  // frame with focus; `fallback` (Chromium's copy, which may be cut short)
  // only if no frame answers, as one that does may leave out a selection on
  // purpose (in a card's field, say). With `only`, the selection or
  // nothing: never the whole page in its place; and with `quoted`, what
  // the right-click menu quoted, only a selection that holds it, as the
  // page may have changed it since. Answers once it is added.
  async function attach(tab, { whole = false, frame = null, fallback = '', only = false, quoted = '' } = {}) {
    if (isPrivate || !shareable(tab) || closed) return
    const entry = entryFor(tab)
    reading.set(tab, entry)
    if (!whole) {
      const read = await selectionIn(tab.page, frame)
      let selection = (read ?? pageText.sent(fallback)) || null
      const flat = (text) => text.replace(/\s+/g, ' ').trim()
      if (selection && quoted && !flat(selection).includes(flat(quoted).slice(0, 200))) selection = null
      entry.selection = selection
    }
    // Added again or taken out since, or the tab on another page.
    if (reading.get(tab) !== entry) return
    reading.delete(tab)
    if (!closed && live(entry) && (!only || entry.selection)) put(entry)
  }
  // The text selected in `page`: in `frame`, else in the frame with focus
  // or the page's own; '' for none, or null if no frame answered.
  async function selectionIn(page, frame) {
    if (page.isDestroyed()) return null
    const frames = frame ? [frame] : [...new Set([page.focusedFrame, page.mainFrame].filter(Boolean))]
    let answered = false
    for (const each of frames) {
      const answer = await pageText.read(each, runInFrame)
      answered ||= answer !== null
      const selection = pageText.selectionOf(answer)
      if (selection) return selection
    }
    return answered ? '' : null
  }
  // Takes out what `id` added, or everything without one.
  function detach(id = null) {
    if (id === null) {
      attached = []
      reading.clear()
    } else {
      const entry = attached.find((each) => each.id === id)
      if (!entry) return
      attached = attached.filter((each) => each !== entry)
      reading.delete(entry.tab)
    }
    send()
  }

  const ready = (id) => Boolean(status[id]?.path) && status[id].signedIn !== false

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

  // Opening adds its view, which stays once it has, hidden while closed,
  // so closing can slide it out (see place).
  let added = false
  function open() {
    if (isPrivate || closed) return
    const panel = viewOf()
    if (!added) {
      added = true
      win.contentView.addChildView(panel)
      raise()
    }
    if (!shown) {
      shown = true
      layout()
    }
    panel.webContents.focus()
    panel.webContents.send('chat-focus')
    const current = agentNow()
    check(current, Boolean(status[current]) && !ready(current))
    for (const id of Object.keys(chat.AGENTS)) {
      if (id !== current) check(id)
    }
    send()
  }

  function close() {
    if (!shown) return
    shown = false
    layout()
    focusPage()
  }

  // Where the panel goes, given the pages' room { x, y, width, height }:
  // answers the room left for the pages. It runs from `top`, the strip's
  // bottom, beside the toolbar's rows under it, to the pages' bottom, as
  // the tab sidebar does at the left. `framed` pages leave `gap` between.
  // `shown` is how far in it is, 0 to 1, between the two while it slides in
  // or out (see slideChat in src/window.js): it keeps its width and slides
  // in from the right, the pages giving way as it comes.
  let room = 0
  function place(area, { top, framed, gap, radius, hidden, shown: fraction }) {
    const width = Math.min(PANEL_WIDTH, Math.round(area.width / 2))
    const between = framed ? gap : 0
    // The room it takes from the pages, all the way in, for the toolbar.
    room = width + between
    if (!view) return area
    view.setVisible(!hidden && fraction > 0)
    if (hidden || fraction === 0) return area
    const left = Math.max(area.width - Math.round(room * fraction), 0)
    view.setBounds({ x: area.x + left + between, y: top, width, height: Math.max(area.y + area.height - top, 0) })
    view.setBorderRadius(framed ? radius : 0)
    return { ...area, width: left }
  }

  // Sends `text` to the selected task, with the pages the person
  // added (attach), which then no longer are: only those the
  // sidebar showed, as `shownIds` (ids of state's attached), as one whose
  // chip hasn't shown yet doesn't go. One shown but since taken out (its
  // tab moved on, say) refuses it all, so nothing goes the person didn't
  // see, nor less than they saw.
  // Acknowledge before looking up or starting the agent. The sidebar can
  // still show the previous task, agent, model or Send button for SEND_EVERY ms.
  function ask(text, id, model, shownIds, taskId = null) {
    if (isPrivate || closed || id !== agentNow() || model !== modelOf(id)) return false
    if (taskId !== null && taskId !== tasks.current.id) return false
    shownIds ??= []
    if (!Array.isArray(shownIds) || shownIds.length > MAX_PAGES || !shownIds.every(Number.isInteger)) return false
    const conversation = tasks.current
    text = typeof text === 'string' ? text.trim() : ''
    if (!text || conversation.running) return false
    prune()
    const adding = [...new Set(shownIds)].map((shownId) => attached.find((each) => each.id === shownId))
    if (adding.some((each) => !each) || !tasks.begin()) return false
    attached = attached.filter((each) => !adding.includes(each))
    for (const each of adding) reading.delete(each.tab)
    // Their titles as the chips showed them.
    const pages = adding.map(({ title, url, selection }) => ({ title, url, quote: selection ? pageText.excerpt(selection) : null }))
    conversation.running = true
    chat.addMessage(conversation, 'user', text, pages)
    const reply = chat.addMessage(conversation, 'agent')
    // The run, once it has started; until then, stop() ends it here.
    const entry = { conversation, handle: null, door: null }
    runs.set(conversation.id, entry)
    send()
    start({ conversation, model, text, adding, reply, entry })
    return true
  }

  // What goes to the agent of the pages `adding` (ask's entries): what was
  // selected on each, or else its text, read now from the person's own tab,
  // all cut to their share (shareOf). A page's text is dropped if its tab
  // went to another page, loaded it again, changed its address itself (a
  // single-page app's route), fell asleep or closed, meanwhile.
  function readPages(adding) {
    const share = shareOf(adding.length)
    return Promise.all(adding.map(async (each) => {
      const sent = { title: each.title, url: each.url }
      if (each.selection) return { ...sent, selection: pageText.cut(each.selection, share) }
      const answer = live(each) ? await pageText.read(each.tab.page.mainFrame, runInFrame) : null
      return { ...sent, text: live(each) ? pageText.cut(pageText.textOf(answer), share) : '' }
    }))
  }

  async function start({ conversation, model, text, adding, reply, entry }) {
    const id = conversation.agent
    const mine = () => runs.get(conversation.id) === entry
    const fail = (message) => {
      if (!mine()) return
      runs.delete(conversation.id)
      chat.apply(conversation, { type: 'error', message })
      chat.apply(conversation, { type: 'done' })
      conversation.unseen = conversation !== tasks.current
      send()
    }
    const pages = await readPages(adding)
    const file = status[id]?.path ?? (await agentSetup.locate(id))
    if (!file) {
      check(id, true)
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
      prompt: chat.promptFor(text, pages),
      cwd,
      env,
      session: conversation.session,
      lit,
      model,
      onEvent(event) {
        chat.apply(conversation, event)
        if (event.type === 'done') {
          if (mine()) runs.delete(conversation.id)
          // One the person stopped has nothing new to see.
          conversation.unseen = !event.stopped && conversation !== tasks.current
          door?.close(!event.stopped && !reply.error)
          // An error may be that it isn't signed in (any more).
          if (reply.error) check(id)
        }
        send()
      },
    })
  }

  // Stops the run of the task `taskId`, the one on show by default. It
  // can't browse from then on, however long it takes to end.
  function stop(taskId = tasks.current.id) {
    const entry = runs.get(taskId)
    if (!entry) return
    entry.door?.close()
    if (entry.handle) return entry.handle.stop()
    runs.delete(taskId)
    chat.apply(entry.conversation, { type: 'done', stopped: true })
    send()
  }

  return {
    isOpen: () => shown,
    open,
    close,
    toggle: () => (shown ? close() : open()),
    place,
    // The room it takes from the pages' right while it shows, as last laid out.
    room: () => room,
    ask,
    stop,
    // The exact document the picker showed, including after a reload at
    // the same address. Only the active page can supply a selection.
    attach(pageId, url, selection) {
      const tab = tabs.find((each) => each.pageId === pageId)
      if (!tab || tab.url !== url || (selection && tab !== active())) return
      attach(tab, { whole: !selection })
    },
    detach,
    clearContext(taskId) {
      if (taskId === tasks.current.id) detach()
    },
    // Ask in a page's right-click menu, or View › Ask Agent About This Page:
    // opens the sidebar with the page on show added, as attach does.
    askAbout(options) {
      if (isPrivate || closed) return
      // Asked first, before the sidebar takes focus from the page, which
      // may then change its selection.
      attach(active(), options)
      open()
    },
    // The agent chatted with, by name, for the right-click menu.
    agentName: () => chat.AGENTS[agentNow()].name,
    // Stop, in the strip: every run here.
    stopAll() {
      for (const id of [...runs.keys()]) stop(id)
    },
    // A new task with the current agent. The others stay, going on if they
    // were, and the page added goes with the new one.
    reset() {
      tasks.reset()
      send()
    },
    // Back to one of the current agent's tasks. The page added was for the
    // task left, so it is taken out.
    openTask(id) {
      if (id !== tasks.current.id && tasks.open(id)) detach()
    },
    // Forgets a task, unless it is running, and the page added for it.
    removeTask(id) {
      const selected = id === tasks.current.id
      if (!tasks.remove(id)) return
      if (selected) detach()
      else send()
    },
    choose(id) {
      if (!Object.hasOwn(histories, id) || id === agentNow()) return
      tasks = histories[id]
      tasks.current.unseen = false
      // New windows start with it too.
      if (settings().chatAgent !== id) changeSetting(profile, 'chatAgent', id)
      check(id, Boolean(status[id]) && !ready(id))
      send()
    },
    check: () => check(agentNow(), true),
    // The model picker (in the page) opened: the agents say which models
    // they have, if they haven't yet.
    loadModels: () => Object.keys(chat.AGENTS).forEach(loadModels),
    // Picked in the model picker: `value` as `id`'s model setting ('' for
    // its own default), for its next message in every window; and `id`
    // as the agent chatted with, if it wasn't.
    setModel(id, value) {
      if (!chat.AGENTS[id]) return
      changeSetting(profile, chat.AGENTS[id].modelSetting, value.trim())
      this.choose(id)
    },
    async setUp(id) {
      if (!chat.AGENTS[id]) return
      problem = await agentSetup.setUp(id)
      send()
    },
    openLink(url) {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) addTab({ url })
    },
    // The window came to the front: back from setting up an agent in
    // Terminal, maybe.
    windowFocused() {
      const current = agentNow()
      if (shown && status[current] && !ready(current)) check(current, true)
    },
    // The tab on show, or a setting, changed. Browsing turned off, runs
    // going on can't browse from then on.
    changed() {
      // A tab closed, asleep or on another page: what it added isn't any more.
      prune()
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

module.exports = { createChatPanel, workingFolder, openPages, shareOf, PANEL_WIDTH, MAX_PAGES }
