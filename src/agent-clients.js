// How to add Lit to each coding agent as an MCP server, for Settings ›
// Agents to show and copy; Lit never changes another app's settings itself.
// `command` and `args` run this copy of Lit's bridge (agentBridge in
// src/main.js) and `socket` is where this Lit listens (src/agents.js), so
// what is copied reaches the very Lit it was copied from.
// Checked against each one's docs, linked in the README, and for the two
// commands, the CLIs themselves.
// Answers [{ name, guide, snippet }], `guide` saying where `snippet` goes.
// Plain Node, so it is tested in test/agent-clients.test.js.
const { TOOL_TIME } = require('./questions')

function agentClients({ command, args }, socket) {
  const env = { ELECTRON_RUN_AS_NODE: '1', LIT_AGENT_SOCKET: socket }
  const json = JSON.stringify({ mcpServers: { lit: { command, args, env } } }, null, 2)
  // A word for the shell, as it is.
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
  const launch = [command, ...args].map(quote).join(' ')
  const variables = Object.entries(env).map(([key, value]) => quote(key + '=' + value))
  const flags = (flag) => variables.map((variable) => flag + ' ' + variable).join(' ')
  return [
    {
      name: 'T3 Code',
      guide: 'In T3 Code’s Settings › Tools, for this Mac, add a server named lit with this command, arguments and environment, or paste this to a T3 Code agent and ask it to. Then start a new session.',
      snippet: json,
    },
    {
      name: 'Codex app',
      guide: 'Add this at the end of ~/.codex/config.toml, removing any lit section already there, then restart the app. Codex CLI reads it too.',
      // A JSON string is a valid TOML one too. At the end, as keys after a
      // section's heading are that section's.
      snippet: [
        '[mcp_servers.lit]',
        'command = ' + JSON.stringify(command),
        'args = ' + JSON.stringify(args),
        'tool_timeout_sec = ' + TOOL_TIME,
        '[mcp_servers.lit.env]',
        ...Object.entries(env).map(([key, value]) => key + ' = ' + JSON.stringify(value)),
      ].join('\n'),
    },
    {
      name: 'Codex CLI',
      guide: 'Run this in Terminal, then start a new session. The Codex app uses it too, once restarted.',
      snippet: `codex mcp add lit ${flags('--env')} -- ${launch}`,
    },
    {
      name: 'Claude Code CLI',
      guide: 'Run this in Terminal, then start a new session, or reconnect lit in /mcp. If lit already exists, run claude mcp remove --scope user lit first.',
      snippet: `claude mcp add --scope user lit ${flags('-e')} -- ${launch}`,
    },
    {
      name: 'Antigravity',
      guide: 'Add lit to the mcpServers in ~/.gemini/config/mcp_config.json, keeping any others there, then restart lit in Antigravity’s MCP servers.',
      snippet: json,
    },
    {
      name: 'Other (MCP)',
      guide: 'Add a local (stdio) MCP server named lit with this command, arguments and environment, then restart the agent.',
      snippet: json,
    },
  ]
}

module.exports = { agentClients }
