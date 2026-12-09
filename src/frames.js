// Scripts run in a frame of a page, in isolated world `world`, through its
// preload (see 'run-isolated' in src/page.js), which a tab's host offers
// as runInFrame. Each is answered by its id (answerFrame, for the
// 'run-isolated-answer' message), only from the frame that was asked; a
// frame that doesn't answer within `timeout`, FRAME_ANSWER_MS unless given
// (gone, or not loaded yet), answers null.
const FRAME_ANSWER_MS = 1000
const frameAsks = new Map()
let nextFrameAsk = 1

function runInFrame(frame, world, code, gesture = false, timeout = FRAME_ANSWER_MS) {
  return new Promise((resolve) => {
    const id = nextFrameAsk++
    const done = (answer) => {
      clearTimeout(timer)
      frameAsks.delete(id)
      resolve(answer)
    }
    const timer = setTimeout(() => done(null), timeout)
    frameAsks.set(id, { frame, done })
    try {
      frame.send('run-isolated', id, world, code, gesture)
    } catch {
      done(null)
    }
  })
}

// `sender` is the frame the answer came from (the event's senderFrame).
function answerFrame(sender, id, answer) {
  const asked = frameAsks.get(id)
  if (asked && sender && asked.frame.processId === sender.processId && asked.frame.routingId === sender.routingId) asked.done(answer)
}

module.exports = { runInFrame, answerFrame, FRAME_ANSWER_MS }
