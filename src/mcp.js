// The Model Context Protocol, as much of it as Lit serves: JSON-RPC
// messages, one per line (the protocol's stdio framing, which
// src/agent-bridge.js passes along unchanged), for a server with tools and
// nothing else. src/agents.js gives each agent's connection a session.
// Plain Node, so it is tested in test/mcp.test.js.

// The protocol versions Lit speaks, newest first. A client asking for
// another gets the newest, and may hang up if it can't speak it.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
// A line longer than this (in characters) is no message Lit wants.
const MAX_LINE = 4 * 1024 * 1024

// Calls `onLine` with each line of text in a stream's chunks (strings);
// answers the function to give each chunk. One too long goes to
// `onTooLong` instead, and the rest of it is dropped.
function lines(onLine, onTooLong = () => {}) {
  let buffer = ''
  let skipping = false
  return (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (skipping) { skipping = false; continue }
      if (line.length > MAX_LINE) onTooLong()
      else if (line.trim()) onLine(line)
    }
    if (buffer.length > MAX_LINE) {
      buffer = ''
      if (!skipping) onTooLong()
      skipping = true
    }
  }
}

class RpcError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// One connection's session. `send(message)` writes a message to the client;
// `tools` are what tools/list answers (see TOOLS in src/browser-tools.js);
// `call(name, args, signal)` runs one, answering its result ({ content,
// isError }), `signal` being an AbortSignal that aborts once the client
// cancels it (one that hasn't started yet shouldn't);
// `initialized(clientInfo)` hears who the client says it is. Answers {
// receive(line) }, for each line the client sends, which answers once it
// has replied.
function createSession({ send, serverInfo, instructions, tools, call, initialized = () => {} }) {
  let ready = false
  // The requests running, by id, each with what aborts as the client
  // cancels it. One cancelled gets no reply.
  const running = new Map()

  async function handle(method, params, signal) {
    if (method === 'initialize') {
      // Once: who the client is can't change in the middle of its session.
      if (ready) throw new RpcError(-32600, 'Already initialized.')
      const client = params.clientInfo && typeof params.clientInfo === 'object' ? params.clientInfo : {}
      ready = true
      initialized(client)
      return {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo,
        ...(instructions && { instructions }),
      }
    }
    if (method === 'ping') return {}
    if (!ready) throw new RpcError(-32002, 'Send initialize first.')
    if (method === 'tools/list') return { tools }
    if (method === 'tools/call') {
      const { name, arguments: args = {} } = params
      if (typeof name !== 'string' || !tools.some((tool) => tool.name === name)) throw new RpcError(-32602, `Unknown tool: ${name}`)
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RpcError(-32602, 'A tool’s arguments are an object.')
      return call(name, args, signal)
    }
    throw new RpcError(-32601, `Method not found: ${method}`)
  }

  async function receive(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || (message.method !== undefined && typeof message.method !== 'string')) {
      return send({ jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } })
    }
    const { id, method, params } = message
    if (method === 'notifications/cancelled' && id === undefined) running.get(params?.requestId)?.abort()
    // A reply, though Lit asks nothing, or a notification (initialized,
    // cancelled), which needs none.
    if (method === undefined || id === undefined) return
    // A duplicate must not replace the signal for a pending prompt.
    if (running.has(id)) return send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Request id already in use.' } })
    const controller = new AbortController()
    running.set(id, controller)
    let reply
    try {
      reply = { result: await handle(method, params && typeof params === 'object' ? params : {}, controller.signal) }
    } catch (error) {
      reply = { error: { code: error instanceof RpcError ? error.code : -32603, message: error.message } }
    }
    running.delete(id)
    if (controller.signal.aborted) return
    send({ jsonrpc: '2.0', id, ...reply })
  }

  return { receive }
}

module.exports = { createSession, lines, VERSIONS }
