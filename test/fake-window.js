// Stand-ins for a window's Electron objects, for the parts of a window
// (src/window.js) tested on their own: the BrowserWindow, and the views
// laid over it, each noting what it was sent.
const { EventEmitter } = require('node:events')

class FakeContents extends EventEmitter {
  constructor() {
    super()
    this.sent = []
    this.focused = false
    this.closed = false
  }

  send(...args) { this.sent.push(args) }
  // The last message of `name`, its arguments.
  last(name) { return this.sent.filter(([sent]) => sent === name).at(-1)?.slice(1) }
  loadFile(file) { this.file = file }
  isFocused() { return this.focused }
  focus() { this.focused = true }
  close() { this.closed = true }
}

class FakeView {
  constructor(name) {
    this.name = name
    this.webContents = new FakeContents()
    this.visible = true
    this.bounds = null
  }

  setVisible(visible) { this.visible = visible }
  getVisible() { return this.visible }
  setBounds(bounds) { this.bounds = bounds }
  getBounds() { return this.bounds }
}

function fakeWindow({ width = 1000, height = 700 } = {}) {
  const added = []
  return {
    added,
    destroyed: false,
    focused: true,
    webContents: new FakeContents(),
    contentView: { addChildView: (view) => added.push(view) },
    getContentBounds() { return { x: 0, y: 0, width, height } },
    isDestroyed() { return this.destroyed },
    isFocused() { return this.focused },
  }
}

// What a window's `overlay(name)` makes, each kept by name.
function fakeOverlays() {
  const views = {}
  const overlay = (name) => (views[name] = new FakeView(name))
  return { views, overlay }
}

module.exports = { FakeContents, FakeView, fakeWindow, fakeOverlays }
