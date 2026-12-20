const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createAgentSetup, setupScript, codexModels } = require('../src/agent-setup')
const { workingFolder, createChatPanel } = require('../src/chat-panel')

// A home folder with `installed` commands in ~/.local/bin, and a stand-in
// execFile: the shell's environment has `shellPath` and `shellEnv`, each agent's status command
// exits as `signedIn` says ('slow' for a timeout), and Codex's catalog prints `catalog` (null to fail).
const CATALOG = JSON.stringify({ models: [{ slug: 'gpt-b', display_name: 'GPT-B', visibility: 'list', priority: 2 }, { slug: 'gpt-a', display_name: 'GPT-A', visibility: 'list', priority: 1 }] })
function setUp({ installed = [], shellPath = '/usr/bin:/bin', shellEnv = {}, signedIn = {}, env = {}, catalog = CATALOG } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-setup-'))
  const bin = path.join(home, '.local/bin')
  fs.mkdirSync(bin, { recursive: true })
  for (const command of installed) fs.writeFileSync(path.join(bin, command), '#!/bin/sh\n', { mode: 0o755 })
  const calls = []
  const opened = []
  const execFile = (file, args, options, callback) => {
    calls.push({ file, args, options })
    if (file === '/bin/zsh') {
      const printed = Object.entries({ PATH: shellPath, SHLVL: '2', ...shellEnv }).map(([name, value]) => `${name}=${value}\0`).join('')
      return callback(null, `Welcome!\n__LIT_ENV__\n${printed}__LIT_ENV__\n`)
    }
    if (args[0] === 'debug') return catalog === null ? callback(Object.assign(new Error('exit 2'), { code: 2 })) : callback(null, catalog)
    const answer = signedIn[path.basename(file)]
    if (answer === true) return callback(null, '')
    if (answer === 'slow') return callback(Object.assign(new Error('timed out'), { killed: true, code: null }))
    return callback(Object.assign(new Error('exit 1'), { code: 1 }))
  }
  const setup = createAgentSetup({ folder: () => path.join(home, 'Lit'), openPath: async (file) => { opened.push(file); return '' }, shell: '/bin/zsh', home, env: { PATH: '/usr/bin', ...env }, execFile, systemFolders: ['/nowhere/bin'] })
  return { home, bin, calls, opened, setup }
}

test('agents are found on the shell’s PATH or in the usual folders, and asked whether they are signed in', async () => {
  const { home, bin, calls, setup } = setUp({ installed: ['claude'], signedIn: { claude: true } })
  const status = { claude: await setup.status('claude'), codex: await setup.status('codex') }
  assert.deepEqual(status, { claude: { path: path.join(bin, 'claude'), signedIn: true }, codex: { path: null, signedIn: false } })
  assert.deepEqual(calls.find((call) => call.file.endsWith('claude')).args, ['auth', 'status'])
  // The shell is asked once, unless asked to look afresh.
  await setup.status('claude')
  assert.equal(calls.filter((call) => call.file === '/bin/zsh').length, 1)
  await setup.status('claude', true)
  assert.equal(calls.filter((call) => call.file === '/bin/zsh').length, 2)
  fs.rmSync(home, { recursive: true })
})

test('an agent signed out, or that can’t say, is told apart', async () => {
  const { home, bin, setup } = setUp({ installed: ['claude', 'codex'], signedIn: { codex: 'slow' } })
  assert.deepEqual({ claude: await setup.status('claude'), codex: await setup.status('codex') }, { claude: { path: path.join(bin, 'claude'), signedIn: false }, codex: { path: path.join(bin, 'codex'), signedIn: null } })
  fs.rmSync(home, { recursive: true })
})

test('Claude Code offers its aliases, and Codex the models its catalog lists, in its order, asked once', async () => {
  const { home, bin, calls, setup } = setUp({ installed: ['claude', 'codex'], shellEnv: { CODEX_HOME: '/c' } })
  const codex = path.join(bin, 'codex')
  assert.deepEqual((await setup.models('claude', path.join(bin, 'claude'))).map((model) => model.id), ['fable', 'opus', 'sonnet', 'haiku'])
  assert.deepEqual(await setup.models('codex', codex), [{ id: 'gpt-a', name: 'GPT-A' }, { id: 'gpt-b', name: 'GPT-B' }])
  // Asked of the very one found, with the run's environment.
  const asked = () => calls.filter((call) => call.args[0] === 'debug')
  assert.equal(asked()[0].file, codex)
  assert.deepEqual(asked()[0].args, ['debug', 'models'])
  assert.equal(asked()[0].options.env.CODEX_HOME, '/c')
  // Status doesn't wait for it; a fresh look asks again.
  await setup.status('claude')
  await setup.models('codex', codex)
  assert.equal(asked().length, 1)
  await setup.status('codex', true)
  await setup.models('codex', codex)
  assert.equal(asked().length, 2)
  fs.rmSync(home, { recursive: true })
})

test('a Codex that can’t say which models it has offers none, and is asked again', async () => {
  const { home, bin, calls, setup } = setUp({ installed: ['codex'], catalog: null })
  const codex = path.join(bin, 'codex')
  assert.deepEqual(await setup.models('codex', codex), [])
  assert.deepEqual(await setup.models('codex', codex), [])
  assert.equal(calls.filter((call) => call.args[0] === 'debug').length, 2)
  fs.rmSync(home, { recursive: true })
})

test('Codex’s catalog gives the models it lists, by name, hidden ones left out', () => {
  assert.deepEqual(codexModels(JSON.stringify({ models: [
    { slug: 'late', display_name: 'Late', visibility: 'list' },
    { slug: 'hidden', display_name: 'Hidden', visibility: 'hide', priority: 1 },
    { slug: 'first', display_name: 'First', visibility: 'list', priority: 1 },
    { slug: 'plain', visibility: 'list', priority: 2 },
    { display_name: 'No slug', visibility: 'list' },
    null,
  ] })), [{ id: 'first', name: 'First' }, { id: 'plain', name: 'plain' }, { id: 'late', name: 'Late' }])
  assert.deepEqual(codexModels('not json'), [])
  assert.deepEqual(codexModels('{"models": {}}'), [])
  assert.deepEqual(codexModels('null'), [])
})

test('a run gets the shell’s environment and the usual folders, and not the Claude Code session Lit ran in', async () => {
  const { home, calls, setup } = setUp({ shellPath: '/opt/tools/bin:/usr/bin', shellEnv: { ANTHROPIC_API_KEY: 'key', NOTE: 'two\nlines' }, env: { CLAUDECODE: '1', HOME: '/h', SHLVL: '1' }, installed: ['claude'] })
  const env = await setup.runEnv()
  // As the shell exported it, for the agents to sign in with, and asked
  // whether they are signed in with it too.
  assert.equal(env.ANTHROPIC_API_KEY, 'key')
  assert.equal(env.NOTE, 'two\nlines')
  assert.equal(env.SHLVL, '1', 'Not what only that shell had')
  await setup.status('claude')
  assert.equal(calls.find((call) => call.file.endsWith('claude')).options.env.ANTHROPIC_API_KEY, 'key')
  const folders = env.PATH.split(':')
  assert.equal(folders[0], '/opt/tools/bin')
  assert.ok(folders.includes(path.join(home, '.local/bin')))
  assert.ok(folders.includes('/nowhere/bin'))
  assert.equal(new Set(folders).size, folders.length, 'Each folder once')
  assert.equal(env.HOME, '/h')
  assert.equal('CLAUDECODE' in env, false)
  // On the shell's PATH counts as installed too.
  fs.mkdirSync(path.join(home, 'tools'))
  fs.writeFileSync(path.join(home, 'tools', 'codex'), '', { mode: 0o755 })
  const other = setUp({ shellPath: path.join(home, 'tools') })
  assert.equal(await other.setup.locate('codex'), path.join(home, 'tools', 'codex'))
  // Not a file it can run.
  fs.chmodSync(path.join(home, 'tools', 'codex'), 0o644)
  assert.equal(await other.setup.locate('codex', true), null)
  fs.rmSync(home, { recursive: true })
  fs.rmSync(other.home, { recursive: true })
})

test('setting up opens Terminal on a script that installs the agent if need be, then signs in', async () => {
  const { home, bin, opened, setup } = setUp({ installed: ['claude'] })
  assert.equal(await setup.setUp('codex'), null)
  const [file] = opened
  assert.equal(file, path.join(home, 'Lit', 'Set up Codex.command'))
  assert.equal(fs.statSync(file).mode & 0o777, 0o700)
  const script = fs.readFileSync(file, 'utf8')
  assert.match(script, /^#!\/bin\/zsh\n/)
  assert.match(script, /\necho "Installing Codex…"\nif ! curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| CODEX_NON_INTERACTIVE=1 sh; then /)
  assert.match(script, /\nset -o pipefail\n/)
  // Signing in to the one installed.
  assert.match(script, /\nagent="\$HOME\/\.local\/bin\/codex"\n/)
  assert.match(script, /\nif ! "\$agent" login; then echo; echo "Codex isn’t signed in\. .*"; exit 1; fi\n/)
  // One Lit found is signed in to as it is, never installed again.
  await setup.setUp('claude')
  const found = fs.readFileSync(opened[1], 'utf8')
  assert.doesNotMatch(found, /Installing/)
  assert.ok(found.includes(`\nagent='${path.join(bin, 'claude')}'\n`))
  assert.match(found, /\nif ! "\$agent" auth login; then /)
  assert.equal(await setup.setUp('gemini'), 'Unknown agent.')
  fs.rmSync(home, { recursive: true })
})

test('Claude Code’s setup uses its own installer and signs in to what it installed', () => {
  const script = setupScript('claude')
  assert.match(script, /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/)
  assert.match(script, /\nagent="\$HOME\/\.local\/bin\/claude"\n/)
  // A path Lit found is quoted for the shell.
  assert.match(setupScript('claude', "/Users/o'neil/bin/claude"), /\nagent='\/Users\/o'\\''neil\/bin\/claude'\n/)
  // It deletes itself.
  assert.match(script, /\nrm -f -- "\$0"\n/)
})

test('a setup Terminal can’t open says why', async () => {
  const { home } = setUp()
  const setup = createAgentSetup({ folder: () => path.join(home, 'Lit'), openPath: async () => 'No app', home, execFile: (_file, _args, _options, callback) => callback(new Error('none')), systemFolders: [] })
  assert.equal(await setup.setUp('claude'), 'Lit couldn’t open Terminal: No app')
  fs.rmSync(home, { recursive: true })
})

test('the working folder is the home folder unless the setting names another', () => {
  assert.equal(workingFolder('', '/Users/me'), '/Users/me')
  assert.equal(workingFolder('  ~  ', '/Users/me'), '/Users/me')
  assert.equal(workingFolder('~/Code', '/Users/me'), '/Users/me/Code')
  assert.equal(workingFolder('/tmp/x', '/Users/me'), '/tmp/x')
  assert.equal(workingFolder('Notes', '/Users/me'), '/Users/me/Notes')
})

test('windows share an in-flight check but see later login changes and a new catalog', async (t) => {
  const signedIn = { codex: true }
  const { home, calls, setup } = setUp({ installed: ['codex'], signedIn })
  t.after(() => fs.rmSync(home, { recursive: true }))
  const first = setup.status('codex')
  const second = setup.status('codex')
  const { path: file } = await first
  assert.equal((await second).signedIn, true)
  assert.equal(calls.length, 2, 'one login shell and one status command')
  await setup.models('codex', file)
  signedIn.codex = false
  assert.equal((await setup.status('codex')).signedIn, false)
  await setup.models('codex', file)
  assert.equal(calls.filter(({ args }) => args[0] === 'debug').length, 2)
  assert.equal(calls.filter(({ file }) => file === '/bin/zsh').length, 1)
})

test('the sidebar shows one agent and its models while the other waits, and ignores stale replies', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let state
  const webContents = {
    on() {}, focus() {}, loadFile() {}, setWindowOpenHandler() {}, close() {},
    isDestroyed: () => false,
    send(channel, value) { if (channel === 'chat-state') state = value },
  }
  const checks = []
  const catalogs = []
  const panel = createChatPanel({
    win: { contentView: { addChildView() {} } }, overlay: () => ({ webContents }),
    profile: { settings: { chatAgent: 'codex', chatClaudeModel: '', chatCodexModel: '' } },
    layout() {}, raise() {}, tabs: [], active: () => null,
    agentSetup: {
      status: (id) => id === 'claude' ? new Promise(() => {}) : new Promise((resolve) => checks.push(resolve)),
      models: () => new Promise((resolve) => catalogs.push(resolve)),
    },
  })
  t.after(() => panel.closeWindow())
  const draw = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.tick(100)
    return state.agents.find(({ id }) => id === 'codex')
  }
  panel.open()
  panel.check()
  const ready = { path: '/bin/codex', signedIn: true }
  checks[1](ready)
  assert.equal((await draw()).signedIn, true)
  assert.equal(state.checking, false)
  assert.equal(state.agents.find(({ id }) => id === 'claude').installed, null)
  checks[0]({ ...ready, signedIn: false })
  assert.equal((await draw()).signedIn, true)
  panel.check()
  checks[2]({ ...ready })
  await draw()
  catalogs[1]([{ id: 'new' }])
  assert.deepEqual((await draw()).models, [{ id: 'new' }])
  catalogs[0]([{ id: 'old' }])
  assert.deepEqual((await draw()).models, [{ id: 'new' }])
})

test('a shell that hangs is given up on, keeping the environment it gave before', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-setup-'))
  t.after(() => fs.rmSync(home, { recursive: true }))
  const asked = []
  const setup = createAgentSetup({ folder: () => home, openPath: async () => '', shell: '/bin/zsh', home, env: {}, systemFolders: [], execFile(_file, _args, options, callback) {
    asked.push(options)
    if (asked.length === 1) return callback(null, '__LIT_ENV__\nPATH=/opt/tools\0KEY=1\0__LIT_ENV__\n')
    callback(Object.assign(new Error('timed out'), { killed: true, code: null }), '')
  } })
  assert.equal((await setup.runEnv()).KEY, '1')
  const again = await setup.runEnv(true)
  assert.equal(asked.length, 2)
  assert.equal(again.KEY, '1')
  assert.equal(again.PATH.split(':')[0], '/opt/tools')
  // An interactive shell ignores SIGTERM.
  assert.equal(asked[0].killSignal, 'SIGKILL')
})

test('coming back to the window checks a signed-out agent afresh, but leaves a first check alone', async (t) => {
  const asked = []
  let answer
  const webContents = { on() {}, focus() {}, loadFile() {}, setWindowOpenHandler() {}, close() {}, isDestroyed: () => false, send() {} }
  const panel = createChatPanel({
    win: { contentView: { addChildView() {} } }, overlay: () => ({ webContents }),
    profile: { settings: { chatAgent: 'codex', chatClaudeModel: '', chatCodexModel: '' } },
    layout() {}, raise() {}, tabs: [], active: () => null,
    agentSetup: {
      status: (id, fresh) => new Promise((resolve) => {
        if (id !== 'codex') return
        asked.push(fresh)
        answer = resolve
      }),
      models: async () => [],
    },
  })
  t.after(() => panel.closeWindow())
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  panel.open()
  panel.windowFocused()
  assert.deepEqual(asked, [false])
  answer({ path: '/bin/codex', signedIn: false })
  await settle()
  panel.windowFocused()
  assert.deepEqual(asked, [false, true])
  answer({ path: '/bin/codex', signedIn: true })
  await settle()
  panel.windowFocused()
  assert.equal(asked.length, 2)
})
