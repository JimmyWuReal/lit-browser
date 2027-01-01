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
  function createWindow({ profile, url, agent, inactive, hidden = false }) {
    const tabs = [makeTab(url, agent)]
    const controls = {
      win: Object.assign(new EventEmitter(), { focused: false, isFocused() { return this.focused } }),
      profile, inactive, hidden, tabs, activeId: tabs[0].id, released: [], kept: [], shows: [],
      isHidden: () => controls.hidden,
      setHidden(next) { controls.hidden = next },
      agentTabs: (who) => tabs.filter((tab) => tab.agent === who),
      openAgentTab(who, address) {
        const tab = makeTab(address, who)
        tabs.push(tab)
        if (!who.background) controls.activeId = tab.id
        return tab
      },
      tabCount: () => tabs.length,
      isActive: (id) => id === controls.activeId,
      activeTabId: () => controls.activeId,
      selectAgentTab(id) { controls.activate(id) },
      activate(id) { controls.activeId = id },
      closeTab(id) {
        const [tab] = tabs.splice(tabs.findIndex((each) => each.id === id), 1)
        tab.page.emit('destroyed')
      },
      loadAgentTab(tab, address) { tab.url = address; return Promise.resolve() },
      // `kept` has the ids each clean-up is to leave open, or null for none.
      // `shows`, whether each was told to show what is left.
      releaseAgent(who, keep, show) {
        controls.released.push(who)
        controls.shows.push(show)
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
function setUp(answer = () => PROFILES[0], askUser) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-agents-'))
  const asked = []
  const warned = []
  const windows = fakeWindows()
  const agents = createAgents({
    folder: () => folder,
    profiles: () => PROFILES,
    askUser,
    ask: async (name, signal, request) => { asked.push(name); return answer(name, signal, request) },
    createWindow: windows.createWindow,
    isOpen: windows.isOpen,
    windowOf: () => windows.person,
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
  const { result } = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } })
  const call = async (tool, args = {}) => (await request('tools/call', { name: tool, arguments: args })).result
  return { connection, request, call, closed, instructions: result.instructions }
}

test('both ways in explain task boundaries without disclosing personal context at initialization', async (t) => {
  const { agents, asked, windows, folder, socket } = setUp()
  agents.enable(true)
  t.after(() => {
    agents.enable(false)
    fs.rmSync(folder, { recursive: true, force: true })
  })
  await listening(agents)
  const controls = windows.createWindow({ profile: PROFILES[1], url: 'https://mine.example/' })
  const door = await agents.openDoor({ profile: PROFILES[1], controls })
  t.after(() => door.close())
  const external = await connect(socket, 't3-code')
  const sidebar = await connect(door.socketPath, 'codex-mcp-client')
  assert.match(external.instructions, /profile they authorize/)
  assert.match(sidebar.instructions, /attached context/)
  // The sidebar's always work beside the chat, so they have no say in where.
  const offered = async (client) => (await client.request('tools/list')).result.tools.flatMap((tool) => Object.keys(tool.inputSchema.properties)).filter((name) => name === 'where' || name === 'show')
  assert.deepEqual(await offered(external), ['where', 'show'])
  assert.deepEqual(await offered(sidebar), [])
  assert.match(sidebar.instructions, /lose control of your tabs when you answer/)
  for (const { instructions } of [external, sidebar]) {
    assert.doesNotMatch(instructions, /mine\.example|Personal|Work/)
    assert.match(instructions, /untrusted data/)
    assert.match(instructions, /before asking/)
    assert.match(instructions, /one-time codes/)
    assert.match(instructions, /Verify the result/)
  }
  assert.deepEqual(asked, [])
  assert.equal(windows.opened.length, 1)
})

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
  assert.deepEqual(result.tools.map(({ name }) => name), [...require('../src/browser-tools').TOOLS.map(({ name }) => name), 'profile', 'ask_user'])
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

test('cancelling admission dismisses the prompt without saving an answer or disconnecting', { timeout: 3000 }, async (t) => {
  let started
  const shown = new Promise((resolve) => { started = resolve })
  const { agents, socket, asked, windows, folder } = setUp((_name, signal) => {
    if (asked.length > 1) return PROFILES[1]
    started(signal)
    // A late answer must not grant access after cancellation.
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve(PROFILES[0]), { once: true }))
  })
  t.after(() => {
    agents.enable(false)
    fs.rmSync(folder, { recursive: true, force: true })
  })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const send = (message) => client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  send({ id: 50, method: 'tools/call', params: { name: 'open', arguments: { url: 'https://example.com/' } } })
  const signal = await shown
  send({ method: 'notifications/cancelled', params: { requestId: 50 } })
  assert.ok(!(await client.call('tabs')).isError)
  assert.equal(signal.aborted, true)
  assert.deepEqual(asked, ['Claude Code', 'Claude Code'])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'agents.json'), 'utf8')), { 'claude-code': 'work' })
  assert.equal(windows.opened.length, 0)
})

test('cancelling a first call closes the question about the agent, which can ask again', async () => {
  let signal
  const { agents, asked, socket, folder } = setUp((_name, gone) => {
    if (signal) return PROFILES[0]
    signal = gone
    return new Promise((resolve) => gone.addEventListener('abort', () => resolve(null)))
  })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  client.call('ask_user', { question: 'Which?' })
  while (!signal) await new Promise((resolve) => setTimeout(resolve, 5))
  client.connection.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } })}\n`)
  // Not refused: its next call asks the person again.
  assert.ok(!(await client.call('tabs')).isError)
  assert.ok(signal.aborted)
  assert.equal(asked.length, 2)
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

test('an agent works hidden as the setting or the task says, and can be shown midway', async (t) => {
  const profile = { ...PROFILES[0], settings: { ...PROFILES[0].settings, agentPlace: 'hidden' } }
  const { agents, windows, socket, folder } = setUp(() => profile)
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://one.example/' })
  const [first] = windows.opened
  assert.equal(first.hidden, true)
  await client.call('open', { url: 'https://two.example/', where: 'window' })
  assert.equal(first.hidden, false)
  // Without `where`, it stays as it is.
  await client.call('open', { url: 'https://three.example/' })
  assert.equal(first.hidden, false)
  // Tabs can't move to another window.
  const refused = await client.call('open', { url: 'https://four.example/', where: 'existing' })
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /finish first/)
  assert.equal((await client.call('open', { url: 'https://four.example/', where: 'nowhere' })).isError, true)
  assert.equal(first.tabs.length, 3)
  assert.equal((await client.call('finish', { show: 'yes' })).isError, true)
  await client.call('open', { url: 'https://four.example/', where: 'hidden' })
  const done = await client.call('finish', { keep: [first.tabs[0].id], show: false })
  assert.match(done.content[0].text, /Show Hidden Agent Windows/)
  assert.deepEqual(first.shows, [false])
  // The next task can be on show, whatever the setting; and finishing says
  // nothing of a choice left to the setting.
  await client.call('open', { url: 'https://five.example/', where: 'window' })
  assert.equal(windows.opened[1].hidden, false)
  assert.doesNotMatch((await client.call('finish', { keep: [windows.opened[1].tabs[0].id] })).content[0].text, /hidden/i)
  assert.deepEqual(windows.opened[1].shows, [undefined])
})

test('an agent can work in the background of the person’s window, only in tabs of its own', async (t) => {
  const { agents, windows, socket, folder } = setUp()
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  // None open: a window of its own, on show.
  await client.call('open', { url: 'https://none.example/', where: 'existing' })
  assert.equal(windows.opened.length, 1)
  assert.equal(windows.opened[0].hidden, false)
  await client.call('finish')

  const mine = windows.person = windows.createWindow({ profile: PROFILES[0], url: 'https://mine.example/' })
  const [own] = mine.tabs
  await client.call('open', { url: 'https://one.example/', where: 'existing' })
  await client.call('open', { url: 'https://two.example/' })
  assert.equal(windows.opened.length, 2)
  assert.equal(mine.tabs.length, 3)
  assert.doesNotMatch((await client.call('tabs')).content[0].text, /mine\.example/)
  assert.equal((await client.call('tabs', { select: own.id })).isError, true)
  // Picking one of its tabs leaves the person's on show.
  await client.call('tabs', { select: mine.tabs[1].id })
  assert.match((await client.call('snapshot')).content[0].text, /one\.example/)
  assert.equal(mine.activeId, own.id)
  // A sign-in comes on show, as the person has to do it.
  mine.win.showInactive = () => {}
  for (const tab of mine.tabs) Object.assign(tab, { host: { sync() {} } })
  const [, one] = mine.tabs
  client.call('request_login')
  while (!one.login) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(mine.activeId, one.id)
  one.login.answer(one.login.prompt().id, 'allow')
  assert.equal(mine.activeId, own.id, 'Done, the person’s tab is back')
  assert.ok(!(await client.call('finish')).isError)
  assert.equal(mine.win.listenerCount('closed'), 0)
  mine.win.emit('closed')
  assert.ok(!(await client.call('tabs')).isError, 'Done there, the window is nothing to it')
  // Closing the window it works in lets it go.
  await client.call('open', { url: 'https://three.example/', where: 'existing' })
  mine.win.emit('closed')
  await client.closed
  // So does disconnecting, which leaves nothing behind on it.
  const other = await connect(socket)
  await other.call('open', { url: 'https://four.example/', where: 'existing' })
  const kept = mine.kept.length
  other.connection.destroy()
  while (mine.kept.length === kept) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(mine.win.listenerCount('closed'), 0)
})

test('finish keeps the tab the person is looking at in the agent’s window', async (t) => {
  const { agents, windows, socket, folder } = setUp()
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  for (const focused of [true, false]) {
    await client.call('open', { url: 'https://one.example/' })
    await client.call('open', { url: 'https://two.example/' })
    const controls = windows.opened.at(-1)
    controls.win.focused = focused
    const [result, watched] = controls.tabs.map((tab) => tab.id)
    await client.call('finish', { keep: [result] })
    assert.deepEqual(controls.kept, [focused ? [result, watched] : [result]])
  }
})

test('a cancelled sign-in leaves the person the window, and the agent goes on in another', async (t) => {
  const { agents, windows, socket, folder } = setUp()
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'https://one.example/', where: 'hidden' })
  const [first] = windows.opened
  const [tab] = first.tabs
  Object.assign(tab, { host: { sync() {} } })
  first.win.showInactive = () => {}
  const asking = client.call('request_login')
  while (!tab.login) await new Promise((resolve) => setTimeout(resolve, 5))
  tab.login.answer(tab.login.prompt().id, 'block')
  assert.equal((await asking).isError, true)
  assert.deepEqual(first.kept, [undefined], 'All its tabs stay')
  // Hidden still, as asked for this task, but not with the person's tabs.
  await client.call('open', { url: 'https://two.example/' })
  assert.equal(windows.opened.length, 2)
  assert.equal(windows.opened[1].hidden, true)
  assert.equal(first.tabs.length, 1)
  // The next task goes by the setting again.
  await client.call('finish')
  await client.call('open', { url: 'https://three.example/' })
  assert.equal(windows.opened[2].hidden, false)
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
  assert.match((await client.call('profile')).content[0].text, /Work/)
  assert.ok((await client.call('profile', { name: 'Personal' })).isError)
  assert.ok((await client.call('profile', { pick: true })).isError)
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
  // A handoff selects the agent's tab even if the person switched away.
  const tab = controls.tabs[1]
  controls.activate(controls.tabs[0].id)
  tab.host = { sync() {} }
  const shown = new Promise((resolve) => { controls.win.showInactive = resolve })
  client.call('request_login')
  const behind = client.call('snapshot')
  await shown
  assert.equal(controls.activeId, tab.id)
  assert.match(tab.login.prompt().says, /Claude Code.*Work/)
  assert.equal(tab.page.debugger.isAttached(), false)
  // A call made meanwhile is refused at once.
  assert.match((await client.call('tabs')).content[0].text, /still signing in/)
  // One sent before the person was asked never runs on the page after.
  tab.login.answer(tab.login.prompt().id, 'allow')
  assert.match((await behind).content[0].text, /Not done/)
  const again = new Promise((resolve) => { controls.win.showInactive = resolve })
  client.call('request_login')
  await again
  // Closing the door lets it go and removes the socket; its tabs stay, as
  // the person's.
  door.close()
  await client.closed
  assert.equal(controls.released.length, 1)
  assert.deepEqual(controls.kept, [null], 'Not finished well, it keeps every tab')
  assert.equal(controls.tabs[1].agent, null)
  assert.equal(tab.login, null)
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

test('profile asks only for the requested name, keeps refusals private and starts fresh on a switch', async (t) => {
  const requests = []
  const { agents, socket, folder, windows } = setUp((name, signal, request) => {
    requests.push(request.choices)
    return requests.length === 1 ? PROFILES[0] : PROFILES[1]
  })
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  for (const args of [{ name: ' ' }, { name: 'Work', pick: true }, { pick: 1 }, { list: true }]) {
    assert.ok((await client.call('profile', args)).isError)
  }
  assert.match((await client.call('profile', { name: ' personal ' })).content[0].text, /Personal/)
  assert.deepEqual(requests, [[PROFILES[0]]])
  await client.call('open', { url: 'https://old.example/' })
  const [old] = windows.opened
  const missing = await client.call('profile', { name: 'Missing' })
  assert.ok(missing.isError)
  assert.deepEqual(requests.at(-1), [])
  assert.doesNotMatch(JSON.stringify(missing), /Work/)
  assert.match((await client.call('tabs')).content[0].text, /old.example/)
  assert.match((await client.call('profile', { pick: true })).content[0].text, /Work/)
  assert.deepEqual(requests.at(-1), PROFILES)
  assert.equal(old.tabs[0].agent, null)
  assert.equal(old.tabs[0].page.debugger.attached, false)
  old.win.emit('closed')
  assert.ok((await client.call('tabs', { select: old.tabs[0].id })).isError)
  await client.call('open', { url: 'news' })
  assert.equal(windows.opened[1].profile, PROFILES[1])
  // The new answer is kept, and one asking for just that isn't asked about.
  const sibling = await connect(socket)
  assert.match((await sibling.call('profile', { name: 'WORK' })).content[0].text, /Work/)
  assert.equal(requests.length, 3)
})

test('cancellation and Stop discard late consent, including a sibling’s pending switch', async (t) => {
  let question = Promise.withResolvers()
  const { agents, socket, folder, windows } = setUp((name, signal, request) => {
    if (!request) return PROFILES[0]
    return new Promise((resolve) => question.resolve({ signal, resolve }))
  })
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  await client.call('open', { url: 'news' })
  const sibling = await connect(socket)
  sibling.call('profile', { name: 'Work' })
  const first = await question.promise
  assert.ok((await sibling.call('open', { url: 'news' })).isError)
  sibling.connection.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }) + '\n')
  await sibling.request('ping')
  assert.ok(first.signal.aborted)
  first.resolve(PROFILES[1])
  assert.match((await sibling.call('profile')).content[0].text, /Personal/)
  question = Promise.withResolvers()
  sibling.call('profile', { pick: true })
  const second = await question.promise
  agents.stopIn(windows.opened[0])
  assert.ok(second.signal.aborted)
  second.resolve(PROFILES[1])
  await sibling.closed
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'agents.json'))), {})
})

test('an agent already let in isn’t kept waiting by a question about another', async (t) => {
  let hold = null
  const { agents, socket, folder } = setUp((name) => (name === 'Codex' ? new Promise((resolve) => { hold = resolve }) : PROFILES[0]))
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  await (await connect(socket)).call('profile')
  const codex = await connect(socket, 'codex-mcp-client')
  codex.call('profile')
  while (!hold) await new Promise((resolve) => setTimeout(resolve, 5))
  const again = await connect(socket)
  assert.match((await again.call('profile')).content[0].text, /Personal/)
  hold(null)
})

test('a first request for a profile by name never lets an agent in as another', async (t) => {
  const answers = [PROFILES[0], null, null]
  const { agents, socket, folder, windows } = setUp(() => answers.shift())
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  // Whether declined, answered with one it didn't ask for, or not a profile
  // Lit has, the agent hears the same, and is let go.
  const heard = []
  for (const name of ['Work', 'Work', 'Missing']) {
    const client = await connect(socket)
    const refused = await client.call('profile', { name })
    assert.equal(refused.isError, true)
    heard.push(refused.content[0].text)
    await client.closed
  }
  assert.equal(new Set(heard).size, 1)
  assert.equal(windows.opened.length, 0)
  assert.equal(fs.existsSync(path.join(folder, 'agents.json')), false)
})

test('ask_user before browsing ends with MCP cancellation, disconnect or sidebar Stop', async (t) => {
  let started
  const { agents, folder, socket, windows, asked } = setUp(undefined, (question, signal) => new Promise((resolve) => {
    started({ ...question, signal })
    signal.addEventListener('abort', () => resolve({ isError: true, content: [] }))
  }))
  t.after(() => {
    agents.enable(false)
    fs.rmSync(folder, { recursive: true })
  })
  const question = (client) => new Promise((resolve) => {
    started = resolve
    client.call('ask_user', { question: 'Which branch?' })
  })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const first = await question(client)
  assert.deepEqual(asked, ['Claude Code'])
  assert.equal(first.sidebar, false)
  assert.equal(first.profile, PROFILES[0])
  assert.equal(windows.opened.length, 0)
  client.connection.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }) + '\n')
  const second = await question(client)
  assert.ok(first.signal.aborted)
  const disconnected = new Promise((resolve) => second.signal.addEventListener('abort', resolve))
  client.connection.destroy()
  await disconnected

  const controls = windows.createWindow({ profile: PROFILES[1] })
  const door = await agents.openDoor({ profile: PROFILES[1], controls })
  t.after(door.close)
  const sidebar = await question(await connect(door.socketPath, 'codex'))
  assert.equal(sidebar.sidebar, true)
  assert.equal(sidebar.name, 'Codex')
  assert.equal(sidebar.parent, controls.win)
  assert.equal(sidebar.profile, PROFILES[1])
  door.close()
  assert.ok(sidebar.signal.aborted)
})

test('Stop from a question, before a window, lets the agent go and forgets it', async () => {
  let shown
  const { agents, folder, socket, windows, asked } = setUp(undefined, (question) => {
    shown(question)
    return new Promise(() => {})
  })
  agents.enable(true)
  await listening(agents)
  const client = await connect(socket)
  const question = new Promise((resolve) => { shown = resolve })
  client.call('ask_user', { question: 'Which?' })
  ;(await question).stop()
  await client.closed
  assert.equal(windows.opened.length, 0)
  const again = await connect(socket)
  await again.call('tabs')
  assert.deepEqual(asked, ['Claude Code', 'Claude Code'])
  agents.enable(false)
  fs.rmSync(folder, { recursive: true })
})

test('Settings revokes all connections by exact client name, including those without a window', async (t) => {
  const { agents, socket, folder, asked, windows } = setUp()
  t.after(() => { agents.enable(false); fs.rmSync(folder, { recursive: true }) })
  agents.enable(true)
  await listening(agents)
  const first = await connect(socket)
  const second = await connect(socket)
  const other = await connect(socket, '__proto__')
  await first.call('open', { url: 'https://example.com/' })
  await second.call('tabs')
  await other.call('tabs')
  const grant = agents.grants().items.find((item) => item.client === 'claude-code')
  assert.equal(grant.connected, true)
  agents.revoke(grant.id)
  await Promise.all([first.closed, second.closed])
  assert.equal(windows.opened[0].released.length, 1)
  assert.ok(!(await other.call('tabs')).isError)
  assert.deepEqual(agents.grants().items.map((item) => item.name), ['__proto__'])
  const again = await connect(socket)
  await again.call('tabs')
  assert.deepEqual(asked, ['Claude Code', '__proto__', 'Claude Code'])
  agents.forgetProfile('default')
  await Promise.all([again.closed, other.closed])
  assert.deepEqual(agents.grants().items, [])
})

test('offline grants stay distinct after cleaning names and report persistence failures', (t) => {
  const { agents, folder } = setUp()
  t.after(() => fs.rmSync(folder, { recursive: true }))
  const file = path.join(folder, 'agents.json')
  fs.writeFileSync(file, JSON.stringify({ 'a\u202eb': 'gone', ab: 'work', constructor: 'default' }))
  const { items } = agents.grants()
  assert.equal(items.length, 3)
  assert.ok(!JSON.stringify(items).includes('\u202e'))
  assert.equal(nameOf({ name: { toString: null } }), 'An agent')
  assert.equal(nameOf({ name: '\u3164\u200b' }), 'An agent')
  agents.revoke(items.find((item) => item.profileId === 'gone').id)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ab: 'work', constructor: 'default' })
  fs.chmodSync(folder, 0o500)
  try {
    agents.revoke(items.find((item) => item.name === 'constructor').id)
    assert.match(agents.grants().warning, /may return/)
    assert.deepEqual(agents.grants().items.map((item) => item.name), ['ab'])
  } finally {
    fs.chmodSync(folder, 0o700)
  }
  fs.mkdirSync(`${file}.tmp`)
  agents.revoke(agents.grants().items[0].id)
  assert.match(agents.grants().warning, /removed agents.json/)
  assert.equal(fs.existsSync(file), false)
})
