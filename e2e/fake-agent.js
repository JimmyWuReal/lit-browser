// A stand-in for Claude Code and Codex in the smoke tests (e2e/smoke.js),
// run on Electron in Node mode by the scripts it writes as `claude` and
// `codex`. Each run appends what it was given to LIT_FAKE_AGENT_LOG and
// answers in Claude Code's stream JSON:
//   "browse <url>"  opens <url> with Lit's browser tools, through the MCP
//                   server it was given (--mcp-config), and says its title
//   "wait"          updates its plan and waits to be stopped
//   anything else   "You said: **<message>**"
// `<command> auth status` (and `login status`) exits as LIT_FAKE_SIGNED_IN
// says: 0 for the agents it names. `codex debug models` prints a catalog of
// two models to pick and one hidden.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const name = process.env.LIT_FAKE_AGENT
const args = process.argv.slice(2)
if (args[1] === 'status') process.exit((process.env.LIT_FAKE_SIGNED_IN ?? '').split(',').includes(name) ? 0 : 1)
if (name === 'codex' && args[0] === 'debug' && args[1] === 'models') {
  process.stdout.write(JSON.stringify({ models: [
    { slug: 'fake-big', display_name: 'Fake Big', visibility: 'list', priority: 2 },
    { slug: 'fake-hidden', display_name: 'Fake Hidden', visibility: 'hide', priority: 3 },
    { slug: 'fake-fast', display_name: 'Fake Fast', visibility: 'list', priority: 1 },
  ] }))
  process.exit(0)
}

const print = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null)

let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { prompt += chunk })
process.stdin.on('end', async () => {
  fs.appendFileSync(process.env.LIT_FAKE_AGENT_LOG, `${JSON.stringify({ name, args, prompt, cwd: process.cwd(), pid: process.pid, claudecode: process.env.CLAUDECODE ?? null })}\n`)
  const session = option('--resume') ?? `session-${process.pid}`
  print({ type: 'system', subtype: 'init', session_id: session })
  const message = prompt.split('\n')[0]
  if (message === 'wait') {
    for (const id of ['first', 'second']) {
      const todos = [{ content: 'Read', status: id === 'first' ? 'in_progress' : 'completed' }, { content: 'Test <code>', status: id === 'first' ? 'pending' : 'in_progress' }]
      print({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos } }] } })
      print({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } })
    }
    return setInterval(() => {}, 1000)
  }
  print({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } })
  const browse = /^(?:browse|finish) (\S+)/.exec(message)
  if (browse) {
    const { mcpServers: { lit } } = JSON.parse(option('--mcp-config'))
    print({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'mcp__lit__open', input: { url: browse[1] } }] } })
    const snapshot = await openWith(lit, browse[1], message.startsWith('finish'))
    print({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false }] } })
    const title = /- Page Title: (.*)/.exec(snapshot)?.[1]
    print({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: `Opened ${title}` } } })
  } else {
    for (const text of ['You said: ', `**${message}**`]) print({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
  }
  print({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: session })
  process.exit(0)
})

// Starts Lit's MCP server as a harness would and calls `open`, then with
// `finish` finishes, keeping nothing. Answers the snapshot's text.
function openWith(server, url, finish) {
  return new Promise((resolve, reject) => {
    const bridge = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] })
    let buffer = ''
    let snapshot = ''
    bridge.stdout.setEncoding('utf8')
    bridge.stdout.on('data', (chunk) => {
      buffer += chunk
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const reply = JSON.parse(buffer.slice(0, end))
        buffer = buffer.slice(end + 1)
        if (reply.id !== 2 && reply.id !== 3) continue
        if (reply.error || reply.result.isError) return reject(new Error(reply.error?.message ?? reply.result.content[0].text))
        // It lingers a moment on the page, as an agent reading it would.
        setTimeout(() => {
          if (reply.id === 2) snapshot = reply.result.content[0].text
          if (finish && reply.id === 2) return send({ id: 3, method: 'tools/call', params: { name: 'finish', arguments: {} } })
          bridge.kill()
          resolve(snapshot)
        }, 1000)
      }
    })
    const send = (message) => bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } } })
    send({ method: 'notifications/initialized' })
    send({ id: 2, method: 'tools/call', params: { name: 'open', arguments: { url } } })
  })
}
