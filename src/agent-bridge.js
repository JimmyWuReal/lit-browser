// Lit's MCP server, as an agent's harness runs one: over stdio. It passes
// each line both ways between the harness and Lit's socket (see
// src/agents.js), so Lit itself answers everything. It runs on Lit's own
// binary in Node mode, so it needs no Node of its own:
//
//   ELECTRON_RUN_AS_NODE=1 /Applications/Lit.app/Contents/MacOS/Lit /Applications/Lit.app/Contents/Resources/agent-bridge.js
//
// The socket is agent.sock in Lit's data folder; LIT_AGENT_SOCKET names
// another. If Lit isn't listening, every request gets an error saying why,
// and the bridge ends with the harness's input.
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const dataFolder = process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Lit')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Lit')
const socketPath = process.env.LIT_AGENT_SOCKET || path.join(dataFolder, 'agent.sock')

const NOT_LISTENING = 'Lit isn’t open, or “Allow agents to control Lit” is off in its Settings › Privacy & Security. Turn it on, then reconnect.'

const socket = net.connect(socketPath)
socket.on('connect', () => {
  process.stdin.pipe(socket)
  socket.pipe(process.stdout)
})
// Lit let the agent go (Stop, or the setting turned off), or quit.
socket.on('close', (failed) => { if (!failed) process.exit(0) })
socket.on('error', () => {
  process.stderr.write(`${NOT_LISTENING}\n`)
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
      if (id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: NOT_LISTENING } })}\n`)
    }
  })
  process.stdin.on('end', () => process.exit(1))
})
