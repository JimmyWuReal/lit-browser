const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { ASK_TOOL, parseQuestion, answerOf, createQuestions } = require('../src/questions')

test('questions and choices are bounded, distinct and plain text', () => {
  assert.match(ASK_TOOL.description, /Never ask.*secret/)
  for (const question of [null, 1, ' ', 'a'.repeat(1001)]) assert.throws(() => parseQuestion({ question }))
  for (const options of ['x', [null], [' '], ['A', ' a '], ['x'.repeat(81)], Array(7).fill('a')]) {
    assert.throws(() => parseQuestion({ question: 'Which?', options }))
  }
  const asked = parseQuestion({ question: ' Which? ', options: ['a\nb', 'c'] })
  assert.equal(parseQuestion({ question: 'a\tb\r\nc' }).question, 'a b\nc')
  assert.equal(answerOf(asked, { option: 0 }), 'The person picked: "a b"')
  assert.equal(answerOf(asked, { option: 2 }), null)
  assert.equal(answerOf(asked, { text: '  ' }), null)
  assert.equal(answerOf(asked, { text: ' other ' }), 'The person answered: "other"')
})

// Electron's BrowserWindow, as far as a question uses it: `last` is the one
// opened last, with the options it was given.
function fakeWindows() {
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), { ipc: Object.assign(new EventEmitter(), { handle() {} }), setWindowOpenHandler() {} })
      BrowserWindow.last = this
    }
    async loadFile() {}
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    close() { this.destroy() }
  }
  const askUser = createQuestions({ BrowserWindow, windowColor: () => '#fff' })
  const stop = new AbortController()
  const ask = (extra) => {
    const result = askUser({ profile: { settings: { agentQuestionWait: 5 } }, args: { question: 'Which?', options: ['a', 'b'] }, ...extra }, stop.signal)
    return { result, win: BrowserWindow.last }
  }
  return { ask, stop }
}

test('the profile timeout closes the question and returns no answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { result, win } = fakeWindows().ask()
  t.mock.timers.tick(299999)
  assert.equal(win.destroyed, false)
  t.mock.timers.tick(1)
  assert.equal(win.destroyed, true)
  assert.ok((await result).isError)
})

test('an answer closes the question, and one it can’t take leaves it open', async () => {
  const { result, win } = fakeWindows().ask()
  win.webContents.ipc.emit('question-answer', {}, { option: 9 })
  assert.equal(win.destroyed, false)
  win.webContents.ipc.emit('question-answer', {}, { option: 1 })
  assert.equal(win.destroyed, true)
  assert.deepEqual(await result, { content: [{ type: 'text', text: 'The person picked: "b"' }] })
})

test('Cancel, ⌘W and the agent going each close the question unanswered', async () => {
  const { ask, stop } = fakeWindows()
  const cancelled = ask()
  cancelled.win.webContents.ipc.emit('question-cancel', {})
  const closed = ask()
  let prevented = false
  closed.win.webContents.emit('before-input-event', { preventDefault() { prevented = true } }, { type: 'keyDown', key: 'w', meta: true })
  assert.ok(prevented)
  const gone = ask()
  stop.abort()
  for (const { result, win } of [cancelled, closed, gone]) {
    assert.equal(win.destroyed, true)
    assert.ok((await result).isError)
  }
})

test('Stop Agent is for external agents, as the sidebar has its own', () => {
  const { ask, stop } = fakeWindows()
  let stopped = 0
  for (const sidebar of [true, false]) ask({ sidebar, stop: () => stopped++ }).win.webContents.ipc.emit('question-stop', {})
  assert.equal(stopped, 1)
  stop.abort()
})

test('a question shows over the agent’s window, unless that is minimized', async () => {
  const { ask, stop } = fakeWindows()
  const parent = (minimized) => ({ isDestroyed: () => false, isMinimized: () => minimized })
  const over = parent(false)
  assert.equal(ask({ parent: over }).win.options.parent, over)
  assert.equal(ask({ parent: parent(true) }).win.options.parent, undefined)
  stop.abort()
})
