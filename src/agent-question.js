// The question to the person when an agent asks to control Lit, or to browse
// as another profile (src/agents.js, whose `ask` this is): a native dialog,
// Lit coming to the front for it, as the agent waits on the answer.
//
// On a Mac, only a dialog on a window can be closed by `signal`, as the
// agent goes or cancels; one on none would stay, holding up every question
// after it. So it is always on one: the Lit window in front, else the newest
// on show, else a window made for it, see-through and gone with it.
// `profiles()` are the profiles open and `windows()` Lit's BrowserWindows,
// newest last.
function createAgentQuestion({ app, dialog, BrowserWindow, profiles, windows, platform = process.platform }) {
  // Answers the window to ask on, and what to do with it once asked.
  function parentWindow() {
    const shown = windows().filter((win) => !win.isDestroyed() && win.isVisible() && !win.isMinimized())
    const parent = shown.find((win) => win.isFocused()) ?? shown.at(-1)
    if (parent || platform !== 'darwin') return { parent, done() {} }
    const made = new BrowserWindow({
      width: 420, height: 320, center: true, show: false, frame: false, transparent: true, hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title: 'Lit',
    })
    made.show()
    return { parent: made, done() { if (!made.isDestroyed()) made.destroy() } }
  }

  // What the dialog says, and the profiles its first buttons answer.
  // `request` is the profile tool's, for an agent asking for a profile: it
  // may already browse as one (`current`), which it keeps unless switched.
  function question(name, request) {
    const open = profiles().filter((profile) => !profile.deleted)
    const current = request?.current
    const choices = (request?.choices ?? open).filter((profile) => profile !== current)
    // Asked for a profile there isn't, it gets none; the person is told.
    if (request?.name && !choices.length) {
      return {
        choices,
        buttons: ['OK'],
        message: `${name} asked for a profile Lit doesn’t have`,
        detail: `No profile is named “${request.name}”. ${current ? `${name} still browses as ${current.name}.` : `${name} wasn’t allowed to control Lit.`}`,
      }
    }
    const as = open.length === 1 ? 'you are in Lit' : choices.length === 1 ? choices[0].name : 'the profile you pick'
    if (current) {
      return {
        choices,
        buttons: [...choices.map((profile) => `Switch to ${profile.name}`), `Keep ${current.name}`],
        message: `Let ${name} switch profiles?`,
        detail: choices.length
          ? `${name} browses as ${current.name}. Switched, it starts over in a new window, signed in to sites as ${as}, and comes back as that next time. Its tabs so far stay open, as yours.`
          : `${name} browses as ${current.name}, the only profile Lit has.`,
      }
    }
    return {
      choices,
      buttons: [...choices.map((profile) => (open.length > 1 ? `Allow as ${profile.name}` : 'Allow')), 'Don’t Allow'],
      message: `Let ${name} control Lit?`,
      detail: `${name} asks to browse in tabs of its own: to open pages, read them, and click and type in them, signed in to sites as ${as}. It never sees your other tabs, private windows, or saved passwords, addresses and cards. Stop it from the top of its window at any time.`,
    }
  }

  // Asks, until `signal` aborts; answers the profile picked, or null.
  return async function ask(name, signal, request) {
    const { choices, buttons, message, detail } = question(name, request)
    app.focus({ steal: true })
    const { parent, done } = parentWindow()
    // The window closing under the question answers no.
    let closed
    const gone = new Promise((resolve) => { closed = () => resolve({}) })
    parent?.once('closed', closed)
    try {
      const { response } = await Promise.race([gone, dialog.showMessageBox(...(parent ? [parent] : []), {
        type: 'question', buttons, defaultId: buttons.length - 1, cancelId: buttons.length - 1, message, detail, signal,
      })])
      return signal.aborted ? null : choices[response] ?? null
    } finally {
      parent?.removeListener('closed', closed)
      done()
    }
  }
}

module.exports = { createAgentQuestion }
