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
  assert.equal(answerOf(asked, { option: 0 }), 'The person picked: "a b"')
  assert.equal(answerOf(asked, { option: 2 }), null)
  assert.equal(answerOf(asked, { text: '  ' }), null)
  assert.equal(answerOf(asked, { text: ' other ' }), 'The person answered: "other"')
})

test('the profile timeout closes the question and returns no answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = false
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { ipc: Object.assign(new EventEmitter(), { handle() {} }), setWindowOpenHandler() {} })
    async loadFile() {}
    isDestroyed() { return closed }
    destroy() { closed = true }
  }
  const ask = createQuestions({ BrowserWindow, windowColor: () => '#fff' })
  const result = ask({ profile: { settings: { agentQuestionWait: 5 } }, args: { question: 'Which?' } }, new AbortController().signal)
  t.mock.timers.tick(299999)
  assert.equal(closed, false)
  t.mock.timers.tick(1)
  assert.equal(closed, true)
  assert.ok((await result).isError)
})
