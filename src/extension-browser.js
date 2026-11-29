// Runs in extensions' own pages and service workers, after
// electron-chrome-extensions' preload (see setUpExtensions in src/main.js).
// Chromium gives extensions `browser` as well as `chrome`, as two objects,
// and the library adds the APIs Electron lacks (tabs, action, commands and
// the rest) to `chrome` only; an extension that uses `browser` when it is
// there, as uBlock Origin Lite does, would find them missing and fail to
// start. So `browser` becomes `chrome`, as in Chrome.
const { contextBridge } = require('electron')

if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  contextBridge.executeInMainWorld({
    func: () => {
      if (globalThis.chrome && globalThis.browser !== globalThis.chrome) {
        Object.defineProperty(globalThis, 'browser', { value: globalThis.chrome, configurable: true, enumerable: true, writable: true })
      }
    },
  })
}
