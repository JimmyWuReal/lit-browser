// Just enough of a page's DOM for picture in picture (src/pip.js), to run
// its scripts against in Node: videos, documents (one per frame) and
// frames, sharing one picture in picture window as Chromium does. Not a
// test itself.
const vm = require('node:vm')

class HTMLVideoElement {
  constructor({ playing = false, muted = false, volume = 1, width = 640, height = 360, readyState = 4, videoWidth = 640, disablePictureInPicture = false, at = null } = {}) {
    Object.assign(this, { paused: !playing, ended: false, muted, volume, width, height, readyState, videoWidth, disablePictureInPicture, at })
    this.document = null
  }

  getBoundingClientRect() { return { width: this.width, height: this.height } }

  // Needs a click on the page (`activation`), as Chromium's does.
  requestPictureInPicture() {
    if (!this.document.activation) return Promise.reject(new Error('NotAllowedError'))
    this.document.screen.pip = this
    return Promise.resolve({})
  }
}

// `screen` holds the one video in picture in picture across documents.
class FakeDocument {
  constructor(screen, elements) {
    this.screen = screen
    this.elements = elements
    this.activation = false
    const adopt = (each) => {
      each.document = this
      for (const inner of each.shadowRoot?.elements ?? []) adopt(inner)
    }
    for (const element of elements) adopt(element)
  }

  get pictureInPictureElement() { return this.screen.pip?.document === this ? this.screen.pip : null }
  querySelectorAll() { return this.elements }
  elementsFromPoint(x, y) { return this.elements.filter((each) => each.at?.x === x && each.at?.y === y) }
  exitPictureInPicture() {
    this.screen.pip = null
    return Promise.resolve()
  }
}

// An element with an open shadow root holding `elements`.
const host = (elements) => ({ shadowRoot: { elements, querySelectorAll: () => elements } })

// A frame (Electron's WebFrameMain) showing `document`; it runs scripts as
// executeJavaScript would, a gesture counting as a click on it.
function fakeFrame(document) {
  return {
    document,
    gestures: [],
    executeJavaScript(code, gesture = false) {
      this.gestures.push(gesture)
      document.activation = gesture
      // Copied out, as Electron sends the answer from the page.
      return Promise.resolve(vm.runInNewContext(code, { document, HTMLVideoElement })).then((answer) => (answer === undefined ? undefined : JSON.parse(JSON.stringify(answer))))
    },
  }
}

module.exports = { HTMLVideoElement, FakeDocument, host, fakeFrame }
