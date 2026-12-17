const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { clean, load, save, forget } = require('../src/session')

const page = (url, title = '') => ({ url, title })

test('a saved session loads back as it was', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lit-session-')), 'session.json')
  const windows = [
    {
      key: 3,
      pinnedCount: 1,
      tabs: [{ entries: [page('https://a.com/', 'A'), { ...page('https://b.com/', 'B'), pageState: 'xyz' }], index: 1 }, null],
      activeIndex: 1,
      bounds: { x: 10, y: 20, width: 800, height: 600 },
      maximized: false,
      fullScreen: true,
      profile: 'default',
    },
  ]
  save(file, windows)
  const { key, ...saved } = windows[0]
  assert.equal(key, 3)
  assert.deepEqual(load(file), [saved])
  forget(file)
  assert.deepEqual(load(file), [])
  forget(file)
})

test('load reopens nothing from a missing or broken file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lit-session-')), 'session.json')
  assert.deepEqual(load(file), [])
  fs.writeFileSync(file, '{ broken')
  assert.deepEqual(load(file), [])
})

test('clean keeps only well-formed windows and tabs', () => {
  assert.deepEqual(clean(null), [])
  assert.deepEqual(clean({ windows: 'no' }), [])
  const [win, ...rest] = clean({
    windows: [
      {
        tabs: [
          { entries: [page('https://a.com/'), { url: 5 }, page('https://c.com/')], index: 2 },
          { entries: [{ url: '' }], index: 0 },
          'junk',
        ],
        activeIndex: 7,
        bounds: { x: 0, y: 0, width: -1, height: 10 },
        maximized: 'yes',
      },
      { tabs: [] },
      null,
    ],
  })
  assert.equal(rest.length, 0)
  // The broken entry goes and the current page stays current.
  assert.deepEqual(win.tabs[0], { entries: [page('https://a.com/'), page('https://c.com/')], index: 1 })
  assert.equal(win.tabs[1], null)
  assert.equal(win.tabs[2], null)
  assert.equal(win.activeIndex, 0)
  assert.equal(win.bounds, undefined)
  assert.equal(win.maximized, false)
  assert.equal(win.fullScreen, false)
})

test('the current page stays current when entries are dropped', () => {
  const a = page('https://a.com/'), b = page('https://b.com/')
  // The same address twice: the later one is still the current one.
  assert.equal(clean({ windows: [{ tabs: [{ entries: [a, b, a], index: 2 }] }] })[0].tabs[0].index, 2)
  // A broken current entry falls back to the page before it.
  assert.deepEqual(clean({ windows: [{ tabs: [{ entries: [a, { url: 1 }, b], index: 1 }] }] })[0].tabs[0], { entries: [a, b], index: 0 })
})

test('a split view loads back only when well formed (see cleanSplit)', () => {
  const tabs = [null, null, null]
  const splitOf = (split) => clean({ windows: [{ tabs, split }] })[0].split
  const split = { dir: 'row', sizes: [0.5, 0.5], panes: [0, { dir: 'column', sizes: [0.4, 0.6], panes: [1, 2] }] }
  assert.deepEqual(splitOf(split), split)
  assert.deepEqual(splitOf({ indexes: [0, 2], ratio: 0.4 }), { dir: 'row', sizes: [0.4, 0.6], panes: [0, 2] })
  assert.equal(splitOf(undefined), undefined)
  assert.equal(splitOf({ indexes: [1, 1], ratio: 0.5 }), undefined)
  assert.equal(splitOf({ indexes: [0, 3], ratio: 0.5 }), undefined)
  assert.equal(splitOf({ indexes: [0, 1, 2], ratio: 0.5 }), undefined)
  assert.equal(splitOf({ indexes: [0, 1], ratio: 1 }), undefined)
  assert.equal(splitOf({ indexes: [0, 1], ratio: '0.5' }), undefined)
})

test('snoozed tabs keep their deadlines and history, skipping damaged entries', () => {
  const history = { entries: [page('https://later.test')], index: 0 }
  const manual = { history, until: null, index: 2, muted: true, favicon: 'https://later.test/icon.png' }
  const timed = { history, until: 1234, index: 1, muted: false }
  const [win] = clean({ windows: [{ tabs: [null], snoozed: [null, manual, { history, until: 'bad' }, timed] }] })
  assert.deepEqual(win.snoozed, [timed, manual])
})
