const test = require('node:test')
const assert = require('node:assert/strict')
const { runInFrame, answerFrame, FRAME_ANSWER_MS } = require('../src/frames')

// A frame as Electron gives it: where it is (processId, routingId), and what
// it was sent.
const fakeFrame = (processId, routingId) => ({ processId, routingId, sent: [], send(...args) { this.sent.push(args) } })

test('a script is answered by the frame it was sent to, and only by it', async () => {
  const frame = fakeFrame(1, 2)
  const asked = runInFrame(frame, 7, 'document.title', true)
  const [[message, id, world, code, gesture]] = frame.sent
  assert.deepEqual([message, world, code, gesture], ['run-isolated', 7, 'document.title', true])
  // Another frame, or none, can't answer for it.
  answerFrame(fakeFrame(1, 3), id, 'other')
  answerFrame(null, id, 'none')
  answerFrame(fakeFrame(1, 2), id, 'Title')
  assert.equal(await asked, 'Title')
  // Once answered, it is done.
  answerFrame(fakeFrame(1, 2), id, 'again')
})

test('a frame that doesn’t answer in time, or can’t be sent to, answers null', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const silent = runInFrame(fakeFrame(1, 2), 1, '1')
  t.mock.timers.tick(FRAME_ANSWER_MS)
  assert.equal(await silent, null)
  const gone = { processId: 1, routingId: 2, send() { throw new Error('Frame gone') } }
  assert.equal(await runInFrame(gone, 1, '1'), null)
})
