const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { createAgents, nameOf } = require('../src/agents')

// A page that loads at once and reads as one heading.
function fakePage(url) {
  const page = new EventEmitter()
  Object.assign(page, {
    url,
    isDestroyed: () => false,
    getURL: () => page.url,
    getTitle: () => 'Page',
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    debugger: Object.assign(new EventEmitter(), {
      attached: false,
      isAttached() { return this.attached },
      attach() { this.attached = true },
      detach() { this.attached = false },
      async sendCommand(method) {
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2'] }, { nodeId: '2', parentId: '1', role: { value: 'heading' }, name: { value: 'Hi' }, backendDOMNodeId: 2, childIds: [] }] }
        if (method === 'DOM.getDocument') return { root: { nodeName: '#document', backendNodeId: 1 } }
        return {}
      },
    }),
  })
  setImmediate(() => page.emit('did-stop-loading'))
  return page
}

// Windows as main opens them, with just what agents use.
function fakeWindows() {
  const opened = []
  let nextTab = 1
  const makeTab = (url, agent) => ({ id: nextTab++, title: 'Page', url, agent, page: fakePage(url) })
  function createWindow({ profile, url, agent, inactive }) {
    const tabs = [makeTab(url, agent)]
    const controls = {
      win: Object.assign(new EventEmitter(), { focused: false, isFocused() { return this.focused } }),
      profile, inactive, tabs, activeId: tabs[0].id, released: [], kept: [],
      agentTabs: (who) => tabs.filter((tab) => tab.agent === who),
      openAgentTab(who, address) {
        const tab = makeTab(address, who)
        tabs.push(tab)
        controls.activeId = tab.id
        return tab
      },
      tabCount: () => tabs.length,
      isActive: (id) => id === controls.activeId,
      selectAgentTab(id) { controls.activate(id) },
      activate(id) { controls.activeId = id },
      closeTab(id) {
        const [tab] = tabs.splice(tabs.findIndex((each) => each.id === id), 1)
        tab.page.emit('destroyed')
      },
      loadAgentTab(tab, address) { tab.url = address; return Promise.resolve() },
      // `kept` has the ids each clean-up is to leave open, or null for none.
      releaseAgent(who, keep) {
        controls.released.push(who)
        controls.kept.push(keep && [...keep])
        for (const tab of tabs) if (tab.agent === who) tab.agent = null
      },
    }
    opened.push(controls)
    return controls
  }
  return { opened, createWindow, isOpen: (controls) => opened.includes(controls) }
}

// Lit's agents in a data folder of their own, the person answering each
// question with `answer(name)`.
function setUp(answer = () => PROFILES[0]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-agents-'))
  const asked = []
  const warned = []
  const windows = fakeWindows()
  const agents = createAgents({
    folder: () => folder,
    profiles: () => PROFILES,
    ask: async (name, signal) => { asked.push(name); return answer(name, signal) },
    createWindow: windows.createWindow,
    isOpen: windows.isOpen,
    version: '9.9.9',
    warn: (message) => warned.push(message),
  })
  return { folder, asked, warned, windows, agents, socket: path.join(folder, 'agent.sock') }
}
const PROFILES = [
  { id: 'default', name: 'Personal', settings: { searchEngine: 'duckduckgo' } },
  { id: 'work', name: 'Work', settings: { searchEngine: 'google' } },
]

const listening = (agents) => new Promise((resolve) => {
  const check = () => (agents.listening() ? resolve() : setTimeout(check, 5))
  check()
})

// A client on the socket: request(method, params) answers the reply;
// `closed` settles once Lit hangs up.
async function connect(socket, name = 'claude-code') {
  const connection = net.connect(socket)
  await new Promise((resolve, reject) => { connection.once('connect', resolve); connection.once('error', reject) })
  const waiting = new Map()
  let buffer = ''
  let nextId = 1
  connection.setEncoding('utf8')
  connection.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      waiting.get(message.id)?.(message)
    }
  })
  const closed = new Promise((resolve) => connection.on('close', resolve))
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    connection.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } })
  const call = async (tool, args = {}) => (await request('tools/call', { name: tool, arguments: args })).result
  return { connection, request, call, closed }
}

test('Lit listens on a socket only its user can open, while allowed', async () => {
  const { agents, socket, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  assert.equal(agents.socketPath(), socket)
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600)
  agents.enable(false)
  assert.equal(agents.listening(), false)
  assert.equal(fs.existsSync(socket), false)
  fs.rmSync(folder, { recursive: true })
})

test('an agent is asked about on its first tool, then works in a window of its own', async () => {
  const { agents, socket, asked, windows, folder } = setUp(() => PROFILES[1])
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const { result } = await client.request('tools/list')
  assert.equal(result.tools.length, 9)
  assert.deepEqual(asked, [], 'Listing tools asks nothing')
  const opened = await client.call('open', { url: 'news' })
  assert.ok(!opened.isError, opened.content[0].text)
  assert.deepEqual(asked, ['Claude Code'])
  // In the profile picked, searching with its engine, without taking focus.
  const [controls] = windows.opened
  assert.equal(controls.profile, PROFILES[1])
  assert.equal(controls.inactive, true)
  assert.equal(controls.tabs[0].url, 'https://www.google.com/search?q=news')
  assert.match(opened.content[0].text, /- heading "Hi" \[ref=e1\]/)
  // A second tab goes in the same window.
  await client.call('open', { url: 'https://example.com/' })
  assert.equal(windows.opened.length, 1)
  assert.equal(controls.agentTabs(controls.tabs[0].agent).length, 2)
  // The person looking at another of its tabs doesn't change which one it
  // acts on.
  controls.activate(controls.tabs[0].id)
  assert.match((await client.call('snapshot')).content[0].text, new RegExp(`- Tab: ${controls.tabs[1].id}\\n`))
  // The answer is kept for the harness.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'agents.json'), 'utf8')), { 'claude-code': 'work' })
  const again = await connect(socket)
  assert.ok(!(await again.call('tabs')).isError)
  assert.deepEqual(asked, ['Claude Code'])
  agents.enable(false)
  await Promise.all([client.closed, again.closed])
  // Gone, the agent's tabs stay, as plain ones.
  assert.equal(controls.released.length, 1)
  assert.ok(controls.tabs.every((tab) => tab.agent === null))
  fs.rmSync(folder, { recursive: true })
})

test('an agent refused is told so, and let go', async () => {
  const { agents, socket, asked, windows, folder } = setUp(() => null)
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket, 'codex-mcp-client')
  const refused = await client.call('open', { url: 'https://example.com/' })
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /didn’t let Codex control it/)
  await client.closed
  assert.deepEqual(asked, ['Codex'])
  assert.equal(windows.opened.length, 0)
  assert.equal(fs.existsSync(path.join(folder, 'agents.json')), false)
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('calls queued behind a refusal get it too, without asking again', async () => {
  const { agents, socket, asked, folder } = setUp(() => null)
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const results = await Promise.all([client.call('tabs'), client.call('snapshot'), client.call('tabs')])
  assert.deepEqual(asked, ['Claude Code'])
  assert.ok(results.every((result) => result.isError && /didn’t let/.test(result.content[0].text)))
  await client.closed
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('a call cancelled while it waits its turn never runs', async () => {
  let allow
  const { agents, socket, windows, folder } = setUp(() => new Promise((resolve) => { allow = () => resolve(PROFILES[0]) }))
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const first = client.call('tabs')
  await new Promise((resolve) => setTimeout(resolve, 20))
  // The open, queued behind the question, is cancelled before its turn.
  client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', id: 50, method: 'tools/call', params: { name: 'open', arguments: { url: 'https://example.com/' } } })}\n`)
  client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 50 } })}\n`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  allow()
  assert.ok(!(await first).isError)
  assert.ok(!(await client.call('tabs')).isError)
  assert.equal(windows.opened.length, 0)
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('a call cancelled while the person is asked about it never runs', async () => {
  let allow
  const { agents, socket, windows, folder } = setUp(() => new Promise((resolve) => { allow = () => resolve(PROFILES[0]) }))
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', id: 50, method: 'tools/call', params: { name: 'open', arguments: { url: 'https://example.com/' } } })}\n`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 50 } })}\n`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  allow()
  assert.ok(!(await client.call('tabs')).isError)
  assert.equal(windows.opened.length, 0)
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('a question about an agent that went closes, and the next is asked', async () => {
  const signals = []
  // The person never answers about Claude Code, whose question closes as
  // it goes.
  const { agents, socket, asked, folder } = setUp((name, signal) => {
    if (name !== 'Claude Code') return PROFILES[0]
    signals.push(signal)
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve(null)))
  })
  agents.enable(true)
  await listening(agents)
  const leaving = await connect(socket)
  leaving.call('tabs')
  await new Promise((resolve) => setTimeout(resolve, 20))
  leaving.connection.destroy()
  const next = await connect(socket, 'other-agent')
  assert.ok(!(await next.call('tabs')).isError)
  assert.deepEqual(asked, ['Claude Code', 'other-agent'])
  assert.equal(signals[0].aborted, true)
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('two connections from one harness, both new, are asked about once', async () => {
  const { agents, socket, asked, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const [one, two] = await Promise.all([connect(socket), connect(socket)])
  const results = await Promise.all([one.call('tabs'), two.call('tabs')])
  assert.ok(results.every((result) => !result.isError))
  assert.deepEqual(asked, ['Claude Code'])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('turned off while a socket left behind is in the way, Lit neither listens nor removes it', async () => {
  const { agents, socket, folder } = setUp()
  fs.writeFileSync(socket, '')
  // The file is in the way, and the setting goes off before Lit has found
  // out, or checked whether anything listens on it.
  agents.enable(true)
  agents.enable(false)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(agents.listening(), false)
  assert.equal(fs.statSync(socket).isFile(), true)
  fs.rmSync(folder, { recursive: true })
})

test('Stop in its window lets the agent go, and forgets it was allowed', async () => {
  const { agents, socket, asked, windows, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://example.com/' })
  const other = await connect(socket, 'other-agent')
  await other.call('tabs')
  // Another connection from the same harness, let in by the same answer,
  // with no window of its own yet.
  const twin = await connect(socket)
  assert.ok(!(await twin.call('tabs')).isError)
  agents.stopIn(windows.opened[0])
  await Promise.all([client.closed, twin.closed])
  assert.deepEqual(windows.opened[0].kept, [null], 'Its tabs all stay')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'agents.json'), 'utf8')), { 'other-agent': 'default' })
  // The other agent, which has no window there, keeps working.
  assert.ok(!(await other.call('tabs')).isError)
  // Back, it is asked again.
  const back = await connect(socket)
  await back.call('tabs')
  assert.deepEqual(asked, ['Claude Code', 'other-agent', 'Claude Code'])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('Stop that can’t be saved takes the saved answers away, or says so', async () => {
  const { agents, socket, windows, folder, warned } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://example.com/' })
  const file = path.join(folder, 'agents.json')
  // Its rewrite fails (a folder is in the way of the temporary file), so
  // the file goes.
  fs.mkdirSync(`${file}.tmp`)
  agents.stopIn(windows.opened[0])
  await client.closed
  assert.equal(fs.existsSync(file), false)
  assert.deepEqual(warned, [])
  // Where Lit can neither rewrite nor remove it, the person is told.
  fs.rmdirSync(`${file}.tmp`)
  const again = await connect(socket)
  await again.call('open', { url: 'https://example.com/' })
  fs.chmodSync(folder, 0o500)
  try {
    agents.stopIn(windows.opened[1])
    await again.closed
  } finally {
    fs.chmodSync(folder, 0o700)
  }
  assert.equal(fs.existsSync(file), true)
  assert.deepEqual(warned, ['Lit couldn’t forget that Claude Code was allowed'])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('a socket file left behind is replaced, but one in use is left alone', async () => {
  const { agents, socket, folder } = setUp()
  fs.writeFileSync(socket, '')
  agents.enable(true)
  await listening(agents)
  assert.equal(fs.statSync(socket).isSocket(), true)
  agents.enable(false)

  const other = net.createServer().listen(socket)
  await new Promise((resolve) => other.once('listening', resolve))
  const windows = fakeWindows()
  const theirs = createAgents({ folder: () => folder, profiles: () => PROFILES, ask: async () => null, createWindow: windows.createWindow, isOpen: windows.isOpen })
  theirs.enable(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(theirs.listening(), false)
  // Turning it off then leaves the other's socket where it is.
  theirs.enable(false)
  assert.equal(fs.existsSync(socket), true)
  await new Promise((resolve) => other.close(resolve))
  fs.rmSync(folder, { recursive: true, force: true })
})

test('closing its window lets the agent go, without forgetting it', async () => {
  const { agents, socket, asked, windows, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://example.com/' })
  windows.opened[0].win.emit('closed')
  await client.closed
  const back = await connect(socket)
  assert.ok(!(await back.call('tabs')).isError)
  assert.deepEqual(asked, ['Claude Code'])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('closing its last tab leaves it blank, and keeps the agent', async () => {
  const { agents, socket, windows, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://one.example/' })
  await client.call('open', { url: 'https://two.example/' })
  const [controls] = windows.opened
  const [first, second] = controls.tabs
  let listed = await client.call('tabs', { close: first.id })
  assert.deepEqual(controls.tabs, [second])
  assert.match(listed.content[0].text, new RegExp(`^- ${second.id}: Page — https://two.example/ \\(current\\)$`))
  listed = await client.call('tabs', { close: second.id })
  assert.deepEqual(controls.tabs, [second])
  assert.equal(second.url, 'about:blank')
  assert.ok(!listed.isError)
  assert.match(listed.content[0].text, new RegExp(`^Tab ${second.id} is the last in your window, so it was left on a blank page instead\\.\n`))
  // One whose page won't leave says so.
  controls.loadAgentTab = () => Promise.reject(new Error('ERR_ABORTED'))
  listed = await client.call('tabs', { close: second.id })
  assert.match(listed.content[0].text, new RegExp(`^Tab ${second.id} didn’t close`))
  agents.enable(false)
  await client.closed
  fs.rmSync(folder, { recursive: true })
})

test('finish hands its tabs and window over, and the agent can start again', async () => {
  const { agents, asked, windows, socket, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://one.example/' })
  await client.call('open', { url: 'https://two.example/' })
  const [first] = windows.opened
  const { id } = first.tabs[0]
  const done = await client.call('finish', { keep: [id] })
  assert.ok(!done.isError, done.content[0].text)
  assert.deepEqual(first.kept, [[id]])
  assert.ok(first.tabs.every((tab) => tab.agent === null))
  // Nothing there is the agent's any more; its next task has a new window.
  assert.match((await client.call('tabs')).content[0].text, /no tabs/)
  assert.equal((await client.call('tabs', { select: id })).isError, true)
  await client.call('open', { url: 'https://three.example/' })
  assert.equal(windows.opened.length, 2)
  // Closing the window it handed over doesn't end it.
  first.win.emit('closed')
  assert.ok(!(await client.call('tabs')).isError)
  assert.equal(asked.length, 1)
  agents.enable(false)
  await client.closed
  assert.deepEqual(windows.opened[1].kept, [null], 'Turned off, its tabs stay')
  fs.rmSync(folder, { recursive: true })
})

test('finish asks the person nothing', async () => {
  const { agents, asked, socket, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  assert.ok(!(await client.call('finish')).isError)
  assert.deepEqual(asked, [])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('an agent disconnecting is cleaned up after, but for the tab the person has in front of them', async () => {
  const { agents, windows, socket, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  for (const focused of [false, true]) {
    const client = await connect(socket)
    await client.call('open', { url: 'https://one.example/' })
    await client.call('open', { url: 'https://two.example/' })
    const controls = windows.opened.at(-1)
    controls.win.focused = focused
    client.connection.destroy()
    while (!controls.kept.length) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(controls.kept, [focused ? [controls.tabs[1].id] : []])
  }
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('an agent’s window left blank isn’t kept, even in front of the person', async () => {
  const { agents, windows, socket, folder } = setUp()
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://one.example/' })
  const [controls] = windows.opened
  controls.win.focused = true
  controls.tabs[0].page.getURL = () => 'about:blank'
  client.connection.destroy()
  while (!controls.kept.length) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(controls.kept, [[]])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('a deleted profile stops its agent', async () => {
  const profile = { id: 'gone', name: 'Gone', settings: { searchEngine: 'google' }, deleted: false }
  const { agents, socket, folder } = setUp(() => profile)
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  assert.ok(!(await client.call('tabs')).isError)
  profile.deleted = true
  const result = await client.call('tabs')
  assert.match(result.content[0].text, /profile you were using was deleted/)
  await client.closed
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('nameOf names harnesses as people know them', () => {
  assert.equal(nameOf({ name: 'claude-code' }), 'Claude Code')
  assert.equal(nameOf({ name: 'codex-mcp-client', title: 'Codex CLI' }), 'Codex')
  assert.equal(nameOf({ name: 'my-agent', title: 'My Agent' }), 'My Agent')
  assert.equal(nameOf({ name: 'x\u0007y' }), 'xy')
  assert.equal(nameOf({}), 'An agent')
  assert.equal(nameOf(null), 'An agent')
  assert.equal(nameOf({ name: 'a'.repeat(100) }).length, 60)
})

test('an agent started from the sidebar comes in by a door of its own, to its window, without asking', async () => {
  const { agents, asked, windows, folder } = setUp()
  // The window the sidebar is in, open already; the setting stays off.
  const controls = windows.createWindow({ profile: PROFILES[1], url: 'https://mine.example/' })
  controls.tabs[0].agent = null
  const door = await agents.openDoor({ profile: PROFILES[1], controls })
  assert.equal(agents.listening(), false)
  assert.equal(fs.statSync(door.socketPath).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.dirname(door.socketPath)).mode & 0o777, 0o700)
  const client = await connect(door.socketPath)
  const opened = await client.call('open', { url: 'news' })
  assert.ok(!opened.isError, opened.content[0].text)
  assert.deepEqual(asked, [], 'The person started it, so it isn’t asked about')
  // In that window, as its profile, never a window of its own.
  assert.equal(windows.opened.length, 1)
  assert.equal(controls.tabs.length, 2)
  assert.equal(controls.tabs[1].url, 'https://www.google.com/search?q=news')
  // Only its own tabs, never the person's.
  const listed = (await client.call('tabs')).content[0].text
  assert.doesNotMatch(listed, /mine\.example/)
  assert.ok(!fs.existsSync(path.join(folder, 'agents.json')), 'Nothing is remembered')
  // Closing the door lets it go and removes the socket; its tabs stay, as
  // the person's.
  door.close()
  await client.closed
  assert.equal(controls.released.length, 1)
  assert.deepEqual(controls.kept, [null], 'Not finished well, it keeps every tab')
  assert.equal(controls.tabs[1].agent, null)
  assert.equal(fs.existsSync(path.dirname(door.socketPath)), false)
  fs.rmSync(folder, { recursive: true })
})

test('a sidebar run that ended well is cleaned up after, but for its tab on show', async () => {
  const { agents, windows, folder } = setUp()
  const controls = windows.createWindow({ profile: PROFILES[0], url: 'https://mine.example/' })
  controls.tabs[0].agent = null
  const door = await agents.openDoor({ profile: PROFILES[0], controls })
  const client = await connect(door.socketPath)
  await client.call('open', { url: 'https://one.example/' })
  await client.call('open', { url: 'https://two.example/' })
  // The bridge can go before the run says how it ended, which decides.
  client.connection.destroy()
  await client.closed
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(controls.kept, [])
  door.close(true)
  assert.deepEqual(controls.kept, [[controls.tabs[2].id]])
  fs.rmSync(folder, { recursive: true })
})

test('an agent let in by a door can’t open a window once its own is gone', async () => {
  const { agents, windows, folder } = setUp()
  const controls = windows.createWindow({ profile: PROFILES[0], url: 'https://mine.example/' })
  const door = await agents.openDoor({ profile: PROFILES[0], controls })
  windows.opened.length = 0
  const client = await connect(door.socketPath)
  const opened = await client.call('open', { url: 'https://example.com/' })
  assert.equal(opened.isError, true)
  assert.equal(windows.opened.length, 0)
  door.close()
  fs.rmSync(folder, { recursive: true })
})

test('turning Allow agents off leaves an agent let in by a door working', async () => {
  const { agents, windows, folder } = setUp()
  const controls = windows.createWindow({ profile: PROFILES[0], url: 'https://mine.example/' })
  const door = await agents.openDoor({ profile: PROFILES[0], controls })
  const client = await connect(door.socketPath)
  agents.enable(true)
  await listening(agents)
  agents.enable(false)
  const opened = await client.call('open', { url: 'https://example.com/' })
  assert.ok(!opened.isError, opened.content[0].text)
  door.close()
  await client.closed
  fs.rmSync(folder, { recursive: true })
})
