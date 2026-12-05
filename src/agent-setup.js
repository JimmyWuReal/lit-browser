// Finding the agent sidebar's agents (src/chat.js) on the Mac, whether
// they are signed in, which models they offer, and setting them up when
// not: one button opens
// Terminal on a short script that installs the agent, if it isn't, and
// signs in to it.
// An app opened from the Dock or Finder gets a bare environment, not the
// one the person's shell sets up: the PATH these tools live on (Homebrew,
// npm's global folder, ~/.local/bin), and what they read, like an API key
// or CODEX_HOME. So the environment is read from their login shell, once,
// the usual folders added to its PATH, and runs get it too, working as
// they do in Terminal: Codex installed by npm needs `node` on the PATH, and
// both run commands through it.
// `createAgentSetup` takes:
// - folder(): Lit's data folder, where the setup scripts are written.
// - openPath(file): opens a file as Finder would (Electron's shell.openPath),
//   answering an error message, or '' once it opened.
// - shell, home, env: the person's shell, home folder and Lit's own
//   environment (process.env's by default).
// - execFile: child_process.execFile, and systemFolders, the folders
//   outside home looked in (SYSTEM_FOLDERS); stand-ins for tests.
// Plain Node, so it is tested in test/agent-setup.test.js.
const childProcess = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AGENTS } = require('./chat')

// How each agent is installed (by its own installer, which needs nothing
// else, putting it in `installed`) and signed in to, in Terminal, and how
// Lit asks whether it is signed in (exiting 0 when it is).
const SETUP = {
  claude: {
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    installed: '$HOME/.local/bin',
    signIn: ['auth', 'login'],
    status: ['auth', 'status'],
    // Its aliases, each for the latest model of its kind, so the list
    // needn't change as new ones come out. On some plans Fable bills to
    // usage credits, which `claude -p` never asks before doing, so its
    // `note` says so where it is picked.
    models: [
      { id: 'fable', name: 'Fable', note: 'may bill to usage credits' },
      { id: 'opus', name: 'Opus' },
      { id: 'sonnet', name: 'Sonnet' },
      { id: 'haiku', name: 'Haiku' },
    ],
  },
  codex: {
    // Without asking whether to start Codex, as signing in comes next.
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh',
    installed: '$HOME/.local/bin',
    signIn: ['login'],
    status: ['login', 'status'],
    // Codex says which models it offers (see codexModels).
    catalog: ['debug', 'models'],
  },
}

// Folders these tools are often in, besides what the shell's PATH says:
// under the home folder, then system-wide.
const HOME_FOLDERS = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', 'bin']
const SYSTEM_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

// How long the shell gets to say its PATH, and an agent to say whether it
// is signed in or which models it offers, in milliseconds.
const SHELL_TIME = 5000
const STATUS_TIME = 10_000

const MARK = '__LIT_ENV__'
// What only the shell that printed its environment had.
const SHELL_ONLY = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

// A word for the shell, as it is.
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`

// The script that sets up `id` in Terminal: installs it unless Lit found it
// at `file`, then signs in with that very one. It deletes itself as it
// starts.
function setupScript(id, file = null) {
  const { name, command } = AGENTS[id]
  const { install, installed, signIn } = SETUP[id]
  return [
    '#!/bin/zsh',
    `# Written by Lit to set up ${name} for its agent sidebar.`,
    'rm -f -- "$0"',
    // A download that fails fails the install, not just the shell after it.
    'set -o pipefail',
    'clear',
    `echo "Setting up ${name} for Lit."`,
    'echo',
    ...(file ? [`agent=${quoted(file)}`] : [
      `echo "Installing ${name}…"`,
      `if ! ${install}; then echo; echo "${name} didn’t install. Scroll up to see why."; exit 1; fi`,
      `agent="${installed}/${command}"`,
      'echo',
    ]),
    `echo "Signing in to ${name}…"`,
    `if ! "$agent" ${signIn.join(' ')}; then echo; echo "${name} isn’t signed in. Click the button in Lit to try again."; exit 1; fi`,
    'echo',
    `echo "All set. Go back to Lit to chat with ${name}. You can close this window."`,
    '',
  ].join('\n')
}

// The models Codex's catalog (`codex debug models`, JSON) lists for people
// to pick, in its order: [{ id, name }], or [] if it can't be read.
function codexModels(text) {
  let catalog
  try {
    catalog = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(catalog?.models)) return []
  return catalog.models
    .filter((model) => model && typeof model.slug === 'string' && model.slug && model.visibility === 'list')
    .sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity))
    .map((model) => ({ id: model.slug, name: typeof model.display_name === 'string' && model.display_name ? model.display_name : model.slug }))
}

function createAgentSetup({ folder, openPath, shell = process.env.SHELL || '/bin/zsh', home = os.homedir(), env = process.env, execFile = childProcess.execFile, systemFolders = SYSTEM_FOLDERS }) {
  // The environment as the person's shell sets it ({} if it couldn't
  // say): read once, and again only when asked to look afresh (after
  // setting up an agent, say).
  let shellEnv = null
  function readShellEnv() {
    return new Promise((resolve) => {
      // Interactive too, as many people set PATH in .zshrc. What the shell
      // prints as it starts is dropped by the marks; env says it the same
      // in any shell (fish's $PATH is a list), each variable ending in a
      // NUL, as values may hold new lines.
      execFile(shell, ['-ilc', `echo ${MARK}; /usr/bin/env -0; echo ${MARK}`], { timeout: SHELL_TIME, env, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout = '') => {
        const found = new RegExp(`${MARK}\\n(.*)\\0${MARK}`, 's').exec(String(stdout))
        const read = {}
        for (const entry of found ? found[1].split('\0') : []) {
          const equals = entry.indexOf('=')
          if (equals > 0 && !SHELL_ONLY.has(entry.slice(0, equals))) read[entry.slice(0, equals)] = entry.slice(equals + 1)
        }
        resolve(read)
      })
    })
  }
  async function readEnv(fresh) {
    if (!shellEnv || fresh) shellEnv = readShellEnv()
    return shellEnv
  }

  // The environment a run gets: Lit's own and the shell's, with the full
  // PATH. Not that of a Claude Code session Lit was started from, which
  // would make Claude Code refuse to start inside it.
  async function runEnv(fresh = false) {
    const read = await readEnv(fresh)
    const { CLAUDECODE: _session, ...rest } = { ...env, ...read }
    const folders = [...(read.PATH ?? '').split(':'), ...HOME_FOLDERS.map((each) => path.join(home, each)), ...systemFolders, ...(env.PATH ?? '').split(':')]
    return { ...rest, PATH: [...new Set(folders.filter(Boolean))].join(':') }
  }

  const executable = (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return fs.statSync(file).isFile()
    } catch {
      return false
    }
  }

  // Where `id`'s command is, or null.
  async function locate(id, fresh = false) {
    const { command } = AGENTS[id]
    return (await runEnv(fresh)).PATH.split(':').map((each) => path.join(each, command)).find(executable) ?? null
  }

  // Whether the agent at `file` is signed in: true, false, or null when it
  // couldn't say.
  async function signedIn(id, file, runEnvironment) {
    return new Promise((resolve) => {
      execFile(file, SETUP[id].status, { timeout: STATUS_TIME, env: runEnvironment }, (error) => {
        if (!error) return resolve(true)
        resolve(typeof error.code === 'number' ? false : null)
      })
    })
  }

  // Each agent's { path, signedIn }: path null while it isn't installed.
  // `fresh` reads the shell's PATH again, as after installing one.
  async function status(fresh = false) {
    const runEnvironment = await runEnv(fresh)
    const entries = await Promise.all(Object.keys(AGENTS).map(async (id) => {
      const file = await locate(id)
      return [id, { path: file, signedIn: file ? await signedIn(id, file, runEnvironment) : false }]
    }))
    return Object.fromEntries(entries)
  }

  // The models the agent at `file` offers to pick ([{ id, name }]): its
  // own list, or as many as it says it has ([] if it couldn't say),
  // asked once for each file unless `fresh`, and again after it couldn't.
  // Apart from status, as asking can take a while.
  const catalogs = new Map()
  function models(id, file, fresh = false) {
    const { models: listed = [], catalog } = SETUP[id]
    if (!catalog) return Promise.resolve(listed)
    if (fresh || !catalogs.has(file)) {
      const asked = runEnv().then((runEnvironment) => new Promise((resolve) => {
        execFile(file, catalog, { timeout: STATUS_TIME, env: runEnvironment, maxBuffer: 4 * 1024 * 1024 }, (error, stdout = '') => {
          const found = error ? [] : codexModels(String(stdout))
          if (!found.length && catalogs.get(file) === asked) catalogs.delete(file)
          resolve(found)
        })
      }))
      catalogs.set(file, asked)
    }
    return catalogs.get(file)
  }

  // Opens Terminal on the script that sets up `id`; answers why it
  // couldn't, if so.
  async function setUp(id) {
    if (!SETUP[id]) return 'Unknown agent.'
    const found = await locate(id, true)
    const file = path.join(folder(), `Set up ${AGENTS[id].name}.command`)
    try {
      fs.mkdirSync(folder(), { recursive: true })
      fs.writeFileSync(file, setupScript(id, found), { mode: 0o700 })
      fs.chmodSync(file, 0o700)
    } catch {
      return `Lit couldn’t write ${file}.`
    }
    const error = await openPath(file)
    return error ? `Lit couldn’t open Terminal: ${error}` : null
  }

  return { status, models, locate, runEnv, setUp }
}

module.exports = { createAgentSetup, setupScript, codexModels, SETUP }
