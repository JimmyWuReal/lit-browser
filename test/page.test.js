const test = require('node:test')
const assert = require('node:assert/strict')
const { passwordOf, oldOf, signsIn, nameOf, createSwiper, SWIPE } = require('../src/page')

const field = (name, value = name, rest = {}) => ({ name, value, type: 'text', autocomplete: '', ...rest })
const secret = (value, autocomplete = '') => field('p', value, { type: 'password', autocomplete })
const yes = () => true

test('passwordOf takes the new password when one is being changed', () => {
  assert.equal(passwordOf([secret('a')]).value, 'a')
  assert.equal(passwordOf([secret('')]), null)
  assert.equal(passwordOf([secret('old'), secret('new'), secret('new')]).value, 'new')
  assert.equal(passwordOf([secret('new'), secret('new')]).value, 'new')
  assert.equal(passwordOf([secret('old'), secret('new')]).value, 'new')
  assert.equal(passwordOf([secret('old', 'current-password'), secret('new', 'new-password')]).value, 'new')
  // The same one kept as the new one.
  assert.equal(passwordOf([secret('a', 'current-password'), secret('a'), secret('a')]).value, 'a')
})

test('oldOf is the password typed before the new one', () => {
  const old = (...fields) => oldOf(fields, passwordOf(fields))
  assert.equal(old(secret('a')), '')
  assert.equal(old(secret('old'), secret('new')), 'old')
  assert.equal(old(secret('old'), secret('new'), secret('new')), 'old')
  assert.equal(old(secret('new'), secret('new')), '')
  assert.equal(old(secret('old', 'current-password'), secret('new', 'new-password')), 'old')
  assert.equal(old(secret('a', 'new-password'), secret('a', 'new-password')), '')
})

test('signsIn tells buttons that sign in', () => {
  for (const text of ['Sign in', 'Log In', 'Continue', 'Change password', '登入']) assert.equal(signsIn(text), true, text)
  for (const text of ['', 'Cancel', 'Show password', 'Continue with Google', 'Forgot password?', 'Menu']) assert.equal(signsIn(text), false, text)
})

test('nameOf prefers the marked field, then the last one before the password', () => {
  const password = secret('a')
  const email = field('email', 'e', { type: 'email' })
  const marked = field('user', 'u', { autocomplete: 'section-a username' })
  assert.equal(nameOf([field('search'), email, password, field('after')], password, yes), email)
  assert.equal(nameOf([email, marked, password], password, yes), marked)
  assert.equal(nameOf([field('code', '1', { autocomplete: 'one-time-code' }), password], password, yes), null)
  assert.equal(nameOf([password], password, yes), null)
  // Hidden, only a marked one counts.
  assert.equal(nameOf([email, password], password, () => false), null)
  assert.equal(nameOf([marked, password], password, () => false), marked)
})

// A swiper whose page can swipe the ways in `can` (at zoom `zoom`), and what
// it did: ['show', direction, progress] and ['go', direction].
function swiper({ can = [-1, 1], zoom = 1 } = {}) {
  const did = []
  const asked = []
  const it = createSwiper({
    canSwipe: (direction) => { asked.push(direction); return can.includes(direction) ? zoom : 0 },
    show: (direction, progress) => did.push(['show', direction, progress]),
    go: (direction) => did.push(['go', direction]),
  })
  const wheel = (dx, dy = 0, more = {}) => it.wheel({ dx, dy, scrolls: false, cancelled: false, ...more })
  return { did, asked, wheel, end: it.end, last: () => did.at(-1) }
}

test('a sideways swipe at the edge shows the arrow, and goes once far enough when it ends', () => {
  const swipe = swiper()
  swipe.wheel(-5)
  assert.deepEqual(swipe.did, [], 'not yet told from a scroll')
  swipe.wheel(-15)
  assert.deepEqual(swipe.asked, [-1])
  assert.deepEqual(swipe.last(), ['show', -1, 20 / SWIPE.far])
  swipe.wheel(-(SWIPE.far - 20))
  assert.deepEqual(swipe.last(), ['show', -1, 1])
  swipe.end()
  assert.deepEqual(swipe.last(), ['go', -1])
  // Forward, the other way, in a gesture of its own.
  swipe.wheel(SWIPE.far)
  swipe.end()
  assert.deepEqual(swipe.last(), ['go', 1])
})

test('a swipe not far enough, or taken back, goes nowhere', () => {
  const swipe = swiper()
  swipe.wheel(-SWIPE.far / 2)
  swipe.end()
  assert.deepEqual(swipe.last(), ['show', -1, null])
  swipe.wheel(-SWIPE.far)
  swipe.wheel(SWIPE.far * 2)
  assert.deepEqual(swipe.last(), ['show', -1, 0], 'back toward where it started, no further')
  swipe.end()
  assert.deepEqual(swipe.last(), ['show', -1, null])
  assert.ok(!swipe.did.some(([kind]) => kind === 'go'))
})

test('a quick swipe goes at once, and the rest of its momentum does nothing', () => {
  const swipe = swiper()
  swipe.wheel(-SWIPE.sure)
  assert.deepEqual(swipe.last(), ['go', -1])
  const count = swipe.did.length
  swipe.wheel(-50)
  swipe.end()
  assert.equal(swipe.did.length, count)
})

test('a gesture that starts up or down, or where the page scrolls, or keeps it, never swipes', () => {
  const swipe = swiper({ can: [1] })
  swipe.wheel(-4, -20)
  swipe.wheel(-SWIPE.sure)
  swipe.end()
  assert.deepEqual(swipe.asked, [], 'mostly up or down')
  swipe.wheel(-SWIPE.sure)
  swipe.end()
  assert.deepEqual(swipe.asked, [-1])
  // A box with room for its first move, which then reaches its end.
  swipe.wheel(4, 0, { scrolls: true })
  swipe.wheel(SWIPE.sure)
  swipe.end()
  assert.deepEqual(swipe.asked, [-1])
  swipe.wheel(SWIPE.slop, 0, { cancelled: true })
  swipe.wheel(SWIPE.sure)
  swipe.end()
  assert.deepEqual(swipe.did, [], 'scrolled the page, or kept by it')
  // Kept by the page midway takes the arrow away.
  swipe.wheel(SWIPE.far)
  swipe.wheel(5, 0, { cancelled: true })
  swipe.end()
  assert.deepEqual(swipe.did, [['show', 1, 1], ['show', 1, null]])
})

test('a swipe counts in the screen\'s points, at any zoom', () => {
  const swipe = swiper({ zoom: 2 })
  swipe.wheel(-SWIPE.far / 2)
  assert.deepEqual(swipe.last(), ['show', -1, 1])
})
