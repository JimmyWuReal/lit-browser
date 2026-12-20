// Run the real bridge with a temporary Unix socket standing in for Lit.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const initialize = '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n'
const list = '{"jsonrpc":"2.0","id":"two","method":"tools/list"}\n'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-bridge-'))
  const at = path.join(dir, 'agent.sock')
  const server = net.createServer()
  const connections = []
  server.on('connection', (socket) => connections.push(socket))
  t.after(() => {
    for (const socket of connections) socket.destroy()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  async function listen() {
    server.listen(at)
    await once(server, 'listening')
  }
  function start(socket = at, args = [require.resolve('../src/agent-bridge')]) {
    const child = spawn(process.execPath, args, {
      cwd: __dirname,
      env: { ...process.env, LIT_AGENT_SOCKET: socket },
    })
    t.after(() => child.kill())
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    // 'close' includes the last bytes drained from both pipes.
    const done = once(child, 'close').then(([code]) => ({ code, stdout, stderr }))
    return { child, done }
  }
  return { at, listen, server, connections, start }
}

test('forwards requests immediately and ends quietly on harness EOF', { timeout: 10000 }, async (t) => {
  const { listen, server, start } = fixture(t)
  await listen()
  server.on('connection', (socket) => socket.pipe(socket))
  const { child, done } = start()
  child.stdin.write(initialize)
  await once(child.stdout, 'data')
  child.stdin.end(list)
  assert.deepEqual(await done, { code: 0, stdout: initialize + list, stderr: '' })
})

test('keeps early input in order through startup and EOF', { timeout: 10000 }, async (t) => {
  const { listen, server, connections, start } = fixture(t)
  // Signal after the bridge has called connect, even on a slow test runner.
  const { child, done } = start(undefined, ['-e', "require('../src/agent-bridge'); process.stderr.write('started\\n')"])
  child.stdin.end(initialize + list)
  await once(child.stderr, 'data')
  server.on('connection', (socket) => socket.pipe(socket))
  await listen()
  assert.deepEqual(await done, { code: 0, stdout: initialize + list, stderr: 'started\n' })
  assert.equal(connections.length, 1)
})

test('waits for Lit to replace the socket a crashed one left', { timeout: 10000 }, async (t) => {
  const { at, listen, server, connections, start } = fixture(t)
  const crashed = spawn(process.execPath, ['-e', "require('node:net').createServer().listen(process.argv[1], () => console.log('up'))", at])
  await once(crashed.stdout, 'data')
  crashed.kill('SIGKILL')
  await once(crashed, 'close')
  assert.ok(fs.existsSync(at))
  const { child, done } = start(undefined, ['-e', "require('../src/agent-bridge'); process.stderr.write('started\\n')"])
  child.stdin.write(initialize)
  await once(child.stderr, 'data')
  server.on('connection', (socket) => socket.pipe(socket))
  fs.rmSync(at)
  await listen()
  await once(child.stdout, 'data')
  child.stdin.end()
  assert.deepEqual(await done, { code: 0, stdout: initialize, stderr: 'started\n' })
  assert.equal(connections.length, 1)
})

test('unavailable Lit answers requests by id, skips notifications and logs the socket error', { timeout: 10000 }, async (t) => {
  const { at, start } = fixture(t)
  const { child, done } = start()
  child.stdin.write(initialize)
  await once(child.stdout, 'data')
  child.stdin.end('{"jsonrpc":"2.0","method":"notifications/initialized"}\n' + list)
  const { code, stdout, stderr } = await done
  assert.equal(code, 1)
  const replies = stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(replies.map(reply => reply.id), [1, 'two'])
  for (const { error } of replies) {
    assert.equal(error.code, -32000)
    assert.match(error.message, /Allow agents to control Lit/)
  }
  assert.ok(stderr.includes(at))
  assert.match(stderr, /ENOENT/)
})

test('a bad socket path reports the actual error', { timeout: 10000 }, async (t) => {
  const { start } = fixture(t)
  const { child, done } = start('/dev/null/agent.sock')
  child.stdin.end(initialize)
  const { code, stdout, stderr } = await done
  assert.equal(code, 1)
  assert.match(JSON.parse(stdout).error.message, /ENOTDIR/)
  assert.match(stderr, /ENOTDIR/)
})

test('drains the last replies on refusal without reconnecting or replaying', { timeout: 10000 }, async (t) => {
  const { listen, server, connections, start } = fixture(t)
  await listen()
  const replies = JSON.stringify({ id: 1, result: 'x'.repeat(1024 * 1024) }) + '\n' +
    '{"id":"two","result":{"isError":true,"content":[{"type":"text","text":"Not allowed."}]}}\n'
  server.on('connection', (socket) => socket.once('data', () => socket.end(replies)))
  const { child, done } = start()
  child.stdout.pause()
  child.stdin.write(initialize + list)
  await once(server, 'connection')
  await delay(100)
  child.stdout.resume()
  const { code, stdout, stderr } = await done
  assert.equal(code, 0)
  assert.equal(stdout.length, replies.length)
  assert.equal(stdout, replies)
  assert.match(stderr, /Lit ended this connection/)
  assert.equal(connections.length, 1)
})

test('Stop ends the bridge even with stdin open and no answer', { timeout: 10000 }, async (t) => {
  const { listen, server, connections, start } = fixture(t)
  await listen()
  server.on('connection', (socket) => socket.once('data', () => socket.destroy()))
  const { child, done } = start()
  child.stdin.write(initialize)
  const { code, stdout, stderr } = await done
  assert.equal(code, 0)
  assert.equal(stdout, '')
  assert.match(stderr, /Lit ended this connection/)
  assert.equal(connections.length, 1)
})
