const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createAgentQuestion } = require('../src/agent-question')

const PERSONAL = { name: 'Personal' }
const WORK = { name: 'Work' }
const never = () => new AbortController().signal

class FakeWindow extends EventEmitter {
  constructor({ visible = true, minimized = false, focused = false } = {}) {
    super()
    Object.assign(this, { visible, minimized, focused, destroyed: false })
  }
  show() { this.shown = true }
  isVisible() { return this.visible }
  isMinimized() { return this.minimized }
  isFocused() { return this.focused }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true; this.emit('closed') }
}

// Lit with `windows` open, the person answering each dialog with
// `answer(options)`, a button's index. As on a Mac, `signal` closes only a
// dialog on a window.
function setUp({ windows = [], profiles = [PERSONAL, WORK], answer = () => 0, platform = 'darwin' } = {}) {
  const asked = []
  const made = []
  class BrowserWindow extends FakeWindow {
    constructor(options) { super({ visible: false }); this.options = options; made.push(this) }
  }
  const dialog = {
    showMessageBox(...args) {
      const options = args.at(-1)
      const parent = args.length > 1 ? args[0] : null
      asked.push({ parent, ...options })
      return new Promise((resolve) => {
        if (parent) options.signal.addEventListener('abort', () => resolve({ response: options.cancelId }))
        Promise.resolve(answer(options)).then((response) => resolve({ response }))
      })
    },
  }
  const ask = createAgentQuestion({ app: { focus() {} }, dialog, BrowserWindow, profiles: () => profiles, windows: () => windows, platform })
  return { ask, asked, made }
}

test('with no window to ask on, one is made, and goes once answered', async () => {
  // Every window closed, or those open minimized, where no one would see it.
  for (const windows of [[], [new FakeWindow({ minimized: true }), new FakeWindow({ visible: false })]]) {
    const { ask, asked, made } = setUp({ windows })
    assert.equal(await ask('Claude Code', never()), PERSONAL)
    assert.equal(made.length, 1)
    assert.equal(asked[0].parent, made[0])
    assert.equal(made[0].shown, true)
    assert.equal(made[0].destroyed, true)
  }
})

test('with every window closed, a question cancelled closes, and the next is asked', async () => {
  let answer = () => new Promise(() => {})
  const { ask, asked, made } = setUp({ answer: (options) => answer(options) })
  const cancel = new AbortController()
  const first = ask('Claude Code', cancel.signal)
  cancel.abort()
  assert.equal(await first, null)
  assert.equal(made[0].destroyed, true)
  answer = () => 1
  assert.equal(await ask('Claude Code', never()), WORK)
  assert.equal(asked.length, 2)
  assert.ok(made.every((win) => win.destroyed))
})

test('the window made goes if the dialog fails', async () => {
  const { ask, made } = setUp({ answer: () => 0 })
  const broken = createAgentQuestion({
    app: { focus() {} }, platform: 'darwin', profiles: () => [PERSONAL], windows: () => [],
    BrowserWindow: class extends FakeWindow { constructor() { super(); made.push(this) } },
    dialog: { showMessageBox: async () => { throw new Error('no dialog') } },
  })
  await assert.rejects(broken('Claude Code', never()), /no dialog/)
  assert.equal(made[0].destroyed, true)
  assert.equal(await ask('Claude Code', never()), PERSONAL)
})

test('it is asked on the window in front, else the newest on show, which stays', async () => {
  const [older, front, newer] = [new FakeWindow(), new FakeWindow({ focused: true }), new FakeWindow()]
  const { ask, asked, made } = setUp({ windows: [older, front, newer] })
  await ask('Claude Code', never())
  front.focused = false
  await ask('Claude Code', never())
  assert.deepEqual(asked.map(({ parent }) => parent), [front, newer])
  assert.equal(made.length, 0)
  assert.ok(!newer.destroyed && newer.listenerCount('closed') === 0)
})

test('its window closing answers no', async () => {
  const win = new FakeWindow()
  const { ask } = setUp({ windows: [win], answer: () => new Promise(() => {}) })
  const asking = ask('Claude Code', never())
  win.destroy()
  assert.equal(await asking, null)
})

test('it offers the profiles asked for, and names what No keeps', async () => {
  const { ask, asked } = setUp({ answer: (options) => options.cancelId })
  const last = () => asked.at(-1)
  assert.equal(await ask('Codex', never()), null)
  assert.deepEqual(last().buttons, ['Allow as Personal', 'Allow as Work', 'Don’t Allow'])
  await ask('Codex', never(), { current: null, choices: [WORK], name: 'work' })
  assert.deepEqual(last().buttons, ['Allow as Work', 'Don’t Allow'])
  assert.match(last().detail, /signed in to sites as Work\./)
  await ask('Codex', never(), { current: PERSONAL, choices: [PERSONAL, WORK] })
  assert.equal(last().message, 'Let Codex switch profiles?')
  assert.deepEqual(last().buttons, ['Switch to Work', 'Keep Personal'])
  await ask('Codex', never(), { current: PERSONAL, choices: [], name: 'Secret' })
  assert.deepEqual(last().buttons, ['OK'])
  assert.match(last().detail, /No profile is named “Secret”\. Codex still browses as Personal\./)
  assert.ok(asked.every(({ buttons, defaultId, cancelId }) => defaultId === buttons.length - 1 && cancelId === defaultId))
  const alone = setUp({ profiles: [PERSONAL] })
  assert.equal(await alone.ask('Codex', never()), PERSONAL)
  assert.deepEqual(alone.asked[0].buttons, ['Allow', 'Don’t Allow'])
})
