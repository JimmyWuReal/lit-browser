const test = require('node:test')
const assert = require('node:assert/strict')
const { choose, script, AUTO_AREA } = require('../src/pip')
const { HTMLVideoElement, FakeDocument, host, fakeFrame } = require('./fake-dom')

const big = 640 * 360

test('a video playing comes first, then one with sound, then the biggest', () => {
  const paused = { playing: false, audible: true, area: big * 4 }
  const silent = { playing: true, audible: false, area: big * 2 }
  const playing = { playing: true, audible: true, area: big }
  assert.equal(choose([paused, silent, playing], false, AUTO_AREA), playing)
  assert.equal(choose([paused, silent], false, AUTO_AREA), silent)
  const bigger = { ...paused, area: big * 5 }
  assert.equal(choose([paused, bigger], false, AUTO_AREA), bigger)
  // The first of equals.
  assert.equal(choose([paused, { ...paused }], false, AUTO_AREA), paused)
  assert.equal(choose([], false, AUTO_AREA), null)
})

test('leaving a tab takes only a big enough video playing with sound', () => {
  const playing = { playing: true, audible: true, area: big }
  assert.equal(choose([playing], true, AUTO_AREA), playing)
  assert.equal(choose([{ ...playing, playing: false }], true, AUTO_AREA), null)
  assert.equal(choose([{ ...playing, audible: false }], true, AUTO_AREA), null)
  assert.equal(choose([{ ...playing, area: AUTO_AREA - 1 }], true, AUTO_AREA), null)
})

const run = (document, action, options, gesture = true) => fakeFrame(document).executeJavaScript(script(action, options), gesture)

test('a frame ranks its videos, in shadow roots too, leaving out those with no picture', async () => {
  const screen = {}
  const inShadow = new HTMLVideoElement({ playing: true, width: 320, height: 180 })
  const document = new FakeDocument(screen, [
    new HTMLVideoElement({ width: 1280, height: 720 }),
    host([inShadow]),
    // No size known yet, audio only, turned off by its page: none can go in.
    new HTMLVideoElement({ playing: true, readyState: 0 }),
    new HTMLVideoElement({ playing: true, videoWidth: 0 }),
    new HTMLVideoElement({ playing: true, disablePictureInPicture: true }),
  ])
  assert.deepEqual(await run(document, 'scan'), { showing: false, rank: { playing: true, audible: true, area: 320 * 180 } })
  assert.equal(await run(document, 'enter'), true)
  assert.equal(screen.pip, inShadow)
  assert.equal(await run(document, 'showing'), true)
  assert.deepEqual((await run(document, 'scan')).showing, true)
  assert.equal(await run(document, 'leave'), true)
  assert.equal(screen.pip, null)
  assert.equal(await run(document, 'leave'), false)
  assert.deepEqual(await run(new FakeDocument(screen, []), 'scan'), { showing: false, rank: null })
})

test('leaving a tab scans only for a video playing with sound', async () => {
  const document = new FakeDocument({}, [new HTMLVideoElement({ playing: true, muted: true }), new HTMLVideoElement({ volume: 0 })])
  assert.deepEqual(await run(document, 'scan', { auto: true }), { showing: false, rank: null })
  assert.equal(await run(document, 'enter', { auto: true }), false)
})

test('a right-clicked video goes in, rather than the best one', async () => {
  const screen = {}
  const clicked = new HTMLVideoElement({ width: 200, height: 120, at: { x: 10, y: 20 } })
  const document = new FakeDocument(screen, [new HTMLVideoElement({ playing: true }), clicked])
  assert.equal(await run(document, 'enter', { at: { x: 10, y: 20 } }), true)
  assert.equal(screen.pip, clicked)
  // Nothing there: its best.
  assert.equal(await run(document, 'enter', { at: { x: 0, y: 0 } }), true)
  assert.equal(screen.pip, document.elements[0])
})

test('a video goes in only with a click on the page', async () => {
  const document = new FakeDocument({}, [new HTMLVideoElement()])
  assert.equal(await run(document, 'enter', {}, false), false)
})
