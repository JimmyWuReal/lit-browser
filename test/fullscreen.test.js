const test = require('node:test')
const assert = require('node:assert/strict')
const { initial, pageEntered, pageDone, windowEntered, windowLeft, reopensFullScreen } = require('../src/fullscreen')

// A page going full screen takes the window with it.
const pageFullScreen = (id) => windowEntered(pageEntered(initial, id))

test('a page going full screen takes the window, which leaves with it', () => {
  const state = pageFullScreen(1)
  assert.deepEqual(state, { page: 1, window: 'page' })
  const done = pageDone(state, 1)
  assert.equal(done.exit, true)
  assert.deepEqual(done.state, { page: null, window: 'leaving' })
  assert.deepEqual(windowLeft(done.state, false), { state: initial, reenter: false })
})

test('a window you made full screen stays when a page in it leaves', () => {
  const own = windowEntered(initial)
  assert.deepEqual(own, { page: null, window: 'own' })
  const entered = pageEntered(own, 1)
  assert.equal(entered, own)
  assert.deepEqual(pageDone(entered, 1), { state: own, exit: false })
})

test('another tab leaving full screen leaves the window alone', () => {
  const state = pageFullScreen(1)
  assert.deepEqual(pageDone(state, 2), { state, exit: false })
})

test('a page that goes full screen while the window leaves brings it back', () => {
  const leaving = pageDone(pageFullScreen(1), 1).state
  // Tab 2's page asks before the window has finished leaving.
  const next = pageEntered(leaving, 2)
  assert.deepEqual(next, { page: 2, window: 'leaving' })
  const left = windowLeft(next, true)
  assert.equal(left.reenter, true)
  assert.deepEqual(left.state, { page: 2, window: null })
  // Back in, it is that page's.
  assert.deepEqual(windowEntered(left.state), { page: 2, window: 'page' })
})

test('a page that left again before the window did leaves it out', () => {
  const next = pageEntered(pageDone(pageFullScreen(1), 1).state, 2)
  assert.deepEqual(windowLeft(next, false), { state: initial, reenter: false })
})

test('the green button takes the window out, and the page with it', () => {
  assert.deepEqual(windowLeft(pageFullScreen(1), true), { state: initial, reenter: false })
  assert.deepEqual(windowLeft(windowEntered(initial), false), { state: initial, reenter: false })
})

test('a page going full screen before the window has, takes it there', () => {
  // The window's own event comes a moment after the page's.
  const asked = pageEntered(initial, 1)
  assert.deepEqual(asked, { page: 1, window: null })
  // The page left before the window got there: nothing for main to undo.
  assert.deepEqual(pageDone(asked, 1), { state: initial, exit: false })
})

test('only a window you made full screen reopens full screen', () => {
  assert.equal(reopensFullScreen(windowEntered(initial)), true)
  assert.equal(reopensFullScreen(pageFullScreen(1)), false)
  assert.equal(reopensFullScreen(initial), false)
})
