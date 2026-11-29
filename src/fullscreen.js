// The window's full screen and the page that took it there, as plain data so
// it is tested in test/fullscreen.test.js; main follows what each step says.
// A state is { page, window }:
//   page    the id of the tab whose page took the window full screen with it,
//           or null. The window leaves with that page; one you made full
//           screen yourself stays when a page in it leaves.
//   window  the window's full screen, from its own events, as macOS takes a
//           moment to change it: 'own' (you made it so), 'page' (a page did),
//           'leaving' (a page did and has left, or is gone) or null.
// Each page's own full screen ('on', 'leaving' or null) stays on its tab.

const initial = { page: null, window: null }

// A page went full screen; Electron takes the window with it, unless you had
// already made it full screen yourself.
const pageEntered = (state, id) => (state.window === 'own' ? state : { ...state, page: id })

// The page in tab `id` left full screen, or its tab is gone. If the window
// went full screen for it, `exit` says to take the window out: Electron
// mostly does that itself, but not after a page closed, nor for one that
// went full screen while the window was leaving.
function pageDone(state, id) {
  if (state.page !== id) return { state, exit: false }
  const exit = state.window === 'page'
  return { state: { page: null, window: exit ? 'leaving' : state.window }, exit }
}

const windowEntered = (state) => ({ ...state, window: state.page !== null ? 'page' : 'own' })

// The window left full screen. A page that went full screen while another's
// was ending (`pageOn`: state.page's tab is full screen now) wants the window
// back in it: `reenter`. Otherwise it was left by the green button or the
// menu, which takes the page out too: main leaves the active page's.
function windowLeft(state, pageOn) {
  if (state.window === 'leaving' && pageOn) return { state: { ...state, window: null }, reenter: true }
  return { state: initial, reenter: false }
}

// Whether the window reopens full screen: only if it was without a page's
// help, as the page won't be when it reopens.
const reopensFullScreen = (state) => state.window === 'own'

module.exports = { initial, pageEntered, pageDone, windowEntered, windowLeft, reopensFullScreen }
