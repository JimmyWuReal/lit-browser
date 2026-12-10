// Runs in every web page's top frame, in a world apart from the page's own
// scripts, for saved passwords and two-finger swipes. For passwords, it tells
// main when someone signs in and when they ask for passwords in a login
// field, and fills the one they pick. It knows no saved password until then.
// A swipe sideways at the page's edge goes back or forward (createSwiper).
// Frames inside a page get none of this. Sandboxed, so it can require nothing
// but electron. The choice of fields and the swipe's steps are plain (no
// DOM), so they are tested in test/page.test.js.

const tokens = (field) => (field.autocomplete || '').toLowerCase().split(/\s+/)
const has = (field, token) => tokens(field).includes(token)
const isNew = (field) => has(field, 'new-password')
// A login's name can be typed into these.
const NAME_TYPES = ['text', 'email', 'tel', 'url', 'search', 'number']
// Marked by the site as a login's name.
const isName = (field) => has(field, 'username')

// The password to save out of a form's filled password fields, in order: the
// new one when it is being changed (marked so, or typed twice, or the second
// of old and new), else the one there is.
function passwordOf(fields) {
  const filled = fields.filter((field) => field.value)
  const fresh = filled.find(isNew)
  if (fresh || filled.length < 2) return fresh || filled[0] || null
  if (has(filled[0], 'current-password')) return filled[1]
  return filled.find((field, i) => filled.slice(i + 1).some((other) => other.value === field.value)) || filled[1]
}

// The password being replaced, typed before the new one (`password`, as
// passwordOf picks it), or ''.
function oldOf(fields, password) {
  const filled = fields.filter((field) => field.value)
  return filled.slice(0, filled.indexOf(password)).findLast((field) => !isNew(field))?.value || ''
}

// Whether a button's words say it signs in, signs up or changes a password.
// Only asked when the page sends no submit, so one in a language not here still
// saves from a real form, or with Enter.
const signsIn = (text) => /\b(sign[\s-]?(in|up|on)|log[\s-]?(in|on)|login|submit|continue|next|go|enter|unlock|register|join|create account|(save|change|update|set|reset) (my )?(password|changes)|save|update|confirm)\b|登入|登錄|登录|注册|註冊|下一步|繼續|继续|送出|提交|確認|确认|ログイン|로그인/i.test(text) &&
  !/\b(cancel|close|forgot|show|hide|with|guest|without)\b/i.test(text)

// The username field among a form's fields, in order: the one marked so, else
// the last name-like one before the password. `visible` says which can be seen;
// a hidden one counts only when marked (a second step repeats the name there).
function nameOf(fields, password, visible) {
  const marked = fields.filter(isName)
  const shown = marked.find(visible) || marked[0]
  if (shown) return shown
  const before = fields.slice(0, Math.max(fields.indexOf(password), 0)).filter((field) => NAME_TYPES.includes(field.type) && visible(field))
  return before.findLast((field) => !has(field, 'one-time-code')) || null
}

function start({ ipcRenderer }) {
  const visible = (field) => field.isConnected && field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && field.getClientRects().length > 0
  const isField = (target) => target instanceof HTMLInputElement && !target.disabled && !target.readOnly
  // What a field or button goes with: its form, else what is nearest around it
  // with a password, else everything in its document (or shadow tree). Other
  // forms' fields are left out, unless all there is is one form (its button is
  // outside it).
  const inputs = (list) => [...list].filter((each) => each instanceof HTMLInputElement)
  function fieldsWith(element) {
    const form = element.form ?? element.closest('form')
    if (form) return inputs(form.elements)
    let around = element.parentNode
    while (around?.parentNode && !inputs(around.querySelectorAll('input[type=password]')).some(visible)) around = around.parentNode
    const near = inputs((around ?? element.getRootNode()).querySelectorAll('input'))
    const forms = new Set(near.map((each) => each.form))
    const only = [...forms][0]
    return forms.size === 1 && only && !(element instanceof HTMLInputElement) ? inputs(only.elements) : near.filter((each) => !each.form)
  }
  // Every input in the page, in open shadow trees too.
  const inputsIn = (root) => [...root.querySelectorAll('*')].flatMap((each) => [...(each instanceof HTMLInputElement ? [each] : []), ...(each.shadowRoot ? inputsIn(each.shadowRoot) : [])])
  const passwords = (fields) => fields.filter((field) => field.type === 'password' && visible(field))

  // The name field of a form without a password: the first step of two.
  function nameAlone(fields) {
    const emails = fields.filter((field) => field.type === 'email' && visible(field))
    return nameOf(fields, null, visible) || (emails.length === 1 ? emails[0] : null)
  }

  // Someone signed in with these fields, as far as can be told. Main asks to
  // save it once the sign-in seems to have worked: another page comes, or, in
  // a page that stays, its password field goes away for good.
  let watch = null
  // A name was sent, for a password that may come later.
  let named = false
  // With `maybe`, taken back if the password is no longer one a moment after:
  // a button that shows it has made it text by then. Said at once all the same,
  // as signing in may leave the page before that.
  function submitted(fields, maybe = false) {
    const filled = passwords(fields).some((field) => field.value) || nameAlone(fields)?.value
    // Nothing typed leaves the page unless it may be saved. Asked each time,
    // as Settings can change it, and now, as the page may be about to go.
    if (!filled || !ipcRenderer.sendSync('login-saves')) return
    const password = passwordOf(passwords(fields))
    if (!password) {
      // The second step may not repeat it.
      const name = nameAlone(fields)
      if (name?.value) {
        named = true
        ipcRenderer.send('login-name', { username: name.value.trim() })
      }
      return
    }
    const name = nameOf(fields, password, visible)
    const login = { username: (name?.value || '').trim(), password: password.value, old: oldOf(passwords(fields), password) }
    begin(password, login)
    if (maybe) {
      const mine = watch
      setTimeout(() => { if (watch === mine && password.type !== 'password') abandon() }, 50)
    }
  }
  function begin(password, login) {
    ipcRenderer.send('login-submitted', login)
    clearInterval(watch)
    let gone = 0
    let left = 60
    watch = setInterval(() => {
      // Another password field in its place is the form, drawn again.
      gone = visible(password) || passwords(inputsIn(document)).length ? 0 : gone + 1
      // Refused, by the page's own word, or never heard of again.
      if (!gone && (password.matches('[aria-invalid=true]') || --left <= 0)) return abandon()
      if (gone < 3) return
      clearInterval(watch)
      watch = null
      ipcRenderer.send('login-done')
    }, 500)
  }
  // Typing again, following a link or pressing another button, after a sign-in
  // that led nowhere.
  function abandon() {
    if (watch === null) return
    clearInterval(watch)
    watch = null
    ipcRenderer.send('login-abandoned')
  }
  addEventListener('input', (event) => {
    if (event.isTrusted && event.composedPath()[0] instanceof HTMLInputElement) abandon()
  }, true)
  addEventListener('submit', (event) => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) submitted(inputs(event.target.elements))
  }, true)
  // Pages without a form, or that sign in without submitting theirs. A form
  // Chromium refuses to submit (a field left empty) signs no one in.
  const allowed = ({ form }) => !form || form.noValidate || form.matches(':valid')
  addEventListener('keydown', (event) => {
    const field = event.composedPath()[0]
    if (event.isTrusted && event.key === 'Enter' && !event.isComposing && isField(field) && ['password', 'email', 'text'].includes(field.type) && allowed(field)) submitted(fieldsWith(field))
  }, true)
  addEventListener('click', (event) => {
    if (!event.isTrusted) return
    if (event.composedPath().some((each) => each instanceof Element && each.matches('a[href]:not([href^="#"])'))) {
      if (named && watch === null) ipcRenderer.send('login-abandoned')
      named = false
      return abandon()
    }
    const button = event.composedPath().find((each) => each instanceof Element && each.matches('button, input[type=submit], input[type=button], [role=button]'))
    if (!button) return
    if (button.type === 'reset' || button.formMethod === 'dialog' || button.form?.method === 'dialog') return abandon()
    if (!signsIn([button.textContent, button.value, button.getAttribute('aria-label'), button.title].join(' '))) return abandon()
    if (button.type === 'submit') {
      if (allowed(button)) submitted(fieldsWith(button))
    } else submitted(fieldsWith(button), true)
  }, true)

  // A field saved logins go in, when there is one for `target`:
  // { name, password }, either null.
  function loginAt(target) {
    if (!isField(target) || !visible(target) || isNew(target)) return null
    const fields = fieldsWith(target)
    const password = target.type === 'password' ? target : passwords(fields).find((field) => isField(field) && !isNew(field)) || null
    // A form that only makes a new password is for signing up.
    if (!password && fields.some((field) => field.type === 'password' && isNew(field))) return null
    const name = password ? nameOf(fields, password, visible) : nameAlone(fields)
    const usable = name && isField(name) && visible(name) ? name : null
    if (target === password || target === usable) return { name: usable, password }
    return null
  }

  // Passwords are offered when someone clicks a login field, tabs into it or
  // presses ↓ in it; never because the page moved focus there.
  // Main answers with login-fill, naming this `request`.
  let request = 0
  let asked = null
  let anchor = null
  function ask(target) {
    const login = loginAt(target)
    if (!login) return dismiss()
    asked = { ...login, target }
    anchor = target
    const { left, top, bottom, width } = target.getBoundingClientRect()
    ipcRenderer.send('login-field', { request: ++request, x: left, top, y: bottom, width, needsPassword: Boolean(login.password) })
  }
  function dismiss() {
    if (!anchor) return
    anchor = null
    ipcRenderer.send('login-field-left')
  }
  addEventListener('click', (event) => { if (event.isTrusted && event.composedPath()[0] instanceof HTMLInputElement) ask(event.composedPath()[0]) }, true)
  addEventListener('keyup', (event) => { if (event.isTrusted && event.key === 'Tab') ask(event.composedPath()[0]) }, true)
  addEventListener('keydown', (event) => {
    // With the list open, main takes the key.
    if (event.isTrusted && event.key === 'ArrowDown' && !event.isComposing) ask(event.composedPath()[0])
  }, true)
  // Anything that moves the field away, or leaves it, or types in it.
  addEventListener('focusout', dismiss, true)
  addEventListener('input', dismiss, true)
  addEventListener('scroll', dismiss, true)
  addEventListener('resize', dismiss)

  function type(field, value) {
    // This world's own setter, so frameworks that watch theirs see a change.
    field.value = value
    field.focus()
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  ipcRenderer.on('login-fill', (_event, login) => {
    if (login.request !== request || login.site !== location.origin || !asked) return
    const { name, password, target } = asked
    // The page may have changed its fields since, or do so as the name is
    // filled: a password goes only where one would be offered now.
    const still = (field, kind) => field && loginAt(target)?.[kind] === field
    asked = null
    dismiss()
    if (still(name, 'name') && login.username) type(name, login.username)
    if (login.password !== null && still(password, 'password') && isField(password) && password.type === 'password') type(password, login.password)
  })
}

// Two-finger swipes on a trackpad, for back and forward. Chromium tells a
// page only of wheel events, with no word of fingers touching or lifting,
// so a gesture is the run of them with no pause longer than SWIPE.pause
// (ms), the momentum after the fingers lift included. A gesture that starts
// out sideways, where nothing under it can scroll further that way, is a
// swipe; one that starts any other way scrolls, to its end. Distances are
// in the screen's points, so a zoomed page swipes the same.
const SWIPE = {
  // How far a gesture goes before it is told one way or the other.
  slop: 12,
  // How far a swipe goes to go back or forward once it ends, and, sooner,
  // with no waiting for it to end (a quick flick, whose momentum would
  // keep the arrow showing for a while).
  far: 160,
  sure: 320,
  pause: 150,
}

// The gesture's side, for the wheel events of one page: `wheel` takes each,
// { dx, dy, scrolls, cancelled }, `scrolls` if something under it had room
// to scroll its way before it did (scrollsSideways), `cancelled` if the page
// took it for itself; `end` is the pause after the last. `canSwipe(direction)`
// says whether a swipe back (direction -1, wheel moving left) or forward (1)
// can start, answering the page's zoom, or 0. `show(direction, progress)`
// draws the arrow, progress 1 being far enough, and null hiding it;
// `go(direction)` goes there. Plain, so it is tested in test/page.test.js.
function createSwiper({ canSwipe, show, go }) {
  let gesture = null
  return {
    wheel({ dx, dy, scrolls, cancelled }) {
      gesture ??= { x: 0, y: 0, direction: 0, zoom: 1, distance: 0, over: false, scrolled: false }
      const now = gesture
      if (now.over) return
      // A page with a use of its own for wheel events (a map, a carousel)
      // keeps them.
      if (cancelled) {
        if (now.direction) show(now.direction, null)
        now.over = true
        return
      }
      if (!now.direction) {
        now.x += dx
        now.y += dy
        // A box that scrolled at the start, up to its end, keeps the rest.
        now.scrolled ||= scrolls
        if (Math.hypot(now.x, now.y) < SWIPE.slop) return
        const direction = Math.sign(now.x)
        now.zoom = !now.scrolled && Math.abs(now.x) > 2 * Math.abs(now.y) ? canSwipe(direction) : 0
        if (!now.zoom) {
          now.over = true
          return
        }
        now.direction = direction
        // Counted from the start.
        dx = now.x
      }
      // Back toward where it started takes it back, down to nothing.
      now.distance = Math.max(0, now.distance + dx * now.direction * now.zoom)
      if (now.distance < SWIPE.sure) return show(now.direction, now.distance / SWIPE.far)
      now.over = true
      go(now.direction)
    },
    end() {
      const now = gesture
      gesture = null
      // One that went, or was kept by the page, is done with already.
      if (!now?.direction || now.over) return
      if (now.distance >= SWIPE.far) go(now.direction)
      else show(now.direction, null)
    },
  }
}

// Whether a wheel moving `direction` (-1 left, 1 right) along `path`, its
// event's composedPath (which goes through slots and open shadow roots as
// the page is drawn), scrolls something, or is kept from going past the page
// by overscroll-behavior-x, rather than swiping.
function scrollsSideways(path, direction) {
  const root = document.documentElement
  const page = document.scrollingElement || root
  const most = (element) => element.scrollWidth - element.clientWidth
  // Room left that way, in an element that scrolls sideways; scrollLeft
  // runs from 0 down to minus the most in right-to-left ones.
  const room = (element, style) => {
    const left = Math.abs(element.scrollLeft)
    const toward = style.direction === 'rtl' ? -direction : direction
    return toward < 0 ? left > 1 : left < most(element) - 1
  }
  for (const node of path) {
    if (node === root || node === page) break
    if (!(node instanceof Element)) continue
    const style = getComputedStyle(node)
    const field = node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement
    if (!field && !['auto', 'scroll', 'overlay'].includes(style.overflowX)) continue
    if (most(node) > 1 && room(node, style)) return true
    if (style.overscrollBehaviorX !== 'auto') return true
  }
  // The page itself: html's overflow, else body's, which goes to the page.
  const rootStyle = getComputedStyle(root)
  const overflow = rootStyle.overflowX !== 'visible' || !document.body ? rootStyle.overflowX : getComputedStyle(document.body).overflowX
  if (rootStyle.overscrollBehaviorX !== 'auto') return true
  return !['hidden', 'clip'].includes(overflow) && most(page) > 1 && room(page, getComputedStyle(page))
}

// The arrow at the page's left (back) or right (forward) edge that follows a
// swipe in, filling with the accent once far enough. It is in the page's
// top layer, over everything, in a closed shadow root the page's styles
// don't reach, and only while it shows.
function createArrow() {
  const SIZE = 40
  const EDGE = 18
  let host = null
  let circle = null
  let direction = 0
  // { zoom, accent, onAccent }, so it keeps its size at any zoom.
  let look = null
  let progress = 0
  let leaving = null
  const set = (element, styles) => { for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value, 'important') }
  function make() {
    host = document.createElement('lit-swipe-arrow')
    host.setAttribute('popover', 'manual')
    set(host, { all: 'initial', position: 'fixed', inset: '0', width: '100%', height: '100%', margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible', 'pointer-events': 'none', display: 'block' })
    const root = host.attachShadow({ mode: 'closed' })
    circle = document.createElement('div')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M19 12H5m6-6-6 6 6 6')
    for (const [name, value] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(name, value)
    svg.append(path)
    set(svg, { display: 'block', width: '100%', height: '100%' })
    circle.append(svg)
    root.append(circle)
    document.documentElement.append(host)
    try { host.showPopover() } catch {}
  }
  // `fade` from 1 (shown) to 0; `grow` a little past its size, once it went.
  function draw({ fade = 1, grow = 1, ease = 60 } = {}) {
    const zoom = look.zoom || 1
    const size = SIZE / zoom
    const armed = progress >= 1
    const dark = matchMedia('(prefers-color-scheme: dark)').matches
    // In from out of sight to EDGE from the side, then a little further,
    // slower, past far enough.
    const travel = (SIZE + EDGE) * Math.min(progress, 1) + 12 * Math.min(Math.max(progress - 1, 0), 1)
    const x = (travel - SIZE) / zoom
    const left = direction < 0
    set(circle, {
      position: 'fixed',
      top: `calc(50% - ${size / 2}px)`,
      [left ? 'left' : 'right']: '0',
      [left ? 'right' : 'left']: 'auto',
      width: `${size}px`,
      height: `${size}px`,
      'box-sizing': 'border-box',
      padding: `${10 / zoom}px`,
      'border-radius': '50%',
      background: armed ? look.accent : dark ? '#2a2a2a' : '#fff',
      color: armed ? look.onAccent : dark ? '#ededed' : '#333',
      'box-shadow': `0 ${2 / zoom}px ${10 / zoom}px rgba(0, 0, 0, ${dark ? 0.5 : 0.22})`,
      opacity: String(Math.min(1, progress * 2) * fade),
      // Forward is the same arrow, turned around.
      transform: `translateX(${left ? x : -x}px) scale(${(armed ? 1.08 : 1) * grow})${left ? '' : ' scaleX(-1)'}`,
      transition: `background-color 120ms, color 120ms, opacity ${ease}ms ease-out, transform ${ease}ms ease-out`,
    })
  }
  const api = {
    // How far, as createSwiper's show gives it, `style` being the look to
    // start with; null takes it away.
    show(side, far, style) {
      if (far === null) return api.hide()
      if (leaving) api.remove()
      if (host?.isConnected && side !== direction) api.remove()
      progress = far
      if (!host?.isConnected) {
        host?.remove()
        direction = side
        look = style
        make()
      }
      draw()
    },
    // Back out the way it came, or (`went`) fading where it is, then gone.
    hide(went = false) {
      if (!host || leaving) return
      if (!went) progress = 0
      draw({ fade: went ? 0 : 1, grow: went ? 1.15 : 1, ease: 200 })
      const gone = host
      leaving = setTimeout(() => {
        gone.remove()
        if (host === gone) host = null
        leaving = null
      }, 220)
    },
    // At once, as the page goes away (it may come back from the
    // back-forward cache).
    remove() {
      clearTimeout(leaving)
      leaving = null
      host?.remove()
      host = null
    },
  }
  return api
}

if (typeof window !== 'undefined') {
  // A page edited by hand, in it or any frame inside it, tells main once, so
  // its tab stays awake until it moves to another page (see sleepy in
  // src/tabs.js): a draft in an editor can't be brought back after sleep.
  // beforeinput too, as editors that cancel it and edit themselves fire no input.
  let edited = false
  const onEdit = (event) => {
    if (edited || !event.isTrusted) return
    edited = true
    require('electron').ipcRenderer.send('page-edited')
  }
  addEventListener('beforeinput', onEdit, true)
  addEventListener('input', onEdit, true)
  // Drawing apps take strokes on a canvas or an SVG, with no input events;
  // a drag on one counts.
  addEventListener('pointermove', (event) => {
    const target = event.composedPath()[0]
    if (event.buttons && (target instanceof HTMLCanvasElement || target instanceof SVGElement)) onEdit(event)
  }, true)
  // Back to a page kept in the back-forward cache is a new page to main,
  // which forgets the edit, so it is told again.
  addEventListener('pageshow', (event) => { if (event.persisted && edited) require('electron').ipcRenderer.send('page-edited') })
  // Main asks the frame to run a script in an isolated world of its own
  // (see runInFrame in src/frames.js), for picture in picture (src/pip.js): there
  // the page can't stand in for the DOM methods it calls. With `gesture` it
  // counts as a click on the page. The answer goes back with its `id`.
  const { ipcRenderer, webFrame } = require('electron')
  ipcRenderer.on('run-isolated', async (_event, id, world, code, gesture) => {
    let answer = null
    try {
      answer = await webFrame.executeJavaScriptInIsolatedWorld(world, [{ code }], gesture)
    } catch {}
    ipcRenderer.send('run-isolated-answer', id, answer ?? null)
  })
  // Two-finger swipes (createSwiper), in the top frame. Each wheel event is
  // looked at before it scrolls anything, for room to (sideways ones only;
  // the rest can't start a swipe), and read once the page's own listeners
  // have had it, to see if one kept it. A mouse's (in lines, or sideways with
  // Shift) and a pinch's (Control) are not swipes.
  if (window === window.top) {
    const arrow = createArrow()
    let look = null
    const swiper = createSwiper({
      canSwipe(direction) {
        look = ipcRenderer.sendSync('swipe-can', direction)
        return look?.zoom || 0
      },
      show: (direction, progress) => arrow.show(direction, progress, look),
      go(direction) {
        arrow.hide(true)
        ipcRenderer.send('swipe', direction)
      },
    })
    let pause = null
    addEventListener('wheel', (event) => {
      if (!event.isTrusted || event.ctrlKey || event.shiftKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return
      const { deltaX: dx, deltaY: dy } = event
      const scrolls = Math.abs(dx) > Math.abs(dy) && scrollsSideways(event.composedPath(), Math.sign(dx))
      setTimeout(() => {
        swiper.wheel({ dx, dy, scrolls, cancelled: event.defaultPrevented })
        clearTimeout(pause)
        pause = setTimeout(swiper.end, SWIPE.pause)
      })
    }, { capture: true, passive: true })
    addEventListener('pagehide', () => arrow.remove())
  }
  if (window === window.top && /^https?:$/.test(location.protocol)) start(require('electron'))
} else module.exports = { passwordOf, oldOf, signsIn, nameOf, createSwiper, SWIPE }
