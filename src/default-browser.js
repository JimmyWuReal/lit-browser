// Whether Lit is the Mac's default browser, for Settings, and asking macOS
// to make it so. `createDefaultBrowser` takes `changed`, which tells every
// window the answer changed; `app` and `platform` are Electron's app and the
// platform, given otherwise only by tests.
const electron = require('electron')

function createDefaultBrowser({ changed, app = electron.app, platform = process.platform }) {
  // Whether Lit is the Mac's default browser: 'yes', 'no', or 'unavailable' when
  // run from source, where macOS would take Electron for the browser.
  function defaultBrowser() {
    if (!app.isPackaged || platform !== 'darwin') return 'unavailable'
    return ['http', 'https'].every((scheme) => app.isDefaultProtocolClient(scheme)) ? 'yes' : 'no'
  }

  // The answer changes outside Lit, in macOS's question or System Settings, so
  // it is read as Lit starts (noteDefaultBrowser), again when Lit comes to the
  // front, and every second for a minute after asking.
  let lastDefaultBrowser
  let defaultBrowserTimer = null
  function checkDefaultBrowser() {
    const now = defaultBrowser()
    if (now === lastDefaultBrowser) return
    lastDefaultBrowser = now
    changed()
  }

  // Asks macOS, which asks the person, for http and, once Lit has that, https:
  // asked together, someone who says no would be asked twice. Returns why it
  // couldn't, if so.
  function makeDefaultBrowser() {
    if (defaultBrowser() !== 'no') return
    clearInterval(defaultBrowserTimer)
    const ask = (scheme) => app.setAsDefaultProtocolClient(scheme)
    let askedHttps = app.isDefaultProtocolClient('http')
    if (!ask(askedHttps ? 'https' : 'http')) return 'Couldn’t ask macOS. Choose Lit in System Settings › Desktop & Dock instead.'
    let left = 60
    defaultBrowserTimer = setInterval(() => {
      if (!askedHttps && app.isDefaultProtocolClient('http')) {
        askedHttps = true
        if (!app.isDefaultProtocolClient('https')) ask('https')
      }
      checkDefaultBrowser()
      if (!--left || lastDefaultBrowser === 'yes') clearInterval(defaultBrowserTimer)
    }, 1000)
  }

  // As Lit starts: what Settings shows until it changes.
  function noteDefaultBrowser() {
    lastDefaultBrowser = defaultBrowser()
  }

  return { defaultBrowser, checkDefaultBrowser, makeDefaultBrowser, noteDefaultBrowser }
}

module.exports = { createDefaultBrowser }
