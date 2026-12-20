// Coding agents (Claude Code, Codex, T3 Code, any that speaks MCP) driving
// Lit with the browser tools (src/browser-tools.js). While the Allow agents
// to control Lit setting is on, Lit listens on a Unix socket in its data
// folder (agent.sock), which only its own user can open, and never on a
// network port. An agent reaches it through src/agent-bridge.js, which its
// harness runs as an MCP server, and each connection is one agent with an
// MCP session of its own (src/mcp.js).
//
// The first time an agent calls a tool, Lit asks the person whether to let
// it, and as which profile; the answer is kept in agents.json, by the name
// the agent's harness gives (its MCP clientInfo), so it asks once per
// harness. The agent then works in a window of its own in that profile,
// signed in to what the profile is, in tabs marked as its own, and only in
// those: never another tab, a private window, or the profile's saved
// passwords, addresses and cards. Stop, in its window, disconnects it, and
// any other connection from its harness, and forgets the answer, so it asks
// again next time. Settings › Agents lists the harnesses let in, whether
// one is connected now, and revokes any of them the same way, from any
// window (grants and revoke).
//
// createAgents takes:
// - folder(): Lit's data folder.
// - profiles(): the profiles open, each as main keeps it.
// - ask(name, signal): asks the person whether to let the agent `name`
//   control Lit, until `signal` aborts (the agent went); answers the
//   profile picked, or null.
// - createWindow(options): opens a window, as main does; isOpen(controls):
//   whether one is still open.
// - version: Lit's version, for the agent.
// - warn(message, detail): tells the person something went wrong.
// - changed(): refresh the remembered agents in Settings.
//
// An agent the person starts from a window's agent sidebar (src/chat.js)
// comes in by a door of its own instead (openDoor): a socket made for that
// one run, in a folder only Lit's user can open, whatever the setting.
// Having been started by the person, it isn't asked about: it works in
// that window, beside the chat, as its profile, in tabs marked as its own
// until the run ends, under the same limits.
const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { createSession, lines } = require('./mcp')
const { TOOLS, createBrowserTools } = require('./browser-tools')
const { toUrl } = require('./url')
const errors = require('./errors')
const settingsStore = require('./settings')

const SOCKET = 'agent.sock'
// How long closing a tab is waited for, at most, in milliseconds.
const CLOSE_TIME = 5000
const ALLOWED = 'agents.json'

// What the agent is told of Lit as it connects.
const INSTRUCTIONS = 'Lit is the web browser of the person you work for. Your tabs open in a Lit window of your own, signed in to sites as the Lit profile they picked, so you can do on the web what they can. Start with open, read the page with snapshot, and act with click, type and press, naming elements by the refs a snapshot gives. They can watch you, and stop you at any time.'
// And an agent come in by a door, from the sidebar.
const DOOR_INSTRUCTIONS = 'Lit is the web browser of the person you are chatting with, in the sidebar of one of its windows. Your tabs open in that window, beside the chat, signed in to sites as their Lit profile, so you can do on the web what they can. Start with open, read the page with snapshot, and act with click, type and press, naming elements by the refs a snapshot gives. Your tabs become theirs once you answer, so in a later message open the page again. They can watch you, and stop you at any time.'

// How harnesses name themselves in their clientInfo, and the names people
// know them by.
const KNOWN_NAMES = { 'claude-code': 'Claude Code', 'codex-mcp-client': 'Codex', codex: 'Codex', 't3-code': 'T3 Code', t3code: 'T3 Code' }

// Text an agent gave, made fit to show: without control and invisible
// formatting characters (which could reorder or hide what is shown), at
// most `most` characters.
const visible = (text, most) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, '').trim().slice(0, most)

// The name to show for an agent, from its clientInfo: one of KNOWN_NAMES,
// else the title or name it gives, else 'An agent'.
function nameOf(client) {
  const known = typeof client?.name === 'string' && Object.hasOwn(KNOWN_NAMES, client.name) ? KNOWN_NAMES[client.name] : null
  const given = [known, client?.title, client?.name].find((each) => typeof each === 'string' && visible(each, 60))
  return given ? visible(given, 60) : 'An agent'
}

// An answer's id in Settings, from the name it was given by, which the
// agent chose and may be long.
const grantId = (key) => crypto.createHash('sha256').update(key, 'utf16le').digest('hex').slice(0, 24)

function createAgents({ folder, profiles, ask, createWindow, isOpen, version = '', warn = () => {}, changed = () => {} }) {
  // Whether Lit should be listening (the setting), and the server, while it
  // is or is trying to.
  let wanted = false
  let server = null
  // Each agent connected, and how many there have been, to number them.
  const live = new Set()
  let count = 0
  // One question to the person at a time.
  let asking = Promise.resolve()

  const socketPath = () => path.join(folder(), SOCKET)

  // Which profile each harness was let in as, by the name in its
  // clientInfo, read on first use; and what Settings should say if the file
  // couldn't be read or saved, '' if it could.
  let allowed = null
  let warning = ''
  const allowedFile = () => path.join(folder(), ALLOWED)
  function allowedNow() {
    if (allowed) return allowed
    try {
      const read = JSON.parse(fs.readFileSync(allowedFile(), 'utf8'))
      if (!read || typeof read !== 'object' || Array.isArray(read)) throw new Error('Invalid grants')
      allowed = read
    } catch (error) {
      if (error.code !== 'ENOENT') warning = 'Lit couldn’t read agents.json. Saved access may return after a restart.'
      allowed = {}
    }
    return allowed
  }

  // Keep the change in memory even if the disk is unwritable. If a
  // revocation can't be saved, remove the file so old access can't return.
  // Answers false if a revocation is still on disk.
  function setAllowed(next, revoking = false) {
    allowed = next
    try {
      settingsStore.save(allowedFile(), next)
      warning = ''
    } catch {
      warning = 'Lit couldn’t save agents.json. Changes apply for now, but previous access may return after a restart.'
      if (revoking) {
        try {
          fs.rmSync(allowedFile(), { force: true })
          warning = 'Lit couldn’t save the change and removed agents.json. All agents will need permission again after a restart.'
        } catch {
          return false
        }
      }
    } finally {
      changed()
    }
    return true
  }

  // Lets the agent in, as the profile it was let in as before, or as the
  // person answers; throws a refusal for the agent to read. `agent.key` is
  // the name it was let in by, which Stop forgets.
  async function admit(agent) {
    if (agent.profile && !agent.profile.deleted) return
    if (agent.profile) throw new Error('The Lit profile you were using was deleted.')
    const key = typeof agent.client.name === 'string' ? agent.client.name : ''
    const saved = () => key && profiles().find((profile) => profile.id === allowedNow()[key] && !profile.deleted)
    // Asked in turn, unless an answer for the same harness came first.
    let profile = saved()
    if (!profile) {
      const answer = asking.then(() => (agent.ended ? null : saved() || ask(agent.name, agent.gone.signal)))
      asking = answer.catch(() => {})
      profile = await answer
    }
    if (agent.ended) throw new Error('Lit stopped you.')
    if (!profile || profile.deleted) throw new Error(`The person using Lit didn’t let ${agent.name} control it.`)
    agent.profile = profile
    agent.key = key
    if (key && allowedNow()[key] !== profile.id) setAllowed({ ...allowedNow(), [key]: profile.id })
    else if (key) changed()
  }

  // An agent, connected on `socket`: what browser-tools needs of it (see
  // there), kept to its own window and the tabs it opened there. Come in
  // by a door, it starts let in, as `door.profile` in the window
  // `door.controls`.
  function connect(socket, door = null) {
    // `gone` aborts as it ends, closing a question about it.
    const agent = { id: ++count, name: nameOf(null), client: {}, profile: door?.profile ?? null, window: door?.controls ?? null, door: Boolean(door), last: null, ended: false, refused: null, key: '', socket, gone: new AbortController() }
    const windowOpen = () => Boolean(agent.window) && isOpen(agent.window)
    agent.tabs = () => (windowOpen() ? agent.window.agentTabs(agent) : [])
    // The tab it picked or opened last, whichever tab the person looks at;
    // once that is closed, the one on show, else its newest.
    agent.current = () => {
      const tabs = agent.tabs()
      return tabs.find((tab) => tab.id === agent.last) ?? tabs.find((tab) => agent.window.isActive(tab.id)) ?? tabs.at(-1) ?? null
    }
    const mine = (id) => agent.tabs().find((tab) => tab.id === id)
    agent.select = (id) => {
      if (!mine(id)) return false
      agent.window.activate(id, false)
      agent.last = id
      return true
    }
    // Closing the window's last tab would close the window, and so let the
    // agent go; that one is left on a blank page instead, answering
    // 'cleared'. Else answers true once the page has closed, or stayed when
    // the person was asked about leaving it (it is the agent's again, see
    // agentTabs), or a while has passed.
    agent.close = async (id) => {
      const tab = mine(id)
      if (!tab) return false
      if (agent.window.tabCount() === 1) {
        // Kept where it was if the page wouldn't leave, as if it stayed.
        const cleared = await agent.window.loadAgentTab(tab, 'about:blank').then(() => true, () => false)
        return cleared || tab.page.isDestroyed() || tab.page.getURL() === 'about:blank' ? 'cleared' : true
      }
      if (tab.page.isDestroyed()) {
        agent.window.closeTab(id, false)
        return true
      }
      let settled
      const done = new Promise((resolve) => { settled = resolve })
      const asked = () => setImmediate(settled)
      tab.page.once('destroyed', settled)
      tab.page.once('will-prevent-unload', asked)
      const timer = setTimeout(settled, CLOSE_TIME)
      agent.window.closeTab(id, false)
      await done
      clearTimeout(timer)
      tab.page.removeListener('destroyed', settled)
      tab.page.removeListener('will-prevent-unload', asked)
      return true
    }
    // Its first tab opens its window, without taking focus from where the
    // person is. Closing the window lets the agent go, as Stop does, though
    // it may come back without asking.
    agent.open = (url) => {
      let tab
      if (windowOpen()) tab = agent.window.openAgentTab(agent, url)
      else {
        agent.window = createWindow({ profile: agent.profile, url, agent, inactive: true })
        agent.window.win.once('closed', () => end(agent))
        ;[tab] = agent.window.agentTabs(agent)
      }
      agent.last = tab.id
      return tab
    }
    // Come in by a door, it never opens a window of its own: the run ends
    // with the window (see src/chat-panel.js).
    if (door) agent.open = (url) => {
      if (!windowOpen()) throw new Error('The Lit window you were working in was closed.')
      const tab = agent.window.openAgentTab(agent, url)
      agent.last = tab.id
      return tab
    }
    agent.navigate = (tab, url) => agent.window.loadAgentTab(tab, url)
    agent.resolve = (input) => toUrl(input, agent.profile.settings.searchEngine)
    agent.describeError = (tab) => (tab.error ? errors.describe(tab.error, tab.url).title : null)

    const tools = createBrowserTools(agent)
    agent.release = tools.release
    // Its calls run one at a time, in order.
    let queue = Promise.resolve()
    const session = createSession({
      serverInfo: { name: 'lit', title: 'Lit', version },
      instructions: door ? DOOR_INSTRUCTIONS : INSTRUCTIONS,
      tools: TOOLS,
      send(message) {
        if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
      },
      initialized(client) {
        agent.client = client
        agent.name = nameOf(client)
      },
      call(name, args, cancelled) {
        const run = queue.then(async () => {
          if (agent.ended) return { content: [{ type: 'text', text: 'Lit stopped you.' }], isError: true }
          // Cancelled while it waited its turn, it never runs.
          if (cancelled()) return { content: [{ type: 'text', text: 'Cancelled.' }], isError: true }
          // Calls queued behind a refusal get it too, without asking again.
          if (agent.refused) return { content: [{ type: 'text', text: agent.refused }], isError: true }
          try {
            await admit(agent)
          } catch (refusal) {
            // Refused, it is let go once it has the answer.
            agent.refused = refusal.message
            setImmediate(() => end(agent))
            return { content: [{ type: 'text', text: refusal.message }], isError: true }
          }
          // Or while the person was asked.
          if (cancelled()) return { content: [{ type: 'text', text: 'Cancelled.' }], isError: true }
          return tools.call(name, args)
        })
        queue = run.catch(() => {})
        return run
      },
    })
    socket.setEncoding('utf8')
    socket.on('data', lines(session.receive, () => end(agent)))
    socket.on('error', () => {})
    socket.on('close', () => end(agent))
    live.add(agent)
    return agent
  }

  // Disconnects the agent; its tabs stay, as the profile's own. Stopped by
  // the person (`forget`), it is asked about again next time.
  function end(agent, forget = false) {
    if (agent.ended) return
    agent.ended = true
    agent.gone.abort()
    live.delete(agent)
    agent.release()
    if (agent.window && isOpen(agent.window)) agent.window.releaseAgent(agent)
    const { key } = agent
    agent.socket.destroy()
    if (forget && key && Object.hasOwn(allowedNow(), key)) {
      const { [key]: _gone, ...rest } = allowedNow()
      if (!setAllowed(rest, true)) warn(`Lit couldn’t forget that ${agent.name} was allowed`, `It is stopped for now, but after Lit restarts it can control Lit again without asking. Check that Lit can change ${allowedFile()}.`)
    } else if (key) changed()
  }

  // Stop, in the window `controls`: every agent working there, and every
  // other connection let in by the same name, which would otherwise go on
  // as allowed.
  function stopIn(controls) {
    const here = [...live].filter((agent) => agent.window === controls)
    const keys = new Set(here.map((agent) => agent.key).filter(Boolean))
    for (const agent of [...live]) if (here.includes(agent) || keys.has(agent.key)) end(agent, true)
  }

  // The harnesses let in, for Settings › Agents, by name. items: [{ id, name,
  // client, profileId, connected }]. `name` is how it is known, `client`
  // the name it gave (fit to show, '' when the same), `profileId` the
  // profile it was let in as (which may since be deleted), `connected`
  // whether any connection let in by it is on now. Never for an agent.
  function grants() {
    const saved = allowedNow()
    const connected = new Set([...live].map((agent) => agent.key))
    const items = Object.keys(saved)
      .filter((key) => key && typeof saved[key] === 'string')
      .map((key) => {
        const name = nameOf({ name: key })
        const given = visible(key, 80)
        const id = grantId(key)
        // Distinguish names that would otherwise look identical after clipping or cleaning.
        const client = given === key ? given : `${given || '?'}… #${id.slice(0, 8)}`
        return { id, name, client: client === name ? '' : client, profileId: saved[key], connected: connected.has(key) }
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.client.localeCompare(b.client))
    return { items, warning }
  }

  // Remove matching grants together, including connections without a window.
  function forgetWhere(matches) {
    const saved = allowedNow()
    const keys = new Set(Object.keys(saved).filter((key) => matches(key, saved[key])))
    if (!keys.size) return
    const next = { ...saved }
    for (const key of keys) delete next[key]
    setAllowed(next, true)
    for (const agent of [...live]) if (keys.has(agent.key)) end(agent)
  }

  // Settings' Revoke, by a grant's id, and every grant to a profile as it is
  // deleted.
  const revoke = (id) => forgetWhere((key) => key && grantId(key) === id)
  const forgetProfile = (id) => forgetWhere((key, profileId) => key && profileId === id)

  // Listens while `on`, else stops listening and lets every agent go. A
  // socket file left by a Lit that crashed is replaced; one another Lit
  // is listening on is left to it.
  function enable(on) {
    wanted = on
    if (on && !server) listen(false)
    else if (!on && server) {
      const closing = server
      server = null
      // Only a socket it bound is its own to remove.
      const bound = closing.listening
      closing.close()
      // Those the sidebar started came in by doors of their own, which stay.
      for (const agent of [...live]) if (!agent.door) end(agent)
      if (bound) {
        try {
          fs.rmSync(socketPath(), { force: true })
        } catch {}
      }
    }
  }

  function listen(retry) {
    const at = socketPath()
    const next = net.createServer(connect)
    server = next
    next.on('error', (error) => {
      if (server !== next) return
      server = null
      if (error.code !== 'EADDRINUSE' || retry) return
      const probe = net.connect(at)
      probe.on('connect', () => probe.destroy())
      probe.on('error', () => {
        if (server || !wanted) return
        try {
          fs.rmSync(at, { force: true })
        } catch {}
        listen(true)
      })
    })
    try {
      fs.mkdirSync(path.dirname(at), { recursive: true })
    } catch {}
    // Made only its user's from the start (bind is synchronous), and so again.
    const mask = process.umask(0o177)
    try {
      next.listen(at, () => {
        if (server !== next || !wanted) return next.close()
        try {
          fs.chmodSync(at, 0o600)
        } catch {}
      })
    } finally {
      process.umask(mask)
    }
  }

  // A door for one run of an agent the person started from the sidebar of
  // the window `controls`, in `profile`: a socket in a new folder only
  // Lit's user can open. Answers { socketPath, close() } once it listens;
  // close() lets go of every agent come in by it and removes it.
  async function openDoor({ profile, controls }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-'))
    const at = path.join(dir, `${crypto.randomBytes(4).toString('hex')}.sock`)
    const inside = new Set()
    const door = net.createServer((socket) => inside.add(connect(socket, { profile, controls })))
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      door.close()
      for (const agent of inside) end(agent)
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {}
    }
    try {
      await new Promise((resolve, reject) => {
        door.once('error', reject)
        door.listen(at, resolve)
      })
      fs.chmodSync(at, 0o600)
    } catch (error) {
      close()
      throw error
    }
    door.on('error', () => {})
    return { socketPath: at, close }
  }

  return { enable, stopIn, openDoor, grants, revoke, forgetProfile, socketPath, listening: () => Boolean(server?.listening) }
}

module.exports = { createAgents, nameOf, SOCKET }
