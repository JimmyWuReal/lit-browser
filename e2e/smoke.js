// End-to-end smoke tests: Lit itself, run hidden from source (see
// src/quiet.js) with a data folder of its own, driven the way people drive
// it, through the toolbar's bridge (window.lit, src/preload.js) and the
// application menu, against pages from a local server. They check what the
// toolbar is sent (its `state`), so they hold however main is arranged
// inside. Run with `npm run test:e2e`.
//
// Each test opens a window of its own and closes it when done. Nothing here
// needs the network, the Keychain or a window on screen.
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, safeStorage, screen, session, shell, systemPreferences, webContents } = require('electron')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

// A fresh data folder, with ad blocking off so no lists download, and
// search suggestions off so typing asks no search engine (one test turns
// them on, answering for the engine).
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-e2e-'))
app.setPath('userData', userData)
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ blockAds: false, searchSuggestions: false }))

// A Chrome extension, as the Web Store would have installed it into the
// default profile's Extensions folder (<id>/<version>_0, its manifest
// holding the store's public key, from which Chromium takes its id). It
// marks the pages it runs in, has a toolbar button with a badge and a
// popup, an options page, and a right-click item.
// A store key, and the id Chromium takes from it.
function storeKey() {
  const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }).publicKey
  const id = [...crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('')
  return { key, id }
}
const { key: extensionKey, id: extensionId } = storeKey()
const extensionFolder = path.join(userData, 'Extensions', extensionId, '1.0.0_0')
fs.mkdirSync(extensionFolder, { recursive: true })
for (const [name, content] of Object.entries({
  'manifest.json': JSON.stringify({
    manifest_version: 3,
    name: 'Lit Test',
    version: '1.0.0',
    description: 'Marks pages for the smoke tests.',
    key: extensionKey.toString('base64'),
    icons: { 16: 'icon.png' },
    action: { default_title: 'Lit Test', default_popup: 'popup.html' },
    options_ui: { page: 'options.html' },
    background: { service_worker: 'background.js', type: 'module' },
    permissions: ['contextMenus'],
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }],
  }),
  // A module, through \`browser\`, as uBlock Origin Lite's is.
  // Two right-click items, shown only on pages their patterns match: the
  // smoke tests' and another site's.
  'background.js': `browser.contextMenus.removeAll(() => {
  browser.contextMenus.create({ id: 'lit-test', title: 'Lit Test Item', contexts: ['page'], documentUrlPatterns: ['http://127.0.0.1:*/*'] })
  browser.contextMenus.create({ id: 'lit-elsewhere', title: 'Lit Elsewhere Item', contexts: ['page'], documentUrlPatterns: ['https://elsewhere.example/*'] })
})
browser.commands.onCommand.addListener(() => {})
// Its title says where a new tab was, once it may see (with tabs).
browser.tabs.onCreated.addListener((tab) => { if (tab.url) browser.action.setTitle({ title: tab.url }) })
browser.action.setBadgeText({ text: '7' })`,
  'content.js': "document.documentElement.dataset.litTest = 'on'",
  'popup.html': '<!doctype html><title>Lit Test Popup</title><p>Hello</p>',
  'options.html': '<!doctype html><title>Lit Test Options</title>',
})) fs.writeFileSync(path.join(extensionFolder, name), content)
fs.writeFileSync(path.join(extensionFolder, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'))
// Another, with an update beside it that asks for more and was still
// unanswered when Lit last quit. Launching asks about it; the answer is no.
const pending = storeKey()
for (const [version, permissions] of [['1.0.0', []], ['1.1.0', ['tabs']]]) {
  const folder = path.join(userData, 'Extensions', pending.id, `${version}_0`)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Lit Pending', version, key: pending.key.toString('base64'), permissions }))
}
// Two extensions loaded unpacked when Lit last ran, kept in the default
// profile's unpacked-extensions.json: one in a folder of its own outside
// Lit's data, with a key, and one whose folder has since gone.
const unpackedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-e2e-unpacked-'))
const unpackedAtLaunch = { folder: path.join(unpackedRoot, 'at-launch'), ...storeKey() }
fs.mkdirSync(unpackedAtLaunch.folder)
fs.writeFileSync(path.join(unpackedAtLaunch.folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Lit Unpacked', version: '0.1.0', key: unpackedAtLaunch.key.toString('base64') }))
const unpackedGone = path.join(unpackedRoot, 'gone')
fs.writeFileSync(path.join(userData, 'unpacked-extensions.json'), JSON.stringify([unpackedAtLaunch.folder, unpackedGone]))
// The agent sidebar's agents (src/agent-setup.js): stand-ins
// (e2e/fake-agent.js) as `claude` and `codex`, on the PATH a stand-in login
// shell gives; Claude Code signed in, Codex not. Setting one up opens
// nothing, and the files it would open are kept.
const fakeBin = path.join(userData, 'bin')
fs.mkdirSync(fakeBin)
for (const name of ['claude', 'codex']) {
  fs.writeFileSync(path.join(fakeBin, name), `#!/bin/sh\nLIT_FAKE_AGENT=${name} ELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${path.join(__dirname, 'fake-agent.js')}" "$@"\n`, { mode: 0o755 })
}
const fakeShell = path.join(userData, 'shell')
fs.writeFileSync(fakeShell, `#!/bin/sh\necho 'Hello from .zshrc'\nPATH='${fakeBin}:/usr/bin:/bin' exec /bin/sh -c "$2"\n`, { mode: 0o755 })
process.env.SHELL = fakeShell
const agentRuns = path.join(userData, 'agent-runs.log')
process.env.LIT_FAKE_AGENT_LOG = agentRuns
process.env.LIT_FAKE_SIGNED_IN = 'claude'
const openedFiles = []
shell.openPath = async (file) => { openedFiles.push(file); return '' }
let launchQuestion = null
// Each time an agent asks to control Lit: the question. It is let in
// (Allow, the first button).
const agentQuestions = []
const showMessageBox = dialog.showMessageBox
dialog.showMessageBox = (...args) => {
  if (/^Let .* (control Lit|switch profiles)\?$/.test(args.at(-1).message)) {
    agentQuestions.push({ ...args.at(-1), parent: args.length > 1 ? args[0] : null })
    return Promise.resolve({ response: 0 })
  }
  if (!args.at(-1).message?.includes('Lit Pending')) return showMessageBox(...args)
  launchQuestion = args.at(-1)
  return Promise.resolve({ response: 1 })
}
// Saved card numbers are 'kept:' and the number, not in the Keychain, and
// there is no Touch ID to ask.
safeStorage.isEncryptionAvailable = () => true
safeStorage.encryptString = (text) => Buffer.from(`kept:${text}`)
safeStorage.decryptString = (buffer) => buffer.toString().slice('kept:'.length)
systemPreferences.canPromptTouchID = () => false

// Time can be moved ahead, for tabs to fall asleep, and the timer that puts
// them to sleep (the only one every minute) is kept, to run it at once.
let skew = 0
const realNow = Date.now
Date.now = () => realNow() + skew
let sleepTimer = null
const realSetInterval = global.setInterval
global.setInterval = (callback, ms, ...args) => {
  if (ms === 60_000) sleepTimer = callback
  return realSetInterval(callback, ms, ...args)
}

// Pages: /page/<title> (with three "needle"s to find), /login and /checkout
// (forms to sign in, and for an address and a card, sent to /page/Thanks), /empty-404 (an HTTP
// error with nothing in it), /auth (asks to sign in as user:pass),
// /script/<name> (a script, for extensions' rules to block) and /video (a
// video playing, with a sound too quiet to hear; see VIDEO_PAGE). `served`
// holds every path asked for.
const served = []
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  served.push(pathname)
  if (pathname === '/broken-icon') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><title>Notes</title><link rel="icon" href="data:image/png,broken">')
  }
  if (pathname.startsWith('/script/')) {
    response.writeHead(200, { 'Content-Type': 'text/javascript' })
    return response.end('0')
  }
  if (pathname.startsWith('/page/')) {
    const title = decodeURIComponent(pathname.slice(6))
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(`<!doctype html><title>${title}</title><p>needle, needle and needle</p>`)
  }
  if (pathname === '/login') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><title>Sign in</title><form action="/page/Thanks"><input id="user" name="user"><input id="password" name="password" type="password"><button>Sign in</button></form>')
  }
  // The first step of a sign-in in two, its email field marked as one.
  if (pathname === '/login-email') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><title>Sign in by email</title><form action="/login"><input id="email" type="email" autocomplete="email"><button>Next</button></form>')
  }
  // A menu that shows on hover, and a list taller than the box it scrolls
  // in, on a page that scrolls too.
  if (pathname === '/wheel') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(`<!doctype html><title>Wheel</title>
      <style>body { height: 300vh } button:not(:hover) + span { display: none }</style>
      <button>Menu</button><span>Hover choices</span>
      <div style="width: 140px; height: 100px; overflow: auto" onscroll="document.title = 'Rows ' + this.scrollTop">
        <ul aria-label="Rows" style="margin: 0; height: 800px"><li>First</ul></div>`)
  }
  if (pathname === '/agent') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(AGENT_PAGE)
  }
  // A page filled by a box that scrolls sideways.
  if (pathname === '/wide') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><title>Wide</title><body style="margin: 0"><div id="scroller" style="overflow-x: auto; height: 100vh"><div style="width: 300vw; height: 10px"></div></div>')
  }
  if (pathname === '/read') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(READ_PAGE)
  }
  // An answer that takes longer than a page takes to settle.
  if (pathname === '/slow') return setTimeout(() => response.end('ok'), 500)
  // A page whose image never comes, so it never finishes loading.
  if (pathname === '/unfinished') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><title>Unfinished</title><p>Already here</p><img src="/never">')
  }
  if (pathname === '/never') return
  if (pathname === '/fill') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(FILL_PAGE)
  }
  // Nothing to show: a navigation here leaves the page where it was.
  if (pathname === '/nothing') {
    response.writeHead(204)
    return response.end()
  }
  if (pathname === '/checkout') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(CHECKOUT_PAGE)
  }
  if (pathname === '/video') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end(VIDEO_PAGE)
  }
  if (pathname === '/empty-404') {
    response.writeHead(404)
    return response.end()
  }
  if (pathname === '/auth' || pathname === '/handoff/auth') {
    if (request.headers.authorization === `Basic ${Buffer.from('user:pass').toString('base64')}`) {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      return response.end('<!doctype html><title>Signed in</title>')
    }
    response.writeHead(401, { 'WWW-Authenticate': `Basic realm="Lit ${pathname}"` })
    return response.end()
  }
  response.writeHead(404, { 'Content-Type': 'text/plain' })
  response.end('Not found')
})
let base = ''
// A checkout: a shipping address told by its labels, with a country to pick,
// then a card named by autocomplete, its expiry in one field.
const CHECKOUT_PAGE = `<!doctype html><title>Checkout</title>
<form action="/page/Thanks">
  <label>Full name <input id="name" name="fullName"></label>
  <label>Street address <input id="street" name="address1"></label>
  <label>Apt, suite <input id="street2" name="address2"></label>
  <label>City <input id="city" name="city"></label>
  <label>ZIP code <input id="zip" name="zip"></label>
  <label>Country <select id="country" name="country"><option value="">Choose</option><option value="TW">Taiwan</option><option value="US">United States</option></select></label>
  <input id="number" name="n" autocomplete="cc-number">
  <input id="expiry" name="e" autocomplete="cc-exp" placeholder="MM / YY">
  <input id="csc" name="c" autocomplete="cc-csc">
  <button>Place order</button>
</form>`
// A page for an agent to read and use: a counter, a select, a password
// already in its field, a form that greets, a button under a cover, one
// that asks for full screen, one that makes the page ask before it is
// left, a field in a shadow root, and an editor of the page's own.
const AGENT_PAGE = `<!doctype html><title>Agent page</title>
<h1>Agent page</h1>
<p id="count">Count: 0</p>
<button onclick="count.textContent = 'Count: ' + (++window.clicks)">Add one</button>
<label>Color <select name="color" onchange="document.title = 'Picked ' + this.value"><option>Red</option><option>Blue</option><optgroup label="Sold out" disabled><option>Green</option></optgroup></select></label>
<form action="/page/Greeted"><label>Name <input name="name" value="old"></label><input type="password" aria-label="Secret" value="hunter2secret"><label>Size <select name="size"><option>S</option><option>L</option></select></label><button name="via" value="send">Send</button></form>
<div style="position: relative"><button>Covered</button><div class="cover" style="position: absolute; inset: 0; background: white"><input type="password" value="coversecret" style="width: 0; padding: 0; border: 0"></div></div>
<button onclick="document.documentElement.requestFullscreen()">Full screen</button>
<button onclick="count.textContent = 'Loading'; fetch('/slow').then(() => { count.textContent = 'Fetched' })">Fetch</button>
<button onclick="count.textContent = 'Signing in'; fetch('/slow').then(() => { location.href = '/page/Later' })">Go later</button>
<button onclick="onbeforeunload = (event) => { event.preventDefault(); event.returnValue = '' }">Keep me</button>
<div id="host"></div>
<div contenteditable></div>
<script>host.attachShadow({ mode: 'open' }).innerHTML = '<input aria-label="Shadow field">'</script>
<script>window.clicks = 0</script>`
const FILL_PAGE = `<!doctype html><title>Fill page</title>
<form action="/page/Sent" onsubmit="window.sent = true">
  <label>Name <input name="name" value="old" oninput="window.heard = this.value; history.replaceState(null, '', '?name=' + this.value)"></label>
  <label>Email <input name="email" type="email"></label>
  <label>Phone <input name="phone" type="tel" oninput="this.value = this.value.replace(/^(\\d{4})(\\d{3})(\\d{3})$/, '$1-$2-$3')"></label>
  <label>Guests <input name="guests" type="number"></label>
  <label>Arrival <input name="arrival" type="date"></label>
  <label for="country">Country</label><select id="country" onchange="city.disabled = false; city.add(new Option('Taipei'))"><option>Choose</option><option value="TW">Taiwan</option></select>
  <label>City <select id="city" disabled><option>Choose</option></select></label>
  <label>Notes <textarea name="notes"></textarea></label>
  <div id="host"></div>
  <label>Password <input type="password"></label>
  <label>API key <input name="apiKey"></label>
  <label>Redirect <input onfocus="document.querySelector('[name=name]').focus()"></label>
  <label>Reject <input oninput="this.value = ''"></label>
  <label>Leave <input oninput="location.href = '/page/Left'"></label>
  <button>Send</button>
</form>
<script>host.attachShadow({ mode: 'open' }).innerHTML = '<input aria-label="Shadow field">'</script>`
// A page for the agent sidebar to read: words hidden and shown, a field to
// type in, a select, and what must never be sent (a password, a card's
// number, a one-time code, fields the person can't see), a field in a
// shadow root, and a frame with words of its own.
const READ_PAGE = `<!doctype html><title>Read me</title>
<h1>Release notes</h1>
<p id="pick">The old flag is gone.</p>
<p hidden>Hidden words</p>
<label>Comment <textarea id="note"></textarea></label>
<input type="password" aria-label="Secret" value="hunter2secret">
<input aria-label="Card" autocomplete="cc-number" value="4111111111111111">
<input aria-label="Code" autocomplete="one-time-code" value="987654">
<input aria-label="2FA" value="twofactorsecret">
<input aria-label="Login verification code" value="loginsecret">
<button type="button">Pay <input name="cvv" value="661234"></button>
<div><span><input maxlength="1" autocomplete="one-time-code" value="Q"></span><span><input maxlength="1" aria-label="Box 2" value="Z"></span></div>
<input aria-label="Ghost" value="ghostvalue" style="visibility: hidden">
<input aria-label="Faint" value="faintvalue" style="opacity: 0">
<label>Card number <input id="plain-card" value="5555444433331111"></label>
<label>CVV <input value="321"></label>
<span id="security-code">Security code</span> <input aria-labelledby="security-code" value="4321">
<input aria-label="Away" value="awayvalue" style="position: absolute; left: -9999px">
<input aria-label="Tiny" value="tinyvalue" style="width: 1px; height: 1px; padding: 0; border: 0">
<label>Size <select id="size"><option>S</option><option>L</option></select></label>
<div id="host"></div>
<script>host.attachShadow({ mode: 'open' }).innerHTML = '<input aria-label="Shadow note" value="Shadow draft">'</script>
<label>Email <input id="email" type="email" value="ada@example.com"></label>
<div id="vault"></div>
<script>{ const root = vault.attachShadow({ mode: 'closed' }); root.innerHTML = '<input autocomplete="cc-number" value="4000056655665556">'; window.closedCard = root.firstChild }</script>
<iframe srcdoc="<p id=inner>Inside the frame</p>"></iframe>`
// A video drawn from a canvas, with a sound of its own: a 20 Hz hum 60 dB
// down, which no one hears but makes the tab count as playing sound. The
// page replaces requestPictureInPicture, as a site could to use the click
// Lit gives it; `window.hijacked` says if Lit ever called that.
const VIDEO_PAGE = `<!doctype html><title>Video</title>
<video id="video" width="640" height="360"></video>
<script>
  const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 36 })
  const context = canvas.getContext('2d')
  setInterval(() => { context.fillStyle = '#' + Math.floor(Math.random() * 0xfff).toString(16).padStart(3, '0'); context.fillRect(0, 0, 64, 36) }, 50)
  const audio = new AudioContext()
  const hum = audio.createOscillator()
  const gain = audio.createGain()
  const sound = audio.createMediaStreamDestination()
  hum.frequency.value = 20
  gain.gain.value = 0.001
  hum.connect(gain).connect(sound)
  hum.start()
  video.srcObject = new MediaStream([...canvas.captureStream().getVideoTracks(), ...sound.stream.getAudioTracks()])
  video.play()
  window.hijacked = false
  HTMLVideoElement.prototype.requestPictureInPicture = function () { window.hijacked = true; return Promise.resolve({}) }
</script>`
// Chromium's picture in picture window would show on screen, so the world
// Lit asks pages in stands in for it (see WORLD in src/pip.js): `pipClicks`
// records whether each request came with a click on the page, as Chromium
// needs.
const PIP_STAND_IN = `{
  window.pipClicks = []
  let shown = null
  Object.defineProperty(Document.prototype, 'pictureInPictureElement', { get: () => shown })
  HTMLVideoElement.prototype.requestPictureInPicture = function () {
    pipClicks.push(navigator.userActivation.isActive)
    if (!navigator.userActivation.isActive) return Promise.reject(new DOMException('No click', 'NotAllowedError'))
    shown = this
    return Promise.resolve({})
  }
  Document.prototype.exitPictureInPicture = function () { shown = null; return Promise.resolve() }
}`
// A port nothing listens on, for a page that can't load.
let closedPort = 0

// Helpers.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Waits until `check` (maybe async) answers something truthy, and returns it.
async function waitFor(check, what, timeout = 8000) {
  const end = realNow() + timeout
  let last
  for (;;) {
    try {
      last = await check()
      if (last) return last
    } catch (error) {
      last = error
    }
    if (realNow() > end) throw new Error(`Timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`)
    await sleep(50)
  }
}

// Runs `code` in the window's toolbar (src/index.html).
const inToolbar = (win, code) => win.webContents.executeJavaScript(code)
// Calls window.lit[name](...args) in the toolbar.
const lit = (win, name, ...args) => inToolbar(win, `window.lit.${name}(...${JSON.stringify(args)})`)
// What the toolbar was last sent: { activeId, split, tabs: [...] }.
const state = (win) => inToolbar(win, 'state')
const activeTab = async (win) => {
  const { activeId, tabs } = await state(win)
  return tabs.find((tab) => tab.id === activeId)
}
// Waits until the active tab passes `check`, and returns it.
const waitForActive = (win, check, what) => waitFor(async () => {
  const tab = await activeTab(win)
  return tab && check(tab) && tab
}, what)
const loaded = (title) => (tab) => tab.title === title && !tab.loading

// Clicks the application menu's item `label` with `win` in front.
function clickMenu(label, win) {
  const find = (items) => {
    for (const item of items) {
      if (item.label === label) return item
      const inner = item.submenu && find(item.submenu.items)
      if (inner) return inner
    }
    return null
  }
  const item = find(Menu.getApplicationMenu().items)
  assert.ok(item, `no menu item ${label}`)
  item.click({}, win, win?.webContents)
}

// Lit's windows, and waiting for a new one's toolbar to show its tabs.
const litWindows = () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
async function newWindowFrom(open) {
  const before = new Set(litWindows())
  open()
  const win = await waitFor(() => litWindows().find((each) => !before.has(each)), 'a new window')
  await waitFor(async () => (await state(win)).tabs.length > 0, 'the new window\'s tabs')
  return win
}
const openWindow = () => newWindowFrom(() => clickMenu('New Window'))
async function closeWindow(win) {
  if (win.isDestroyed()) return
  const closed = new Promise((resolve) => win.once('closed', resolve))
  win.close()
  await closed
}

// The page shown at `url`, to act on as a script or the system would.
const pageAt = (url) => waitFor(() => webContents.getAllWebContents().find((each) => !each.isDestroyed() && each.getURL() === url), `a page at ${url}`)

// Opens `title`'s page in the window's active tab, and waits for it.
async function visit(win, title) {
  await lit(win, 'navigate', `${base}/page/${title}`)
  return waitForActive(win, loaded(title), `${title} to load`)
}

// Input events sent to a page in a hidden window never arrive; the DevTools
// protocol's do, as the page's own, but past main's key handling. Clicks
// `contents` at x, y in it.
async function clickAt(contents, x, y) {
  if (!contents.debugger.isAttached()) contents.debugger.attach()
  // A press with no move before it goes nowhere.
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
}
// Swipes sideways with two fingers on `contents`, `dx` in all (left
// negative), as a trackpad's wheel events, and waits for the pause that
// ends it.
async function swipeOn(contents, dx, steps = 10) {
  if (!contents.debugger.isAttached()) contents.debugger.attach()
  await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 200 })
  for (let step = 0; step < steps; step++) {
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 200, deltaX: dx / steps, deltaY: 0 })
    await sleep(16)
  }
}
const arrowShows = (contents) => contents.executeJavaScript("document.querySelector('lit-swipe-arrow')?.matches(':popover-open') ?? false")
// Where to click what `selector` finds in `contents`: just in from its left.
const middleOf = (contents, selector) => contents.executeJavaScript(`(({ left, top, height }) => [Math.round(left + 5), Math.round(top + height / 2)])(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`)
// The list under a page's field (src/fill.html), made the first time it
// shows, and its rows' text.
const fillList = () => pageAt(new URL('../src/fill.html', `file://${__filename}`).href)
const rowsOf = (list) => list.executeJavaScript(`[...document.querySelectorAll('#rows .row')].map((row) => row.textContent.trim().replace(/\\s+/g, ' '))`)

// An MCP client of Lit, through the bridge a harness would run
// (src/agent-bridge.js), on Lit's binary in Node mode. request(method,
// params) answers the reply; call(name, args) a tool's result; `exited`
// settles with the bridge's exit code.
function agentClient() {
  const bridge = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'agent-bridge.js')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LIT_AGENT_SOCKET: path.join(userData, 'agent.sock') },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const waiting = new Map()
  let nextId = 1
  let buffer = ''
  bridge.stdout.setEncoding('utf8')
  bridge.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })
  const exited = new Promise((resolve) => bridge.on('exit', resolve))
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  const call = async (name, args = {}) => {
    const { result, error } = await request('tools/call', { name, arguments: args })
    assert.ok(!error, error?.message)
    return result
  }
  return { bridge, request, call, exited, close: () => bridge.kill() }
}
// A tool's text, which must not be an error.
const textOf = (result) => {
  assert.ok(!result.isError, result.content[0].text)
  return result.content[0].text
}
// The ref of the snapshot's element that starts `start`, as in 'button "Go"'.
const refOf = (text, start) => {
  const line = text.split('\n').find((each) => each.trimStart().startsWith(`- ${start} `))
  const found = line && /\[ref=(e\d+)\]/.exec(line)
  assert.ok(found, `no ${start} in\n${text}`)
  return found[1]
}

// The tests, run in order; each gets a window of its own.

const tests = []
const test = (name, run) => tests.push({ name, run })

test('a new window opens on a blank tab', async (win) => {
  const { activeId, tabs } = await state(win)
  assert.equal(tabs.length, 1)
  assert.equal(tabs[0].id, activeId)
  assert.equal(tabs[0].started, false)
})

test('a ticking title leaves another tab’s failed favicon alone', async (win) => {
  await lit(win, 'navigate', base + '/broken-icon')
  await waitForActive(win, tab => loaded('Notes')(tab) && tab.favicon, 'the broken favicon URL')
  await lit(win, 'newTab')
  const timer = await pageAt((await visit(win, 'Grindy')).url)
  await waitFor(() => inToolbar(win, "!!(window.oldGlobe = document.querySelector('.tab:first-child .tab-icon svg'))"), 'the fallback globe')
  await timer.executeJavaScript("document.title = 'Grindy 24:59'")
  await waitForActive(win, loaded('Grindy 24:59'), 'the timer tick')
  assert.ok(await inToolbar(win, 'oldGlobe.isConnected'))
})

test('snooze hides the last tab until clicked and restores its history', async (win) => {
  await visit(win, 'First')
  await visit(win, 'Later')
  clickMenu('Pin or Unpin Tab', win)
  await waitForActive(win, (tab) => tab.pinned, 'a pinned tab')
  clickMenu('Snooze Tab…', win)
  const popup = await pageAt(new URL('../src/snooze.html', `file://${__filename}`).href)
  await waitFor(() => popup.executeJavaScript('choices.children.length === 3'), 'snooze choices')
  await popup.executeJavaScript("input.value = ''; form.requestSubmit()")
  assert.ok(await popup.executeJavaScript('error.textContent'))
  await popup.executeJavaScript('choices.lastChild.click()')
  await waitFor(async () => (await state(win)).snoozed.length === 1, 'a snoozed tab')
  assert.equal((await state(win)).tabs.length, 1)
  assert.equal((await activeTab(win)).started, false)
  const ask = dialog.showMessageBoxSync
  let warning
  try {
    dialog.showMessageBoxSync = (_win, options) => { warning = options.message; return 0 }
    win.close()
    assert.match(warning, /snoozed tabs/)
    assert.equal((await state(win)).snoozed.length, 1)
  } finally {
    dialog.showMessageBoxSync = ask
  }
  const toggle = () => inToolbar(win, "document.querySelector('#snoozed').click()")
  const expanded = () => inToolbar(win, "Boolean(document.querySelector('#snoozed-list button')?.offsetWidth)")
  assert.equal(await expanded(), false)
  await toggle()
  assert.equal(await expanded(), true)
  assert.equal((await state(win)).snoozed.length, 1)
  await toggle()
  assert.equal(await expanded(), false)
  clickMenu('Show Tab Sidebar', win)
  try {
    await waitFor(() => inToolbar(win, "state.tabsAt === 'side'"), 'vertical tabs')
    await toggle()
    await waitFor(() => inToolbar(win, "tabScroller.getBoundingClientRect().bottom <= snoozed.getBoundingClientRect().top"), 'space for snoozed tabs')
    const sizes = await inToolbar(win, `['#tab-list', '#snoozed-list'].map((list) => {
      const row = document.querySelector(list + ' .tab')
      const title = row.querySelector('.tab-title').getBoundingClientRect()
      return [row.offsetWidth, row.offsetHeight, title.x, title.height]
    })`)
    assert.deepEqual(sizes[1], sizes[0])
    const { x, y } = await inToolbar(win, `(() => {
      const box = document.querySelector('#snoozed-list button').getBoundingClientRect()
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
    })()`)
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
    await waitForActive(win, loaded('Later'), 'the restored tab')
  } finally {
    await lit(win, 'openSettings')
    const settings = await pageAt(new URL('../src/settings.html', `file://${__filename}`).href)
    await settings.executeJavaScript("window.lit.settings.set('verticalTabs', false)")
  }
  const restored = await activeTab(win)
  assert.equal(restored.canGoBack, true)
  assert.equal(restored.pinned, true)
  assert.equal((await state(win)).snoozed.length, 0)
})

test('snoozed tabs use the normal tab controls without opening the page', async (win) => {
  const tab = await visit(win, 'Quiet')
  await lit(win, 'toggleMute', tab.id)
  await waitForActive(win, (tab) => tab.audio === 'muted', 'a muted tab')
  clickMenu('Snooze Tab…', win)
  const popup = await pageAt(new URL('../src/snooze.html', `file://${__filename}`).href)
  await waitFor(() => popup.executeJavaScript('choices.children.length === 3'), 'snooze choices')
  await popup.executeJavaScript('choices.firstChild.click()')
  await waitFor(async () => (await state(win)).snoozed.length === 1, 'a snoozed tab')
  const blank = await activeTab(win)
  await inToolbar(win, "document.querySelector('#snoozed').click()")
  assert.equal(await inToolbar(win, "document.querySelector('#snoozed-list .tab-title').textContent"), 'Quiet')
  await inToolbar(win, "document.querySelector('#snoozed-list .tab-audio.is-muted').click()")
  await waitFor(async () => (await state(win)).snoozed[0].audio === null, 'the snoozed tab to unmute')
  await inToolbar(win, "document.querySelector('#snoozed-list .tab-close').click()")
  await waitFor(async () => !(await state(win)).snoozed.length, 'the snoozed tab to close')
  assert.equal((await activeTab(win)).id, blank.id)
  assert.equal((await state(win)).tabs.length, 1)
  clickMenu('Reopen Closed Tab', win)
  await waitForActive(win, loaded('Quiet'), 'the closed snoozed tab to reopen')
})

test('snooze brings a timed tab back without switching to it', async (win) => {
  const first = await visit(win, 'First')
  await lit(win, 'newTab')
  await visit(win, 'Later')
  clickMenu('Pin or Unpin Tab', win)
  await waitForActive(win, (tab) => tab.pinned, 'a pinned tab')
  clickMenu('Snooze Tab…', win)
  const popup = await pageAt(new URL('../src/snooze.html', `file://${__filename}`).href)
  await waitFor(() => popup.executeJavaScript('choices.children.length === 3'), 'snooze choices')
  await popup.executeJavaScript(`window.lit.snooze.set(${Date.now() + 800})`)
  await waitFor(async () => (await state(win)).snoozed.length === 1, 'timed snooze')
  win.emit('focus')
  await waitFor(async () => (await state(win)).tabs.some(loaded('Later')), 'a background return')
  assert.equal((await activeTab(win)).id, first.id)
  assert.equal((await state(win)).snoozed.length, 0)
})

test('the New Tab button follows the last sidebar tab', async (win) => {
  // The sidebar preference is shared across windows. Restore it after the test.
  const position = () => inToolbar(win, `(() => {
    const button = document.getElementById('new-tab')
    const box = button.getBoundingClientRect()
    const last = document.querySelector('.tab:last-child').getBoundingClientRect()
    const icon = button.querySelector('svg').getBoundingClientRect()
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2),
      off: Math.abs(icon.x + icon.width / 2 - (box.x + box.width / 2)),
      gap: box.top - last.bottom, inStrip: box.bottom <= document.getElementById('strip').offsetHeight }
  })()`)
  assert.ok((await position()).inStrip)
  clickMenu('Show Tab Sidebar', win)
  try {
    await waitFor(() => inToolbar(win, "state.tabsAt === 'side'"), 'the sidebar')
    for (const width of [850, 600]) {
      win.setSize(width, 450)
      await waitFor(() => inToolbar(win, `window.innerWidth === ${width}`), 'the resized sidebar')
      const { x, y, gap, off } = await position()
      assert.ok(gap >= 0 && gap < 8)
      assert.ok(off < 1, 'the + icon is centered')
      const count = (await state(win)).tabs.length
      for (const type of ['mouseDown', 'mouseUp']) {
        win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
      }
      await waitFor(async () => (await state(win)).tabs.length === count + 1, 'the new tab')
    }
    for (let i = 0; i < 14; i++) await lit(win, 'newTab')
    await waitFor(async () => (await state(win)).tabs.length === 17, 'an overflowing sidebar')
    await inToolbar(win, "document.getElementById('new-tab').scrollIntoView({block:'end'})")
    const { x, y, gap } = await position()
    assert.ok(gap >= 0 && gap < 8)
    assert.ok(await inToolbar(win, `!!document.elementFromPoint(${x}, ${y})?.closest('#new-tab')`))
    clickMenu('Show Tab Sidebar', win)
    await waitFor(async () => (await position()).inStrip, 'the toolbar New Tab button')
  } finally {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find(each => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript("window.lit.settings.set('verticalTabs', false)")
    await settings.executeJavaScript("window.lit.settings.set('tabSidebar', true)")
  }
})

test('the sidebar button shows with vertical tabs and hides or shows the sidebar', async (win) => {
  const button = () => inToolbar(win, `(() => {
    const button = document.getElementById('toggle-sidebar')
    const box = button.getBoundingClientRect()
    return { shown: box.width > 0, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2),
      pressed: button.getAttribute('aria-pressed'), title: button.title }
  })()`)
  const click = async () => {
    const { x, y } = await button()
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
  }
  assert.equal((await button()).shown, false)
  clickMenu('Show Tab Sidebar', win)
  try {
    await waitFor(() => inToolbar(win, "state.tabsAt === 'side'"), 'the sidebar')
    const shown = await button()
    assert.ok(shown.shown)
    assert.equal(shown.pressed, 'true')
    assert.match(shown.title, /^Hide Tab Sidebar/)
    await click()
    await waitFor(() => inToolbar(win, "state.tabsAt === 'none'"), 'the hidden sidebar')
    const hidden = await button()
    assert.ok(hidden.shown, 'the button stays with the sidebar hidden')
    assert.equal(hidden.pressed, 'false')
    assert.match(hidden.title, /^Show Tab Sidebar/)
    await click()
    await waitFor(() => inToolbar(win, "state.tabsAt === 'side'"), 'the sidebar again')
  } finally {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find(each => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript("window.lit.settings.set('verticalTabs', false)")
    await settings.executeJavaScript("window.lit.settings.set('tabSidebar', true)")
  }
})

test('turning vertical tabs off and on keeps the toolbar alive', async (win) => {
  // Moving New Tab between the sidebar and the strip once crashed the
  // toolbar's renderer, closing the window.
  let crashed = false
  win.webContents.once('render-process-gone', () => { crashed = true })
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find(each => each.getURL().endsWith('/settings.html')), 'Settings')
  const vertical = async (on) => {
    await settings.executeJavaScript(`window.lit.settings.set('verticalTabs', ${on})`)
    await waitFor(() => inToolbar(win, `state.tabsAt === '${on ? 'side' : 'top'}'`), `vertical tabs ${on ? 'on' : 'off'}`)
  }
  try {
    await vertical(true)
    await visit(win, 'Sidebar')
    for (const on of [false, true, false]) {
      await vertical(on)
      await sleep(200)
      const inStrip = await inToolbar(win, "document.getElementById('new-tab').parentElement.id === 'strip'")
      assert.equal(inStrip, !on)
    }
    assert.ok(!crashed, 'the toolbar crashed')
  } finally {
    if (!settings.isDestroyed()) await settings.executeJavaScript("window.lit.settings.set('verticalTabs', false)")
  }
})

test('the + button adds its tab at the end, while ⌘T follows Settings', async (win) => {
  const setting = async (value) => {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find(each => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript(`window.lit.settings.set('newTabPosition', '${value}')`)
  }
  await setting('next')
  try {
    clickMenu('New Tab', win)
    clickMenu('New Tab', win)
    await waitFor(async () => (await state(win)).tabs.length === 3, 'three tabs')
    const [first] = (await state(win)).tabs
    await lit(win, 'activateTab', first.id)
    await waitFor(async () => (await state(win)).activeId === first.id, 'the first tab')
    clickMenu('New Tab', win)
    const next = await waitFor(async () => {
      const { tabs, activeId } = await state(win)
      return tabs.length === 4 && activeId
    }, 'a tab from New Tab')
    assert.equal((await state(win)).tabs[1].id, next)
    await lit(win, 'activateTab', first.id)
    await inToolbar(win, "document.getElementById('new-tab').click()")
    const { tabs, activeId } = await waitFor(async () => {
      const now = await state(win)
      return now.tabs.length === 5 && now
    }, 'a tab from the + button')
    assert.equal(tabs.at(-1).id, activeId)
  } finally {
    await setting('end')
  }
})

test('Translate Page asks first, skips fields, and restores only unchanged translations', async (win) => {
  const tab = await visit(win, 'Translate')
  const page = await pageAt(tab.url)
  await page.executeJavaScript(`document.documentElement.lang = 'fr-CA'; document.body.innerHTML = '<p> Bonjour <b>Paris</b></p><textarea>Draft</textarea><div contenteditable>Secret</div><code>Code</code><div hidden>Hidden</div><div translate="no">Name</div>'`)
  const original = global.fetch
  const sent = []
  global.fetch = async (url, options) => {
    if (!String(url).startsWith('https://translate.googleapis.com/')) return original(url, options)
    sent.push(options.body.getAll('q'))
    assert.equal(new URL(url).searchParams.get('sl'), 'fr')
    return Response.json(['Hello', '<Paris>'])
  }
  const prompt = (text) => waitForActive(win, (tab) => tab.prompt?.allow?.text === text, text)
  const answer = (tab, choice) => lit(win, 'answerPermission', tab.id, tab.prompt.id, tab.prompt.kinds, choice)
  try {
    clickMenu('Translate Page…', win)
    const asking = await prompt('Translate to English')
    assert.deepEqual(sent, [])
    await answer(asking, 'allow')
    const done = await prompt('Show Original')
    assert.deepEqual(sent, [['Bonjour', 'Paris']])
    assert.equal(await page.executeJavaScript('document.querySelector("p").innerHTML'), ' Hello <b>&lt;Paris&gt;</b>')
    await answer(done, null)
    await waitForActive(win, (tab) => !tab.prompt, 'dismissed')
    await page.executeJavaScript(`
      const paragraph = document.querySelector('p')
      const wrapper = document.createElement('span')
      wrapper.append(paragraph.firstChild)
      paragraph.prepend(wrapper)
      paragraph.querySelector('b').firstChild.data = 'Updated'
      paragraph.remove()
    `)
    clickMenu('Translate Page…', win)
    await answer(await prompt('Show Original'), 'allow')
    await waitFor(async () => await page.executeJavaScript('paragraph.textContent') === ' Bonjour Updated', 'original text in a detached panel')
    assert.equal(await page.executeJavaScript('document.body.prepend(paragraph); paragraph.innerHTML'), '<span> Bonjour </span><b>Updated</b>')
    clickMenu('Translate Page…', win)
    await answer(await prompt('Translate to English'), 'allow')
    const translated = await prompt('Show Original')
    await page.executeJavaScript("history.pushState(null, '', '#section')")
    const section = await waitForActive(win, (tab) => tab.url.endsWith('#section'), 'section jump')
    assert.equal(section.prompt.id, translated.prompt.id)
    await page.executeJavaScript("history.pushState(null, '', '?article=next')")
    await waitForActive(win, (tab) => !tab.prompt, 'translation cleared on query change')
    await waitFor(async () => await page.executeJavaScript('paragraph.textContent') === ' Bonjour Updated', 'original text after route change')
    clickMenu('Translate Page…', win)
    await answer(await prompt('Translate to English'), 'allow')
    await prompt('Show Original')
    assert.equal(await page.executeJavaScript(`
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      document.querySelector("p").innerHTML
    `), '<span> Bonjour </span><b>Updated</b>')
    await visit(win, 'TranslateAgain')
    clickMenu('Translate Page…', win)
    const stale = await prompt('Translate to English')
    await visit(win, 'Elsewhere')
    await answer(stale, 'allow')
    assert.equal(sent.length, 3)
  } finally {
    global.fetch = original
  }
})

test('cancelling a translation aborts the request and leaves the page intact', async (win) => {
  const tab = await visit(win, 'Cancel')
  const page = await pageAt(tab.url)
  await page.executeJavaScript('document.body.textContent = "Bonjour"')
  const original = global.fetch
  let signal
  global.fetch = (url, options) => {
    if (!String(url).startsWith('https://translate.googleapis.com/')) return original(url, options)
    signal = options.signal
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  }
  try {
    clickMenu('Translate Page…', win)
    const ask = await waitForActive(win, (tab) => tab.prompt, 'translation consent')
    await lit(win, 'answerPermission', tab.id, ask.prompt.id, ask.prompt.kinds, 'allow')
    await waitFor(() => signal, 'translation request')
    const working = await waitForActive(win, (tab) => tab.prompt?.allow?.text === 'Cancel', 'cancel button')
    await lit(win, 'answerPermission', tab.id, working.prompt.id, working.prompt.kinds, 'allow')
    await waitForActive(win, (tab) => !tab.prompt, 'cancelled translation')
    assert.equal(signal.aborted, true)
    signal = null
    clickMenu('Translate Page…', win)
    const again = await waitForActive(win, (tab) => tab.prompt, 'translation consent again')
    await lit(win, 'answerPermission', tab.id, again.prompt.id, again.prompt.kinds, 'allow')
    await waitFor(() => signal, 'second request')
    await page.executeJavaScript("history.replaceState(null, '', '/next')")
    await waitForActive(win, (tab) => !tab.prompt, 'translation cancelled on path change')
    assert.equal(signal.aborted, true)
    assert.equal(await page.executeJavaScript('document.body.textContent'), 'Bonjour')
  } finally {
    global.fetch = original
  }
})

test('an address typed loads its page, which History then suggests', async (win) => {
  const tab = await visit(win, 'Alpha')
  assert.equal(tab.url, `${base}/page/Alpha`)
  assert.equal(tab.error, null)
  const items = await waitFor(async () => {
    const found = await lit(win, 'suggest', 'Alpha', { x: 0, y: 0, width: 400 })
    return found.some((item) => item.url === tab.url) && found
  }, 'Alpha in the suggestions')
  assert.equal(items.find((item) => item.url === tab.url).title, 'Alpha')
  await lit(win, 'closeSuggestions')
})

test('Switch to tab in the address bar returns to a pinned page without reloading', async (win) => {
  const mail = await visit(win, 'PinnedMail')
  const page = await pageAt(mail.url)
  await page.executeJavaScript('window.draft = "unsent"')
  clickMenu('Pin or Unpin Tab', win)
  await waitForActive(win, (tab) => tab.pinned, 'Mail pinned')
  await lit(win, 'newTab')
  await waitForActive(win, (tab) => tab.id !== mail.id, 'a new tab')
  const contents = win.webContents
  contents.focus()
  await inToolbar(win, 'address.focus(); address.select()')
  await contents.insertText('pinnedmail')
  const list = await pageAt(`file://${path.join(__dirname, '..', 'src', 'suggestions.html')}`)
  await waitFor(() => list.executeJavaScript("document.querySelector('.row:only-child')?.textContent.includes('Switch to tab')"), 'a single tab suggestion')
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' })
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' })
  await waitFor(async () => (await inToolbar(win, 'address.value')) === mail.url, 'Mail selected')
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  contents.sendInputEvent({ type: 'char', keyCode: '\r' })
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
  await waitForActive(win, (tab) => tab.id === mail.id, 'back to Mail')
  assert.equal((await state(win)).tabs.length, 2)
  assert.equal(await page.executeJavaScript('window.draft'), 'unsent')
})

test('Settings copies how to add this Lit to another agent, without letting agents in', async (win) => {
  // Leave the Mac's clipboard alone.
  const { writeText } = clipboard
  const copied = []
  clipboard.writeText = (text) => copied.push(text)
  try {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
    const copy = (name) => settings.executeJavaScript(`(() => {
      [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === 'Agents').click()
      const select = document.querySelector('.agent-setup select')
      select.value = ${JSON.stringify(name)}
      select.dispatchEvent(new Event('change'))
      document.querySelector('.agent-setup button').click()
    })()`)
    await waitFor(() => settings.executeJavaScript('Boolean(state)'), 'the settings')
    await copy('T3 Code')
    await waitFor(() => copied.length === 1, 'the first copy')
    const server = JSON.parse(copied[0]).mcpServers.lit
    assert.deepEqual(server, {
      command: process.execPath,
      args: [path.resolve(__dirname, '../src/agent-bridge.js')],
      env: { ELECTRON_RUN_AS_NODE: '1', LIT_AGENT_SOCKET: path.join(userData, 'agent.sock') },
    })
    await copy('Claude Code CLI')
    await waitFor(() => copied.length === 2, 'the second copy')
    assert.match(copied[1], /^claude mcp add --scope user lit /)
    assert.equal(await settings.executeJavaScript('window.lit.settings.copyAgentSetup("Nobody")'), false)
    assert.equal(await settings.executeJavaScript('state.values.allowAgents'), false)
    clickMenu('Settings…', win)
  } finally {
    clipboard.writeText = writeText
  }
})

test('a wide segmented setting goes under its note, and a toggle stays beside its own', async (win) => {
  // Narrow enough that Sleep tabs' choices would squeeze its note.
  win.setContentSize(820, 700)
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  // Each row's note, and its control: whether it starts below the note.
  const below = (label) => settings.executeJavaScript(`(async () => {
    [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === 'Tabs').click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const row = [...document.querySelectorAll('.control-row')].find((each) => each.querySelector('strong')?.textContent === ${JSON.stringify(label)})
    return row.lastElementChild.getBoundingClientRect().top >= row.firstElementChild.getBoundingClientRect().bottom
  })()`)
  assert.equal(await below('Sleep tabs'), true)
  assert.equal(await below('Vertical tabs'), false)
  clickMenu('Settings…', win)
})

test('a long note hides behind an info icon that shows it in a tip', async (win) => {
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  const shown = await settings.executeJavaScript(`(async () => {
    [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === 'Tabs').click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const row = (label) => [...document.querySelectorAll('.control-row')].find((each) => each.querySelector('strong')?.textContent === label)
    const sleep = row('Sleep tabs')
    const tip = document.getElementById('tip')
    const before = tip.matches(':popover-open')
    sleep.querySelector('.info-button').focus()
    const words = tip.matches(':popover-open') && tip.textContent
    sleep.querySelector('.info-button').blur()
    return {
      before,
      words,
      after: tip.matches(':popover-open'),
      sleepNote: sleep.querySelector('.control-text > span:not(.error)')?.textContent,
      verticalNote: row('Vertical tabs').querySelector('.info-button') ? null : row('Vertical tabs').querySelector('.control-text > span')?.textContent,
    }
  })()`)
  assert.equal(shown.before, false)
  assert.match(shown.words, /^Tabs you haven’t looked at/)
  assert.equal(shown.after, false)
  // Only the long note moves; a short one stays under its label.
  assert.equal(shown.sleepNote, undefined)
  assert.ok(shown.verticalNote)
  clickMenu('Settings…', win)
})

test('a suggestion marks each typed word once, where it starts a word', async (win) => {
  await visit(win, 'Cobra Bread')
  await lit(win, 'suggest', 'br', { x: 0, y: 0, width: 400 })
  const list = await pageAt(`file://${path.join(__dirname, '..', 'src', 'suggestions.html')}`)
  // "br" is in Cobra first, but starts Bread.
  const title = await waitFor(() => list.executeJavaScript(`(() => {
    const title = document.querySelector('.title')
    return title && [...title.childNodes].map((node) => node.nodeName === 'MARK' ? [node.textContent] : node.textContent)
  })()`), 'the marked suggestion')
  assert.deepEqual(title, ['Cobra ', ['Br'], 'ead'])
  await lit(win, 'closeSuggestions')
})

test('the search engine\'s suggestions follow the pages, and Enter on one searches for it', async (win) => {
  await visit(win, 'Kiwi Tart')
  // Google, the default engine, answering for itself.
  const asked = []
  session.defaultSession.protocol.handle('https', (request) => {
    if (!request.url.startsWith('https://suggestqueries.google.com/')) return new Response(null, { status: 404 })
    asked.push(request.url)
    return new Response(JSON.stringify(['kiwi', ['kiwi', 'kiwi.com', 'kiwi bird']]))
  })
  const searchSuggestions = async (on) => {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript(`window.lit.settings.set('searchSuggestions', ${on})`)
    clickMenu('Settings…', win)
  }
  await searchSuggestions(true)
  const contents = win.webContents
  const press = (keyCode) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode })
    contents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  try {
    contents.focus()
    await inToolbar(win, 'address.focus()')
    await contents.insertText('kiwi')
    const list = await pageAt(`file://${path.join(__dirname, '..', 'src', 'suggestions.html')}`)
    const rows = () => list.executeJavaScript("[...document.querySelectorAll('.row')].map((row) => row.textContent.trim().replace(/\\s+/g, ' '))")
    // The page first; then the searches, without the one typed.
    const shown = await waitFor(async () => { const now = await rows(); return now.length === 3 && now }, 'the searches after the page')
    assert.match(shown[0], /^Kiwi Tart/)
    assert.deepEqual(shown.slice(1), ['kiwi.com', 'kiwi bird'])
    assert.equal(asked.at(-1), 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=kiwi')
    press('Down')
    press('Down')
    await waitFor(() => inToolbar(win, "address.value === 'kiwi.com'"), 'the search in the field')
    await waitFor(() => list.executeJavaScript("document.querySelector('.row.is-selected')?.textContent.trim() === 'kiwi.com'"), 'the search selected in the list')
    // A search, though it looks like an address.
    // A form submits on the key's character.
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    contents.sendInputEvent({ type: 'char', keyCode: '\r' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await waitForActive(win, (tab) => tab.url === 'https://www.google.com/search?q=kiwi.com', 'the search for kiwi.com')
    // What starts like an address is not sent, even one that is searched for.
    await inToolbar(win, 'address.focus(); address.select()')
    const count = asked.length
    await contents.insertText('kiwi.com?token=1')
    await sleep(300)
    assert.equal(await inToolbar(win, 'address.value'), 'kiwi.com?token=1')
    assert.equal(asked.length, count)
  } finally {
    press('Escape')
    session.defaultSession.protocol.unhandle('https')
    await searchSuggestions(false)
  }
})

test('Tab completes a quick search shortcut and keeps the address field focused', async (win) => {
  const contents = win.webContents
  await waitFor(() => inToolbar(win, 'quick?.sites.length'), 'the quick search sites')
  contents.focus()
  await inToolbar(win, 'address.focus()')
  function press(keyCode) {
    contents.sendInputEvent({ type: 'keyDown', keyCode })
    contents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  for (const [text, alias] of [['!yt', 'yt'], ['!You', 'youtube'], ['!y', 'y'], ['!', 'yt']]) {
    await contents.insertText(text)
    press('Tab')
    await waitFor(() => inToolbar(win, 'Boolean(chip)'), `a chip for ${text}`)
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['isAutoRepeat'] })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await contents.insertText('lofi')
    assert.deepEqual(await inToolbar(win, '[document.activeElement === address, fieldText()]'), [true, `!${alias} lofi`])
    press('Escape')
    await waitFor(() => inToolbar(win, '!chip && !address.value'), 'the address field to clear')
  }
  await contents.insertText('ordinary search')
  press('Tab')
  await waitFor(() => inToolbar(win, 'document.activeElement !== address'), 'Tab to move focus')
})

test('a quick search site added in Settings searches from the address bar, until turned off', async (win) => {
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  const inSettings = (code) => settings.executeJavaScript(`(async () => { ${code} })()`)
  await waitFor(() => inSettings(`
    [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === 'Search').click()
    return Boolean(document.querySelector('.quick-sites'))
  `), 'the quick search sites in Settings')
  // A shortcut YouTube has is refused in the form, which stays open.
  const add = (aliases) => inSettings(`
    if (!document.querySelector('.quick-list .edit-form')) [...document.querySelectorAll('.quick-sites > .outline-button')].find((button) => button.textContent === 'Add site').click()
    const form = document.querySelector('.quick-list .edit-form')
    form.elements.name.value = 'Local pages'
    form.elements.aliases.value = ${JSON.stringify(aliases)}
    form.elements.search.value = ${JSON.stringify(`${base}/page/%s`)}
    form.requestSubmit()
  `)
  await add('yt')
  await waitFor(() => inSettings(`return document.querySelector('.quick-list .edit-form .error')?.textContent`), 'the form\'s error')
  await add('lp')
  await waitFor(() => inSettings(`return !document.querySelector('.quick-list .edit-form') && [...document.querySelectorAll('.quick-site-name')].some((name) => name.textContent === 'Local pages')`), 'the site listed')
  await waitFor(() => inToolbar(win, `quick.sites.some((site) => site.name === 'Local pages')`), 'the toolbar to know the site')
  clickMenu('Settings…', win)
  await lit(win, 'navigate', '!lp Beta')
  await waitForActive(win, loaded('Beta'), 'Beta to load')
  // Turned off in another window's Settings, the toolbar no longer has it,
  // and a chip for it open meanwhile goes back to being text.
  const contents = win.webContents
  contents.focus()
  await inToolbar(win, 'address.focus(); address.select()')
  await contents.insertText('!lp')
  await contents.insertText(' ')
  await contents.insertText('Gamma')
  await waitFor(() => inToolbar(win, `chip?.site.name === 'Local pages'`), 'a chip for the site')
  const other = await openWindow()
  await lit(other, 'openSettings')
  const otherSettings = await waitFor(() => webContents.getAllWebContents().find((each) => each !== settings && each.getURL().endsWith('/settings.html')), 'the other Settings')
  await waitFor(() => otherSettings.executeJavaScript(`(async () => {
    [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === 'Search').click()
    const toggle = document.querySelector('.toggle[aria-label="Search Local pages"]')
    toggle?.click()
    return Boolean(toggle)
  })()`), 'the site\'s switch')
  await waitFor(() => inToolbar(win, `!quick.sites.some((site) => site.name === 'Local pages')`), 'the toolbar to drop the site')
  assert.deepEqual(await inToolbar(win, '[Boolean(chip), address.value]'), [false, '!lp Gamma'])
  await closeWindow(other)
  await lit(win, 'openSettings')
  // Removed, it is gone from Settings too.
  await inSettings(`document.querySelector('[aria-label="Edit Local pages"]').click()
    ;[...document.querySelectorAll('.quick-list .edit-form button')].find((button) => button.textContent === 'Remove').click()`)
  await waitFor(() => inSettings(`return ![...document.querySelectorAll('.quick-site-name')].some((name) => name.textContent === 'Local pages')`), 'the site removed')
  clickMenu('Settings…', win)
})

test('Back and Forward move along the tab\'s pages', async (win) => {
  await visit(win, 'Alpha')
  const tab = await visit(win, 'Beta')
  assert.equal(tab.canGoBack, true)
  await lit(win, 'step', tab.id, -1)
  const back = await waitForActive(win, loaded('Alpha'), 'Back to Alpha')
  assert.equal(back.canGoForward, true)
  await lit(win, 'step', tab.id, 1)
  await waitForActive(win, loaded('Beta'), 'Forward to Beta')
})

test('a two-finger swipe at the page\'s edge goes back and forward, unless the page scrolls that way', async (win) => {
  await visit(win, 'Alpha')
  const tab = await visit(win, 'Beta')
  const page = await pageAt(tab.url)
  // Not far enough: the arrow shows, then goes, and the page stays.
  await swipeOn(page, -80)
  assert.equal(await arrowShows(page), true)
  await waitFor(async () => !(await arrowShows(page)), 'the arrow to go')
  await sleep(300)
  assert.equal((await activeTab(win)).title, 'Beta')
  await swipeOn(page, -250)
  await waitForActive(win, loaded('Alpha'), 'a swipe back to Alpha')
  await swipeOn(page, 250)
  await waitForActive(win, loaded('Beta'), 'a swipe forward to Beta')
  // A quick flick goes at once, and its momentum, still coming as the page
  // goes, takes it no further.
  await visit(win, 'Gamma')
  await swipeOn(page, -2400, 60)
  await waitForActive(win, loaded('Beta'), 'a flick back to Beta')
  await sleep(500)
  assert.equal((await activeTab(win)).title, 'Beta')
  // A box that can scroll that way scrolls.
  await lit(win, 'navigate', `${base}/wide`)
  await waitForActive(win, loaded('Wide'), 'the wide page')
  await page.executeJavaScript('scroller.scrollLeft = 400')
  await swipeOn(page, -250)
  await sleep(500)
  assert.equal((await activeTab(win)).title, 'Wide')
  assert.ok(await page.executeJavaScript('scroller.scrollLeft') < 400, 'the box scrolled')
  // The same box drawn in a shadow root, around what is slotted into it.
  await page.executeJavaScript(`{
    const host = document.createElement('div')
    host.attachShadow({ mode: 'open' }).innerHTML = '<div id="box" style="overflow-x: auto; height: 100vh"><slot></slot></div>'
    host.innerHTML = '<div style="width: 300vw; height: 100vh"></div>'
    document.body.replaceChildren(host)
    window.box = host.shadowRoot.getElementById('box')
    box.scrollLeft = 400
  }`)
  await swipeOn(page, -250)
  await sleep(500)
  assert.equal((await activeTab(win)).title, 'Wide')
  assert.ok(await page.executeJavaScript('box.scrollLeft') < 400, 'the shadow root\'s box scrolled')
  // Not with swipes turned off.
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript("window.lit.settings.set('swipeNavigation', false)")
  try {
    await page.executeJavaScript('box.scrollLeft = 0')
    await swipeOn(page, -250)
    await sleep(500)
    assert.equal(await arrowShows(page), false)
    assert.equal((await activeTab(win)).title, 'Wide')
  } finally {
    await settings.executeJavaScript("window.lit.settings.set('swipeNavigation', true)")
  }
})

test('pinned tabs stay first, survive bulk close and reopen pinned', async (win) => {
  const first = await visit(win, 'First')
  await lit(win, 'newTab')
  const mail = await visit(win, 'Mail')
  const toggle = () => clickMenu('Pin or Unpin Tab', win)
  toggle()
  await waitForActive(win, (tab) => tab.pinned, 'Mail to pin')
  assert.equal(await inToolbar(win, "document.querySelector('.tab.is-pinned .tab-close').offsetWidth"), 0)
  assert.ok(await inToolbar(win, `(() => {
    const tab = document.querySelector('.tab.is-pinned')
    const pin = tab.querySelector('.tab-pin').getBoundingClientRect()
    return pin.width > 0 && pin.right < tab.querySelector('.tab-icon').getBoundingClientRect().left
  })()`))
  await lit(win, 'activateTab', first.id)
  await waitForActive(win, loaded('First'), 'First')
  toggle()
  await waitForActive(win, (tab) => tab.pinned, 'both pins')
  clickMenu('Duplicate Tab', win)
  await waitFor(async () => (await state(win)).tabs.length === 3, 'a regular copy')
  const copy = await activeTab(win)
  assert.equal(copy.pinned, false)
  await lit(win, 'moveTab', copy.id, mail.id)
  await lit(win, 'nudgeTab', first.id, 1)
  await lit(win, 'newTab')
  await waitFor(async () => (await state(win)).tabs.length === 4, 'another regular tab')
  clickMenu('Close Other Tabs', win)
  await waitFor(async () => (await state(win)).tabs.length === 3, 'only the copy closed')
  assert.deepEqual((await state(win)).tabs.slice(0, 2).map(t => t.id), [mail.id, first.id])
  await lit(win, 'closeTab', mail.id)
  await waitFor(async () => (await state(win)).tabs.length === 2, 'Mail closed')
  clickMenu('Reopen Closed Tab', win)
  await waitForActive(win, (tab) => tab.pinned && loaded('Mail')(tab), 'Mail reopened pinned')
  toggle()
  await waitForActive(win, (tab) => !tab.pinned, 'Mail unpinned')
  assert.deepEqual((await state(win)).tabs.map(t => t.pinned), [true, false, false])
  assert.equal((await state(win)).tabs[1].title, 'Mail')
  assert.equal(await inToolbar(win, "document.querySelector('.tab.is-active .tab-pin').getBoundingClientRect().width"), 0)
})

test('a closed tab reopens in its place, with its history', async (win) => {
  await visit(win, 'Alpha')
  await visit(win, 'Beta')
  await lit(win, 'newTab')
  await waitFor(async () => (await state(win)).tabs.length === 2, 'a second tab')
  await visit(win, 'Gamma')
  const [first] = (await state(win)).tabs
  await lit(win, 'closeTab', first.id)
  await waitFor(async () => (await state(win)).tabs.length === 1, 'the tab to close')
  clickMenu('Reopen Closed Tab', win)
  const reopened = await waitFor(async () => {
    const { tabs } = await state(win)
    return tabs.length === 2 && loaded('Beta')(tabs[0]) && tabs[0]
  }, 'Beta to reopen first')
  assert.equal(reopened.canGoBack, true)
  assert.equal((await activeTab(win)).id, reopened.id)
})

test('a page that can\'t load shows an error until another loads', async (win) => {
  await lit(win, 'navigate', `http://127.0.0.1:${closedPort}/`)
  const failed = await waitForActive(win, (tab) => tab.error, 'the error page')
  assert.equal(failed.error.action, 'Try again')
  await visit(win, 'Alpha')
})

test('an empty HTTP error shows an error page', async (win) => {
  await lit(win, 'navigate', `${base}/empty-404`)
  const failed = await waitForActive(win, (tab) => tab.error, 'the error page')
  assert.equal(failed.error.action, 'Try again')
})

test('a crashed page shows an error, and Reload brings it back', async (win) => {
  const tab = await visit(win, 'Alpha');
  (await pageAt(tab.url)).forcefullyCrashRenderer()
  const crashed = await waitForActive(win, (each) => each.error, 'the crash page')
  assert.equal(crashed.error.action, 'Reload')
  await lit(win, 'reload', tab.id)
  await waitForActive(win, (each) => !each.error && loaded('Alpha')(each), 'Alpha to load again')
})

test('Find counts the matches and steps through them', async (win) => {
  const tab = await visit(win, 'Alpha')
  clickMenu('Find…', win)
  await waitForActive(win, (each) => each.find, 'the find field')
  await lit(win, 'find', tab.id, 'needle')
  await waitForActive(win, (each) => each.find?.matches === 3 && each.find.active === 1, 'three matches')
  await lit(win, 'findAgain', tab.id, true)
  await waitForActive(win, (each) => each.find?.active === 2, 'the second match')
  await lit(win, 'closeFind', tab.id)
  await waitForActive(win, (each) => each.find === null, 'find to close')
})

test('zoom is per site, and Reset Zoom puts it back', async (win) => {
  await visit(win, 'Alpha')
  await lit(win, 'newTab')
  await visit(win, 'Beta')
  clickMenu('Zoom In', win)
  const zoomed = await waitForActive(win, (tab) => tab.zoom, 'the zoom to show')
  // Both pages are on the same site.
  const { tabs } = await state(win)
  assert.deepEqual(tabs.map((tab) => tab.zoom), [zoomed.zoom, zoomed.zoom])
  clickMenu('Reset Zoom', win)
  await waitFor(async () => (await state(win)).tabs.every((tab) => tab.zoom === ''), 'the zoom to reset')
})

test('Split View shows a new tab beside the active one, and ends', async (win) => {
  const first = await visit(win, 'Alpha')
  clickMenu('Split View', win)
  const split = await waitFor(async () => (await state(win)).split, 'the split view')
  const { activeId, tabs } = await state(win)
  assert.equal(tabs.length, 2)
  assert.deepEqual(split, [first.id, activeId])
  assert.equal(tabs[1].started, false)
  // A tab picked in the blank pane takes its place.
  await lit(win, 'newTab')
  const picked = await visit(win, 'Beta')
  await lit(win, 'activateTab', activeId)
  await lit(win, 'pickForSplit', activeId, picked.id)
  await waitFor(async () => {
    const now = await state(win)
    return now.tabs.length === 2 && String(now.split) === String([first.id, picked.id])
  }, 'Beta to take the blank pane')
  clickMenu('Split View', win)
  await waitFor(async () => (await state(win)).split === null, 'the split to end')
})

// Drags tab `id` from `win`'s strip. macOS runs a real drag, which a hidden
// window can't have, so these are the events the toolbar gets of one.
const TAB_DRAG = `(() => { const data = new DataTransfer(); data.setData('application/x-lit-tab', ''); return data })()`
const startDrag = (win, id) => inToolbar(win, `tabElements.get(${id}).root.dispatchEvent(new DragEvent('dragstart', { dataTransfer: new DataTransfer(), bubbles: true })); null`)
// It ends, at { x, y } on the screen if nothing took the tab, else null. Like
// a drop a page takes, dropEffect 'move'; setting it lasts only in a real one.
const endDrag = (win, id, point) => inToolbar(win, `(() => {
  const event = new DragEvent('dragend', { dataTransfer: new DataTransfer(), screenX: ${point?.x ?? 0}, screenY: ${point?.y ?? 0} })
  Object.defineProperty(event.dataTransfer, 'dropEffect', { value: '${point ? 'none' : 'move'}' })
  tabElements.get(${id}).root.dispatchEvent(event)
})()`)
// Over, then dropped on, `win`'s strip, on tab `over`'s left half.
const dropOnStrip = (win, over) => inToolbar(win, `(() => {
  const { root } = tabElements.get(${over})
  const { left, top } = root.getBoundingClientRect()
  for (const type of ['dragover', 'drop']) root.dispatchEvent(new DragEvent(type, { dataTransfer: ${TAB_DRAG}, clientX: left + 2, clientY: top + 5, bubbles: true, cancelable: true }))
})()`)
// The view over `win`'s pages while a tab is dragged, once it is there.
const dropViewOf = (win) => waitFor(() => win.contentView.children.find((view) => view.getVisible() && view.webContents?.getURL().endsWith('/drop.html'))?.webContents, 'the drop view')
// A point well outside `win`, still on its display.
const outside = (win) => {
  const { x, y, width, height } = win.getBounds()
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea
  return y - area.y > 40 ? { x: x + 200, y: area.y + 5 } : { x: x + 200, y: y + height + 20 }
}
const titles = async (win) => (await state(win)).tabs.map((tab) => tab.title)

test('a tab dragged out of its window gets one of its own, its page as it was', async (win) => {
  win.setBounds({ ...win.getBounds(), width: 800, height: 500 })
  await visit(win, 'Alpha')
  await lit(win, 'newTab')
  const beta = await visit(win, 'Beta')
  const page = await pageAt(beta.url)
  await page.executeJavaScript('window.kept = 1; null')
  // Let go over the window, where nothing takes it: it stays.
  await startDrag(win, beta.id)
  const { x, y } = win.getBounds()
  await endDrag(win, beta.id, { x: x + 300, y: y + 60 })
  assert.deepEqual(await titles(win), ['Alpha', 'Beta'])
  // An extension's page, to ask chrome.tabs where the tab is.
  const options = new BrowserWindow({ show: false })
  await options.loadURL(`chrome-extension://${extensionId}/options.html`)
  const extensionSees = () => options.webContents.executeJavaScript(`chrome.tabs.get(${page.id}).then((tab) => tab.windowId)`)
  await waitFor(async () => await extensionSees() === win.id, 'the extension to see Beta')
  const point = outside(win)
  let torn = null
  try {
    await startDrag(win, beta.id)
    torn = await newWindowFrom(() => endDrag(win, beta.id, point))
    await waitForActive(torn, (tab) => tab.id === beta.id && tab.title === 'Beta', 'Beta in its own window')
    await waitForActive(win, loaded('Alpha'), 'Alpha left behind')
    assert.deepEqual(await titles(win), ['Alpha'])
    assert.equal(await extensionSees(), torn.id)
    assert.equal(await page.executeJavaScript('window.kept'), 1)
    assert.equal(BrowserWindow.fromWebContents(page), torn)
    assert.equal(torn.contentView.children.some((view) => view.webContents === page && view.getVisible()), true)
    assert.deepEqual(torn.getSize(), win.getSize())
    // Its toolbar and its page's events go with it.
    const gamma = await visit(torn, 'Gamma')
    assert.equal(gamma.id, beta.id)
    assert.equal(gamma.canGoBack, true)
    // The only tab of a window takes the window along.
    await startDrag(torn, beta.id)
    const before = litWindows().length
    const away = outside(torn)
    await endDrag(torn, beta.id, away)
    await sleep(200)
    assert.equal(litWindows().length, before)
    const bounds = torn.getBounds()
    assert.ok(away.x >= bounds.x && away.x <= bounds.x + bounds.width, 'The window is under the pointer')
  } finally {
    options.destroy()
    if (torn) await closeWindow(torn)
  }
})

test('a tab dragged onto another window goes there: into its strip, its tabs, or a split', async (win) => {
  await visit(win, 'Alpha')
  await lit(win, 'newTab')
  const beta = await visit(win, 'Beta')
  await lit(win, 'newTab')
  const gamma = await visit(win, 'Gamma')
  const other = await openWindow()
  const delta = await visit(other, 'Delta')
  const page = await pageAt(beta.url)
  await page.executeJavaScript('window.kept = 1; null')
  try {
    // Dropped on the strip, before Delta; it waits for the drag's end.
    await startDrag(win, beta.id)
    await waitFor(() => inToolbar(other, 'guestTab !== null'), 'the other window to hear of it')
    await dropOnStrip(other, delta.id)
    await sleep(200)
    assert.deepEqual(await titles(win), ['Alpha', 'Beta', 'Gamma'])
    await endDrag(win, beta.id, null)
    await waitForActive(other, (tab) => tab.id === beta.id, 'Beta in the other window')
    assert.deepEqual(await titles(other), ['Beta', 'Delta'])
    assert.deepEqual(await titles(win), ['Alpha', 'Gamma'])
    assert.equal(await page.executeJavaScript('window.kept'), 1)
    // Done with, that drag moves nothing more: not for a drop that only looks
    // like a tab's, as a page's drag can.
    await waitFor(() => inToolbar(other, 'guestTab === null'), 'the drag to be forgotten')
    await lit(other, 'takeGuestTab', null)
    await dropOnStrip(win, gamma.id)
    await sleep(200)
    assert.deepEqual(await titles(other), ['Beta', 'Delta'])
    // Near the page's right edge, it splits Beta. The drop can come last.
    await startDrag(win, gamma.id)
    let view = await dropViewOf(other)
    await waitFor(() => view.executeJavaScript('Boolean(window.lit)'), 'the drop view to load')
    const { width, height } = await view.executeJavaScript('({ width: innerWidth, height: innerHeight })')
    const rect = await view.executeJavaScript(`window.lit.dropPreview({ x: ${width - 20}, y: ${height / 2} })`)
    assert.ok(rect.x > width / 3 && rect.width < width * 0.6, 'It would take the right half')
    const middle = await view.executeJavaScript(`window.lit.dropPreview({ x: ${width / 2}, y: ${height / 2} })`)
    assert.ok(middle.width > width * 0.9, 'The middle is the whole page')
    await endDrag(win, gamma.id, null)
    await view.executeJavaScript(`window.lit.dropTab({ x: ${width - 20}, y: ${height / 2} })`)
    await waitFor(async () => String((await state(other)).split) === String([beta.id, gamma.id]), 'the split')
    assert.deepEqual(await titles(other), ['Beta', 'Gamma', 'Delta'])
    assert.deepEqual(await titles(win), ['Alpha'])
    // Out of the split and back, onto the middle of the page: a tab.
    await startDrag(other, gamma.id)
    view = await dropViewOf(win)
    await waitFor(() => view.executeJavaScript('Boolean(window.lit)'), 'the drop view to load')
    await view.executeJavaScript('window.lit.dropTab({ x: innerWidth / 2, y: innerHeight / 2 })')
    await endDrag(other, gamma.id, null)
    await waitForActive(win, (tab) => tab.id === gamma.id, 'Gamma back')
    assert.equal((await state(win)).split, null)
    assert.equal((await state(other)).split, null)
    assert.deepEqual(await titles(win), ['Alpha', 'Gamma'])
    // A window's last tab closes it as it goes.
    await lit(other, 'closeTab', delta.id)
    await waitFor(async () => (await titles(other)).length === 1, 'Delta to close')
    const gone = new Promise((resolve) => other.once('closed', resolve))
    await startDrag(other, beta.id)
    await waitFor(() => inToolbar(win, 'guestTab !== null'), 'the window to hear of it')
    await dropOnStrip(win, gamma.id)
    endDrag(other, beta.id, null).catch(() => {})
    await gone
    await waitFor(async () => String(await titles(win)) === 'Alpha,Beta,Gamma', 'Beta back in its place')
    assert.equal(await page.executeJavaScript('window.kept'), 1)
  } finally {
    await closeWindow(other)
  }
})

test('a private window\'s tab dragged out stays in its session, until the last window closes', async (win) => {
  const secret = await newWindowFrom(() => clickMenu('New Private Window'))
  let torn = null
  try {
    await visit(secret, 'One')
    await lit(secret, 'newTab')
    const two = await visit(secret, 'Two')
    const page = await pageAt(two.url)
    await page.executeJavaScript("document.cookie = 'kept=1'; null")
    await startDrag(secret, two.id)
    // A normal window can't take it.
    await sleep(200)
    assert.equal(await inToolbar(win, 'guestTab'), null)
    torn = await newWindowFrom(() => endDrag(secret, two.id, outside(secret)))
    await waitForActive(torn, (tab) => tab.id === two.id, 'Two in its own window')
    assert.match(torn.getTitle(), /\(Private\)$/)
    assert.equal(torn.webContents.session, secret.webContents.session)
    await closeWindow(secret)
    await sleep(300)
    await visit(torn, 'Three')
    assert.equal((await page.session.cookies.get({ name: 'kept' })).length, 1)
    const { session: closed } = page
    await closeWindow(torn)
    await waitFor(async () => (await closed.cookies.get({ name: 'kept' })).length === 0, 'the session to be cleared')
  } finally {
    await closeWindow(secret)
    if (torn) await closeWindow(torn)
  }
})

test('a tab out of sight falls asleep, and wakes where it was', async (win) => {
  await visit(win, 'Alpha')
  const tab = await visit(win, 'Beta')
  await lit(win, 'newTab')
  await waitFor(async () => (await state(win)).tabs.length === 2, 'a second tab')
  skew += 31 * 60_000
  sleepTimer()
  await waitFor(async () => (await state(win)).tabs[0].asleep, 'the first tab to sleep')
  assert.equal((await state(win)).tabs[1].asleep, false)
  await lit(win, 'activateTab', tab.id)
  const woken = await waitForActive(win, (each) => !each.asleep && loaded('Beta')(each), 'Beta to wake')
  assert.equal(woken.url, tab.url)
  assert.equal(woken.canGoBack, true)
})

test('a site asking to sign in gets the toolbar\'s prompt', async (win) => {
  await lit(win, 'navigate', `${base}/auth`)
  const asking = await waitForActive(win, (tab) => tab.signIn, 'the sign-in prompt')
  assert.equal(asking.signIn.main, true)
  await lit(win, 'answerSignIn', asking.id, asking.signIn.id, { username: 'user', password: 'pass' })
  await waitForActive(win, (tab) => !tab.signIn && loaded('Signed in')(tab), 'the signed-in page')
})

test('a password used to sign in is offered to be saved, then listed under the login fields and filled', async (win) => {
  await lit(win, 'navigate', `${base}/login`)
  let tab = await waitForActive(win, loaded('Sign in'), 'the sign-in page')
  let page = await pageAt(tab.url)
  await page.executeJavaScript(`user.value = 'ana'; password.value = 'pw'; document.querySelector('form').requestSubmit()`)
  const asking = await waitForActive(win, (each) => each.prompt?.kinds[0] === 'password', 'the offer to save the password')
  assert.equal(asking.prompt.says, '— save password for ana?')
  await lit(win, 'answerPermission', asking.id, asking.prompt.id, asking.prompt.kinds, 'allow')
  await waitFor(() => fs.existsSync(path.join(userData, 'passwords.json')), 'the password to be saved')
  await lit(win, 'navigate', `${base}/login`)
  tab = await waitForActive(win, (each) => loaded('Sign in')(each) && !each.prompt, 'the sign-in page again')
  page = await pageAt(tab.url)
  // The list shows only in a window that has focus.
  win.isFocused = () => true
  await clickAt(page, ...await middleOf(page, '#user'))
  const list = await fillList()
  await waitFor(async () => (await rowsOf(list)).join() === 'ana,Manage passwords…', 'the saved login under the field')
  await clickAt(list, ...await middleOf(list, '#rows .row'))
  await waitFor(async () => (await page.executeJavaScript('[user.value, password.value]')).join() === 'ana,pw', 'the login filled')
})

test('a sent address and card are offered to be saved, then listed under their fields and filled', async (win) => {
  await lit(win, 'navigate', `${base}/checkout`)
  let tab = await waitForActive(win, loaded('Checkout'), 'the checkout')
  let page = await pageAt(tab.url)
  await page.executeJavaScript(`{
    const set = (id, value) => { document.getElementById(id).value = value }
    set('name', 'Ana Lima'); set('street', '1 Main St'); set('street2', 'Apt 2'); set('city', 'Springfield'); set('zip', '12345'); set('country', 'US')
    set('number', '4242 4242 4242 4242'); set('expiry', '04 / 30'); set('csc', '123')
    document.querySelector('form').requestSubmit()
  }`)
  // The card comes first, then the address.
  let asking = await waitForActive(win, (each) => each.prompt?.kinds[0] === 'card', 'the offer to save the card')
  assert.equal(asking.prompt.says, '— save card Visa •••• 4242?')
  await lit(win, 'answerPermission', asking.id, asking.prompt.id, asking.prompt.kinds, 'allow')
  const file = path.join(userData, 'autofill.json')
  asking = await waitForActive(win, (each) => each.prompt?.kinds[0] === 'address', 'the offer to save the address')
  assert.equal(asking.prompt.says, '— save address 1 Main St?')
  await lit(win, 'answerPermission', asking.id, asking.prompt.id, asking.prompt.kinds, 'allow')
  const saved = await waitFor(() => { const store = JSON.parse(fs.readFileSync(file, 'utf8')); return store.addresses.length && store }, 'the address to be saved')
  assert.deepEqual(saved.addresses.map(({ name, street, city, postal, country }) => [name, street, city, postal, country]), [['Ana Lima', '1 Main St\nApt 2', 'Springfield', '12345', 'United States']])
  assert.deepEqual(saved.cards.map(({ brand, last4, month, year }) => [brand, last4, month, year]), [['Visa', '4242', '04', '2030']])
  assert.equal(JSON.stringify(saved).includes('4242424242424242'), false)

  // An empty checkout: clicking a field lists what is saved, and picking fills its part of the form.
  await page.executeJavaScript(`location.href = '/checkout'`)
  tab = await waitForActive(win, (each) => loaded('Checkout')(each) && !each.prompt, 'an empty checkout')
  page = await pageAt(tab.url)
  // The list shows only in a window that has focus.
  win.isFocused = () => true
  const click = async (id) => clickAt(page, ...await middleOf(page, `#${id}`))
  const values = (...ids) => page.executeJavaScript(`${JSON.stringify(ids)}.map((id) => document.getElementById(id).value)`)
  await click('city')
  const list = await fillList()
  const listed = () => rowsOf(list)
  const pick = async () => clickAt(list, ...await middleOf(list, '#rows .row'))
  await waitFor(async () => (await listed()).join() === 'Ana Lima 1 Main St, Springfield,Manage addresses…', 'the saved address under the field')
  await pick()
  await waitFor(async () => (await values('name', 'street', 'street2', 'city', 'zip', 'country')).join('|') === 'Ana Lima|1 Main St|Apt 2|Springfield|12345|US', 'the address filled')
  // The card's part is left for the card.
  assert.deepEqual(await values('number', 'expiry'), ['', ''])
  await click('number')
  await waitFor(async () => (await listed()).join().startsWith('Visa •••• 4242 Expires 04/30'), 'the saved card under the field')
  await pick()
  await waitFor(async () => (await values('number', 'expiry', 'csc')).join('|') === '4242424242424242|04 / 30|', 'the card filled, but for its security code')
  // A form that would send the card over plain http lists no cards, though
  // a field named action stands in for its own.
  const asked = []
  const listen = (_event, value) => asked.push(value.group)
  ipcMain.on('autofill-field', listen)
  await page.executeJavaScript(`{
    const form = document.querySelector('form')
    form.setAttribute('action', 'http://shop.example/pay')
    form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'action', value: '/safe' }))
  }`)
  await click('expiry')
  await click('city')
  await waitFor(() => asked.includes('address'), 'the address field to ask')
  ipcMain.removeListener('autofill-field', listen)
  assert.deepEqual(asked, ['address'])
  await page.executeJavaScript(`document.querySelector('form').setAttribute('action', '/page/Thanks')`)
  // Manage… opens Settings at Autofill, which lists both.
  await click('zip')
  await waitFor(async () => (await listed()).length === 2, 'the address list again')
  await clickAt(list, ...await middleOf(list, '#rows .row:last-child'))
  const settings = await pageAt(new URL('../src/settings.html', `file://${__filename}`).href)
  const shown = () => settings.executeJavaScript(`[document.querySelector('.content h2')?.textContent, ...[...document.querySelectorAll('.autofill-list .site-name')].map((name) => name.textContent)].join()`)
  await waitFor(async () => (await shown()) === 'Autofill,Ana Lima,Visa •••• 4242', 'Settings at Autofill')
  // Another address, with no flat: picking it empties what the first filled there.
  await settings.executeJavaScript(`window.lit.settings.saveAddress(null, { name: 'Bo Chen', street: '9 Elm Rd', city: 'Taipei', postal: '100', country: 'Taiwan' })`)
  await settings.executeJavaScript('window.lit.settings.close()')
  // On a fresh page, with a flat and a name already there: the place goes
  // whole, the name is replaced.
  await page.executeJavaScript(`location.href = '/checkout'`)
  tab = await waitForActive(win, (each) => loaded('Checkout')(each) && !each.prompt, 'a fresh checkout')
  page = await pageAt(tab.url)
  await page.executeJavaScript(`street2.value = 'Apt 9'; name.value = 'Someone'; country.value = 'US'`)
  await click('zip')
  await waitFor(async () => (await listed()).length === 3, 'both addresses')
  await clickAt(list, ...await middleOf(list, '#rows .row:nth-child(2)'))
  await waitFor(async () => (await values('name', 'street', 'street2', 'city', 'zip', 'country')).join('|') === 'Bo Chen|9 Elm Rd||Taipei|100|TW', 'the other address filled')
  // A sign-in's email field, which is an address's too, lists the site's
  // logins (saved by the test before), whichever list is asked for first.
  await page.executeJavaScript(`location.href = '/login-email'`)
  tab = await waitForActive(win, loaded('Sign in by email'), 'the sign-in by email')
  page = await pageAt(tab.url)
  await clickAt(page, ...await middleOf(page, '#email'))
  await waitFor(async () => (await listed()).at(-1) === 'Manage passwords…', 'the logins under the email field')
})

test('a permission request waits in the toolbar until answered', async (win) => {
  const tab = await visit(win, 'Alpha')
  const page = await pageAt(tab.url)
  const answer = page.executeJavaScript('Notification.requestPermission()', true)
  const asking = await waitForActive(win, (each) => each.prompt, 'the permission prompt')
  assert.deepEqual(asking.prompt.kinds, ['notifications'])
  // Dismissed, so nothing is saved.
  await lit(win, 'answerPermission', tab.id, asking.prompt.id, asking.prompt.kinds, null)
  await waitForActive(win, (each) => !each.prompt, 'the prompt to go')
  assert.notEqual(await answer, 'granted')
})

test('a page opening a window opens a tab next to it', async (win) => {
  const opener = await visit(win, 'Alpha')
  await lit(win, 'newTab')
  await lit(win, 'activateTab', opener.id)
  await waitForActive(win, (tab) => tab.id === opener.id, 'Alpha to show')
  await (await pageAt(opener.url)).executeJavaScript(`window.open('/page/Child'), null`, true)
  const child = await waitForActive(win, loaded('Child'), 'the opened page')
  const { tabs } = await state(win)
  assert.deepEqual(tabs.map((tab) => tab.id), [opener.id, child.id, tabs[2].id])
})

test('a ⌘-clicked link opens in the background, which a note says, and clicking the note shows it', async (win) => {
  const opener = await visit(win, 'Alpha')
  const page = await pageAt(opener.url)
  await page.executeJavaScript(`document.body.insertAdjacentHTML('beforeend', '<a id="go" href="/page/Beta">Beta</a>'), null`)
  // ⌘ (Meta, 4) held through the click.
  if (!page.debugger.isAttached()) page.debugger.attach()
  const [x, y] = await middleOf(page, '#go')
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers: 4 })
  const beta = await waitFor(async () => (await state(win)).tabs.find(loaded('Beta')), 'Beta in the background')
  assert.equal((await activeTab(win)).id, opener.id)
  const note = await pageAt(new URL('../src/toast.html', `file://${__filename}`).href)
  const textOf = () => note.executeJavaScript(`document.getElementById('toast').innerText.replace(/\\s+/g, ' ').trim()`)
  assert.equal(await waitFor(async () => (await textOf()).includes('Beta') && textOf(), 'the note to name Beta'), 'Opened in a background tab Beta')
  // It sits in the pages' bottom right corner.
  const view = win.contentView.children.find((each) => each.webContents === note)
  const pages = (await Promise.all(win.contentView.children.map(async (each) => each.webContents === page && each.getBounds())))
    .find(Boolean)
  const bounds = view.getBounds()
  assert.ok(view.getVisible())
  assert.equal(bounds.x + bounds.width, pages.x + pages.width - 12)
  assert.equal(bounds.y + bounds.height, pages.y + pages.height - 12)
  // A tab opened in front meanwhile leaves the note over it.
  const before = (await state(win)).tabs.length
  clickMenu('New Tab', win)
  await waitFor(async () => (await state(win)).tabs.length === before + 1, 'a new tab')
  assert.equal(win.contentView.children.at(-1), view)
  await clickAt(note, 40, 20)
  await waitForActive(win, (tab) => tab.id === beta.id, 'the note to show Beta')
  await waitFor(() => !view.getVisible(), 'the note to go')

  // A page ⌘-clicked in History leaves History open; the note's click
  // closes it, so the tab shows.
  clickMenu('Show All History', win)
  const history = await pageAt(new URL('../src/history.html', `file://${__filename}`).href)
  const historyView = win.contentView.children.find((each) => each.webContents === history)
  await waitFor(() => historyView.getVisible(), 'History to open')
  // Alpha, visited, again.
  await history.executeJavaScript(`window.lit.history.open(${JSON.stringify(opener.url)}, true)`)
  const again = await waitFor(async () => (await state(win)).tabs.find((tab) => loaded('Alpha')(tab) && tab.id !== opener.id), 'Alpha again in the background')
  await waitFor(async () => view.getVisible() && (await textOf()).includes('Alpha'), 'the note to name Alpha')
  assert.ok(historyView.getVisible())
  await clickAt(note, 40, 20)
  await waitForActive(win, (tab) => tab.id === again.id, 'the note to show Alpha again')
  assert.ok(!historyView.getVisible())
})

test('Duplicate Tab copies the tab with its history', async (win) => {
  await visit(win, 'Alpha')
  const tab = await visit(win, 'Beta')
  clickMenu('Duplicate Tab', win)
  const copy = await waitForActive(win, (each) => each.id !== tab.id && loaded('Beta')(each), 'the copy')
  assert.equal(copy.canGoBack, true)
  assert.deepEqual((await state(win)).tabs.map((each) => each.id), [tab.id, copy.id])
})

test('Mute Tab shows the tab muted', async (win) => {
  const tab = await visit(win, 'Alpha')
  await lit(win, 'toggleMute', tab.id)
  await waitForActive(win, (each) => each.audio === 'muted', 'the tab to be muted')
  await lit(win, 'toggleMute', tab.id)
  await waitForActive(win, (each) => each.audio === null, 'the tab to be unmuted')
})

test('Picture in Picture takes a video in and out, and leaving its tab does too', async (win) => {
  await lit(win, 'navigate', `${base}/video`)
  await waitForActive(win, loaded('Video'), 'the video page to load')
  const page = await pageAt(`${base}/video`)
  const inLit = (code) => page.executeJavaScriptInIsolatedWorld(require('../src/pip').WORLD, [{ code }])
  await inLit(`${PIP_STAND_IN}; 0`)
  const inPip = () => inLit("document.pictureInPictureElement === document.getElementById('video')")
  clickMenu('Picture in Picture', win)
  await waitFor(inPip, 'the video in picture in picture')
  assert.deepEqual(await inLit('pipClicks'), [true])
  clickMenu('Picture in Picture', win)
  await waitFor(async () => !(await inPip()), 'the video back in its page')

  // Out when its tab is left, while it plays with sound, and back on return.
  await waitForActive(win, (tab) => tab.audio === 'playing', 'the tab to play sound')
  const { id } = await activeTab(win)
  clickMenu('New Tab', win)
  await waitFor(inPip, 'the video in picture in picture as its tab is left')
  await lit(win, 'activateTab', id)
  await waitFor(async () => !(await inPip()), 'the video back as its tab shows')
  // The page's own requestPictureInPicture never ran.
  assert.equal(await page.executeJavaScript('window.hijacked'), false)
})

test('a closed window reopens with its tabs, and the session is saved', async (win) => {
  await visit(win, 'Alpha')
  clickMenu('Pin or Unpin Tab', win)
  await waitForActive(win, (tab) => tab.pinned, 'Alpha pinned')
  await lit(win, 'newTab')
  await visit(win, 'Beta')
  const sessionFile = path.join(userData, 'session.json')
  await waitFor(() => fs.existsSync(sessionFile) && fs.readFileSync(sessionFile, 'utf8').includes(`${base}/page/Beta`), 'the session to be saved')
  assert.equal(JSON.parse(fs.readFileSync(sessionFile, 'utf8')).windows[0].pinnedCount, 1)
  await closeWindow(win)
  const reopened = await newWindowFrom(() => clickMenu('Reopen Closed Tab'))
  try {
    await waitFor(async () => {
      const { tabs } = await state(reopened)
      return tabs.length === 2 && tabs[0].pinned && !tabs[1].pinned && loaded('Alpha')(tabs[0]) && loaded('Beta')(tabs[1])
    }, 'both tabs back')
  } finally {
    await closeWindow(reopened)
  }
})

test('a session of only new tabs isn\'t kept to reopen', async (win) => {
  const sessionFile = path.join(userData, 'session.json')
  const saved = (url) => waitFor(() => fs.existsSync(sessionFile) && fs.readFileSync(sessionFile, 'utf8').includes(url), `the session to be saved with ${url}`)
  const forgotten = () => waitFor(() => !fs.existsSync(sessionFile), 'the session to be forgotten')
  await lit(win, 'newTab')
  await visit(win, 'Alpha')
  await saved(`${base}/page/Alpha`)
  // Left with its blank tab, the window isn't worth reopening.
  await lit(win, 'closeTab', (await activeTab(win)).id)
  await forgotten()
  // A tab on the New tabs open address is a new tab too, though Chromium
  // writes the address its own way (with a slash), until it goes elsewhere.
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript(`window.lit.settings.set('newTabPage', ${JSON.stringify(base)})`)
  try {
    await visit(win, 'Alpha')
    await saved(`${base}/page/Alpha`)
    const page = await activeTab(win)
    await lit(win, 'newTab')
    await waitForActive(win, (tab) => tab.id !== page.id && tab.url === `${base}/` && !tab.loading, 'the new tab page')
    await lit(win, 'closeTab', page.id)
    await forgotten()
    await visit(win, 'Beta')
    await saved(`${base}/page/Beta`)
  } finally {
    await settings.executeJavaScript("window.lit.settings.set('newTabPage', '')")
  }
})

test('Keep the last window open keeps only the last window', async (win) => {
  const setting = async (value) => {
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find(each => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript(`window.lit.settings.set('keepLastWindow', ${value})`)
  }
  await setting(true)
  try {
    // Another window still closes with its last tab.
    const other = await openWindow()
    const closed = new Promise((resolve) => other.once('closed', resolve))
    await lit(other, 'closeTab', (await activeTab(other)).id)
    await closed
    // The only window left gets a new tab instead.
    await visit(win, 'Alpha')
    const last = await activeTab(win)
    await lit(win, 'closeTab', last.id)
    await waitFor(async () => {
      const { tabs } = await state(win)
      return tabs.length === 1 && tabs[0].id !== last.id
    }, 'a new tab in its place')
    assert.equal(win.isDestroyed(), false)
  } finally {
    await setting(false)
  }
})

test('a private window\'s pages stay out of History', async () => {
  const win = await newWindowFrom(() => clickMenu('New Private Window'))
  try {
    await visit(win, 'Secret')
  } finally {
    await closeWindow(win)
  }
  const normal = await openWindow()
  try {
    const items = await lit(normal, 'suggest', 'Secret', { x: 0, y: 0, width: 400 })
    assert.deepEqual(items, [])
  } finally {
    await closeWindow(normal)
  }
})

test('an update left unanswered when Lit quit is asked about at launch', async () => {
  const extension = await waitFor(() => session.defaultSession.extensions.getExtension(pending.id), 'the pending extension')
  assert.equal(extension.version, '1.0.0')
  assert.equal(launchQuestion.message, '“Lit Pending” wants more permissions')
  assert.ok(!fs.existsSync(path.join(userData, 'Extensions', pending.id, '1.1.0_0')))
})

test('an installed extension runs in pages, shows its button and menu item, opens tabs, and can be removed', async (win) => {
  const tab = await visit(win, 'Marked')
  const page = await pageAt(tab.url)
  await waitFor(() => page.executeJavaScript("document.documentElement.dataset.litTest === 'on'"), 'the content script')
  // Its button, with its icon and the badge its service worker set.
  const button = () => inToolbar(win, `(() => {
    const button = document.querySelector('.extension-action')
    return button && { title: button.title, badge: button.querySelector('.extension-badge').textContent, icon: !button.classList.contains('no-icon') }
  })()`)
  assert.deepEqual(await waitFor(async () => { const now = await button(); return now?.icon && now.badge && now }, 'the extension\'s button'),
    { title: 'Lit Test', badge: '7', icon: true })
  // Its right-click item for the page, and not the one for another site.
  const { ElectronChromeExtensions } = require('electron-chrome-extensions')
  const items = ElectronChromeExtensions.fromSession(session.defaultSession).getContextMenuItems(page, { pageURL: tab.url, mediaType: 'none', editFlags: {} })
  assert.deepEqual(items.map((item) => item.label), ['Lit Test Item'])
  // Clicking the button opens its popup, from which it can open a tab.
  await inToolbar(win, "document.querySelector('.extension-action').click()")
  const popup = await pageAt(`chrome-extension://${extensionId}/popup.html`)
  // Without the tabs or cookies permission, it sees no tab's address and no cookie.
  const urls = await popup.executeJavaScript('chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.url ?? null))')
  assert.ok(urls.length && urls.every((url) => url === null))
  // The library's preload answers a refused call with nothing.
  assert.equal(await popup.executeJavaScript("chrome.cookies.getAll({}).then((cookies) => (Array.isArray(cookies) ? 'read' : 'refused'), () => 'refused')"), 'refused')
  const before = (await state(win)).tabs.length
  await popup.executeJavaScript(`chrome.tabs.create({ url: '${base}/page/FromExtension' })`)
  await waitForActive(win, loaded('FromExtension'), 'the extension\'s tab')
  assert.equal((await state(win)).tabs.length, before + 1)
  // And close it again, through Lit.
  await popup.executeJavaScript('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => chrome.tabs.remove(tab.id))')
  await waitFor(async () => (await state(win)).tabs.length === before, 'the extension\'s tab to close')
  // Settings lists it, and removes it once that is confirmed.
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  const listed = (await settings.executeJavaScript('window.lit.settings.get()')).extensions.filter(({ id }) => id === extensionId)
  assert.deepEqual(listed.map(({ id, name, version, options }) => ({ id, name, version, options })), [{ id: extensionId, name: 'Lit Test', version: '1.0.0', options: true }])
  assert.match(listed[0].icon, /^data:image\/png;base64,/)
  const ask = dialog.showMessageBox
  try {
    // An update asking for more is asked about first, as the Web Store
    // library loads it (its updateExtension): refused, the version before
    // stays and the update's files go; allowed, it loads.
    const extensions = session.defaultSession.extensions
    const update = path.join(userData, 'Extensions', extensionId, '1.1.0_0')
    const install = () => {
      fs.cpSync(extensionFolder, update, { recursive: true })
      const manifest = JSON.parse(fs.readFileSync(path.join(update, 'manifest.json'), 'utf8'))
      fs.writeFileSync(path.join(update, 'manifest.json'), JSON.stringify({ ...manifest, version: '1.1.0', permissions: [...manifest.permissions, 'tabs'] }))
      extensions.removeExtension(extensionId)
      return extensions.loadExtension(update)
    }
    let asked = null
    dialog.showMessageBox = async (_win, options) => { asked = options; return { response: 1 } }
    await assert.rejects(install(), /refused/)
    assert.equal(asked.message, '“Lit Test” wants more permissions')
    assert.match(asked.detail, /Read your browsing history/)
    assert.equal(extensions.getExtension(extensionId).version, '1.0.0')
    assert.ok(!fs.existsSync(update))
    // One that won't load goes the same way.
    fs.cpSync(extensionFolder, update, { recursive: true })
    fs.writeFileSync(path.join(update, 'manifest.json'), '{ not json')
    extensions.removeExtension(extensionId)
    await assert.rejects(extensions.loadExtension(update))
    assert.equal(extensions.getExtension(extensionId).version, '1.0.0')
    assert.ok(!fs.existsSync(update))
    dialog.showMessageBox = async () => ({ response: 0 })
    assert.equal((await install()).version, '1.1.0')
    // Now with tabs, it and its popup see a tab on the new tab page at
    // Chrome's address: AdBlock's popup says it isn't working when there is none.
    const { router } = ElectronChromeExtensions.fromSession(session.defaultSession).ctx
    await waitFor(() => router.listeners.get('tabs.onCreated')?.some((listener) => listener.extensionId === extensionId), 'the update\'s tabs.onCreated listener')
    clickMenu('New Tab', win)
    await waitForActive(win, (tab) => !tab.started, 'a new tab')
    await waitFor(async () => (await button())?.title === 'chrome://newtab/', 'the new tab in tabs.onCreated')
    for (const each of webContents.getAllWebContents()) if (each.getURL().endsWith('/popup.html')) each.close()
    await waitFor(() => !webContents.getAllWebContents().some((each) => each.getURL().endsWith('/popup.html')), 'the popup to close')
    await waitFor(() => button(), 'the updated extension\'s button')
    await inToolbar(win, "document.querySelector('.extension-action').click()")
    const reopened = await pageAt(`chrome-extension://${extensionId}/popup.html`)
    assert.deepEqual(await reopened.executeJavaScript('chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => tabs.map((tab) => tab.url))'), ['chrome://newtab/'])
    const after = await settings.executeJavaScript(`window.lit.settings.removeExtension('${extensionId}')`)
    assert.ok(!after.extensions.some(({ id }) => id === extensionId))
  } finally {
    dialog.showMessageBox = ask
  }
  await waitFor(async () => !(await button()), 'the button to go')
  assert.ok(!fs.existsSync(path.join(userData, 'Extensions', extensionId)))
})

test('an unpacked extension loads from its folder at launch and from Settings, reloads, and goes without its folder', async (win) => {
  const extensions = session.defaultSession.extensions
  const at = (folder) => extensions.getAllExtensions().find((extension) => extension.path === folder)
  const launched = await waitFor(() => at(unpackedAtLaunch.folder), 'the unpacked extension from last time')
  assert.equal(launched.id, unpackedAtLaunch.id)
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  const call = (method, ...args) => settings.executeJavaScript(`window.lit.settings.${method}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`)
  const unpackedOf = (state) => state.extensions.filter(({ folder }) => folder).map(({ id, name, version, folder, error }) => ({ id, name, version, folder, ...(error && { error }) }))
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'unpacked-extensions.json'), 'utf8'))
  // Settings lists it with its folder, and the one whose folder went with why.
  const listed = unpackedOf(await call('get'))
  assert.deepEqual(listed[0], { id: null, name: 'gone', version: '', folder: unpackedGone, error: 'There’s no manifest.json in that folder.' })
  assert.deepEqual(listed[1], { id: unpackedAtLaunch.id, name: 'Lit Unpacked', version: '0.1.0', folder: unpackedAtLaunch.folder })
  const pick = dialog.showOpenDialog
  const ask = dialog.showMessageBox
  const mine = path.join(unpackedRoot, 'mine')
  try {
    const choose = (folder) => { dialog.showOpenDialog = async () => ({ canceled: !folder, filePaths: folder ? [folder] : [] }) }
    const write = (folder, manifest) => {
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(path.join(folder, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
    }
    // Loading one from a folder: with no key, Chromium takes its id from the path.
    write(mine, { manifest_version: 3, name: 'Lit Mine', version: '1.0.0', action: { default_title: 'Lit Mine' }, background: { service_worker: 'background.js' } })
    fs.writeFileSync(path.join(mine, 'background.js'), "chrome.action.setBadgeText({ text: 'M' })")
    choose(mine)
    let state = await call('loadUnpackedExtension')
    assert.equal(state.error, undefined)
    const loaded = at(mine)
    assert.ok(loaded)
    assert.deepEqual(unpackedOf(state).find(({ folder }) => folder === mine), { id: loaded.id, name: 'Lit Mine', version: '1.0.0', folder: mine })
    assert.deepEqual(saved(), [unpackedAtLaunch.folder, unpackedGone, mine])
    // Its button shows.
    await waitFor(() => inToolbar(win, "[...document.querySelectorAll('.extension-action')].some((each) => each.title === 'Lit Mine')"), 'its button')
    // Canceling loads nothing; nor do Manifest V2, a store extension's folder,
    // or one whose key is another's.
    choose(null)
    assert.equal((await call('loadUnpackedExtension')).error, undefined)
    write(path.join(unpackedRoot, 'old'), { manifest_version: 2, name: 'Lit Old', version: '1' })
    choose(path.join(unpackedRoot, 'old'))
    assert.match((await call('loadUnpackedExtension')).error, /Manifest V3 extensions only/)
    choose(path.join(userData, 'Extensions', pending.id, '1.0.0_0'))
    assert.equal((await call('loadUnpackedExtension')).error, 'That folder holds an extension added from the store.')
    write(path.join(unpackedRoot, 'twin'), { manifest_version: 3, name: 'Lit Twin', version: '1', key: unpackedAtLaunch.key.toString('base64') })
    choose(path.join(unpackedRoot, 'twin'))
    assert.equal((await call('loadUnpackedExtension')).error, 'It has the same ID as “Lit Unpacked”, which is already added.')
    assert.equal(at(unpackedAtLaunch.folder).manifest.name, 'Lit Unpacked')
    assert.deepEqual(saved(), [unpackedAtLaunch.folder, unpackedGone, mine])
    // Reloading picks up its changes; broken, it stays listed with why, and
    // once mended loads again.
    write(mine, { ...loaded.manifest, version: '1.1.0' })
    state = await call('reloadExtension', mine)
    assert.equal(at(mine).version, '1.1.0')
    assert.equal(at(mine).id, loaded.id)
    // Chromium's own reasons come without the folder, which Settings shows.
    write(mine, { ...loaded.manifest, version: '1.1.1', options_page: 'missing.html' })
    state = await call('reloadExtension', mine)
    assert.equal(state.error, 'Could not load options page \'missing.html\'.')
    write(mine, '{ broken')
    state = await call('reloadExtension', mine)
    assert.equal(state.error, 'Its manifest.json isn’t valid JSON.')
    assert.ok(!at(mine))
    assert.deepEqual(unpackedOf(state).find(({ folder }) => folder === mine), { id: null, name: 'mine', version: '', folder: mine, error: 'Its manifest.json isn’t valid JSON.' })
    write(mine, { ...loaded.manifest, version: '1.2.0' })
    state = await call('reloadExtension', mine)
    assert.equal(state.error, undefined)
    assert.equal(at(mine).version, '1.2.0')
    // Loading the same folder again reloads it, as in Chrome.
    choose(mine)
    assert.equal((await call('loadUnpackedExtension')).error, undefined)
    assert.deepEqual(saved(), [unpackedAtLaunch.folder, unpackedGone, mine])
    // Removing one forgets it, by id or (one that didn't load) by folder,
    // and leaves its folder be.
    let asked = null
    dialog.showMessageBox = async (_win, options) => { asked = options; return { response: 0 } }
    // A removal confirmed while a reload is under way waits for it, then
    // removes what loaded.
    await Promise.all([call('reloadExtension', mine), call('removeExtension', mine)])
    assert.ok(!at(mine))
    assert.deepEqual(saved(), [unpackedAtLaunch.folder, unpackedGone])
    choose(mine)
    assert.equal((await call('loadUnpackedExtension')).error, undefined)
    state = await call('removeExtension', at(mine).id)
    assert.equal(asked.message, 'Remove “Lit Mine”?')
    assert.match(asked.detail, /Its folder stays where it is/)
    assert.ok(!at(mine))
    assert.ok(fs.existsSync(path.join(mine, 'manifest.json')))
    state = await call('removeExtension', unpackedGone)
    assert.equal(asked.message, 'Remove “gone”?')
    assert.deepEqual(unpackedOf(state).map(({ folder }) => folder), [unpackedAtLaunch.folder])
    assert.deepEqual(saved(), [unpackedAtLaunch.folder])
    await waitFor(async () => !(await inToolbar(win, "[...document.querySelectorAll('.extension-action')].some((each) => each.title === 'Lit Mine')")), 'its button to go')
    // One removed while broken still takes what it kept (its rules and user
    // scripts), by the id it last loaded with.
    choose(mine)
    assert.equal((await call('loadUnpackedExtension')).error, undefined)
    const mineId = at(mine).id
    write(mine, '{ broken')
    assert.ok((await call('reloadExtension', mine)).error)
    const kept = ['Extension Rules', 'Extension Scripts'].map((name) => path.join(userData, name, `${mineId}.json`))
    for (const file of kept) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '[]')
    }
    await call('removeExtension', mine)
    for (const file of kept) assert.ok(!fs.existsSync(file), file)
    assert.deepEqual(saved(), [unpackedAtLaunch.folder])
    // Removed some other way (the Web Store page's Remove), it is forgotten
    // too, so it doesn't come back at launch.
    const launchKept = ['Extension Rules', 'Extension Scripts'].map((name) => path.join(userData, name, `${unpackedAtLaunch.id}.json`))
    for (const file of launchKept) fs.writeFileSync(file, '[]')
    extensions.removeExtension(unpackedAtLaunch.id)
    assert.deepEqual(saved(), [])
    await waitFor(() => launchKept.every((file) => !fs.existsSync(file)), 'what it kept to go')
    assert.ok(fs.existsSync(path.join(unpackedAtLaunch.folder, 'manifest.json')))
  } finally {
    dialog.showOpenDialog = pick
    dialog.showMessageBox = ask
  }
})

test('an extension blocks with its rules, runs user scripts, and has its shortcut, side panel and new tab page', async (win) => {
  // A second extension, added while Lit runs, as the Web Store adds one.
  const { key, id } = storeKey()
  const folder = path.join(userData, 'Extensions', id, '1.0.0_0')
  fs.mkdirSync(folder, { recursive: true })
  for (const [name, content] of Object.entries({
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Lit Blocker',
      version: '1.0.0',
      key: key.toString('base64'),
      action: { default_title: 'Lit Blocker' },
      background: { service_worker: 'background.js' },
      permissions: ['declarativeNetRequest', 'userScripts', 'sidePanel', 'bookmarks'],
      host_permissions: ['http://127.0.0.1/*'],
      declarative_net_request: { rule_resources: [{ id: 'list', enabled: true, path: 'rules.json' }] },
      side_panel: { default_path: 'panel.html' },
      chrome_url_overrides: { newtab: 'newtab.html' },
      commands: { mark: { suggested_key: { default: 'Ctrl+Shift+U' }, description: 'Mark' } },
    }),
    'rules.json': JSON.stringify([{ id: 1, action: { type: 'block' }, condition: { urlFilter: '/script/static', resourceTypes: ['xmlhttprequest'] } }]),
    // It blocks one more at run time, has a user script that asks it for a
    // word, opens its side panel from its button, and marks its badge when
    // its shortcut is pressed. Its title says once all is set up.
    'background.js': `chrome.runtime.onUserScriptMessage.addListener((message, sender, reply) => reply(message + ' back'))
chrome.commands.onCommand.addListener((name) => chrome.action.setBadgeText({ text: name === 'mark' ? 'C' : '?' }))
Promise.all([
  chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [2], addRules: [{ id: 2, action: { type: 'block' }, condition: { urlFilter: '/script/dynamic', resourceTypes: ['xmlhttprequest'] } }] }),
  chrome.userScripts.configureWorld({ messaging: true }).then(() => chrome.userScripts.unregister()).then(() => chrome.userScripts.register([
    { id: 'mark', matches: ['http://127.0.0.1/*'], js: [{ code: "chrome.runtime.sendMessage('hello').then((answer) => { document.documentElement.dataset.userScript = answer })" }] },
    ...Array.from({ length: 4 }, (_, i) => ({
      id: 'world' + i, worldId: 'world' + i, matches: ['http://127.0.0.1/*'],
      js: [{ code: "globalThis.userScriptRan = true; document.documentElement.dataset.worlds = Number(document.documentElement.dataset.worlds || 0) + 1" }],
    })),
  ])),
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }),
]).then(() => chrome.action.setTitle({ title: 'ready' }), (error) => chrome.action.setTitle({ title: 'failed: ' + error.message }))`,
    'panel.html': '<!doctype html><title>Lit Blocker Panel</title>',
    'newtab.html': '<!doctype html><title>Lit New Tab</title>',
  })) fs.writeFileSync(path.join(folder, name), content)
  await session.defaultSession.extensions.loadExtension(folder)
  const button = () => inToolbar(win, `(() => {
    const button = [...document.querySelectorAll('.extension-action')].find((each) => each.title === 'ready' || each.title.startsWith('failed') || each.title === 'Lit Blocker')
    return button && { title: button.title, badge: button.querySelector('.extension-badge').textContent }
  })()`)
  assert.equal((await waitFor(async () => { const now = await button(); return now?.title !== 'Lit Blocker' && now }, 'the extension to set up')).title, 'ready')
  try {
    // Its static and dynamic rules block; what they don't name loads.
    const tab = await visit(win, 'Blocking')
    const page = await pageAt(tab.url)
    const load = (name) => page.executeJavaScript(`fetch('/script/${name}').then((response) => response.status, () => 'blocked')`)
    assert.deepEqual([await load('static'), await load('dynamic'), await load('fine')], ['blocked', 'blocked', 200])
    assert.ok(!served.includes('/script/static') && !served.includes('/script/dynamic') && served.includes('/script/fine'))
    // Its user script ran in the page and heard back from it.
    assert.equal(await waitFor(() => page.executeJavaScript('document.documentElement.dataset.userScript'), 'the user script'), 'hello back')
    // None of the named worlds shares Lit's checks, video, page text or translation globals.
    await waitFor(() => page.executeJavaScript('document.documentElement.dataset.worlds === "4"'), 'four named worlds')
    for (const world of [1001, 1002, 1003, 1004]) {
      assert.equal(await page.executeJavaScriptInIsolatedWorld(world, [{ code: 'globalThis.userScriptRan' }]), undefined)
    }
    // Its shortcut, in the menu, reaches it.
    clickMenu('Lit Blocker: Mark', win)
    assert.equal((await waitFor(async () => (await button())?.badge, 'the shortcut')), 'C')
    // Its button opens its side panel beside the page, and closes it.
    await inToolbar(win, "document.querySelector('.extension-action[title=\"ready\"]').click()")
    const panel = await pageAt(`chrome-extension://${id}/panel.html`)
    const pageWidth = () => win.contentView.children.find((view) => view.webContents === page).getBounds().width
    const panelView = win.contentView.children.find((view) => view.webContents === panel)
    assert.ok(panelView.getBounds().x >= pageWidth())
    // From it, the extension reaches Lit's bookmarks.
    const node = await panel.executeJavaScript("chrome.bookmarks.create({ title: 'From Lit Blocker', url: 'https://lit.example/' })")
    assert.equal((await panel.executeJavaScript('chrome.bookmarks.getTree()'))[0].children[0].children.at(-1).title, 'From Lit Blocker')
    await panel.executeJavaScript(`chrome.bookmarks.remove(${JSON.stringify(node.id)})`)
    await inToolbar(win, "document.querySelector('.extension-action[title=\"ready\"]').click()")
    await waitFor(() => panel.isDestroyed(), 'the side panel to close')
    // A new tab opens its new tab page, with no address shown.
    clickMenu('New Tab', win)
    const newTab = await waitForActive(win, loaded('Lit New Tab'), 'its new tab page')
    assert.equal(newTab.url, '')
    clickMenu('Close Tab', win)
  } finally {
    const ask = dialog.showMessageBox
    dialog.showMessageBox = async () => ({ response: 0 })
    try {
      await lit(win, 'openSettings')
      const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
      await settings.executeJavaScript(`window.lit.settings.removeExtension('${id}')`)
    } finally {
      dialog.showMessageBox = ask
    }
  }
  // What it kept goes with it.
  for (const kept of ['Extension Rules', 'Extension Scripts']) assert.ok(!fs.existsSync(path.join(userData, kept, `${id}.json`)), kept)
  assert.ok(!fs.existsSync(path.join(userData, 'Extensions', id)))
})

// The runner: each test in a new window, with a time limit, then Lit quits
// with the result.
// Last, as it leaves a second profile behind.
test('with two profiles, the Dock icon and New Window open the profile picker, which opens the one picked', async (win) => {
  clickMenu('New Profile…', win)
  const profilesFile = path.join(userData, 'profiles.json')
  await waitFor(() => fs.existsSync(profilesFile) && JSON.parse(fs.readFileSync(profilesFile, 'utf8')).profiles.length === 2, 'a second profile')
  await closeWindow(win)
  // The picker, a window of its own, drawn with each profile and Add.
  const openPicker = async (open = () => app.emit('activate')) => {
    open()
    const page = await pageAt(`file://${path.join(__dirname, '..', 'src', 'picker.html')}`)
    await waitFor(async () => (await page.executeJavaScript("document.querySelectorAll('.card').length")) === 3, 'the picker\'s cards')
    return page
  }
  let page = await openPicker()
  assert.deepEqual(await page.executeJavaScript("[...document.querySelectorAll('.card .name')].map((name) => name.textContent)"), ['Personal', 'Profile 2', 'Add profile'])
  assert.equal(await page.executeJavaScript("document.getElementById('show').checked"), true)
  // Picking the second opens a window in its session, and closes the picker.
  const pick = (index) => newWindowFrom(() => page.executeJavaScript(`document.querySelectorAll('.card')[${index}].click()`))
  const picked = await pick(1)
  let again = null
  try {
    assert.notEqual(picked.webContents.session, session.defaultSession)
    await waitFor(() => page.isDestroyed(), 'the picker to close')
    // New Window asks too, and picking the same profile opens another
    // window of it rather than bringing back the one open.
    page = await openPicker(() => clickMenu('New Window', picked))
    again = await pick(1)
    assert.equal(again.webContents.session, picked.webContents.session)
    assert.equal(picked.isDestroyed(), false)
    await waitFor(() => page.isDestroyed(), 'the picker to close')
  } finally {
    if (again) await closeWindow(again)
    await closeWindow(picked)
  }
  // Show for new windows off: ⌘W closes the picker, the Dock icon then
  // opens a window in the profile used last, and New Window one in the
  // profile of the window it is chosen in.
  page = await openPicker()
  await page.executeJavaScript("document.getElementById('show').click()")
  await waitFor(() => page.executeJavaScript("!document.getElementById('show').checked"), 'Show for new windows off')
  clickMenu('Close Window', BrowserWindow.fromWebContents(page))
  await waitFor(() => page.isDestroyed(), 'the picker to close')
  const plain = await newWindowFrom(() => app.emit('activate'))
  const next = await newWindowFrom(() => clickMenu('New Window', plain))
  assert.equal(next.webContents.session, plain.webContents.session)
  await closeWindow(next)
  await closeWindow(plain)
})

test('wait_for follows rendered text and URL changes in a hidden tab', async (win) => {
  const { createBrowserTools } = require('../src/browser-tools')
  const tab = await visit(win, 'Updating')
  const updating = await pageAt(tab.url)
  const tools = createBrowserTools({ current: () => ({ id: tab.id, page: updating }), describeError: () => null })
  try {
    // A hidden page updates without an action. Its own getter can't
    // counterfeit a match, nor can the hidden text left in the DOM.
    await updating.executeJavaScript(`
      Object.defineProperty(HTMLElement.prototype, 'innerText', { get: () => 'Counterfeit' })
      const statusLine = document.createElement('button')
      document.body.append(statusLine)
      setTimeout(() => { statusLine.textContent = 'Order   ready' }, 350)
    `)
    const ready = textOf(await tools.call('wait_for', { text: 'Order ready' }))
    assert.ok(refOf(ready, 'button "Order ready"'))
    await updating.executeJavaScript('setTimeout(() => { statusLine.hidden = true }, 350)')
    assert.doesNotMatch(textOf(await tools.call('wait_for', { textGone: 'Order ready' })), /Order ready/)
    const missing = await tools.call('wait_for', { text: 'Order ready', timeoutMs: 250 })
    assert.equal(missing.isError, true)
    assert.match(missing.content[0].text, /Timed out after 250 ms/)
    await updating.executeJavaScript("setTimeout(() => { location.hash = 'saved' }, 350)")
    assert.match(textOf(await tools.call('wait_for', { urlChanged: true })), /#saved/)
    await updating.executeJavaScript("setTimeout(() => { location.href = '/page/Arrived' }, 350)")
    assert.match(textOf(await tools.call('wait_for', { urlContains: '/page/Arrived' })), /Page Title: Arrived/)
    // Text in shadow roots, which a snapshot shows: there, but not while it
    // or the element it is in is hidden.
    await updating.executeJavaScript(`
      document.body.insertAdjacentHTML('beforeend', '<div id="outer"></div>')
      const inner = outer.attachShadow({ mode: 'open' })
      inner.innerHTML = '<style>.unseen { color: red }</style><p hidden>Not yet</p><div style="display: contents"><b>Deep</b> inside</div>'
    `)
    const deep = textOf(await tools.call('wait_for', { text: 'Deep inside' }))
    assert.match(deep, /inside/)
    for (const unseen of ['Not yet', '.unseen']) assert.equal((await tools.call('wait_for', { text: unseen, timeoutMs: 300 })).isError, true, unseen)
    await updating.executeJavaScript('setTimeout(() => { outer.hidden = true }, 350)')
    assert.doesNotMatch(textOf(await tools.call('wait_for', { textGone: 'Deep inside' })), /inside/)
    // Across a load, on a page that never finishes its own.
    await updating.executeJavaScript("setTimeout(() => { location.href = '/unfinished' }, 350); null")
    assert.match(textOf(await tools.call('wait_for', { text: 'Already here' })), /- Page Title: Unfinished/)
    assert.equal(updating.isLoadingMainFrame(), true)
    // Let go while it waits, it stops at once and lets go of the page.
    const left = tools.call('wait_for', { text: 'Never', timeoutMs: 30_000 })
    await sleep(300)
    assert.equal(updating.debugger.isAttached(), true)
    const released = realNow()
    tools.release()
    assert.match((await left).content[0].text, /stopped you/)
    assert.ok(realNow() - released < 1000, 'it stops at once')
    await sleep(500)
    assert.equal(updating.debugger.isAttached(), false)
  } finally {
    tools.release()
  }
})

test('an agent drives tabs of its own through the MCP bridge, until Stop lets it go', async (win) => {
  const socket = path.join(userData, 'agent.sock')
  // Off by default: nothing listens, and the bridge says why.
  const early = agentClient()
  const refused = await early.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
  assert.match(refused.error.message, /Allow agents to control Lit/)
  early.bridge.stdin.end()
  assert.equal(await early.exited, 1)

  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript("window.lit.settings.set('allowAgents', true)")
  await waitFor(() => fs.existsSync(socket), 'Lit to listen')
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600)
  await lit(win, 'closePopup').catch(() => {})

  const before = new Set(litWindows())
  const client = agentClient()
  let agentWindow = null
  try {
    const { result } = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    assert.equal(result.protocolVersion, '2025-06-18')
    assert.equal(result.serverInfo.name, 'lit')
    client.bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const { result: { tools } } = await client.request('tools/list')
    assert.deepEqual(tools.map((tool) => tool.name), ['tabs', 'open', 'navigate', 'snapshot', 'wait_for', 'click', 'hover', 'scroll', 'type', 'fill', 'press', 'screenshot', 'request_login', 'finish', 'profile', 'ask_user'])
    assert.equal(agentQuestions.length, 0, 'Nothing is asked before a tool is used')

    // A question can be the first tool. Only the trusted window opens.
    const answer = client.call('ask_user', { question: 'Which <b>branch</b>?', options: ['main', 'release'] })
    const prompt = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/question.html')), 'the question')
    await waitFor(() => prompt.executeJavaScript("document.querySelectorAll('#options button').length === 2"), 'the options')
    assert.equal(await prompt.executeJavaScript("document.querySelector('h1').textContent"), 'Which <b>branch</b>?')
    assert.equal(await prompt.executeJavaScript("document.querySelector('#agent').textContent"), 'Claude Code')
    assert.equal(await win.webContents.executeJavaScript('window.lit.question.get().then(() => true, () => false)'), false)
    await prompt.executeJavaScript("document.querySelector('#options button:last-child').click()")
    assert.match(textOf(await answer), /release/)
    assert.equal(litWindows().length, before.size)

    const opened = textOf(await client.call('open', { url: `${base}/agent` }))
    assert.equal(agentQuestions.length, 1)
    assert.equal(agentQuestions[0].message, 'Let Claude Code control Lit?')
    // No window is on show, so one was made to ask on, and is gone.
    assert.ok(agentQuestions[0].parent?.isDestroyed())
    assert.match(opened, /- heading "Agent page" \[level=1\] \[ref=e\d+\]/)
    assert.match(opened, /- paragraph \[ref=e\d+\]: "Count: 0"/)
    // A password is never read out.
    assert.doesNotMatch(opened, /hunter2secret/)
    agentWindow = await waitFor(() => litWindows().find((each) => !before.has(each)), 'the agent’s window')
    const toolbar = await waitFor(async () => {
      const shown = await state(agentWindow)
      return shown.agents?.length && shown
    }, 'the agent’s tab in its toolbar')
    assert.deepEqual(toolbar.agents, ['Claude Code'])
    assert.equal(toolbar.tabs.length, 1)
    assert.equal(toolbar.tabs[0].agent, 'Claude Code')
    // The person's own window is none of the agent's.
    assert.deepEqual((await state(win)).agents, [])
    // A link from another app opens in it, not in the agent's newer window.
    const external = `${base}/page/External`
    app.emit('open-url', { preventDefault() {} }, external)
    await waitFor(async () => (await state(win)).tabs.some((tab) => tab.url === external), 'the link in the person’s window')
    assert.equal((await state(agentWindow)).tabs.length, 1)

    // The person signs in themselves: a row in the toolbar asks, the agent is
    // let go of the page, and it learns nothing of what was typed.
    const askedIn = () => waitFor(async () => { const { tabs, activeId } = await state(agentWindow); return tabs.find((tab) => tab.id === activeId).prompt }, 'the request to sign in')
    const answerIn = (button) => agentWindow.webContents.executeJavaScript(`document.getElementById('prompt-${button}').click()`)
    const signIn = client.call('request_login')
    const asks = await askedIn()
    assert.equal(asks.site, base)
    assert.equal(asks.says, 'Sign in for Claude Code · Personal profile')
    const loginPage = await pageAt(`${base}/agent`)
    assert.equal(loginPage.debugger.isAttached(), false)
    await loginPage.executeJavaScript("document.querySelector('[name=name]').value = 'typedcode'")
    assert.match((await client.call('snapshot')).content[0].text, /still signing in/)
    await answerIn('allow')
    const resumed = textOf(await signIn)
    assert.match(resumed, /done signing in/)
    assert.doesNotMatch(resumed, /typedcode|Page Snapshot/)
    assert.equal((await client.call('click', { ref: refOf(opened, 'button "Add one"') })).isError, true)
    await loginPage.executeJavaScript("document.querySelector('[name=name]').value = 'old'")
    // Click by ref from a filtered snapshot.
    const found = textOf(await client.call('snapshot', { query: 'ADD ONE' }))
    const [, addRef] = found.match(/\* \d+ +- button "Add one" .*?\[ref=(e\d+)\]/)
    const clicked = textOf(await client.call('click', { ref: addRef }))
    assert.match(clicked, /Count: 1/)
    // And further down the page than it shows, once scrolled to.
    const agentPage = await pageAt(`${base}/agent`)
    await agentPage.executeJavaScript("document.querySelector('button').style.marginTop = '3000px', null")
    assert.match(textOf(await client.call('click', { ref: refOf(clicked, 'button "Add one"') })), /Count: 2/)
    assert.ok(await agentPage.executeJavaScript('scrollY') > 0)
    // Something over an element keeps the click from it.
    const covered = await client.call('click', { ref: refOf(clicked, 'button "Covered"') })
    assert.equal(covered.isError, true)
    assert.match(covered.content[0].text, /Something else is over that element and would take the click: <div class="cover">$/)
    assert.doesNotMatch(covered.content[0].text, /coversecret/)
    // Type picks an option, and replaces a field's text, then sends its form.
    const soldOut = await client.call('type', { ref: refOf(clicked, 'combobox "Color"'), text: 'green' })
    assert.equal(soldOut.isError, true)
    assert.match(soldOut.content[0].text, /option "Green" is disabled/)
    const picked = textOf(await client.call('type', { ref: refOf(clicked, 'combobox "Color"'), text: 'blue' }))
    assert.match(picked, /- Page Title: Picked Blue/)
    // An editor of the page's own, empty, is a field to type into.
    const editor = picked.split('\n').filter((line) => line.startsWith('- textbox [ref=')).at(-1).match(/ref=(e\d+)/)[1]
    const edited = textOf(await client.call('type', { ref: editor, text: 'Hello editor' }))
    assert.match(edited, new RegExp(`- textbox (\\[active\\] )?\\[ref=${editor}\\]: Hello editor`))
    const deep = textOf(await client.call('type', { ref: refOf(picked, 'textbox "Shadow field"'), text: 'deep' }))
    assert.match(deep, /- textbox "Shadow field" (\[active\] )?\[ref=e\d+\]: deep/)
    const greeted = textOf(await client.call('type', { ref: refOf(picked, 'textbox "Name"'), text: 'Ada Lovelace', submit: true }))
    assert.match(greeted, /- Page Title: Greeted/)
    assert.match(greeted, /name=Ada\+Lovelace/)
    // Hover reveals content. Wheel input over a ref reaches the inner
    // list, while an untargeted wheel reaches the page at its centre.
    const wheel = textOf(await client.call('navigate', { url: `${base}/wheel` }))
    assert.doesNotMatch(wheel, /Hover choices/)
    const hovered = textOf(await client.call('hover', { ref: refOf(wheel, 'button "Menu"') }))
    assert.match(hovered, /Hover choices/)
    const rows = textOf(await client.call('scroll', { ref: refOf(hovered, 'list "Rows"'), distance: 120 }))
    assert.match(rows, /- Page Title: Rows 120/)
    // Left to itself, most of the box, not of the list in it.
    assert.match(textOf(await client.call('scroll', { ref: refOf(rows, 'list "Rows"') })), /- Page Title: Rows 200/)
    const wheelPage = await pageAt(`${base}/wheel`)
    assert.equal(await wheelPage.executeJavaScript('scrollY'), 0)
    textOf(await client.call('scroll', { distance: 200 }))
    assert.equal(await wheelPage.executeJavaScript('scrollY'), 200)
    // Sideways where nothing scrolls is no swipe back, as a person's is.
    const sideways = textOf(await client.call('scroll', { direction: 'left', distance: 1000 }))
    assert.match(sideways, /- Page URL: .*\/wheel\n/)
    // A select's form is sent by submitting it, not by Enter.
    const sized = textOf(await client.call('navigate', { url: `${base}/agent` }))
    const sent = textOf(await client.call('type', { ref: refOf(sized, 'combobox "Size"'), text: 'L', submit: true }))
    assert.match(sent, /- Page URL: .*\/page\/Greeted\?name=old&size=L&via=send/)
    // What a click asked the server for is waited for, though the page has
    // already shown that it is on its way, and so is where that leads.
    const asking = textOf(await client.call('navigate', { url: `${base}/agent` }))
    const delayed = textOf(await client.call('click', { ref: refOf(asking, 'button "Fetch"') }))
    assert.match(delayed, /: Fetched/)
    const later = textOf(await client.call('click', { ref: refOf(delayed, 'button "Go later"') }))
    assert.match(later, /- Page Title: Later/)
    // A page can't go full screen in an agent's tab, where it would hide Stop.
    const full = textOf(await client.call('navigate', { url: `${base}/agent` }))
    await client.call('click', { ref: refOf(full, 'button "Full screen"') })
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const fullPage = await pageAt(`${base}/agent`)
    assert.equal(await fullPage.executeJavaScript('Boolean(document.fullscreenElement)'), false)
    assert.equal(agentWindow.isFullScreen(), false)
    // An address that loads nothing (as a download doesn't) leaves the
    // page as it was, and says so, at once.
    const nowhere = Date.now()
    const stayed = textOf(await client.call('navigate', { url: `${base}/nothing` }))
    assert.ok(Date.now() - nowhere < 5000, 'no waiting for a load')
    assert.match(stayed, /^The page didn’t change/)
    assert.match(stayed, /- Page URL: .*\/agent\n/)
    // Navigate, then a key pressed on a field by ref; and refs not in the
    // latest snapshot.
    const reloaded = textOf(await client.call('navigate', { url: `${base}/agent` }))
    assert.match(reloaded, /Count: 0/)
    const oldButton = refOf(reloaded, 'button "Add one"')
    assert.notEqual(oldButton, refOf(stayed, 'button "Add one"'))
    await fullPage.executeJavaScript(`{
      const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Add one')
      button.replaceWith(button.cloneNode(true))
    }`)
    const refreshed = textOf(await client.call('snapshot'))
    assert.notEqual(refOf(refreshed, 'button "Add one"'), oldButton)
    assert.equal(refOf(refreshed, 'textbox "Name"'), refOf(reloaded, 'textbox "Name"'))
    assert.equal((await client.call('click', { ref: oldButton })).isError, true)
    // Text goes in the field named, but Enter not to where the page moves
    // focus as it does.
    await fullPage.executeJavaScript(`document.querySelector('[name=name]').addEventListener('input', () => document.querySelector('[name=via]').focus(), { once: true }), null`)
    const moved = await client.call('type', { ref: refOf(reloaded, 'textbox "Name"'), text: 'old', submit: true })
    assert.equal(moved.isError, true)
    assert.match(moved.content[0].text, /Enter wasn’t pressed/)
    const counted = textOf(await client.call('wait_for', { text: 'Count: 0' }))
    assert.match(counted, /Count: 0/)
    const pressed = textOf(await client.call('press', { ref: refOf(counted, 'textbox "Name"'), key: 'Enter' }))
    assert.match(pressed, /- Page URL: .*\/page\/Greeted\?name=old/)
    const stale = await client.call('click', { ref: 'e999' })
    assert.equal(stale.isError, true)
    assert.match(stale.content[0].text, /no e999/)
    // A screenshot of the page, as a PNG.
    const shot = await client.call('screenshot')
    assert.equal(shot.content[0].type, 'image')
    const png = Buffer.from(shot.content[0].data, 'base64')
    assert.equal(png.subarray(1, 4).toString(), 'PNG')
    assert.ok(png.readUInt32BE(16) > 100, 'the screenshot has a width')
    // Only web pages.
    const file = await client.call('navigate', { url: 'file:///etc/hosts' })
    assert.equal(file.isError, true)
    // Real AX values, including a card inside a closed shadow root.
    const checkout = textOf(await client.call('navigate', { url: `${base}/read` }))
    assert.match(checkout, /textbox "Code" \[value hidden\] \[ref=e\d+\]/)
    assert.match(checkout, /button "Pay" /)
    assert.match(checkout, /ada@example.com/)
    assert.match(checkout, /textbox "Box 2" \[value hidden\]/)
    assert.doesNotMatch(checkout, /hunter2secret|661234|•{3}|4111111111111111|987654|5555444433331111|4000056655665556|twofactorsecret|loginsecret|4321/)
    // A second tab, listed and picked.
    textOf(await client.call('open', { url: `${base}/page/Second` }))
    const listed = textOf(await client.call('tabs'))
    assert.equal(listed.split('\n').length, 2)
    assert.match(listed, /Second — .*\(current\)/)
    // A tab whose page asks before it closes stays, if the person says so.
    const keeping = textOf(await client.call('open', { url: `${base}/agent` }))
    const keptId = Number(keeping.match(/- Tab: (\d+)/)[1])
    await client.call('click', { ref: refOf(keeping, 'button "Keep me"') })
    const askSync = dialog.showMessageBoxSync
    const leaveAnswers = []
    try {
      dialog.showMessageBoxSync = () => { leaveAnswers.push('Stay'); return 1 }
      const kept = textOf(await client.call('tabs', { close: keptId }))
      assert.match(kept, new RegExp(`^Tab ${keptId} didn’t close`))
      assert.equal(kept.split('\n').length, 4)
      dialog.showMessageBoxSync = () => { leaveAnswers.push('Leave'); return 0 }
      const left = textOf(await client.call('tabs', { close: keptId }))
      assert.equal(left.split('\n').length, 2)
    } finally {
      dialog.showMessageBoxSync = askSync
    }
    assert.deepEqual(leaveAnswers, ['Stay', 'Leave'])

    // Cancel gives the person all its tabs, since sign-in can reuse an existing one.
    // The earlier HTTP sign-in test can leave a cached Basic credential for this server.
    await agentWindow.webContents.session.clearAuthCache()
    const canceled = client.call('request_login')
    const initialPrompt = await askedIn()
    await lit(agentWindow, 'navigate', `${base}/handoff/auth`)
    const both = await waitForActive(agentWindow, (tab) => tab.signIn && tab.prompt, 'the sign-in form alongside the handoff')
    assert.equal(both.prompt.site, base)
    assert.notEqual(both.prompt.id, initialPrompt.id)
    assert.equal(both.prompt.allow, false)
    assert.equal(await agentWindow.webContents.executeJavaScript(
      "['prompt', 'sign-in'].every(id => document.getElementById(id).offsetHeight > 0)"), true)
    await answerIn('block')
    assert.match((await canceled).content[0].text, /kept your tabs/)
    assert.match(textOf(await client.call('tabs')), /no tabs/)
    assert.equal((await state(agentWindow)).tabs.filter((tab) => tab.agent).length, 0)

    // Let in once, a harness isn't asked again.
    const again = agentClient()
    await again.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    textOf(await again.call('tabs'))
    assert.equal(agentQuestions.length, 1)
    // Closing its window while the person is asked to sign in lets it go.
    const already = new Set(litWindows())
    textOf(await again.call('open', { url: `${base}/page/Third` }))
    const closing = litWindows().find((each) => !already.has(each))
    again.call('request_login')
    await waitFor(async () => (await state(closing)).tabs[0].prompt, 'the request to sign in')
    await closeWindow(closing)
    assert.equal(await again.exited, 0)
    const cleanup = agentClient()
    await cleanup.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    // Finish validates the entire list before handing over any tabs.
    const open = async (page) => textOf(await cleanup.call('open', { url: base + page }))
    const idOf = (snapshot) => Number(snapshot.match(/- Tab: (\d+)/)[1])
    const resultId = idOf(await open('/page/Result'))
    const results = litWindows().find((each) => !before.has(each) && each !== agentWindow)
    const claimed = idOf(await open('/page/Claimed'))
    clickMenu('Split View', results)
    const split = await waitFor(async () => (await state(results)).split, 'the agent’s tab to enter Split View')
    const other = split.find((id) => id !== claimed)
    clickMenu('Split View', results)
    await waitFor(async () => (await state(results)).split === null, 'Split View to end')
    await lit(results, 'closeTab', other)
    const temporary = await open('/agent')
    textOf(await cleanup.call('click', { ref: refOf(temporary, 'button "Add one"') }))
    // A form it filled and sent holds nothing of the person's.
    const form = await open('/agent')
    textOf(await cleanup.call('type', { ref: refOf(form, 'textbox "Name"'), text: 'Ada', submit: true }))
    // The page can cancel submission. The selected option stays as a draft.
    const draftSize = await open('/agent?cancel-submit')
    const sizePage = await pageAt(base + '/agent?cancel-submit')
    await sizePage.executeJavaScript("document.querySelector('form').addEventListener('submit', event => event.preventDefault())")
    textOf(await cleanup.call('type', { ref: refOf(draftSize, 'combobox "Size"'), text: 'L', submit: true }))
    for (const args of [{ keep: [resultId, keptId] }, { keep: 'all' }, { keeps: [] }]) {
      assert.equal((await cleanup.call('finish', args)).isError, true)
    }
    assert.equal(textOf(await cleanup.call('tabs')).split('\n').length, 5)
    textOf(await cleanup.call('finish', { keep: [resultId] }))
    await waitFor(async () => (await state(results)).tabs.length === 3, 'only the result, claimed and edited tabs')
    assert.deepEqual((await state(results)).tabs.map((tab) => [tab.id, tab.agent]), [[resultId, null], [claimed, null], [idOf(draftSize), null]])
    assert.equal(await sizePage.executeJavaScript('document.querySelector("select[name=size]").value'), 'L')
    assert.equal((await cleanup.call('tabs', { select: resultId })).isError, true)
    await closeWindow(results)

    // A page can object quietly. After handoff, the same connection can
    // start again, and a normal disconnect leaves no blank window.
    const draft = await open('/agent?draft')
    const draftWindow = litWindows().find((each) => !before.has(each) && each !== agentWindow)
    textOf(await cleanup.call('click', { ref: refOf(draft, 'button "Keep me"') }))
    const draftPage = await pageAt(base + '/agent?draft')
    const objection = new Promise((resolve) => draftPage.once('will-prevent-unload', resolve))
    textOf(await cleanup.call('finish'))
    await objection
    assert.equal(draftPage.isDestroyed(), false)
    await closeWindow(draftWindow)
    // Turned off in Settings, its tabs all stay.
    await settings.executeJavaScript("window.lit.settings.set('closeAgentTabs', false)")
    await open('/page/Left')
    const left = litWindows().find((each) => !before.has(each) && each !== agentWindow)
    textOf(await cleanup.call('finish'))
    await sleep(500)
    assert.deepEqual((await state(left)).tabs.map((tab) => [tab.title, tab.agent]), [['Left', null]])
    await settings.executeJavaScript("window.lit.settings.set('closeAgentTabs', true)")
    await closeWindow(left)
    await open('/page/Temporary')
    const scratch = litWindows().find((each) => !before.has(each) && each !== agentWindow)
    cleanup.close()
    await waitFor(() => scratch.isDestroyed(), 'temporary window to close')

    // After the cancelled sign-in, it goes on in another window than the
    // one that became the person's.
    const earlier = new Set(litWindows())
    textOf(await client.call('open', { url: `${base}/page/Continued` }))
    assert.equal((await state(agentWindow)).agents.length, 0)
    await closeWindow(agentWindow)
    agentWindow = litWindows().find((each) => !earlier.has(each))
    textOf(await client.call('open', { url: `${base}/page/More` }))
    // Stop lets the agent go: its bridge ends, its tabs stay as plain ones,
    // and it is asked about again next time.
    await lit(agentWindow, 'stopAgents')
    assert.equal(await client.exited, 0)
    await waitFor(async () => (await state(agentWindow)).agents.length === 0, 'the agent’s mark to go')
    assert.equal((await state(agentWindow)).tabs.length, 2)
    const returning = agentClient()
    await returning.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    textOf(await returning.call('tabs'))
    assert.equal(agentQuestions.length, 2)

    // This test can also run alone, without the picker test above.
    if (!fs.existsSync(path.join(userData, 'profiles.json')) || JSON.parse(fs.readFileSync(path.join(userData, 'profiles.json'))).profiles.length === 1) {
      await settings.executeJavaScript("window.lit.settings.set('profilePicker', false)")
      clickMenu('New Profile…', win)
      await waitFor(() => JSON.parse(fs.readFileSync(path.join(userData, 'profiles.json'))).profiles.length === 2, 'a second profile')
    }
    const prior = new Set(litWindows())
    assert.match(textOf(await returning.call('profile')), /Personal/)
    assert.match(textOf(await returning.call('profile', { name: 'Profile 2' })), /Profile 2/)
    assert.deepEqual(agentQuestions.at(-1).buttons, ['Switch to Profile 2', 'Keep Personal'])
    textOf(await returning.call('open', { url: `${base}/agent` }))
    const switched = await waitFor(() => litWindows().find((each) => !prior.has(each)), 'a new profile window')
    assert.notEqual(switched.webContents.session, agentWindow.webContents.session)
    assert.match(textOf(await returning.call('profile', { pick: true })), /Personal/)
    assert.deepEqual(agentQuestions.at(-1).buttons, ['Switch to Personal', 'Keep Profile 2'])
    await closeWindow(switched)

    // Turning the setting off lets every agent go, and stops listening.
    await settings.executeJavaScript("window.lit.settings.set('allowAgents', false)")
    assert.equal(await returning.exited, 0)
    assert.equal(fs.existsSync(socket), false)

    // With no agent running and the socket off, revoke from Settings.
    await lit(win, 'openSettings')
    await settings.executeJavaScript("showSection('agents')")
    const grants = () => settings.executeJavaScript("document.querySelector('.agent-grants')?.innerText")
    await waitFor(async () => (await grants())?.includes('Disconnected'), 'remembered agent')
    assert.match(await grants(), /Claude Code · claude-code/)
    await settings.executeJavaScript("document.querySelector('.agent-grants button').click()")
    await waitFor(async () => (await grants())?.includes('No remembered agents.'), 'grant removed')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'agents.json'), 'utf8')), {})
  } finally {
    client.close()
    if (agentWindow) await closeWindow(agentWindow)
  }
})

test('an agent works hidden, or in the background of the person’s window, as Settings or the task says', async (win) => {
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  const set = (key, value) => settings.executeJavaScript(`window.lit.settings.set(${JSON.stringify(key)}, ${JSON.stringify(value)})`)
  await set('allowAgents', true)
  await set('agentPlace', 'hidden')
  await waitFor(() => fs.existsSync(path.join(userData, 'agent.sock')), 'Lit to listen')
  await visit(win, 'Mine')
  const mine = (await state(win)).activeId
  const before = new Set(litWindows())
  const fresh = () => litWindows().find((each) => !before.has(each))
  const menuItem = () => Menu.getApplicationMenu().getMenuItemById('showHiddenAgents')
  const hiddenAgents = async () => (await state(win)).hiddenAgents
  // What is done to windows, which src/quiet.js keeps off the screen.
  const did = []
  const { showInactive, hide } = BrowserWindow.prototype
  BrowserWindow.prototype.showInactive = function () { did.push(['show', this.id]) }
  BrowserWindow.prototype.hide = function () { did.push(['hide', this.id]) }
  const client = agentClient()
  const open = async (page, where) => textOf(await client.call('open', { url: base + page, ...(where && { where }) }))
  const idOf = (snapshot) => Number(snapshot.match(/- Tab: (\d+)/)[1])
  try {
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    assert.equal(menuItem().enabled, false)
    // Hidden, its pages still take input and draw, and other windows say so.
    const page = await open('/agent')
    const first = fresh()
    assert.deepEqual(did, [])
    assert.match(textOf(await client.call('click', { ref: refOf(page, 'button "Add one"') })), /Count: 1/)
    assert.equal((await client.call('screenshot')).content[0].type, 'image')
    await waitFor(async () => (await hiddenAgents()).length === 1, 'the person’s window to say so')
    assert.equal(await inToolbar(win, "document.getElementById('hidden-agents').innerText.replace(/\\s+/g, ' ').trim()"), 'Claude Code is hidden Show')
    assert.deepEqual((await state(first)).hiddenAgents, [], 'Its own window names it already')
    assert.equal(menuItem().enabled, true)
    // Links from other apps go to a window in sight.
    app.emit('open-url', { preventDefault() {} }, `${base}/page/External`)
    await waitFor(async () => (await state(win)).tabs.some((tab) => tab.url.endsWith('/External')), 'the link in the person’s window')
    // Signing in brings it out, and it goes again after.
    const login = client.call('request_login')
    await waitFor(async () => (await state(first)).tabs[0].prompt, 'the request to sign in')
    assert.deepEqual(did, [['show', first.id]])
    await first.webContents.executeJavaScript("document.getElementById('prompt-allow').click()")
    textOf(await login)
    assert.deepEqual(did.splice(0), [['show', first.id], ['hide', first.id]])
    // Done, it shows only if something is left in it.
    const resultId = idOf(await open('/page/Result'))
    textOf(await client.call('finish', { keep: [resultId] }))
    await waitFor(async () => (await state(first)).tabs.length === 1, 'only the result')
    assert.deepEqual(did.splice(0), [['show', first.id]])
    await waitFor(async () => (await hiddenAgents()).length === 0, 'the note to go')
    assert.equal(menuItem().enabled, false)
    await closeWindow(first)
    await open('/page/Passing')
    const passing = fresh()
    textOf(await client.call('finish'))
    await waitFor(() => passing.isDestroyed(), 'the empty window to close')
    assert.deepEqual(did, [])
    // Unless its page objects to closing.
    const draft = await open('/agent?draft')
    const kept = fresh()
    textOf(await client.call('click', { ref: refOf(draft, 'button "Keep me"') }))
    textOf(await client.call('finish'))
    await waitFor(() => did.length, 'the page that stayed to show')
    assert.deepEqual(did.splice(0), [['show', kept.id]])
    const draftPage = await pageAt(`${base}/agent?draft`)
    draftPage.once('will-prevent-unload', (event) => event.preventDefault())
    kept.destroy()

    // Left hidden once done, until the menu shows it.
    const quietly = idOf(await open('/page/Quiet'))
    const left = fresh()
    assert.match(textOf(await client.call('finish', { keep: [quietly], show: false })), /Show Hidden Agent Windows/)
    await waitFor(async () => (await hiddenAgents()).length === 0, 'no agent at work')
    assert.deepEqual(did, [])
    clickMenu('Show Hidden Agent Windows', win)
    assert.deepEqual(did.splice(0), [['show', left.id]])
    assert.equal(menuItem().enabled, false)
    await closeWindow(left)
    // With every tab kept, it comes out on the result.
    await set('closeAgentTabs', false)
    const answer = idOf(await open('/page/Answer'))
    await open('/page/Aside')
    const both = fresh()
    textOf(await client.call('finish', { keep: [answer] }))
    await waitFor(async () => (await state(both)).activeId === answer, 'the result on show')
    assert.equal((await state(both)).tabs.length, 2)
    assert.deepEqual(did.splice(0), [['show', both.id]])
    await closeWindow(both)
    // So does one in sight all along.
    const plain = idOf(await open('/page/Plain', 'window'))
    await open('/page/Aside')
    const seenAll = fresh()
    textOf(await client.call('finish', { keep: [plain] }))
    await waitFor(async () => (await state(seenAll)).activeId === plain, 'the result on show there')
    assert.deepEqual(did.splice(0), [['show', seenAll.id]])
    await set('closeAgentTabs', true)
    await closeWindow(seenAll)
    // One in sight hides once done, but not one the person asked to see.
    await set('agentDone', 'hide')
    const seen = idOf(await open('/page/Seen', 'window'))
    const shown = fresh()
    assert.deepEqual(did.splice(0), [['show', shown.id]])
    textOf(await client.call('finish', { keep: [seen] }))
    assert.deepEqual(did.splice(0), [['hide', shown.id]])
    await closeWindow(shown)
    const watched = idOf(await open('/page/Watched'))
    const watching = fresh()
    await waitFor(async () => (await hiddenAgents()).length === 1, 'the note again')
    await inToolbar(win, "document.getElementById('show-hidden-agents').click()")
    await waitFor(() => did.length, 'Show to show it')
    // Shown by the person, it stays, even if the agent says hidden again.
    await open('/page/Again', 'hidden')
    textOf(await client.call('finish', { keep: [watched] }))
    assert.deepEqual(did.splice(0), [['show', watching.id]])
    await closeWindow(watching)

    // In the person's window, in the background, popups too.
    const mineBefore = (await state(win)).tabs.length
    await lit(win, 'activateTab', mine)
    const beside = await open('/agent', 'existing')
    assert.equal(fresh(), undefined)
    assert.match(textOf(await client.call('click', { ref: refOf(beside, 'button "Add one"') })), /Count: 1/)
    const page2 = await pageAt(`${base}/agent`)
    await page2.executeJavaScript(`document.querySelector('button').onclick = () => window.open(${JSON.stringify(`${base}/page/Popup`)}); null`)
    const popup = textOf(await client.call('click', { ref: refOf(textOf(await client.call('snapshot')), 'button "Add one"') }))
    assert.match(popup, /A new tab opened/)
    const now = await state(win)
    assert.equal(now.activeId, mine)
    assert.deepEqual(now.agents, ['Claude Code'])
    assert.equal(now.tabs.filter((tab) => tab.agent).length, 2)
    textOf(await client.call('finish', { keep: [idOf(popup)] }))
    await waitFor(async () => (await state(win)).tabs.length === mineBefore + 1, 'only the result to stay')
    assert.equal((await state(win)).activeId, mine)
    assert.deepEqual(did, [])
    // Told to show it, the result comes on show.
    const wanted = idOf(await open('/page/Wanted', 'existing'))
    assert.equal((await state(win)).activeId, mine)
    textOf(await client.call('finish', { keep: [wanted], show: true }))
    await waitFor(async () => (await state(win)).activeId === wanted, 'the result on show')
    await lit(win, 'closeTab', wanted)
    // Stop there lets it go, its tabs and the window staying.
    await open('/page/Stopped', 'existing')
    await lit(win, 'stopAgents')
    assert.equal(await client.exited, 0)
    assert.equal((await state(win)).tabs.length, mineBefore + 2)
  } finally {
    Object.assign(BrowserWindow.prototype, { showInactive, hide })
    client.close()
    await set('closeAgentTabs', true)
    await set('agentPlace', 'window')
    await set('agentDone', 'show')
    await set('allowAgents', false)
    if (fresh()) await closeWindow(fresh())
  }
})

test('an agent goes back, forward and reloads in its tab, only on the web', async (win) => {
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript("window.lit.settings.set('allowAgents', true)")
  await waitFor(() => fs.existsSync(path.join(userData, 'agent.sock')), 'Lit to listen')
  const before = new Set(litWindows())
  const client = agentClient()
  const askSync = dialog.showMessageBoxSync
  let agentWindow = null
  try {
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    const go = async (where) => textOf(await client.call('navigate', { go: where }))
    const form = textOf(await client.call('open', { url: `${base}/agent` }))
    agentWindow = await waitFor(() => litWindows().find((each) => !before.has(each)), 'the agent’s window')
    const page = await pageAt(`${base}/agent`)
    textOf(await client.call('type', { ref: refOf(form, 'textbox "Name"'), text: 'Ada', submit: true }))
    assert.match(await go('back'), /- Page Title: Agent page/)
    assert.match(await go('forward'), /- Page Title: Greeted/)
    await go('back')
    // Within the page, at the same address: only its state tells them apart.
    await page.executeJavaScript(`
      onpopstate = (event) => { document.querySelector('h1').textContent = event.state ?? 'Results' }
      history.pushState('Detail', '')
    `)
    assert.match(await go('back'), /heading "Results"/)
    assert.match(await go('forward'), /heading "Detail"/)
    assert.match(await go('reload'), /heading "Agent page"/)

    // A page sent by a form isn't sent again.
    await page.executeJavaScript(`{
      const form = Object.assign(document.createElement('form'), { method: 'post', action: '/page/Posted' })
      document.body.append(form)
      form.submit()
    }`)
    await waitFor(() => page.getTitle() === 'Posted', 'the form to be sent')
    const posts = () => served.filter((each) => each === '/page/Posted').length
    assert.equal(posts(), 1)
    assert.match(await go('reload'), /^The page didn’t reload/)
    assert.equal(posts(), 1)

    // A page that asks before it is left stays, if the person says so.
    const asking = textOf(await client.call('navigate', { url: `${base}/agent` }))
    await client.call('click', { ref: refOf(asking, 'button "Keep me"') })
    dialog.showMessageBoxSync = () => 1
    assert.match(await go('back'), /^The page didn’t go back.*\n.*\n- Page URL: .*\/agent\n/)
    assert.match(await go('reload'), /^The page didn’t reload/)
    dialog.showMessageBoxSync = () => 0
    assert.match(await go('back'), /^- Tab: .*\n- Page URL: .*\/page\/Posted\n/)

    // One that can't load says so, and not that it stayed.
    await client.call('navigate', { url: `http://127.0.0.1:${closedPort}/` })
    assert.match(await go('reload'), /^- Tab: .*\n- Page URL: .*\n- Page Title: .*\n- Error: /)
    assert.match(await go('back'), /^- Tab: .*\n- Page URL: .*\/page\/Posted\n/)

    // Off the web, where only the person can have taken the tab, is refused.
    await page.loadURL('data:text/html,secret')
    for (const where of ['back', 'reload']) assert.equal((await client.call('navigate', { go: where })).isError, true)
    page.navigationHistory.goBack()
    await waitFor(() => page.getURL() === `${base}/page/Posted`, 'the page before')
    const refused = await client.call('navigate', { go: 'forward' })
    assert.equal(refused.isError, true)
    assert.match(refused.content[0].text, /only go to, or reload, web pages/)
    assert.equal(page.getURL(), `${base}/page/Posted`)
    assert.equal((await state(agentWindow)).tabs.length, 1)
  } finally {
    dialog.showMessageBoxSync = askSync
    client.close()
    await settings.executeJavaScript("window.lit.settings.set('allowAgents', false)")
    if (agentWindow) await closeWindow(agentWindow)
  }
})

test('an agent fills several fields of a page in one call', async (win) => {
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript("window.lit.settings.set('allowAgents', true)")
  await waitFor(() => fs.existsSync(path.join(userData, 'agent.sock')), 'Lit to listen')
  await lit(win, 'closePopup').catch(() => {})
  const before = new Set(litWindows())
  const client = agentClient()
  try {
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    const opened = textOf(await client.call('open', { url: `${base}/fill` }))
    const page = await pageAt(`${base}/fill`)
    const field = (name, text, role = 'textbox') => ({ ref: refOf(opened, `${role} "${name}"`), text })
    const values = () => page.executeJavaScript(`Object.fromEntries([...document.querySelectorAll('input[name], textarea, select')].map((each) => [each.name || each.id, each.value]))`)

    // A secret's field keeps the whole call from filling anything.
    for (const name of ['Password', 'API key']) {
      const refused = await client.call('fill', { fields: [field('Name', 'Ada'), field(name, 'dummy')] })
      assert.equal(refused.isError, true)
      assert.match(refused.content[0].text, /password, code, card or other secret.*Filled 0 of 2\.$/)
    }
    assert.equal((await values()).name, 'old')

    // Every kind of field, in one call and one snapshot, and nothing sent:
    // City can be picked only once Country is.
    const ref = (name) => opened.split('\n').find((line) => line.includes(`"${name}"`)).match(/ref=(e\d+)/)[1]
    const filled = textOf(await client.call('fill', { fields: [
      field('Name', 'Ada'), field('Email', 'ada@example.com'), field('Phone', '0912345678'),
      { ref: ref('Guests'), text: '3' }, { ref: ref('Arrival'), text: '2027-01-31' },
      field('Country', 'taiwan', 'combobox'), field('City', 'Taipei', 'combobox'), field('Notes', 'Two lines\nhere'), field('Shadow field', 'deep'),
    ] }))
    assert.deepEqual(await values(), { name: 'Ada', email: 'ada@example.com', phone: '0912-345-678', guests: '3', arrival: '2027-01-31', country: 'TW', city: 'Taipei', notes: 'Two lines\nhere', apiKey: '' })
    assert.match(filled, /"Shadow field".*: deep/)
    assert.equal(filled.match(/- Page Snapshot:/g).length, 1)
    assert.equal(await page.executeJavaScript('window.heard'), 'Ada')
    assert.equal(await page.executeJavaScript('window.sent'), undefined)

    // It stops at a field that gives its focus away, or won't keep the
    // text, and no other field gets it.
    for (const [name, why] of [['Redirect', 'wouldn’t take focus'], ['Reject', 'didn’t keep the text']]) {
      const now = textOf(await client.call('snapshot'))
      const stop = { ref: refOf(now, `textbox "${name}"`), text: 'wrong' }
      const email = { ref: refOf(now, 'textbox "Email"'), text: `${name}@example.com` }
      const notes = { ref: refOf(now, 'textbox "Notes"'), text: 'too far' }
      const stopped = await client.call('fill', { fields: [email, stop, notes] })
      assert.equal(stopped.isError, true)
      assert.match(stopped.content[0].text, new RegExp(`^Stopped at ${stop.ref}: .*${why}.* Filled 1 of 3: ${email.ref}, left as filled\\.$`))
      const { name: kept, email: sent, notes: untouched } = await values()
      assert.deepEqual([kept, sent, untouched], ['Ada', `${name}@example.com`, 'Two lines\nhere'])
    }

    // One call against one for each field.
    const now = textOf(await client.call('snapshot'))
    const timed = ['Name', 'Email', 'Phone', 'Notes', 'Shadow field'].map((name) => ({ ref: refOf(now, `textbox "${name}"`), text: 'again' }))
    let start = realNow()
    textOf(await client.call('fill', { fields: timed }))
    const together = realNow() - start
    start = realNow()
    for (const each of timed) textOf(await client.call('type', each))
    const apart = realNow() - start
    console.log(`  five fields: fill ${together}ms, type ${apart}ms`)
    assert.ok(together < apart, `fill took ${together}ms, type ${apart}ms`)

    // A page that leaves as it is filled stops it.
    const leaving = textOf(await client.call('snapshot'))
    const left = await client.call('fill', { fields: ['Leave', 'Name'].map((name) => ({ ref: refOf(leaving, `textbox "${name}"`), text: 'x' })) })
    assert.equal(left.isError, true)
    assert.match(left.content[0].text, /^Stopped at e\d+: The page changed/)
  } finally {
    await settings.executeJavaScript("window.lit.settings.set('allowAgents', false)")
    client.close()
    for (const each of litWindows()) if (!before.has(each)) await closeWindow(each)
  }
})

test('the agent sidebar chats with an agent on the Mac, which can browse beside it', async (win) => {
  await visit(win, 'Context')
  // The width of the page on show.
  const pageWidth = async () => (await pageAt((await activeTab(win)).url)).executeJavaScript('innerWidth')
  const fullWidth = await pageWidth()
  clickMenu('Show Agent Sidebar', win)
  const chat = await pageAt(new URL('../src/chat.html', `file://${__filename}`).href)
  const chatState = () => chat.executeJavaScript('state')
  await waitFor(async () => (await chatState())?.agents.every((agent) => agent.installed !== null), 'the agents to be looked for')
  assert.equal((await state(win)).chatOpen, true)
  // The pages make room for it.
  await waitFor(async () => (await pageWidth()) < fullWidth - 300, 'the page to make room')
  let shown = await chatState()
  assert.equal(shown.agent, 'claude')
  assert.deepEqual(shown.agents.map(({ id, installed, signedIn }) => [id, installed, signedIn]), [['claude', true, true], ['codex', true, false]])
  assert.deepEqual(shown.page, { active: true, pageId: shown.page.pageId, title: 'Context', url: `${base}/page/Context` })
  assert.equal(shown.browsing, true)
  assert.equal(await chat.executeJavaScript("document.getElementById('setup').hidden"), true)

  const runs = () => fs.readFileSync(agentRuns, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const reply = () => waitFor(async () => {
    const now = await chatState()
    return !now.running && now.messages.at(-1)?.role === 'agent' && now
  }, 'the reply')
  // A suggestion about the page fills in the message field and adds the
  // page, sending nothing; the chip under the field takes it out again.
  const pressed = () => chat.executeJavaScript("String(!!document.querySelector('.page-chip'))")
  await chat.executeJavaScript("[...document.querySelectorAll('.idea')].find((idea) => /this page/.test(idea.textContent)).click()")
  assert.match(await chat.executeJavaScript("document.getElementById('input').value"), /this page/)
  await waitFor(async () => (await pressed()) === 'true', 'the page to be added')
  await chat.executeJavaScript("document.querySelector('.page-chip button').click()")
  await waitFor(async () => (await pressed()) === 'false', 'the page to be left out')
  assert.equal(fs.existsSync(agentRuns), false, 'Nothing sent')

  // A message, typed and sent with the page added, which goes with it (and
  // only it), its text too. The reply streams in, drawn as Markdown.
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await waitFor(async () => (await pressed()) === 'true', 'the page to be added')
  await chat.executeJavaScript(`
    document.getElementById('input').value = 'Hello there'
    document.getElementById('composer').requestSubmit()
  `)
  shown = await reply()
  assert.equal(await chat.executeJavaScript('input.value'), '', 'An accepted message clears the draft')
  assert.equal(await pressed(), 'false', 'Sent with the message, then off')
  assert.deepEqual(shown.messages.at(-2).pages[0], { title: 'Context', url: `${base}/page/Context`, quote: null })
  assert.deepEqual(shown.messages.at(-1).parts.map((part) => part.text), ['You said: **Hello there**'])
  assert.equal(await chat.executeJavaScript("document.querySelector('.message.is-agent strong')?.textContent"), 'Hello there')
  // Markdown as agents write it, indented headings too.
  assert.deepEqual(await chat.executeJavaScript("[...markdown('  ## Details\\nMore').children].map((node) => node.tagName)"), ['H4', 'P'])
  assert.equal(await chat.executeJavaScript("document.querySelector('.message.is-user .sent-page')?.textContent"), 'With “Context”')
  let [run] = runs()
  assert.equal(run.name, 'claude')
  assert.match(run.prompt, /^Hello there\n\nIn Lit,[^]*“Context” <http:\/\/127\.0\.0\.1:\d+\/page\/Context>, its text as they see it, .*\n\n<page>\nneedle, needle and needle\n<\/page>$/)
  assert.equal(run.cwd, fs.realpathSync(os.homedir()))
  assert.ok(!run.args.includes('--resume'))
  assert.ok(run.args.includes('--mcp-config'))

  // Asked to, it browses: its tab opens in this window, marked as its own
  // while it works, and cleaned up once it has answered.
  await chat.executeJavaScript(`window.lit.chatAsk(${JSON.stringify(`browse ${base}/page/Browsed`)}, state.agent, state.model.id)`)
  await waitFor(async () => (await state(win)).tabs.some((tab) => tab.agent === 'Claude Code' && tab.url.endsWith('/page/Browsed')), 'the agent’s tab here')
  const site = new URL(base).host
  await waitFor(async () => await chat.executeJavaScript("list.querySelector('.steps .step-name')?.textContent") === `Opening ${site}`, 'live browser progress')
  // The window is still the person's: a link from another app opens in it.
  const external = `${base}/page/Elsewhere`
  app.emit('open-url', { preventDefault() {} }, external)
  await waitFor(async () => (await state(win)).tabs.some((tab) => tab.url === external), 'the link in this window')
  shown = await reply()
  const parts = shown.messages.at(-1).parts
  assert.equal(await chat.executeJavaScript("list.querySelector('.steps .step-name').textContent"), 'Opened ' + site)
  assert.deepEqual(parts.map((part) => [part.kind, part.label ?? part.text, part.state ?? null]), [['tool', 'Opened ' + site, 'done'], ['text', 'Opened Browsed', null]])
  assert.equal(shown.messages.at(-1).error, null)
  await waitFor(async () => (await state(win)).agents.length === 0, 'the agent to go')
  const tabs = await waitFor(async () => {
    const { tabs } = await state(win)
    return tabs.length === 2 && tabs
  }, 'the temporary tab to close')
  assert.ok(tabs.every((tab) => tab.agent === null && !tab.url.endsWith('/page/Browsed')))
  assert.ok(tabs.some((tab) => tab.url === external))
  // It went on with the same session.
  run = runs()[1]
  assert.equal(run.prompt, `browse ${base}/page/Browsed`, 'No page unless added')
  assert.deepEqual(run.args.slice(run.args.indexOf('--resume'), run.args.indexOf('--resume') + 2), ['--resume', `session-${runs()[0].pid}`])

  // Finishing closes even its tab on show and leaves the sidebar available.
  const finish = async (page) => {
    await chat.executeJavaScript(`window.lit.chatAsk(${JSON.stringify(`finish ${base}/page/${page}`)}, state.agent, state.model.id)`)
    await waitFor(async () => (await state(win)).tabs.some((tab) => tab.agent && tab.url.endsWith(page)), 'the agent’s tab here')
  }
  await finish('Scratch')
  await reply()
  await waitFor(async () => (await state(win)).tabs.length === 2, 'the finished tab to close')
  assert.ok((await state(win)).tabs.every((tab) => !tab.url.endsWith('Scratch')))
  await finish('Alone')
  for (const tab of tabs) await lit(win, 'closeTab', tab.id)
  await reply()
  await waitFor(async () => (await state(win)).agents.length === 0, 'the agent to go')
  assert.equal(win.isDestroyed(), false)
  await waitFor(async () => {
    const { tabs } = await state(win)
    return tabs.length === 1 && !tabs[0].agent && !tabs[0].started
  }, 'a new tab to replace the last temporary tab')
  await visit(win, 'After cleanup')

  // Stop ends a run that is still going.
  // Send again before the running state reaches the sidebar. Main refuses
  // the follow-up, leaving it in the field for after the reply.
  await chat.executeJavaScript(`
    input.value = 'wait'
    document.getElementById('composer').requestSubmit()
    input.value = 'Follow up'
    document.getElementById('composer').requestSubmit()
  `)
  await waitFor(async () => runs().length === 5, 'the run to start')
  assert.equal((await chatState()).running, true)
  assert.equal(await chat.executeJavaScript('input.value'), 'Follow up')
  await waitFor(() => chat.executeJavaScript("document.querySelector('.plan summary')?.textContent === 'Plan · 1 of 2 done'"), 'the updated plan')
  assert.equal(await chat.executeJavaScript("document.querySelectorAll('.plan').length"), 1)
  assert.equal(await chat.executeJavaScript("document.querySelector('.plan [aria-current]').lastChild.textContent"), 'Test <code>')
  await chat.executeJavaScript("document.querySelector('.plan summary').click()")
  // Browsing turned off, a run going on can't browse from then on.
  const waiting = runs().at(-1)
  const door = JSON.parse(waiting.args[waiting.args.indexOf('--mcp-config') + 1]).mcpServers.lit.env.LIT_AGENT_SOCKET
  assert.equal(fs.existsSync(door), true)
  await lit(win, 'openSettings')
  const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
  await settings.executeJavaScript("window.lit.settings.set('chatBrowsing', false)")
  await waitFor(() => !fs.existsSync(door), 'the run’s socket to close')
  await settings.executeJavaScript("window.lit.settings.set('chatBrowsing', true)")
  await lit(win, 'closePopup').catch(() => {})
  await chat.executeJavaScript('window.lit.chatStop()')
  shown = await reply()
  assert.equal(shown.messages.at(-1).stopped, true)
  assert.equal(await chat.executeJavaScript("document.querySelector('.plan').open"), false)
  assert.equal(await chat.executeJavaScript("document.querySelector('.plan [aria-current]')"), null)
  assert.equal(await chat.executeJavaScript("document.querySelector('.plan summary').textContent"), 'Plan · 1 of 2 done')
  assert.equal(shown.messages.at(-1).error, null)
  await waitFor(() => { try { process.kill(waiting.pid, 0); return false } catch { return true } }, 'the stopped run to end')

  // Codex isn't signed in: the sidebar offers to, in Terminal.
  // Selecting another agent and hitting Enter in the same frame must
  // never send a draft meant for Claude to Codex.
  await chat.executeJavaScript(`
    window.lit.chatChoose('codex')
    document.getElementById('composer').requestSubmit()
  `)
  await waitFor(async () => (await chatState()).agent === 'codex' && !(await chatState()).checking, 'Codex to be chosen')
  assert.equal(await chat.executeJavaScript("document.getElementById('setup-title').textContent"), 'Sign in to Codex')
  assert.equal(await chat.executeJavaScript('input.value'), 'Follow up')
  assert.deepEqual((await chatState()).tasks, [])
  assert.equal((await chatState()).messages.length, 0, 'Each agent has its own conversation')
  await chat.executeJavaScript("document.getElementById('set-up').click()")
  await waitFor(() => openedFiles.length === 1, 'Terminal to be opened')
  assert.equal(path.basename(openedFiles[0]), 'Set up Codex.command')
  // It signs in to the Codex Lit found, installing nothing.
  const script = fs.readFileSync(openedFiles[0], 'utf8')
  assert.ok(script.includes(`\nagent='${path.join(fakeBin, 'codex')}'\n`))
  assert.match(script, /\nif ! "\$agent" login; then /)
  // New windows start with the agent chosen last.
  await waitFor(() => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).chatAgent === 'codex', 'the choice to be saved')
  await chat.executeJavaScript("window.lit.chatChoose('claude')")
  assert.equal((await waitFor(async () => (await chatState()).agent === 'claude' && chatState(), 'Claude Code again')).messages.length, 10)

  // New keeps the task and takes the draft along; a message for the task
  // left is refused.
  assert.equal(await chat.executeJavaScript('input.value'), 'Follow up')
  const first = (await chatState()).task
  const ui = (code) => chat.executeJavaScript(code)
  assert.equal(await ui("api.chatReset(); api.chatAsk('stale', state.agent, state.model.id, null, state.task)"), false)
  await waitFor(async () => (await chatState()).task !== first, 'a fresh task')
  assert.equal(await ui('input.value'), 'Follow up')
  // The new one runs on its own, going on while the first is on show again,
  // and each has its draft.
  await ui("input.value = 'wait'; document.getElementById('composer').requestSubmit()")
  await waitFor(async () => runs().length === 6 && (await chatState()).running, 'another independent run')
  assert.ok(!runs().at(-1).args.includes('--resume'))
  await ui("input.value = 'Later'; historyButton.click(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); document.activeElement.click()")
  await waitFor(async () => (await chatState()).task === first, 'the earlier task')
  assert.equal(await ui('input.value'), '')
  assert.equal((await chatState()).running, false)
  assert.equal(await ui("whoButton.classList.contains('is-running')"), false, 'The head is the task on show’s')
  assert.equal(await ui("historyButton.classList.contains('has-update')"), true)
  await ui("historyPanel.hidden && historyButton.click(); document.querySelectorAll('.task-open')[0].click()")
  await waitFor(async () => (await ui('input.value')) === 'Later', 'its draft')
  await ui("historyButton.click(); document.querySelectorAll('.task-open')[1].click()")
  await waitFor(async () => (await chatState()).task === first, 'the earlier task again')
  // Stopped from the list, it can then be cleared, but not by a double-click.
  // Focus stays on the other row's Clear meanwhile.
  await ui("historyButton.click(); document.querySelectorAll('.task-action')[1].focus(); historyPanel.querySelector('.stop').click()")
  await waitFor(async () => !(await chatState()).tasks[0].running, 'the background task to stop')
  assert.equal((await chatState()).tasks[0].unseen, false)
  assert.equal(await ui("document.activeElement === document.querySelectorAll('.task-action')[1]"), true)
  await ui("historyPanel.querySelector('.task-action').dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }))")
  assert.equal((await chatState()).tasks.length, 2)
  await ui("historyPanel.querySelector('.task-action').click()")
  await waitFor(async () => (await chatState()).tasks.length === 1, 'only the first task left')
  await ui("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))")
  assert.equal(await ui('historyPanel.hidden && document.activeElement === historyButton'), true)
  // The first goes on with its own session.
  await ui("input.value = 'Follow up'; document.getElementById('composer').requestSubmit()")
  await waitFor(async () => runs().length === 7 && !(await chatState()).running && (await chatState()).messages.length === 12, 'the resumed reply')
  assert.ok(runs().at(-1).args.includes(`session-${runs()[0].pid}`))
  // New can restore an unsent draft. Never mix it with another draft's page.
  await ui("api.chatReset()")
  await waitFor(async () => (await chatState()).task !== first, 'a blank task')
  await ui("input.value = 'Parked'; api.chatOpenTask(state.tasks[0].id)")
  await waitFor(async () => (await chatState()).task === first, 'the first task')
  await ui("input.value = 'With page'; api.chatAttach(state.page.pageId, state.page.url, false)")
  await waitFor(async () => (await chatState()).attached.length, 'the draft page')
  await ui("document.getElementById('reset').click()")
  await waitFor(async () => (await ui('input.value')) === 'Parked', 'the parked draft')
  await waitFor(async () => (await chatState()).attached.length === 0, 'the unrelated page to be detached')
  await ui("input.value = ''; api.chatOpenTask(state.tasks[0].id)")
  await waitFor(async () => (await ui('input.value')) === 'With page', 'the other draft')
  // Cleared while on show, its draft and the page added go with it.
  await ui("input.value = 'Gone'; api.chatAttach(state.page.pageId, state.page.url, false)")
  await waitFor(async () => (await chatState()).attached.length, 'the page to be added')
  await ui("historyButton.click(); historyPanel.querySelector('.task-action').click()")
  await waitFor(async () => (await chatState()).tasks.length === 0, 'it to be cleared')
  assert.equal(await ui('input.value'), '')
  assert.equal((await chatState()).attached.length, 0)

  // Closing it gives the pages their room back.
  await chat.executeJavaScript('window.lit.chatClose()')
  await waitFor(async () => (await state(win)).chatOpen === false, 'the sidebar to close')
  await waitFor(async () => (await pageWidth()) === fullWidth, 'the page to take its room back')
})

test('the agent sidebar reads the page you’re on: its text and fields, or what you selected', async (win) => {
  await lit(win, 'navigate', `${base}/read`)
  const tab = await waitForActive(win, loaded('Read me'), 'the page to load')
  const page = await pageAt(tab.url)
  // Typed by hand, and a size picked.
  await page.executeJavaScript("document.getElementById('note').focus()")
  page.insertText('Typed by hand')
  await page.executeJavaScript("document.getElementById('size').value = 'L'")
  clickMenu('Show Agent Sidebar', win)
  const chat = await pageAt(new URL('../src/chat.html', `file://${__filename}`).href)
  const chatState = () => chat.executeJavaScript('state')
  await waitFor(async () => (await chatState())?.agents.every((agent) => agent.installed !== null) && (await chatState()).page, 'the sidebar')
  const before = fs.existsSync(agentRuns) ? fs.readFileSync(agentRuns, 'utf8').trim().split('\n').length : 0
  const lastRun = () => {
    const lines = fs.existsSync(agentRuns) ? fs.readFileSync(agentRuns, 'utf8').trim().split('\n') : []
    return lines.length > before && JSON.parse(lines.at(-1))
  }
  const attached = (check, what) => waitFor(async () => { const now = await chatState(); return check(now.attached[0] ?? null) && now }, what)
  let runs = 0
  // Sends `text` as the person does, or by `code` in the sidebar.
  const send = async (text, code = `input.value = ${JSON.stringify(text)}; document.getElementById('composer').requestSubmit()`) => {
    await chat.executeJavaScript(code)
    runs++
    const run = await waitFor(() => { const run = lastRun(); return run && fs.readFileSync(agentRuns, 'utf8').trim().split('\n').length === before + runs && run }, 'the run')
    await waitFor(async () => !(await chatState()).running, 'the reply')
    return run
  }

  // Nothing selected: the paperclip adds the page's text, read as it goes,
  // what is typed in its fields too; never what is hidden or secret.
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it && it.quote === null, 'the page to be added')
  assert.equal(await chat.executeJavaScript("document.querySelector('.page-title').textContent"), 'Read me')
  let run = await send('What is this?')
  assert.match(run.prompt, /<page>\nRelease notes\n\nThe old flag is gone\.\n\nComment Pay\s+Card number CVV Security code[^]*\n\nIn its fields:\nComment: Typed by hand\nSize: L\nShadow note: Shadow draft\nEmail: ada@example.com\n<\/page>$/)
  for (const secret of ['hunter2secret', '4111111111111111', '987654', 'twofactorsecret', 'loginsecret', '661234', 'Box 2', 'Hidden words', 'ghostvalue', 'faintvalue', '5555444433331111', ': 321', '4321', 'awayvalue', 'tinyvalue']) assert.ok(!run.prompt.includes(secret), `Not ${secret}`)
  assert.equal(await chat.executeJavaScript("document.querySelector('.message.is-user:nth-last-child(2) .sent-page').textContent"), 'With “Read me”')

  // Text selected: the paperclip adds that, shown as an excerpt.
  await page.executeJavaScript("document.activeElement.blur(); getSelection().selectAllChildren(document.getElementById('pick')); null")
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it?.quote === 'The old flag is gone.', 'the selection to be added')
  assert.equal(await chat.executeJavaScript("document.querySelector('.page-title').textContent"), '“The old flag is gone.”')
  run = await send('Explain')
  assert.match(run.prompt, /^Explain\n\nIn Lit,[^]*“Read me” <[^>]+>, the text they selected on it:\n\n<selection>\nThe old flag is gone\.\n<\/selection>$/)
  assert.equal(await chat.executeJavaScript("document.querySelector('.message.is-user:nth-last-child(2) .sent-page').textContent"), 'With text selected on “Read me”')
  // Selected in a text field.
  await page.executeJavaScript("const note = document.getElementById('note'); note.focus(); note.setSelectionRange(0, 5); null")
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it?.quote === 'Typed', 'the field’s selection to be added')
  // In an email field, which has no selection offsets.
  await chat.executeJavaScript("chips.firstElementChild?.lastElementChild.click()")
  await attached((it) => it === null, 'it to be taken out')
  await page.executeJavaScript("{ const email = document.getElementById('email'); email.focus(); email.select() } null")
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it?.quote === 'ada@example.com', 'the email field’s selection to be added')
  // In a card's field inside a closed shadow root, which can't be checked:
  // not that, but the page.
  await chat.executeJavaScript("chips.firstElementChild?.lastElementChild.click()")
  await attached((it) => it === null, 'it to be taken out')
  await page.executeJavaScript('closedCard.focus(); closedCard.select(); String(getSelection())').then((selected) => assert.equal(selected, '4000056655665556', 'Chromium’s selection has it'))
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it && it.quote === null, 'the page, not the closed field’s selection')
  // In a field the person can't see, which the page selected itself: the page.
  await chat.executeJavaScript("chips.firstElementChild?.lastElementChild.click()")
  await attached((it) => it === null, 'it to be taken out')
  await page.executeJavaScript("{ const faint = document.querySelector('[aria-label=Faint]'); faint.focus(); faint.select() } null")
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it && it.quote === null, 'the page, not the hidden field’s selection')
  await chat.executeJavaScript("chips.firstElementChild?.lastElementChild.click()")
  await attached((it) => it === null, 'it to be taken out')

  // The page's right-click menu asks, opening the sidebar: about the
  // selection, read again from the frame it is in, or else the page.
  await chat.executeJavaScript('window.lit.chatClose()')
  await waitFor(async () => (await state(win)).chatOpen === false, 'the sidebar to close')
  const buildFromTemplate = Menu.buildFromTemplate
  let template = null
  Menu.buildFromTemplate = (items) => { template = items; return { popup() {} } }
  const rightClick = (params) => {
    template = null
    page.emit('context-menu', { preventDefault() {} }, { pageURL: tab.url, x: 1, y: 1, editFlags: {}, mediaType: 'none', selectionText: '', frame: page.mainFrame, ...params })
    return template.find((item) => item.label?.startsWith('Ask Claude Code'))
  }
  try {
    const frame = page.mainFrame.frames[0]
    await waitFor(() => frame.url === 'about:srcdoc', 'the frame')
    await frame.executeJavaScript("getSelection().selectAllChildren(document.getElementById('inner')); null")
    // Chromium's copy, cut short, gives way to the frame's own.
    const item = rightClick({ selectionText: 'Inside', frame })
    assert.equal(item.label, 'Ask Claude Code About “Inside”')
    item.click()
    await attached((it) => it?.quote === 'Inside the frame', 'the frame’s selection to be added')
    assert.equal((await state(win)).chatOpen, true)
    // A selection the page changed from what the menu quoted: nothing.
    await chat.executeJavaScript('chips.firstElementChild?.lastElementChild.click()')
    await attached((it) => it === null, 'it to be taken out')
    rightClick({ selectionText: 'Something else', frame }).click()
    await sleep(500)
    assert.equal((await chatState()).attached.length, 0, 'Nothing but what the menu quoted')
    rightClick({}).click()
    await attached((it) => it && it.quote === null, 'the page to be added')
    // The page moved on while its menu was open: Ask adds nothing.
    await chat.executeJavaScript('chips.firstElementChild?.lastElementChild.click()')
    await attached((it) => it === null, 'it to be taken out')
    const stale = rightClick({})
    await page.executeJavaScript("history.pushState({}, '', '/read?moved'); null")
    await waitFor(() => page.getURL().endsWith('?moved'), 'the page to move')
    stale.click()
    await sleep(500)
    assert.equal((await chatState()).attached.length, 0, 'Nothing from a page the menu wasn’t on')
    await page.executeJavaScript("history.replaceState({}, '', '/read'); null")
    await waitFor(async () => (await activeTab(win)).url === tab.url, 'the page back')
    // A card's number, selected, never goes, though Chromium's copy has
    // it, whether the site marks the field as a card's or only labels it
    // so; nor does the page in its place.
    for (const field of ['[aria-label=Card]', '#plain-card']) {
      await chat.executeJavaScript('chips.firstElementChild?.lastElementChild.click()')
      await attached((it) => it === null, 'it to be taken out')
      await page.executeJavaScript(`{ const card = document.querySelector('${field}'); card.focus(); card.select() } null`)
      rightClick({ selectionText: await page.executeJavaScript(`document.querySelector('${field}').value`), isEditable: true }).click()
      await sleep(500)
      assert.equal((await chatState()).attached.length, 0, `Nothing from ${field}`)
    }
  } finally {
    Menu.buildFromTemplate = buildFromTemplate
  }
  // So does View › Ask Agent About This Page, with what is selected.
  await page.executeJavaScript("document.activeElement.blur(); getSelection().selectAllChildren(document.getElementById('pick')); null")
  clickMenu('Ask Agent About This Page', win)
  await attached((it) => it?.quote === 'The old flag is gone.', 'the selection from the View menu')
  assert.equal(await chat.executeJavaScript("window.lit.chatAsk('Stale chip', state.agent, state.model.id, [state.attached[0].id - 1])"), false)
  // Sent before the sidebar showed it (no chip's id), it doesn't go, and
  // stays added for the next message.
  run = await send('Not shown yet', "window.lit.chatAsk('Not shown yet', state.agent, state.model.id, null)")
  assert.equal(run.prompt, 'Not shown yet')
  assert.equal((await chatState()).attached[0]?.quote, 'The old flag is gone.')
  // Another tab at the same address has a different document.
  const firstPage = (await chatState()).page.pageId
  const first = (await state(win)).activeId
  await lit(win, 'newTab')
  await lit(win, 'navigate', `${base}/read`)
  await waitForActive(win, (now) => now.id !== first && loaded('Read me')(now), 'the second tab')
  await waitFor(async () => (await chatState()).pages.length === 2, 'both pages')
  assert.equal((await chatState()).attached[0].quote, 'The old flag is gone.')
  await chat.executeJavaScript("attach.click(); findPage.value = 'missing'; findPage.dispatchEvent(new Event('input'))")
  assert.equal(await chat.executeJavaScript('results.textContent'), 'No matching pages')
  await chat.executeJavaScript("findPage.value = '/READ'; findPage.dispatchEvent(new Event('input')); findPage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))")
  await waitFor(async () => (await chatState()).attached.length === 2, 'two chips')
  await chat.executeJavaScript("document.getElementById('done').click(); chips.lastElementChild.querySelector('button').click()")
  await waitFor(async () => (await chatState()).attached.length === 1, 'one removed')
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await waitFor(async () => (await chatState()).attached.length === 2, 'both added')
  run = await send('Compare')
  assert.match(run.prompt, /1\. “Read me”[^]*<selection>\nThe old flag is gone.[^]*2\. “Read me”[^]*<page>\nRelease notes/)
  assert.ok(!run.prompt.includes('Typed by hand'))
  assert.equal((await chatState()).attached.length, 0)
  await lit(win, 'activateTab', first, false)
  await waitFor(async () => (await state(win)).activeId === first, 'the first tab again')
  await waitFor(async () => (await chatState()).page?.pageId === firstPage, 'the first document again')
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it !== null, 'it to be added again')
  // Loaded again, the page may hold other things: it is no longer added.
  page.reload()
  await attached((it) => it === null, 'it to be dropped on reload')
  await waitForActive(win, loaded('Read me'), 'the page to load again')
  await waitFor(() => chat.executeJavaScript(`state.page?.url === ${JSON.stringify(tab.url)}`), 'the sidebar to show the page')
  await chat.executeJavaScript("attach.click(); results.firstElementChild.click(); document.getElementById('done').click()")
  await attached((it) => it !== null, 'it to be added once more')
  await visit(win, 'Elsewhere')
  await attached((it) => it === null, 'it to be dropped')
  run = await send('And now?')
  assert.equal(run.prompt, 'And now?')
})

test('the agent sidebar’s model picker sets the model each agent answers with', async (win) => {
  clickMenu('Show Agent Sidebar', win)
  const chat = await pageAt(new URL('../src/chat.html', `file://${__filename}`).href)
  const chatState = () => chat.executeJavaScript('state')
  await waitFor(async () => (await chatState())?.agents.every((agent) => agent.installed !== null), 'the agents to be looked for')
  const picker = () => chat.executeJavaScript("[document.getElementById('model').hidden, document.getElementById('model-name').textContent]")
  assert.deepEqual(await picker(), [false, 'Default model'])
  // The picker opens in the page: each row's name (and note), ✓ the one
  // chosen; and picks by a row's click, or by typing and ↩.
  const openPicker = () => chat.executeJavaScript(`
    if (!pickerOpen) document.getElementById('model').click()
    pickerOpen
  `)
  const rows = () => chat.executeJavaScript(`[...document.querySelectorAll('#options .option')].map((row) =>
    (row.getAttribute('aria-selected') === 'true' ? '✓ ' : '') + row.querySelector('.option-name').textContent + (row.querySelector('.option-note').textContent ? ' · ' + row.querySelector('.option-note').textContent : ''))`)
  const choose = (name) => chat.executeJavaScript(`[...document.querySelectorAll('#options .option')].find((row) => row.querySelector('.option-name').textContent === ${JSON.stringify(name)}).click()`)
  try {
    assert.equal(await openPicker(), true)
    // Fable says it may bill to usage credits.
    assert.deepEqual(await rows(), ['✓ Default', 'Fable · may bill to usage credits', 'Opus', 'Sonnet', 'Haiku'])
    await choose('Opus')
    assert.equal(await chat.executeJavaScript('pickerOpen'), false, 'Picking closes it')
    await waitFor(async () => (await picker())[1] === 'Opus', 'the picker to say Opus')
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).chatClaudeModel, 'opus')
    await openPicker()
    assert.deepEqual((await rows()).filter((row) => row.startsWith('✓')), ['✓ Opus'])
    // Typing filters the models.
    assert.deepEqual(await chat.executeJavaScript(`
      search.value = 'son'
      search.dispatchEvent(new Event('input'));
      [...document.querySelectorAll('#options .option-name')].map((name) => name.textContent)
    `), ['Sonnet', 'Use “son”'])
    await chat.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); null")
    assert.equal(await chat.executeJavaScript('pickerOpen'), false, 'Escape closes it')

    assert.equal(await chat.executeJavaScript("window.lit.chatAsk('Old model', state.agent, '')"), false)
    // The next message answers with it.
    const count = fs.existsSync(agentRuns) ? fs.readFileSync(agentRuns, 'utf8').trim().split('\n').length : 0
    await chat.executeJavaScript("window.lit.chatAsk('Which model?', state.agent, state.model.id)")
    await waitFor(async () => !(await chatState()).running && (await chatState()).messages.length === 2, 'the reply')
    const run = fs.readFileSync(agentRuns, 'utf8').trim().split('\n').map((line) => JSON.parse(line))[count]
    assert.equal(run.prompt, 'Which model?')
    assert.ok(run.args.includes('--model=opus'))

    // Its rail lists Codex's models, which it lists itself, without
    // choosing Codex; picking one does.
    await openPicker()
    await chat.executeJavaScript("rail.querySelector('[data-id=\"codex\"]').click()")
    assert.equal((await chatState()).agent, 'claude')
    await waitFor(async () => (await rows()).length === 3, 'Codex’s models')
    assert.deepEqual(await rows(), ['✓ Default', 'Fake Fast', 'Fake Big'])
    await choose('Fake Fast')
    await waitFor(async () => (await chatState()).agent === 'codex' && !(await chatState()).checking, 'Codex to be chosen')
    assert.deepEqual(await picker(), [false, 'Fake Fast'])
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).chatCodexModel, 'fake-fast')
    // Codex isn't signed in here, which the sidebar asks for.
    assert.equal(await chat.executeJavaScript("document.getElementById('setup-title').textContent"), 'Sign in to Codex')
    // A model typed as its name, with ↩, for one the agent doesn't list.
    await openPicker()
    await chat.executeJavaScript(`
      search.value = 'fake-typed'
      search.dispatchEvent(new Event('input'))
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    `)
    await waitFor(async () => (await picker())[1] === 'fake-typed', 'the typed model')
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).chatCodexModel, 'fake-typed')
    // It shows, checked, among them.
    await openPicker()
    await waitFor(async () => (await rows()).length === 4, 'Codex’s models')
    assert.deepEqual((await rows()).slice(1, 4), ['✓ fake-typed · Typed in Settings', 'Fake Fast', 'Fake Big'])
    // Back to the default: no model flag.
    await choose('Default')
    await waitFor(async () => (await picker())[1] === 'Default model', 'the default again')
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).chatCodexModel, '')

  } finally {
    await lit(win, 'closePopup').catch(() => {})
    await chat.executeJavaScript("window.lit.chatChoose('claude')")
    await lit(win, 'openSettings')
    const settings = await waitFor(() => webContents.getAllWebContents().find((each) => each.getURL().endsWith('/settings.html')), 'Settings')
    await settings.executeJavaScript("window.lit.settings.set('chatClaudeModel', '')")
    await lit(win, 'closePopup').catch(() => {})
    await chat.executeJavaScript('window.lit.chatClose()')
  }
})

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  const probe = http.createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  closedPort = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  require('../src/main.js')
  await app.whenReady()
  // The window a launch opens.
  const first = await waitFor(() => litWindows()[0], 'the first window')
  await waitFor(async () => (await state(first)).tabs.length > 0, 'the first window\'s tabs')
  await closeWindow(first)
  const only = process.argv.slice(2).find((arg) => !arg.startsWith('-'))
  let failed = 0
  let ran = 0
  for (const { name, run } of tests) {
    if (only && !name.includes(only)) continue
    ran++
    const started = realNow()
    let win = null
    try {
      win = await openWindow()
      await Promise.race([run(win), sleep(30_000).then(() => { throw new Error('timed out') })])
      console.log(`✔ ${name} (${realNow() - started}ms)`)
    } catch (error) {
      failed++
      console.log(`✖ ${name}\n  ${error.stack.split('\n').join('\n  ')}`)
    } finally {
      if (win) await closeWindow(win).catch(() => {})
    }
  }
  console.log(failed ? `\n${failed} of ${ran} failed` : `\n${ran} passed`)
  return failed
}

// Whatever happens, Lit quits: a hung run must not linger.
setTimeout(() => { console.error('The smoke tests took too long.'); app.exit(2) }, 5 * 60_000).unref()
main().then((failed) => {
  server.close()
  fs.rmSync(userData, { recursive: true, force: true })
  fs.rmSync(unpackedRoot, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
}, (error) => {
  console.error(error)
  app.exit(2)
})
