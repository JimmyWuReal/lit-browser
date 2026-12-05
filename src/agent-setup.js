// Finding the agent sidebar's agents (src/chat.js) on the Mac, whether
// they are signed in, and setting them up when not: one button opens
// Terminal on a short script that installs the agent, if it isn't, and
// signs in to it.
// An app opened from the Dock or Finder gets a bare PATH, not the one the
// person's shell sets up, which is where these tools live (Homebrew, npm's
// global folder, ~/.local/bin). So the PATH is read from their login
// shell, once, with the usual folders added, and runs get it too: Codex
// installed by npm needs `node` on it, and both run commands through it.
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

// How each agent is installed and signed in to, in Terminal, and how Lit
// asks whether it is signed in (exiting 0 when it is).
const SETUP = {
  claude: {
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    // Where that installer puts it.
    installed: '$HOME/.local/bin',
    signIn: 'claude auth login',
    status: ['auth', 'status'],
  },
  codex: {
    install: [
      'if command -v brew >/dev/null 2>&1; then brew install --cask codex',
      'elif command -v npm >/dev/null 2>&1; then npm install -g @openai/codex',
      'else echo "Codex installs with Homebrew (https://brew.sh) or npm (https://nodejs.org). Install one of them, then try again."; exit 1; fi',
    ].join('\n'),
    installed: '',
    signIn: 'codex login',
    status: ['login', 'status'],
  },
}

// Folders these tools are often in, besides what the shell's PATH says:
// under the home folder, then system-wide.
const HOME_FOLDERS = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', 'bin']
const SYSTEM_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

// How long the shell gets to say its PATH, and an agent to say whether it
// is signed in, in milliseconds.
const SHELL_TIME = 5000
const STATUS_TIME = 10_000

const MARK = '__LIT_PATH__'

// The script that sets up `id` in Terminal: installs it if it isn't on the
// PATH, then signs in. It deletes itself as it starts.
function setupScript(id) {
  const { name, command } = AGENTS[id]
  const { install, installed, signIn } = SETUP[id]
  return [
    '#!/bin/zsh',
    `# Written by Lit to set up ${name} for its agent sidebar.`,
    'rm -f -- "$0"',
    'clear',
    `echo "Setting up ${name} for Lit."`,
    'echo',
    `if ! command -v ${command} >/dev/null 2>&1; then`,
    `  echo "Installing ${name}…"`,
    install.split('\n').map((line) => `  ${line}`).join('\n'),
    `  if [ $? -ne 0 ]; then echo; echo "${name} didn’t install. Scroll up to see why."; exit 1; fi`,
    ...(installed ? [`  export PATH="${installed}:$PATH"`] : []),
    'fi',
    'echo',
    `echo "Signing in to ${name}…"`,
    `if ! ${signIn}; then echo; echo "${name} isn’t signed in. Click the button in Lit to try again."; exit 1; fi`,
    'echo',
    `echo "All set. Go back to Lit to chat with ${name}. You can close this window."`,
    '',
  ].join('\n')
}

function createAgentSetup({ folder, openPath, shell = process.env.SHELL || '/bin/zsh', home = os.homedir(), env = process.env, execFile = childProcess.execFile, systemFolders = SYSTEM_FOLDERS }) {
  // The PATH as the person's shell sets it, as folders: read once, and
  // again only when asked to look afresh (after setting up an agent, say).
  let shellFolders = null
  function readShellPath() {
    return new Promise((resolve) => {
      // Interactive too, as many people set PATH in .zshrc. What the shell
      // prints as it starts is dropped by the marks; printenv says PATH
      // the same in any shell (fish's $PATH is a list).
      execFile(shell, ['-ilc', `echo ${MARK}; /usr/bin/printenv PATH; echo ${MARK}`], { timeout: SHELL_TIME, env }, (_error, stdout = '') => {
        const found = new RegExp(`${MARK}\\n(.*?)\\n${MARK}`, 's').exec(String(stdout))
        resolve(found ? found[1].trim().split(':').filter(Boolean) : [])
      })
    })
  }
  async function folders(fresh) {
    if (!shellFolders || fresh) shellFolders = readShellPath()
    const read = await shellFolders
    return [...new Set([...read, ...HOME_FOLDERS.map((each) => path.join(home, each)), ...systemFolders, ...(env.PATH ?? '').split(':').filter(Boolean)])]
  }

  // The environment a run gets: Lit's own, with the full PATH. Not that of
  // a Claude Code session Lit was started from, which would make Claude
  // Code refuse to start inside it.
  async function runEnv(fresh = false) {
    const { CLAUDECODE: _session, ...rest } = env
    return { ...rest, PATH: (await folders(fresh)).join(':') }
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
    return (await folders(fresh)).map((each) => path.join(each, command)).find(executable) ?? null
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

  // Opens Terminal on the script that sets up `id`; answers why it
  // couldn't, if so.
  async function setUp(id) {
    if (!SETUP[id]) return 'Unknown agent.'
    const file = path.join(folder(), `Set up ${AGENTS[id].name}.command`)
    try {
      fs.mkdirSync(folder(), { recursive: true })
      fs.writeFileSync(file, setupScript(id), { mode: 0o700 })
      fs.chmodSync(file, 0o700)
    } catch {
      return `Lit couldn’t write ${file}.`
    }
    const error = await openPath(file)
    return error ? `Lit couldn’t open Terminal: ${error}` : null
  }

  return { status, locate, runEnv, setUp }
}

module.exports = { createAgentSetup, setupScript, SETUP }
