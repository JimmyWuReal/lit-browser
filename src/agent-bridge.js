// Lit's MCP server, as an agent's harness runs one: over stdio. It passes
// each line both ways between the harness and Lit's socket (see
// src/agents.js), so Lit itself answers everything. It runs on Lit's own
// binary in Node mode, so it needs no Node of its own:
//
//   ELECTRON_RUN_AS_NODE=1 /Applications/Lit.app/Contents/MacOS/Lit /Applications/Lit.app/Contents/Resources/agent-bridge.js
//
// The socket is agent.sock in Lit's data folder; LIT_AGENT_SOCKET names
// another. stdout carries only MCP messages; what went wrong goes to
// stderr, where harnesses keep their servers' logs.
//
// - Lit not listening yet (started alongside the agent, or just turning
//   the setting on): the bridge tries again for up to two seconds.
// - Still not, or the socket can't be opened: every request gets an error
//   saying why, and the bridge ends with the harness's input (exit 1).
// - Connected, it never reconnects: once Lit lets the agent go (Stop, the
//   person said no, the setting turned off, Lit quit) or the harness's
//   input ends, the bridge passes on what Lit sent and ends (exit 0, or 1
//   if the connection broke).
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const dataFolder = process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Lit')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Lit')
const socketPath = process.env.LIT_AGENT_SOCKET || path.join(dataFolder, 'agent.sock')

const NOT_LISTENING = 'Lit isn’t open, or “Allow agents to control Lit” is off in its Settings › Agents. Turn it on, then reconnect.'
// Errors that mean nothing listens there yet: no socket, or one left by a
// Lit that quit or crashed (Lit replaces it as it starts listening).
const NOT_YET = new Set(['ENOENT', 'ECONNREFUSED'])
// How often Lit is tried until the deadline, in milliseconds.
const RETRY = 100
const deadline = performance.now() + 2000

// Let pending stdout writes drain, including a final refusal from Lit.
function finish(code) {
  process.exitCode = code
  process.stdin.destroy()
}
// The harness can close its log pipe independently of MCP.
process.stderr.on('error', () => {})
process.stdout.on('error', () => process.exit(1))
process.stdin.on('error', () => process.exit(1))

// What the harness sends meanwhile waits, unread, in stdin.
function connect() {
  const socket = net.connect(socketPath)
  function notConnected(error) {
    if (NOT_YET.has(error.code) && performance.now() + RETRY < deadline) setTimeout(connect, RETRY)
    else unavailable(error)
  }
  socket.once('error', notConnected)
  socket.once('connect', () => {
    socket.off('error', notConnected)
    socket.on('error', (error) => {
      process.stderr.write(`Lost the connection to Lit (${error.code ?? error.message}). Reconnect to use Lit again.\n`)
    })
    socket.on('close', (failed) => {
      if (!failed && !process.stdin.readableEnded) {
        process.stderr.write('Lit ended this connection. The session may have been stopped or denied, agent access turned off, or Lit closed.\n')
      }
      finish(failed ? 1 : 0)
    })
    process.stdin.pipe(socket)
    socket.pipe(process.stdout)
  })
}

// Lit can't be reached at all: answers every request with why, until the
// harness's input ends.
function unavailable(error) {
  const detail = `Couldn’t connect to Lit at ${socketPath} (${error.code ?? error.message}).`
  const hint = NOT_YET.has(error.code) ? NOT_LISTENING : ''
  const why = hint || detail
  process.stderr.write(`${detail}${hint ? ' ' + hint : ''}\n`)
  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      let id
      try {
        ({ id } = JSON.parse(line))
      } catch {
        continue
      }
      if (id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: why } })}\n`)
    }
  })
  process.stdin.on('end', () => finish(1))
}

connect()
