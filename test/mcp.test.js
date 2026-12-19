const test = require('node:test')
const assert = require('node:assert/strict')
const { createSession, lines, VERSIONS } = require('../src/mcp')

const TOOLS = [{ name: 'snapshot', description: 'Reads the page.', inputSchema: { type: 'object', properties: {} } }]

// A session whose replies are kept, and whose tool answers what it was asked.
function session(options = {}) {
  const sent = []
  const calls = []
  const clients = []
  const { receive } = createSession({
    send: (message) => sent.push(message),
    serverInfo: { name: 'lit', version: '1' },
    instructions: 'Use it.',
    tools: TOOLS,
    call: async (name, args) => {
      calls.push([name, args])
      return { content: [{ type: 'text', text: `ran ${name}` }] }
    },
    initialized: (client) => clients.push(client),
    ...options,
  })
  const ask = async (message) => {
    await receive(JSON.stringify({ jsonrpc: '2.0', ...message }))
    return sent.at(-1)
  }
  return { sent, calls, clients, receive, ask }
}

const initialize = (version = '2025-06-18') => ({ id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'claude-code', version: '2' } } })

test('initialize answers the version asked for, if Lit speaks it, else its newest', async () => {
  const { ask, clients } = session()
  const { result } = await ask(initialize())
  assert.equal(result.protocolVersion, '2025-06-18')
  assert.deepEqual(result.capabilities, { tools: { listChanged: false } })
  assert.deepEqual(result.serverInfo, { name: 'lit', version: '1' })
  assert.equal(result.instructions, 'Use it.')
  assert.deepEqual(clients, [{ name: 'claude-code', version: '2' }])
  // Once only: who it is can't change mid-session.
  assert.equal((await ask({ ...initialize(), id: 2, params: { clientInfo: { name: 'other' } } })).error.code, -32600)
  assert.equal(clients.length, 1)
  assert.equal((await session().ask(initialize('1999-01-01'))).result.protocolVersion, VERSIONS[0])
})

test('tools are listed and called once initialized', async () => {
  const { ask, calls } = session()
  assert.equal((await ask({ id: 2, method: 'tools/list' })).error.code, -32002)
  await ask(initialize())
  assert.deepEqual((await ask({ id: 3, method: 'tools/list' })).result, { tools: TOOLS })
  const reply = await ask({ id: 4, method: 'tools/call', params: { name: 'snapshot', arguments: { deep: true } } })
  assert.deepEqual(reply, { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'ran snapshot' }] } })
  assert.deepEqual(calls, [['snapshot', { deep: true }]])
  // Arguments left out are none.
  await ask({ id: 5, method: 'tools/call', params: { name: 'snapshot' } })
  assert.deepEqual(calls.at(-1), ['snapshot', {}])
})

test('an unknown tool, bad arguments or method, and broken JSON get errors', async () => {
  const { ask, receive, sent, calls } = session()
  await ask(initialize())
  assert.equal((await ask({ id: 2, method: 'tools/call', params: { name: 'eval' } })).error.code, -32602)
  assert.equal((await ask({ id: 3, method: 'tools/call', params: { name: 'snapshot', arguments: [1] } })).error.code, -32602)
  assert.equal((await ask({ id: 4, method: 'resources/list' })).error.code, -32601)
  await receive('{nope')
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  await receive('[1, 2]')
  assert.equal(sent.at(-1).error.code, -32600)
  await receive(JSON.stringify({ id: 9, method: 'ping' }))
  assert.equal(sent.at(-1).error.code, -32600)
  assert.equal(calls.length, 0)
})

test('ping answers, and notifications and replies get nothing back', async () => {
  const { ask, receive, sent } = session()
  assert.deepEqual((await ask({ id: 'a', method: 'ping' })).result, {})
  const before = sent.length
  await receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  await receive(JSON.stringify({ jsonrpc: '2.0', id: 7, result: {} }))
  assert.equal(sent.length, before)
})

test('a call cancelled while it runs gets no reply, and is told it was', async () => {
  let finish
  const seen = []
  const { receive, sent } = session({
    call: (name, args, signal) => new Promise((resolve) => { finish = () => { seen.push(signal.aborted); resolve({ content: [] }) } }),
  })
  await receive(JSON.stringify({ jsonrpc: '2.0', ...initialize() }))
  const before = sent.length
  const running = receive(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'snapshot' } }))
  await receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }))
  finish()
  await running
  assert.deepEqual(seen, [true])
  assert.equal(sent.length, before)
  // One not running is no cancel for a later call that reuses its id.
  await receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }))
  const later = receive(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'snapshot' } }))
  finish()
  await later
  assert.deepEqual(seen, [true, false])
  assert.equal(sent.at(-1).id, 3)
})

test('a duplicate id never replaces a prompt’s cancellation signal', async () => {
  let pending
  const { receive, sent } = session({
    call: (_name, _args, signal) => new Promise((resolve) => {
      pending = signal
      signal.addEventListener('abort', () => resolve({ content: [] }), { once: true })
    }),
  })
  await receive(JSON.stringify({ jsonrpc: '2.0', ...initialize() }))
  const request = JSON.stringify({ jsonrpc: '2.0', id: 'prompt', method: 'tools/call', params: { name: 'snapshot' } })
  const first = receive(request)
  const duplicate = receive(request)
  assert.equal(sent.at(-1).error?.code, -32600)
  await receive(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'prompt' } }))
  assert.equal(pending.aborted, true)
  await Promise.all([first, duplicate])
  assert.equal(sent.length, 2)
})

test('a tool that throws answers an internal error', async () => {
  const { ask } = session({ call: async () => { throw new Error('boom') } })
  await ask(initialize())
  assert.deepEqual((await ask({ id: 2, method: 'tools/call', params: { name: 'snapshot' } })).error, { code: -32603, message: 'boom' })
})

test('lines splits a stream into its lines, wherever the chunks break', () => {
  const got = []
  const tooLong = []
  const feed = lines((line) => got.push(line), () => tooLong.push(true))
  feed('{"a":')
  feed('1}\n\n{"b":2}\n{"c"')
  feed(':3}\n')
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}'])
  // A line too long is dropped, up to its end, and said once.
  feed('x'.repeat(5 * 1024 * 1024))
  feed('more\n{"d":4}\n')
  assert.deepEqual(tooLong, [true])
  assert.deepEqual(got.at(-1), '{"d":4}')
  assert.equal(got.length, 4)
  // So is one that arrives whole, with its end.
  feed(`${'y'.repeat(5 * 1024 * 1024)}\n{"e":5}\n`)
  assert.deepEqual(tooLong, [true, true])
  assert.deepEqual(got.at(-1), '{"e":5}')
})
