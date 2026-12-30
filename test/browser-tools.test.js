const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { TOOLS, createBrowserTools, parseKey } = require('../src/browser-tools')
const { TIMEOUT } = require('../src/agent-login')

// A stand-in page, with a DevTools protocol that answers from `answers`
// (by method; a function gets the params) and keeps every command sent.
class FakePage extends EventEmitter {
  constructor(url, answers = {}) {
    super()
    this.url = url
    this.title = 'Fake'
    this.destroyed = false
    this.loading = false
    this.commands = []
    // Its back/forward list: each entry's address, and whether moving to
    // it stays in the same document (a #hash or pushState).
    this.entries = [{ url }]
    this.index = 0
    this.reloads = 0
    const page = this
    this.navigationHistory = {
      getActiveIndex: () => page.index,
      getEntryAtIndex: (index) => (page.entries[index] ? { url: page.entries[index].url, title: '' } : null),
      goToIndex(index) {
        page.index = index
        page.go(page.entries[index].url, page.entries[index].sameDocument)
      },
    }
    const debuggerEvents = new EventEmitter()
    this.debugger = Object.assign(debuggerEvents, {
      attached: false,
      isAttached() { return this.attached },
      attach() { this.attached = true },
      detach() { this.attached = false; this.emit('detach') },
      async sendCommand(method, params) {
        page.commands.push([method, params])
        const answer = answers[method] ?? FAKE_ANSWERS[method]
        return typeof answer === 'function' ? answer(params) : answer ?? {}
      },
    })
  }

  // Goes to `url` as Chromium does: loading, unless it stays in the document.
  go(url, sameDocument = false) {
    if (sameDocument) { this.url = url; return }
    this.loading = true
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
    setImmediate(() => {
      this.url = url
      this.loading = false
      this.emit('did-stop-loading')
    })
  }
  // A page from a sent form reloads nothing.
  reload() {
    this.reloads++
    if (!this.fromForm) this.go(this.url)
  }
  isDestroyed() { return this.destroyed }
  getURL() { return this.url }
  getTitle() { return this.title }
  isLoading() { return this.loading }
  isLoadingMainFrame() { return this.loading }
  sent(method) { return this.commands.filter(([each]) => each === method).map(([, params]) => params) }
}

// A page with a heading, a button and a field.
const FAKE_ANSWERS = {
  'Accessibility.getFullAXTree': {
    nodes: [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Fake' }, childIds: ['2', '3', '4'], backendDOMNodeId: 1 },
      { nodeId: '2', parentId: '1', role: { value: 'heading' }, name: { value: 'Hello' }, properties: [{ name: 'level', value: { value: 1 } }], childIds: [], backendDOMNodeId: 20 },
      { nodeId: '3', parentId: '1', role: { value: 'button' }, name: { value: 'Go' }, childIds: [], backendDOMNodeId: 30 },
      { nodeId: '4', parentId: '1', role: { value: 'textbox' }, name: { value: 'Name' }, childIds: [], backendDOMNodeId: 40 },
    ],
  },
  'DOM.getDocument': { root: { nodeName: '#document', backendNodeId: 1, children: [] } },
  'DOM.getContentQuads': { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] },
  'Page.getLayoutMetrics': { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } },
  'Page.getFrameTree': { frameTree: { frame: { id: 'main' } } },
  'Page.createIsolatedWorld': { executionContextId: 7 },
  'DOM.resolveNode': ({ backendNodeId }) => ({ object: { objectId: `object-${backendNodeId}` } }),
  'DOM.describeNode': ({ objectId }) => ({ node: { backendNodeId: Number(objectId.split('-')[1]) } }),
  'Runtime.callFunctionOn': ({ objectId }) => ({ result: { objectId, value: { ready: true } } }),
}

// An agent with tabs of stand-in pages; `open` loads at once.
function fakeAgent(answers) {
  let next = 1
  const agent = {
    list: [],
    now: null,
    tabs: () => agent.list,
    current: () => agent.now,
    select(id) {
      const tab = agent.list.find((each) => each.id === id)
      if (tab) agent.now = tab
      return Boolean(tab)
    },
    close(id) {
      const tab = agent.list.find((each) => each.id === id)
      if (!tab) return false
      agent.list = agent.list.filter((each) => each !== tab)
      if (agent.now === tab) agent.now = agent.list.at(-1) ?? null
      return true
    },
    open(url) {
      const page = new FakePage(url, answers)
      const tab = { id: next++, title: 'Fake', url, page }
      agent.list.push(tab)
      agent.now = tab
      setImmediate(() => page.emit('did-stop-loading'))
      return tab
    },
    navigate(tab, url) {
      const { page } = tab
      page.entries = [...page.entries.slice(0, page.index + 1), { url }]
      page.index++
      page.go(url)
    },
    resolve: (input) => (/^[a-z]+:/i.test(input) ? input : `https://${input}`),
    describeError: () => null,
  }
  return agent
}
const text = (result) => {
  assert.ok(!result.isError, result.content[0].text)
  return result.content[0].text
}

test('the tools are described for MCP, each with an object schema', () => {
  assert.deepEqual(TOOLS.map((tool) => tool.name), ['tabs', 'open', 'navigate', 'snapshot', 'wait_for', 'click', 'hover', 'scroll', 'type', 'fill', 'press', 'screenshot', 'request_login', 'finish'])
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, 'object')
    assert.ok(tool.description.length > 20)
  }
})

test('open loads a web address in a new tab, and answers its snapshot', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  const reply = text(await tools.call('open', { url: 'example.com' }))
  assert.equal(agent.list[0].url, 'https://example.com')
  assert.match(reply, /- Page URL: https:\/\/example\.com/)
  assert.match(reply, /- heading "Hello" \[level=1\] \[ref=e1\]/)
  // The page acts as if it had focus, its window may not.
  assert.deepEqual(agent.list[0].page.sent('Emulation.setFocusEmulationEnabled'), [{ enabled: true }])
})

test('snapshot validates a query, honours from and returns refs an action can use', async () => {
  const { query } = TOOLS.find((tool) => tool.name === 'snapshot').inputSchema.properties
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  const { page } = agent.open('https://example.com/')
  for (const value of [null, 12, [], '', '  ', 'x'.repeat(query.maxLength + 1)]) {
    assert.equal((await tools.call('snapshot', { query: value })).isError, true)
  }
  assert.equal(page.commands.length, 0)
  assert.match(text(await tools.call('snapshot', { query: 'Go', from: 3 })), /No matches/)
  const found = text(await tools.call('snapshot', { query: 'GO', from: 2 }))
  const [, ref] = found.match(/\* 2 - button "Go" \[ref=(e\d+)\]/)
  text(await tools.call('click', { ref }))
  assert.equal(page.sent('DOM.scrollIntoViewIfNeeded')[0].backendNodeId, 30)
})

test('only web addresses open', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  for (const url of ['file:///etc/hosts', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,hi', '']) {
    const result = await tools.call('open', { url })
    assert.equal(result.isError, true, url)
  }
  assert.equal(agent.list.length, 0)
  const navigated = await tools.call('navigate', { url: 'file:///etc/hosts' })
  assert.equal(navigated.isError, true)
})

test('navigate loads in the current tab, or opens one', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('navigate', { url: 'https://one.example/' }))
  assert.equal(agent.list.length, 1)
  text(await tools.call('navigate', { url: 'https://two.example/' }))
  assert.equal(agent.list.length, 1)
  assert.equal(agent.list[0].page.url, 'https://two.example/')
})

test('navigate requires exactly one address or valid history action', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  for (const args of [{}, { go: 'home' }, { go: null }, { url: 'example.com', go: 'back' }, { go: 'reload' }]) {
    assert.equal((await tools.call('navigate', args)).isError, true)
  }
  assert.equal(agent.list.length, 0)
})

test('navigate steps through the current tab and reloads it in place', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  const go = (go) => tools.call('navigate', { go })
  await tools.call('navigate', { url: 'one.example' })
  assert.equal((await go('back')).isError, true)
  await tools.call('navigate', { url: 'two.example' })
  const { page } = agent.now
  page.entries[0].sameDocument = true
  assert.match(text(await go('back')), /Page URL: https:\/\/one.example/)
  assert.match(text(await go('forward')), /Page URL: https:\/\/two.example/)
  assert.equal((await go('forward')).isError, true)
  assert.match(text(await go('reload')), /Page URL: https:\/\/two.example/)
  assert.equal(page.reloads, 1)
  assert.equal(agent.list.length, 1)
  // A page from a sent form doesn't reload, and one that asks may stay.
  page.fromForm = true
  assert.match(text(await go('reload')), /^The page didn’t reload: .*form/)
  page.navigationHistory.goToIndex = () => {}
  assert.match(text(await go('back')), /^The page didn’t go back: .*\n- Tab: 1\n- Page URL: https:\/\/two.example/)
  for (const event of ['did-start-navigation', 'did-stop-loading']) assert.equal(page.listenerCount(event), 0)
})

test('navigate refuses internal history entries before moving or reloading', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'example.com' })
  const { page } = agent.now
  for (const url of ['file:///secret', 'chrome-extension://secret/', 'about:blank', 'data:text/html,secret']) {
    page.entries = [{ url }, { url: page.url }, { url }]
    page.index = 1
    for (const go of ['back', 'forward']) {
      const result = await tools.call('navigate', { go })
      assert.equal(result.isError, true)
      assert.doesNotMatch(result.content[0].text, /secret/)
      assert.equal(page.index, 1)
    }
  }
  page.url = page.entries[1].url = 'file:///secret'
  assert.equal((await tools.call('navigate', { go: 'reload' })).isError, true)
  assert.equal(page.reloads, 0)
})

test('click lands in the middle of the element, by its ref', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('click', { ref: 'e2' }))
  assert.deepEqual(page.sent('DOM.scrollIntoViewIfNeeded'), [{ backendNodeId: 30 }])
  // What it lands on is checked where the page's scripts can't interfere.
  assert.deepEqual(page.sent('DOM.resolveNode'), [{ backendNodeId: 30, executionContextId: 7 }])
  assert.deepEqual(page.sent('Input.dispatchMouseEvent').map(({ type, x, y, button }) => [type, x, y, button]), [
    ['mouseMoved', 20, 30, 'none'],
    ['mousePressed', 20, 30, 'left'],
    ['mouseReleased', 20, 30, 'left'],
  ])
})

test('a click on an element under another is refused, saying what is over it', async () => {
  const agent = fakeAgent({
    'Runtime.callFunctionOn': { result: { value: { over: '<div class="cookie-banner">' } } },
  })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const result = await tools.call('click', { ref: 'e2' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /cookie-banner/)
  // The pointer moved there, which may have opened what is over it, but
  // the button never went down.
  assert.deepEqual(agent.list[0].page.sent('Input.dispatchMouseEvent').map(({ type }) => type), ['mouseMoved'])
  // Nor does it where Lit can't tell what is there.
  const unknown = fakeAgent({ 'Runtime.callFunctionOn': { result: {}, exceptionDetails: {} } })
  const blind = createBrowserTools(unknown)
  await blind.call('open', { url: 'https://example.com/' })
  const refused = await blind.call('click', { ref: 'e2' })
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /couldn’t tell what is at/)
  assert.deepEqual(unknown.list[0].page.sent('Input.dispatchMouseEvent').map(({ type }) => type), ['mouseMoved'])
})

test('hover moves the pointer to the element’s middle, and presses nothing', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('hover', { ref: 'e2' }))
  assert.deepEqual(page.sent('DOM.scrollIntoViewIfNeeded'), [{ backendNodeId: 30 }])
  assert.deepEqual(page.sent('Input.dispatchMouseEvent').map(({ type, x, y }) => [type, x, y]), [['mouseMoved', 20, 30]])
  // Under something else, it says what has the pointer instead.
  const covered = fakeAgent({ 'Runtime.callFunctionOn': { result: { value: { over: '<div class="menu">' } } } })
  const coveredTools = createBrowserTools(covered)
  await coveredTools.call('open', { url: 'https://example.com/' })
  assert.match((await coveredTools.call('hover', { ref: 'e2' })).content[0].text, /would take the pointer: <div class="menu">/)
  assert.match((await tools.call('hover', { ref: 'e9' })).content[0].text, /no e9/)
})

test('scroll turns the wheel over the page or a ref and answers a snapshot', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  assert.match(text(await tools.call('scroll')), /- heading "Hello"/)
  text(await tools.call('scroll', { direction: 'left', distance: 10_000 }))
  text(await tools.call('scroll', { direction: 'up', ref: 'e2' }))
  text(await tools.call('scroll', { direction: 'right', distance: 1 }))
  assert.deepEqual(page.sent('DOM.scrollIntoViewIfNeeded'), [{ backendNodeId: 30 }])
  assert.deepEqual(page.sent('Input.dispatchMouseEvent'), [
    { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY: 480 },
    { type: 'mouseWheel', x: 400, y: 300, deltaX: -10000, deltaY: 0 },
    { type: 'mouseWheel', x: 20, y: 30, deltaX: 0, deltaY: -16 },
    { type: 'mouseWheel', x: 400, y: 300, deltaX: 1, deltaY: 0 },
  ])
})

test('scroll by ref turns the wheel over the box that scrolls the element, by most of what shows of it', async () => {
  // e3, whose middle is out of sight, is in a box (90) partly past the
  // page's right edge.
  const agent = fakeAgent({
    'Runtime.callFunctionOn': ({ arguments: [{ value }] }) => ({ result: { objectId: value === undefined ? 'object-40' : 'object-90', value: { ready: true } } }),
    'DOM.getContentQuads': ({ backendNodeId }) => ({ quads: [backendNodeId === 90 ? [700, 100, 1000, 100, 1000, 300, 700, 300] : [700, -900, 1000, -900, 1000, 900, 700, 900]] }),
  })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('scroll', { ref: 'e3' }))
  text(await tools.call('scroll', { ref: 'e3', direction: 'right' }))
  // The way it scrolls says which box.
  assert.deepEqual(page.sent('Runtime.callFunctionOn').filter(({ functionDeclaration }) => /overflowX/.test(functionDeclaration)).map((params) => params.arguments), [[{ value: false }], [{ value: true }]])
  assert.deepEqual(page.sent('DOM.scrollIntoViewIfNeeded'), [{ backendNodeId: 90 }, { backendNodeId: 90 }])
  assert.deepEqual(page.sent('Input.dispatchMouseEvent'), [
    { type: 'mouseWheel', x: 750, y: 200, deltaX: 0, deltaY: 160 },
    { type: 'mouseWheel', x: 750, y: 200, deltaX: 80, deltaY: 0 },
  ])
})

test('scroll rejects invalid directions, distances and refs before input', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  for (const args of [{ distance: 0 }, { distance: 10_001 }, { distance: 2.5 }, { distance: '100' }, { direction: 'sideways' }, { ref: 'e99' }]) {
    assert.equal((await tools.call('scroll', args)).isError, true, JSON.stringify(args))
  }
  assert.deepEqual(agent.list[0].page.sent('Input.dispatchMouseEvent'), [])
})

test('once released, a scroll still aiming turns no wheel', async () => {
  const agent = fakeAgent({ 'Runtime.callFunctionOn': () => {
    tools.release()
    return { backendNodeId: 30 }
  } })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  assert.match((await tools.call('scroll', { ref: 'e2' })).content[0].text, /stopped you/)
  assert.deepEqual(agent.list[0].page.sent('Input.dispatchMouseEvent'), [])
})

test('refs are checked against the latest snapshot', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  assert.match((await tools.call('click', { ref: 'e1' })).content[0].text, /no tab open/)
  await tools.call('open', { url: 'https://example.com/' })
  assert.match((await tools.call('click', { ref: 'e9' })).content[0].text, /no e9/)
  assert.match((await tools.call('click', {})).content[0].text, /ref of an element/)
  // A node gone from the page says so.
  const gone = fakeAgent({ 'DOM.scrollIntoViewIfNeeded': () => { throw new Error('No node with given id found') } })
  const goneTools = createBrowserTools(gone)
  await goneTools.call('open', { url: 'https://example.com/' })
  assert.match((await goneTools.call('click', { ref: 'e2' })).content[0].text, /no longer on the page/)
})

test('type replaces a field’s text, and submit presses Enter', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('type', { ref: 'e3', text: 'Ada', submit: true }))
  assert.equal(page.sent('Runtime.callFunctionOn')[0].arguments[0].value, 'Ada')
  assert.deepEqual(page.sent('Input.insertText'), [{ text: 'Ada' }])
  assert.deepEqual(page.sent('Input.dispatchKeyEvent').map(({ type, key }) => [type, key]), [['keyDown', 'Enter'], ['keyUp', 'Enter']])
})

test('type with no text clears the field, and a page’s refusal is the error', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('type', { ref: 'e3', text: '' }))
  assert.deepEqual(page.sent('Input.insertText'), [])
  assert.deepEqual(page.sent('Input.dispatchKeyEvent').map(({ key }) => key), ['Backspace', 'Backspace'])
  const refusing = fakeAgent({ 'Runtime.callFunctionOn': { result: { value: { error: 'It isn’t a text field. Click it instead.' } } } })
  const refusingTools = createBrowserTools(refusing)
  await refusingTools.call('open', { url: 'https://example.com/' })
  assert.match((await refusingTools.call('type', { ref: 'e2', text: 'x' })).content[0].text, /Click it instead/)
  assert.match((await refusingTools.call('type', { ref: 'e3' })).content[0].text, /text to type/)
})

test('a select the page swaps as it is focused or changed is not taken as picked, or sent', async () => {
  // PREPARE_FIELD itself, as the page runs it.
  let prepare
  const agent = fakeAgent({ 'Runtime.callFunctionOn': ({ functionDeclaration }) => { prepare ??= functionDeclaration; return { result: { value: { error: 'x' } } } } })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  await tools.call('type', { ref: 'e3', text: 'L' })
  const run = (swapOn) => {
    const option = { label: 'L', value: 'L', index: 1, closest: () => null }
    const form = { elements: [], sent: 0, requestSubmit() { this.sent++ } }
    const select = { tagName: 'SELECT', isConnected: true, options: [option], form, selectedIndex: 0, value: 'L', focus() { this.on('focus') }, dispatchEvent(event) { this.on(event.type) }, on(type) {
      if (type === swapOn) { this.isConnected = false; this.form = null }
      if (type === 'input' && swapOn === 'reset') this.value = this.options[0].value = 'S'
      // Its options are filled again, in another order, as it is focused.
      if (type === 'focus') { option.index = -1; this.options = [{ ...option, index: 2 }] }
    } }
    return [new Function(`return ${prepare}`)().call(select, 'L', true), select.selectedIndex, form.sent]
  }
  assert.deepEqual(run(null), [{ selected: 'L', edited: true }, 2, 1])
  const focused = run('focus')
  assert.match(focused[0].error, /no longer on the page/)
  assert.deepEqual(focused.slice(1), [0, 0])
  for (const changed of [run('change'), run('reset')]) {
    assert.match(changed[0].error, /its form wasn’t sent/)
    assert.equal(changed[2], 0)
  }
})

test('a selection marks the current document edited', async () => {
  for (const [answer, edited] of [
    [{ selected: 'Blue', edited: true }, true],
    [{ error: 'Its submit button is disabled.', edited: true }, true],
    [{ error: 'It has no such option.' }, undefined],
  ]) {
    const agent = fakeAgent({ 'Runtime.callFunctionOn': { result: { value: answer } } })
    const tools = createBrowserTools(agent)
    await tools.call('open', { url: 'https://example.com/' })
    await tools.call('type', { ref: 'e3', text: 'blue', submit: true })
    assert.equal(agent.list[0].edited, edited)
  }
})

test('press focuses the element given, then sends the key', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('press', { ref: 'e3', key: 'Shift+Tab' }))
  assert.deepEqual(page.sent('DOM.focus'), [{ backendNodeId: 40 }])
  assert.deepEqual(page.sent('Input.dispatchKeyEvent').map(({ type, key, modifiers }) => [type, key, modifiers]), [['rawKeyDown', 'Tab', 8], ['keyUp', 'Tab', 8]])
  assert.match((await tools.call('press', { key: 'Hyper+x' })).content[0].text, /isn’t a modifier/)
})

test('content changes extend settling past the minimum and leave no listeners', async (t) => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const action = tools.call('press', { key: 'Enter' })
  await new Promise(setImmediate)
  // In batches, past what a page with no reaction gets.
  for (let batch = 0; batch < 6; batch++) {
    page.debugger.emit('message', {}, 'DOM.childNodeInserted')
    t.mock.timers.tick(60)
  }
  page.debugger.emit('message', {}, 'DOM.characterDataModified')
  t.mock.timers.tick(60)
  await new Promise(setImmediate)
  assert.equal(page.sent('Accessibility.getFullAXTree').length, 1)
  t.mock.timers.tick(100)
  text(await action)
  assert.equal(page.debugger.listenerCount('message'), 0)
  assert.equal(page.listenerCount('did-start-navigation'), 0)
  tools.release()
  assert.equal(page.listenerCount('destroyed'), 0)
})

test('a spinner and typing leave time for reactions delayed by 210 ms', async (t) => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [tool, args] of [['click', { ref: 'e2' }], ['type', { ref: 'e3', text: 'query' }]]) {
    const reads = page.sent('Accessibility.getFullAXTree').length
    const action = tools.call(tool, args)
    await new Promise(setImmediate)
    page.debugger.emit('message', {}, 'DOM.characterDataModified')
    t.mock.timers.tick(210)
    await new Promise(setImmediate)
    assert.equal(page.sent('Accessibility.getFullAXTree').length, reads, tool)
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    text(await action)
  }
})

test('requests an action makes are waited for, then the page’s answer to them, though not forever', async (t) => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  const reads = () => page.sent('Accessibility.getFullAXTree').length
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tick = async (ms) => { t.mock.timers.tick(ms); await new Promise(setImmediate) }
  const say = (method, params) => page.debugger.emit('message', {}, method, params)

  // Already changed ('Signing in…'), it is still waiting for its answer.
  let action = tools.call('press', { key: 'Enter' })
  await new Promise(setImmediate)
  say('Network.requestWillBeSent', { requestId: '1', type: 'Fetch' })
  say('DOM.characterDataModified', {})
  await tick(900)
  assert.equal(reads(), 1)
  say('Network.loadingFinished', { requestId: '1' })
  await tick(50)
  // What it asks for next counts as well; a picture doesn't.
  say('Network.requestWillBeSent', { requestId: '2', type: 'XHR' })
  say('Network.requestWillBeSent', { requestId: '3', type: 'Image' })
  await tick(500)
  assert.equal(reads(), 1)
  say('Network.loadingFailed', { requestId: '2' })
  await tick(100)
  text(await action)
  assert.equal(reads(), 2)
  // One that never ends holds it up only so long.
  action = tools.call('press', { key: 'Enter' })
  await new Promise(setImmediate)
  say('Network.requestWillBeSent', { requestId: '4', type: 'Fetch' })
  await tick(1900)
  assert.equal(reads(), 2)
  await tick(100)
  text(await action)
  assert.equal(page.sent('Network.enable').length, page.sent('Network.disable').length)
})

test('press gives delayed reactions a chance, with a shorter wait for Tab', async (t) => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [key, ms] of [['Enter', 300], ['Tab', 100]]) {
    const reads = page.sent('Accessibility.getFullAXTree').length
    const action = tools.call('press', { key })
    await new Promise(setImmediate)
    t.mock.timers.tick(ms - 1)
    await new Promise(setImmediate)
    assert.equal(page.sent('Accessibility.getFullAXTree').length, reads, key)
    t.mock.timers.tick(1)
    text(await action)
  }
})

test('an already idle open and a refused navigation need no later stop event', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  const opened = tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.current()
  assert.equal(page.listenerCount('did-stop-loading'), 0)
  text(await opened)
  agent.navigate = async () => { throw new Error('aborted') }
  assert.match(text(await tools.call('navigate', { url: 'https://example.com/file' })), /page didn’t change/)
  assert.equal(page.listenerCount('did-stop-loading'), 0)
  tools.release()
  assert.equal(page.listenerCount('destroyed'), 0)
})

test('a stop during a replacement load waits for the final page', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  agent.navigate = async () => { page.loading = true }
  const result = tools.call('navigate', { url: 'https://example.com/redirect' })
  page.emit('did-stop-loading')
  await new Promise(setImmediate)
  assert.equal(page.sent('Accessibility.getFullAXTree').length, 1)
  page.title = 'Destination'
  page.loading = false
  page.emit('did-stop-loading')
  assert.match(text(await result), /Page Title: Destination/)
  assert.equal(page.listenerCount('did-stop-loading'), 0)
})

test('an action that opens a tab answers the new tab’s snapshot', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  page.debugger.sendCommand = new Proxy(page.debugger.sendCommand, {
    apply(target, self, args) {
      // The page opens it, which leaves the agent's current tab as it was.
      if (args[0] === 'Input.dispatchMouseEvent' && args[1].type === 'mouseReleased') {
        const now = agent.now
        agent.open('https://popup.example/')
        agent.now = now
      }
      return Reflect.apply(target, self, args)
    },
  })
  const reply = text(await tools.call('click', { ref: 'e2' }))
  assert.match(reply, /^A new tab opened, 2, and is now current\./)
  assert.match(reply, /- Page URL: https:\/\/popup\.example\//)
})

test('refs follow nodes through reordering and never transfer to replacements or other tabs', async () => {
  const tree = structuredClone(FAKE_ANSWERS['Accessibility.getFullAXTree'])
  const agent = fakeAgent({ 'Accessibility.getFullAXTree': tree })
  const tools = createBrowserTools(agent)
  const url = 'https://example.com/'
  text(await tools.call('open', { url }))
  tree.nodes[0].childIds.reverse()
  tree.nodes[2].backendDOMNodeId = 31
  const refreshed = text(await tools.call('snapshot'))
  assert.match(refreshed, /textbox "Name" \[ref=e3\]/)
  assert.match(refreshed, /button "Go" \[ref=e4\]/)
  assert.equal((await tools.call('click', { ref: 'e2' })).isError, true)
  text(await tools.call('open', { url }))
  assert.equal((await tools.call('type', { ref: 'e3', text: 'private' })).isError, true)
  assert.equal((await tools.call('press', { ref: 'e4', key: 'Enter' })).isError, true)
  for (const { page } of agent.list) assert.deepEqual(page.sent('DOM.scrollIntoViewIfNeeded'), [])
  text(await tools.call('tabs', { select: 1 }))
  assert.equal(text(await tools.call('snapshot')), refreshed)
})

test('a debugger already attached still gets navigation guards and stays attached on release', async () => {
  const agent = fakeAgent()
  const { page } = agent.open('https://example.com/')
  page.debugger.attach()
  const tools = createBrowserTools(agent)
  text(await tools.call('snapshot'))
  page.emit('did-navigate-in-page')
  assert.match(text(await tools.call('snapshot')), /button "Go" \[ref=e2\]/)
  page.emit('did-navigate')
  assert.equal((await tools.call('click', { ref: 'e2' })).isError, true)
  tools.release()
  assert.equal(page.debugger.isAttached(), true)
  assert.equal(page.listenerCount('did-navigate'), 0)
  assert.equal(page.debugger.listenerCount('detach'), 0)
})

test('a read crossing a navigation reads the page it went to, with refs of its own', async () => {
  const answers = {}
  const agent = fakeAgent(answers)
  const tools = createBrowserTools(agent)
  text(await tools.call('open', { url: 'https://example.com/' }))
  const { page } = agent.current()
  // A click whose page redirects as it is read still answers as done.
  let redirects = 1
  answers['DOM.getDocument'] = () => {
    if (redirects-- > 0) page.emit('did-navigate')
    return FAKE_ANSWERS['DOM.getDocument']
  }
  assert.match(text(await tools.call('click', { ref: 'e2' })), /button "Go" \[ref=e5\]/)
  assert.match((await tools.call('click', { ref: 'e2' })).content[0].text, /no e2/)
  // A page that never settles is an error, and gives no refs.
  redirects = Infinity
  const unsettled = await tools.call('snapshot')
  assert.equal(unsettled.isError, true)
  assert.match(unsettled.content[0].text, /kept going to other pages/)
  assert.match((await tools.call('click', { ref: 'e5' })).content[0].text, /no e5/)
})

test('navigation stops field preparation, focus and submission between commands', async () => {
  for (const [during, tool, blocked] of [
    ['DOM.resolveNode', 'type', 'Runtime.callFunctionOn'],
    ['DOM.scrollIntoViewIfNeeded', 'press', 'DOM.focus'],
    ['Input.insertText', 'type', 'Input.dispatchKeyEvent'],
  ]) {
    const agent = fakeAgent({ [during]: (params) => {
      agent.current().page.emit('did-navigate')
      return FAKE_ANSWERS[during]?.(params) ?? {}
    } })
    const tools = createBrowserTools(agent)
    text(await tools.call('open', { url: 'https://example.com/' }))
    const result = await tools.call(tool, { ref: 'e3', text: 'Ada', submit: true, key: 'Enter' })
    assert.equal(result.isError, true, during)
    assert.deepEqual(agent.current().page.sent(blocked), [])
  }
})

test('text and keys go only to the element named, while it holds focus', async () => {
  // How many times the page answers as if the element still had focus.
  const refusing = async (answers, tool, args) => {
    const agent = fakeAgent({ 'Runtime.callFunctionOn': () => ({ result: { value: { ready: answers-- > 0 } } }) })
    const tools = createBrowserTools(agent)
    text(await tools.call('open', { url: 'https://example.com/' }))
    const result = await tools.call(tool, { ref: 'e3', ...args })
    assert.equal(result.isError, true)
    const { page } = agent.current()
    return [result.content[0].text, page.sent('Input.insertText').length, page.sent('Input.dispatchKeyEvent').length]
  }
  const typed = await refusing(1, 'type', { text: 'Ada', submit: true })
  assert.match(typed[0], /nothing was typed/)
  assert.deepEqual(typed.slice(1), [0, 0])
  const submitted = await refusing(2, 'type', { text: 'Ada', submit: true })
  assert.match(submitted[0], /typed, but .*Enter wasn’t pressed/)
  assert.deepEqual(submitted.slice(1), [1, 0])
  const pressed = await refusing(0, 'press', { key: 'Enter' })
  assert.match(pressed[0], /key wasn’t pressed/)
  assert.deepEqual(pressed.slice(1), [0, 0])
})

test('refs go as the page goes to another document, before or during an action', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  page.emit('did-navigate')
  assert.match((await tools.call('click', { ref: 'e2' })).content[0].text, /no e2/)
  // Gone while the click is aimed: the button never goes down.
  assert.match(text(await tools.call('snapshot')), /button "Go" \[ref=e5\]/)
  page.debugger.sendCommand = new Proxy(page.debugger.sendCommand, {
    apply(target, self, args) {
      if (args[0] === 'Runtime.callFunctionOn') page.emit('did-navigate')
      return Reflect.apply(target, self, args)
    },
  })
  const result = await tools.call('click', { ref: 'e5' })
  assert.match(result.content[0].text, /page changed before Lit could act/)
  assert.deepEqual(page.sent('Input.dispatchMouseEvent').map(({ type }) => type), ['mouseMoved'])
})

test('an action that closes its tab answers the snapshot of the one now current', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  await tools.call('open', { url: 'https://popup.example/' })
  const { page } = agent.list[1]
  page.debugger.sendCommand = new Proxy(page.debugger.sendCommand, {
    apply(target, self, args) {
      // The popup closes itself as it is clicked.
      if (args[0] === 'Input.dispatchMouseEvent' && args[1].type === 'mouseReleased') agent.close(2)
      return Reflect.apply(target, self, args)
    },
  })
  const reply = text(await tools.call('click', { ref: 'e5' }))
  assert.match(reply, /^That tab closed; 1 is now current\./)
})

test('tabs lists, picks and closes the agent’s tabs', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  assert.match(text(await tools.call('tabs')), /no tabs/)
  await tools.call('open', { url: 'https://one.example/' })
  await tools.call('open', { url: 'https://two.example/' })
  assert.equal(text(await tools.call('tabs')), '- 1: Fake — https://one.example/\n- 2: Fake — https://two.example/ (current)')
  assert.equal(text(await tools.call('tabs', { select: 1 })), '- 1: Fake — https://one.example/ (current)\n- 2: Fake — https://two.example/')
  assert.equal(text(await tools.call('tabs', { close: 1 })), '- 2: Fake — https://two.example/ (current)')
  assert.equal((await tools.call('tabs', { select: 7 })).isError, true)
})

test('finish checks every id before handing any tab over', async () => {
  const agent = fakeAgent()
  const finished = []
  agent.finish = (keep) => { finished.push([...keep]); agent.list = []; agent.now = null }
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://a.test' })
  await tools.call('open', { url: 'https://b.test' })
  const pages = agent.list.map((tab) => tab.page)
  for (const args of [{ keep: [1, 9] }, { keep: 1 }, { keep: ['1'] }, { keeps: [1] }]) assert.equal((await tools.call('finish', args)).isError, true)
  assert.deepEqual(finished, [])
  assert.match(text(await tools.call('finish', { keep: [1] })), /1 left open/)
  assert.deepEqual(finished, [[1]])
  assert.ok(pages.every((page) => !page.debugger.isAttached()))
  // It goes on with new tabs, the ones handed over out of reach.
  assert.equal((await tools.call('snapshot', {})).isError, true)
  text(await tools.call('open', { url: 'https://c.test' }))
  text(await tools.call('finish', {}))
  assert.deepEqual(finished, [[1], []])
})

test('the agent’s own input is told apart from the person’s', async () => {
  const during = []
  const agent = fakeAgent({ 'Input.dispatchMouseEvent': () => { during.push(agent.inputPage); return {} } })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://a.test' })
  text(await tools.call('click', { ref: 'e2' }))
  assert.ok(during.length && during.every((page) => page === agent.now.page))
  assert.equal(agent.inputPage, null)
})

test('screenshot answers a PNG of the page', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const png = Buffer.from('png')
  agent.list[0].page.capturePage = async () => ({
    isEmpty: () => false,
    getSize: () => ({ width: 800, height: 600 }),
    resize: ({ width }) => ({ toPNG: () => (width === 800 ? png : null) }),
  })
  assert.deepEqual(await tools.call('screenshot'), { content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }] })
  // Not one of a page it went to meanwhile.
  const { page } = agent.list[0]
  const { capturePage } = page
  page.capturePage = async () => { page.emit('did-navigate'); return capturePage() }
  assert.match((await tools.call('screenshot')).content[0].text, /went to another/)
})

test('release lets go of every page it attached to', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://one.example/' })
  await tools.call('open', { url: 'https://two.example/' })
  assert.ok(agent.list.every((tab) => tab.page.debugger.isAttached()))
  tools.release()
  assert.ok(agent.list.every((tab) => !tab.page.debugger.isAttached()))
})

test('once released, a tool still running sends the page nothing more', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  // The person stops the agent while its click waits for the page to draw.
  page.debugger.sendCommand = new Proxy(page.debugger.sendCommand, {
    apply(target, self, args) {
      if (args[0] === 'Runtime.evaluate') tools.release()
      return Reflect.apply(target, self, args)
    },
  })
  const result = await tools.call('click', { ref: 'e2' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /stopped you/)
  assert.deepEqual(page.sent('Input.dispatchMouseEvent'), [])
  assert.equal(page.debugger.isAttached(), false)
  // Nor does any tool after, even those that send the page nothing.
  for (const [name, args] of [['open', { url: 'https://two.example/' }], ['tabs', { close: 1 }], ['screenshot']]) {
    assert.match((await tools.call(name, args)).content[0].text, /stopped you/, name)
  }
  assert.equal(agent.list.length, 1)
})

test('a tab gone off the web is no longer the agent’s to read or use', async () => {
  const agent = fakeAgent()
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  // The person typed a file's address into its tab.
  agent.list[0].page.url = 'file:///Users/someone/notes.txt'
  for (const [name, args] of [['snapshot'], ['screenshot'], ['click', { ref: 'e2' }], ['press', { key: 'Enter' }]]) {
    const result = await tools.call(name, args)
    assert.equal(result.isError, true, name)
    assert.match(result.content[0].text, /isn’t on the web/)
  }
  assert.deepEqual(agent.list[0].page.sent('Input.dispatchMouseEvent'), [])
  // Its tab is listed without its title or address.
  agent.list[0].url = agent.list[0].page.url
  assert.equal(text(await tools.call('tabs')), '- 1: A page that isn’t on the web, which agents can’t use (current)')
  // It can still leave it.
  text(await tools.call('navigate', { url: 'https://example.com/' }))
})

test('a tab taken off the web while a tool works in it gives the agent nothing of the new page', async () => {
  const file = 'file:///Users/someone/notes.txt'
  // The person goes to a file as the page is read, or captured.
  const agent = fakeAgent({ 'Accessibility.getFullAXTree': () => { agent.list[0].page.url = file; return FAKE_ANSWERS['Accessibility.getFullAXTree'] } })
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' }).catch(() => {})
  agent.list[0].page.url = 'https://example.com/'
  const read = await tools.call('snapshot')
  assert.equal(read.isError, true)
  assert.match(read.content[0].text, /isn’t on the web/)
  assert.doesNotMatch(read.content[0].text, /notes\.txt|Hello/)
  agent.list[0].page.url = 'https://example.com/'
  agent.list[0].page.capturePage = async () => { agent.list[0].page.url = file; return { isEmpty: () => false, getSize: () => ({ width: 1 }), resize: () => ({ toPNG: () => Buffer.from('png') }) } }
  const shot = await tools.call('screenshot')
  assert.equal(shot.isError, true)
  assert.equal(shot.content[0].type, 'text')
  // And a click's button never goes down on it.
  const clicking = fakeAgent({ 'Runtime.callFunctionOn': () => { clicking.list[0].page.url = file; return { result: { value: { ready: true } } } } })
  const clicker = createBrowserTools(clicking)
  await clicker.call('open', { url: 'https://example.com/' })
  assert.equal((await clicker.call('click', { ref: 'e2' })).isError, true)
  assert.deepEqual(clicking.list[0].page.sent('Input.dispatchMouseEvent').map(({ type }) => type), ['mouseMoved'])
})

test('an unknown tool is an error', async () => {
  const result = await createBrowserTools(fakeAgent()).call('evaluate', {})
  assert.equal(result.isError, true)
})

test('parseKey turns a key and its modifiers into a key event', () => {
  assert.deepEqual(parseKey('Enter'), { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0, commands: [] })
  assert.deepEqual(parseKey('shift+tab'), { key: 'Tab', code: 'Tab', keyCode: 9, text: '', modifiers: 8, commands: [] })
  assert.deepEqual(parseKey('a'), { key: 'a', code: 'KeyA', keyCode: 65, text: 'a', modifiers: 0, commands: [] })
  assert.deepEqual(parseKey('Shift+a'), { key: 'A', code: 'KeyA', keyCode: 65, text: 'A', modifiers: 8, commands: [] })
  assert.deepEqual(parseKey('7'), { key: '7', code: 'Digit7', keyCode: 55, text: '7', modifiers: 0, commands: [] })
  assert.deepEqual(parseKey('Space'), { key: ' ', code: 'Space', keyCode: 32, text: ' ', modifiers: 0, commands: [] })
  assert.deepEqual(parseKey('Control++'), { key: '+', code: '', keyCode: 0, text: '', modifiers: 2, commands: [] })
  assert.equal(parseKey('F5').keyCode, 116)
  assert.equal(parseKey('Meta+Enter').text, '\r')
  // ⌘ editing shortcuts are the menu's on a Mac, so they go as commands.
  assert.deepEqual(parseKey('Meta+a', 'darwin').commands, ['selectAll'])
  assert.deepEqual(parseKey('Meta+Shift+z', 'darwin').commands, ['redo'])
  assert.deepEqual(parseKey('Meta+a', 'linux').commands, [])
  // Nothing copies, cuts or pastes: the clipboard is the person's.
  for (const key of ['Meta+v', 'Meta+Shift+V', 'Control+v', 'Shift+Insert', 'Meta+c', 'Meta+x', 'Control+C', 'Control+Insert', 'Shift+Delete']) {
    assert.throws(() => parseKey(key, 'darwin'), /can’t copy, cut or paste/, key)
  }
  // Plain letters and Delete still type.
  for (const key of ['c', 'Shift+X', 'Delete', 'Insert']) assert.doesNotThrow(() => parseKey(key, 'darwin'), key)
  assert.throws(() => parseKey('Hyper+a'), /isn’t a modifier/)
  assert.throws(() => parseKey('Explode'), /isn’t a key/)
  assert.throws(() => parseKey(''), /key to press/)
})

// An agent on a tab the window would show a sign-in request in, as the
// person sees it: `tab.login`.
function loginAgent() {
  const agent = fakeAgent()
  Object.assign(agent, { name: 'Codex', profile: { name: 'Work' }, window: { win: { showInactive() {} }, isHidden: () => false, setHidden() {} } })
  agent.tabs = (includeClosing) => agent.list.filter((tab) => tab.agent === agent && (includeClosing || !tab.closedByUser))
  agent.current = () => agent.tabs().find((tab) => tab === agent.now) ?? agent.tabs().at(-1) ?? null
  const open = (url) => Object.assign(agent.open(url), { agent, host: { sync() {} }, pageId: 1 })
  return { agent, open, tab: open('https://example.org/path?token=private'), tools: createBrowserTools(agent) }
}
const settled = () => new Promise(setImmediate)

test('request_login pauses the agent, detached, until the person resumes', async () => {
  const { agent, open, tab, tools } = loginAgent()
  const other = open('https://other.example/')
  await settled()
  for (const each of [other, tab]) {
    agent.select(each.id)
    text(await tools.call('snapshot'))
  }
  const sent = tab.page.commands.length
  const pending = tools.call('request_login', {})
  // Every page it had is let go of, not only this one.
  assert.equal(tab.page.debugger.isAttached(), false)
  assert.equal(other.page.debugger.isAttached(), false)
  const asked = tab.login.prompt()
  assert.equal(asked.site, 'https://example.org')
  assert.equal(asked.says, 'Sign in for Codex · Work profile')
  for (const name of ['snapshot', 'screenshot', 'tabs', 'request_login']) {
    const refused = await tools.call(name, {})
    assert.equal(refused.isError, true)
    assert.match(refused.content[0].text, /still signing in/)
  }
  // Signing in leads to another site, which the row then names; a click
  // begun over the first page doesn't answer.
  Object.assign(tab, { url: 'https://accounts.example.net:8443/otp?code=private', pageId: 2 })
  assert.equal(tab.login.prompt().site, 'https://accounts.example.net:8443')
  tab.login.answer(asked.id, 'allow')
  assert.ok(tab.login)
  // Resumed as the page sends what was typed, it answers once that is done.
  tab.page.loading = true
  tab.login.answer(tab.login.prompt().id, 'allow')
  await settled()
  assert.equal(tools.paused(), true)
  tab.page.loading = false
  tab.page.emit('did-stop-loading')
  const reply = text(await pending)
  assert.match(reply, /done signing in/)
  assert.doesNotMatch(reply, /private|example/)
  // Nothing was read, and the refs from before are gone.
  assert.equal(tab.page.commands.length, sent)
  assert.match((await tools.call('click', { ref: 'e2' })).content[0].text, /no e2/)
  const fresh = text(await tools.call('snapshot'))
  assert.match(fresh, /ref=e\d+/)
  assert.doesNotMatch(fresh, /ref=e[1-6]\]/)
})

for (const [ending, says] of [['cancel', /cancelled sign-in/], ['abort', /cancelled sign-in/], ['late', /in time/], ['closed', /closed/]]) {
  test(`a sign-in that ends otherwise (${ending}) keeps the tab from the agent`, async (t) => {
    const { agent, open, tab, tools } = loginAgent()
    const other = open('https://other.example/')
    agent.select(tab.id)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const controller = new AbortController()
    const pending = tools.call('request_login', {}, controller.signal)
    const popup = open('https://accounts.example.net/')
    other.closedByUser = true
    if (ending === 'cancel') tab.login.answer(tab.login.prompt().id, 'block')
    if (ending === 'abort') controller.abort()
    if (ending === 'late') t.mock.timers.tick(TIMEOUT)
    if (ending === 'closed') tab.page.emit('destroyed')
    const answer = await pending
    assert.equal(answer.isError, true)
    assert.match(answer.content[0].text, says)
    assert.equal(tab.login, null)
    assert.equal(tab.page.listenerCount('destroyed'), 0)
    // The before-existing tab may have been reused, even if it was closing
    // when the handoff ended. New popups are kept from the agent as well.
    assert.deepEqual([tab.agent, popup.agent, other.agent], [null, null, null])
    t.mock.timers.reset()
    assert.match((await tools.call('snapshot')).content[0].text, /no tab/)
    assert.deepEqual(tab.page.commands, [])
  })
}

test('an agent let go while the person signs in leaves nothing asking', async () => {
  const { tab, tools } = loginAgent()
  const pending = tools.call('request_login', {})
  tools.release()
  assert.match((await pending).content[0].text, /stopped you/)
  assert.equal(tab.login, null)
  assert.equal(tab.agent, null)
})

test('only a web page can be signed in on', async () => {
  const { agent, tab, tools } = loginAgent()
  tab.page.url = 'about:blank'
  assert.equal((await tools.call('request_login', {})).isError, true)
  assert.equal(tab.login, undefined)
  assert.equal(tools.paused(), false)
  assert.equal(tab.agent, agent)
})

// Stand-in answers for wait_for's look at the page's text: `shows(text)`
// says what it finds (see SHOWS_TEXT).
const textAnswers = (shows) => ({
  'Page.getFrameTree': { frameTree: { frame: { id: 'main' } } },
  'Page.createIsolatedWorld': { executionContextId: 7 },
  'Runtime.callFunctionOn': async (params) => {
    if (params.objectId) return FAKE_ANSWERS['Runtime.callFunctionOn'](params)
    assert.equal(params.executionContextId, 7)
    return { result: { value: await shows(params.arguments[0].value) } }
  },
})
// The agent's one tab, open and never snapshotted, and the tools for it.
function waiting(answers) {
  const agent = fakeAgent(answers)
  const tools = createBrowserTools(agent)
  return { agent, tools, page: agent.open('https://example.com/').page }
}
const listeners = (page) => ['destroyed', 'did-navigate'].map((name) => page.listenerCount(name))

test('wait_for takes exactly one condition and a bounded time', async () => {
  const { tools, page } = waiting()
  for (const args of [{}, { text: ' ' }, { textGone: 1 }, { urlChanged: false }, { urlContains: '' }, { text: 'x', textGone: 'y' }, { text: 'x', script: 'alert()' }]) {
    const result = await tools.call('wait_for', args)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /exactly one/)
  }
  for (const timeoutMs of [0, -1, 30_001, 1.2, '100', null]) {
    const result = await tools.call('wait_for', { text: 'x', timeoutMs })
    assert.match(result.content[0].text, /^timeoutMs is a whole number from 1 to 30000/)
  }
  assert.deepEqual(page.commands, [])
})

test('wait_for looks for text as data, and reads the page only once it holds', async () => {
  const looked = []
  const shown = [null, false, true, null, true, false]
  const { tools, page } = waiting(textAnswers((text) => { looked.push(text); return shown.shift() }))
  const reply = text(await tools.call('wait_for', { text: ' Order\n  "ready" ' }))
  assert.match(reply, /- button "Go" \[ref=e2\]/)
  assert.deepEqual(looked, Array(3).fill('Order "ready"'))
  assert.equal(page.sent('Accessibility.getFullAXTree').length, 1)
  assert.ok(page.sent('Runtime.callFunctionOn').every(({ functionDeclaration }) => !functionDeclaration.includes('ready"')))
  // Its refs are the latest, and it leaves nothing behind but the tools' own
  // document guards for destruction and navigation.
  assert.deepEqual(listeners(page), [1, 1])
  // A document still being read shows nothing yet, which isn't text gone.
  text(await tools.call('wait_for', { textGone: 'Loading' }))
  assert.equal(looked.length, 6)
  text(await tools.call('click', { ref: 'e2' }))
})

test('wait_for follows the address without asking the page', async () => {
  const { tools, page } = waiting()
  const changed = tools.call('wait_for', { urlChanged: true })
  await new Promise(setImmediate)
  assert.deepEqual(page.commands, [])
  page.url = 'https://example.com/#saved'
  assert.match(text(await changed), /- Page URL: https:\/\/example\.com\/#saved/)
  assert.match(text(await tools.call('wait_for', { urlContains: '#saved' })), /#saved/)
})

test('wait_for looks again when the page goes to another document under it', async () => {
  let looks = 0
  let reads = 0
  const { tools, page } = waiting({
    ...textAnswers(() => {
      if (++looks === 1) throw new Error('Cannot find context with specified id')
      if (looks === 2) throw new Error('Execution context was destroyed.')
      return true
    }),
    'Accessibility.getFullAXTree': () => {
      if (++reads === 1) page.emit('did-navigate')
      return FAKE_ANSWERS['Accessibility.getFullAXTree']
    },
  })
  assert.match(text(await tools.call('wait_for', { text: 'Hello' })), /button "Go"/)
  assert.deepEqual([looks, reads], [4, 2])
})

test('wait_for isn’t held up by a page that keeps changing its own address', async () => {
  let reads = 0
  const { tools, page } = waiting({
    ...textAnswers(() => true),
    'Accessibility.getFullAXTree': () => {
      page.url = `https://example.com/#${++reads}`
      page.emit('did-navigate-in-page')
      return FAKE_ANSWERS['Accessibility.getFullAXTree']
    },
  })
  text(await tools.call('wait_for', { text: 'Hello' }))
  assert.equal(reads, 1)
  // But one that leaves the address waited for, as it is read, is.
  const left = await tools.call('wait_for', { urlContains: '#1', timeoutMs: 300 })
  assert.match(left.content[0].text, /^Timed out/)
  assert.equal(reads, 2)
})

test('wait_for gives a loading page a little longer, not for ever', async () => {
  const { tools, page } = waiting(textAnswers(() => true))
  page.loading = true
  const started = performance.now()
  text(await tools.call('wait_for', { text: 'Hello', timeoutMs: 1200 }))
  assert.ok(performance.now() - started >= 300)
  assert.equal(page.sent('Accessibility.getFullAXTree').length, 1)
})

test('wait_for gives up in time, even on a page that never answers', async () => {
  const never = waiting(textAnswers(() => false))
  const missing = await never.tools.call('wait_for', { text: 'Done', timeoutMs: 50 })
  assert.equal(missing.isError, true)
  assert.equal(missing.content[0].text, 'Timed out after 50 ms waiting for text "Done".')
  const stuck = waiting(textAnswers(() => new Promise(() => {})))
  assert.match((await stuck.tools.call('wait_for', { textGone: 'Busy', timeoutMs: 50 })).content[0].text, /textGone "Busy"\. The page was still busy; a dialog/)
  // A snapshot that comes too late leaves no refs of its own.
  const late = Promise.withResolvers()
  const slow = waiting({ 'Accessibility.getFullAXTree': () => late.promise })
  assert.equal((await slow.tools.call('wait_for', { urlContains: 'example', timeoutMs: 50 })).isError, true)
  late.resolve(FAKE_ANSWERS['Accessibility.getFullAXTree'])
  await new Promise(setImmediate)
  assert.match((await slow.tools.call('click', { ref: 'e2' })).content[0].text, /no e2/)
})

test('wait_for stops at once when cancelled, let go, or its tab goes', { timeout: 3000 }, async () => {
  const file = 'file:///Users/someone/notes.txt'
  for (const [stop, said] of [
    [({ cancel }) => cancel.abort(), /^Cancelled\.$/],
    [({ tools }) => tools.release(), /stopped you/],
    [({ page }) => { page.destroyed = true; page.emit('destroyed') }, /^The tab closed\.$/],
    [({ page, answer }) => { page.url = file; answer.resolve(true) }, /isn’t on the web/],
    [({ agent, answer }) => { agent.open('https://other.example/'); answer.resolve(true) }, /no longer your current one/],
  ]) {
    const answer = Promise.withResolvers()
    const it = waiting(textAnswers(() => answer.promise))
    const cancel = new AbortController()
    const result = it.tools.call('wait_for', { text: 'Done', timeoutMs: 30_000 }, cancel.signal)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const sent = it.page.commands.length
    stop({ ...it, answer, cancel })
    const { isError, content } = await result
    assert.equal(isError, true)
    assert.match(content[0].text, said)
    assert.doesNotMatch(content[0].text, /notes\.txt/)
    answer.resolve(true)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(it.page.commands.length, sent, 'nothing more is sent')
    it.tools.release()
    assert.equal(it.page.listenerCount('destroyed'), 0)
  }
  // Cancelled before it starts, it asks nothing.
  const { tools, page } = waiting()
  assert.match((await tools.call('wait_for', { urlContains: 'example' }, AbortSignal.abort())).content[0].text, /Cancelled/)
  assert.deepEqual(page.commands, [])
})

// What a page with the fields `about` describes (by objectId) answers fill,
// keeping what it was asked as `asked`, and what is written as `written`.
function fillable(about, more = {}) {
  const asked = []
  const answers = {
    'Page.getFrameTree': { frameTree: { frame: { id: 'main' } } },
    'Page.createIsolatedWorld': { executionContextId: 5 },
    'Runtime.callFunctionOn': ({ objectId, arguments: [step, value] }) => {
      asked.push([step.value, objectId, value?.value])
      return { result: { value: step.value === 'describe' ? { about: about[objectId] } : { ok: true } } }
    },
    ...more,
  }
  const call = answers['Runtime.callFunctionOn']
  answers['Runtime.callFunctionOn'] = (params) => params.arguments ? call(params) : { result: { value: { ready: true } } }
  return { answers, asked, written: () => asked.filter(([step]) => step === 'write').map(([, , value]) => value) }
}
const ABOUTS = { 'object-30': { tag: 'input', type: 'text', text: 'City' }, 'object-40': { tag: 'input', type: 'text', text: 'Name' } }

test('fill writes each field in order, then answers one snapshot, sending no key', async () => {
  const { answers, written } = fillable(ABOUTS)
  const agent = fakeAgent(answers)
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  text(await tools.call('fill', { fields: [{ ref: 'e3', text: 'Ada' }, { ref: 'e2', text: '' }] }))
  assert.deepEqual(written(), ['Ada', ''])
  assert.deepEqual(page.sent('DOM.focus'), [{ backendNodeId: 40 }, { backendNodeId: 30 }])
  assert.equal(page.sent('Accessibility.getFullAXTree').length, 2, 'one for open, one for fill')
  assert.equal(page.sent('Input.dispatchKeyEvent').length + page.sent('Input.insertText').length, 0)
  assert.equal(page.sent('Runtime.releaseObjectGroup').length, 1)
  assert.equal(page.listenerCount('did-start-navigation'), 0)
})

test('fill picks an option added to a dependent select by an earlier field', async () => {
  class Select {
    constructor(name, options = []) {
      this.name = name
      this.options = options
      this.localName = 'select'
      this.tagName = 'SELECT'
      this.type = 'select-one'
      this.isConnected = true
      this.selectedIndex = -1
      const field = this
      this.labels = [{
        get textContent() { return name + field.options.map(({ label }) => label).join(' ') },
        contains: (node) => node === field,
        childNodes: [{ contains: () => false, textContent: name }, this],
      }]
    }
    get selectedOptions() { return this.options.slice(this.selectedIndex, this.selectedIndex + 1) }
    getAttribute() { return null }
    checkVisibility() { return true }
    matches() { return this.disabled }
    focus() {}
    dispatchEvent(event) { if (event.type === 'change') this.onchange?.() }
  }
  const option = (label, value) => ({ label, value, index: 0, closest: () => null })
  const country = new Select('Country', [option('Taiwan', 'TW')])
  const city = new Select('City')
  city.disabled = true
  country.onchange = () => {
    city.disabled = false
    city.options.push(option('Taipei', 'TPE'))
  }
  const { answers } = fillable({}, {
    'Runtime.callFunctionOn': ({ objectId, functionDeclaration, arguments: args }) => {
      const fn = new Function('HTMLSelectElement', `return (${functionDeclaration})`)(Select)
      return { result: { value: fn.apply(objectId === 'object-30' ? country : city, args.map(({ value }) => value)) } }
    },
  })
  const tools = createBrowserTools(fakeAgent(answers))
  text(await tools.call('open', { url: 'https://example.com/' }))
  text(await tools.call('fill', { fields: [{ ref: 'e2', text: 'TW' }, { ref: 'e3', text: 'Taipei' }] }))
  assert.deepEqual([country.selectedOptions[0].value, city.selectedOptions[0].value], ['TW', 'TPE'])
})

test('fill touches nothing when any field is unknown, given twice or for a secret', async () => {
  const abouts = { ...ABOUTS }
  const { answers, written } = fillable(abouts)
  const agent = fakeAgent(answers)
  const tools = createBrowserTools(agent)
  await tools.call('open', { url: 'https://example.com/' })
  const { page } = agent.list[0]
  const city = { ref: 'e2', text: 'Taipei' }
  const fill = async (fields) => {
    const result = await tools.call('fill', { fields })
    assert.equal(result.isError, true)
    return result.content[0].text
  }
  assert.match(await fill(undefined), /Give the fields/)
  assert.match(await fill([]), /Give the fields/)
  assert.match(await fill([city, null]), /Give each field as/)
  assert.match(await fill([city, { ref: 'e3' }]), /Give each field as/)
  assert.match(await fill([city, city]), /only once/)
  assert.match(await fill([city, { ref: 'e99', text: '' }]), /no e99/)
  for (const secret of [{ type: 'password' }, { autocomplete: 'one-time-code' }, { autocomplete: 'section-a cc-number' }, { text: 'CVV' }, { text: 'Card number' }, { text: 'PIN' }, { text: 'apiKey' }, { text: 'Access token' }, { text: 'Verification code' }, { text: '驗證碼' }]) {
    abouts['object-40'] = { tag: 'input', type: 'text', text: '', ...secret }
    assert.match(await fill([city, { ref: 'e3', text: 'x' }]), /^Stopped at e3: .*Leave it out\. Filled 0 of 2\.$/, JSON.stringify(secret))
  }
  assert.equal(page.sent('DOM.focus').length, 0)
  assert.deepEqual(written(), [])
  // Words near those of a secret are no secret.
  for (const label of ['Tokyo', 'Secretary', 'Zip code', 'Shipping address']) {
    abouts['object-40'] = { tag: 'input', type: 'text', text: label }
    text(await tools.call('fill', { fields: [city, { ref: 'e3', text: 'x' }] }))
  }
})

test('fill stops once the page goes somewhere else, or a field refuses, saying what it filled', async () => {
  const fields = [{ ref: 'e2', text: 'first' }, { ref: 'e3', text: 'second' }]
  const run = async (more) => {
    const { answers, written } = fillable(ABOUTS, more(() => agent.list[0].page))
    const agent = fakeAgent(answers)
    const tools = createBrowserTools(agent)
    await tools.call('open', { url: 'https://example.com/' })
    const result = await tools.call('fill', { fields })
    return { result, written: written(), page: agent.list[0].page }
  }
  const onSecond = (act) => (page) => ({ 'DOM.focus': ({ backendNodeId }) => { if (backendNodeId === 40) act(page()) } })
  for (const leave of [
    (page) => page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
    (page) => page.emit('did-navigate'),
    () => { throw new Error('No node with given id found') },
    () => { throw new Error('Something unexpected') },
  ]) {
    const { result, written, page } = await run(onSecond(leave))
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /^Stopped at e3: .* Filled 1 of 2: e2, left as filled\.$/)
    assert.deepEqual(written, ['first'])
    assert.equal(page.sent('Accessibility.getFullAXTree').length, 1, 'no snapshot after')
    assert.equal(page.sent('Runtime.releaseObjectGroup').length, 1)
  }
  // A page that only changes its address, as web apps do, or loads a frame
  // is still the page.
  for (const details of [{ isMainFrame: true, isSameDocument: true }, { isMainFrame: false }]) {
    const { result, written } = await run(onSecond((page) => page.emit('did-start-navigation', details)))
    text(result)
    assert.deepEqual(written, ['first', 'second'])
  }
})
