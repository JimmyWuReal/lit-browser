const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { agentClients } = require('../src/agent-clients')

const bridge = { command: "/Jimmy's $Lit.app/Lit", args: ['/a "quote"/$(echo no)/bridge.js'] }
const socket = "/Jimmy's data/agent.sock"
const clients = agentClients(bridge, socket)
const snippet = (name) => clients.find((client) => client.name === name).snippet

test('JSON and Codex config preserve the bridge paths and environment', () => {
  const env = { ELECTRON_RUN_AS_NODE: '1', LIT_AGENT_SOCKET: socket }
  for (const name of ['T3 Code', 'Antigravity', 'Other (MCP)']) {
    assert.deepEqual(JSON.parse(snippet(name)), { mcpServers: { lit: { ...bridge, env } } })
  }
  assert.equal(snippet('Codex app'), [
    '[mcp_servers.lit]',
    'command = ' + JSON.stringify(bridge.command),
    'args = ' + JSON.stringify(bridge.args),
    'tool_timeout_sec = 3660',
    '[mcp_servers.lit.env]',
    'ELECTRON_RUN_AS_NODE = "1"',
    'LIT_AGENT_SOCKET = "' + socket + '"',
  ].join('\n'))
})

test('both CLI commands pass paths as literal shell arguments', () => {
  for (const [name, prefix, flag] of [
    ['Codex CLI', ['codex', 'mcp', 'add', 'lit'], '--env'],
    ['Claude Code CLI', ['claude', 'mcp', 'add', '--scope', 'user', 'lit'], '-e'],
  ]) {
    const output = execFileSync('/bin/sh', ['-c', "printf '%s\\n' " + snippet(name)], { encoding: 'utf8' })
    assert.deepEqual(output.trimEnd().split('\n'), [
      ...prefix, flag, 'ELECTRON_RUN_AS_NODE=1', flag, 'LIT_AGENT_SOCKET=' + socket,
      '--', bridge.command, ...bridge.args,
    ])
  }
})
