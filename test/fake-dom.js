// Just enough of a page's DOM for picture in picture (src/pip.js), to run
// its scripts against in Node: videos, documents (one per frame) and
// frames, sharing one picture in picture window as Chromium does. Not a
// test itself.
const vm = require('node:vm')

class HTMLVideoElement {
  // `audio`: whether it has sound of its own, which Chromium counts in
  // bytes of audio decoded (a file) or audio tracks (a stream, `stream`).
  constructor({ playing = false, muted = false, volume = 1, audio = true, stream = false, width = 640, height = 360, readyState = 4, videoWidth = 640, disablePictureInPicture = false, at = null } = {}) {
    Object.assign(this, { paused: !playing, ended: false, muted, volume, width, height, readyState, videoWidth, disablePictureInPicture, at })
    this.webkitAudioDecodedByteCount = !stream && audio ? 1000 : 0
    this.srcObject = stream ? { getAudioTracks: () => (audio ? [{}] : []) } : null
    this.root = null
    this.document = null
  }

  getRootNode() { return this.root }

  getBoundingClientRect() { return { width: this.width, height: this.height } }

  // Needs a click on the page (`activation`), as Chromium's does.
  requestPictureInPicture() {
    if (!this.document.activation || this.document.refuses) return Promise.reject(new Error('NotAllowedError'))
    this.document.screen.pip = this
    return Promise.resolve({})
  }
}

// `screen` holds the one video in picture in picture across documents;
// `enabled` is false when the site's Permissions Policy turns it off, and
// with `refuses` every request fails.
class FakeDocument {
  constructor(screen, elements, { enabled = true, refuses = false } = {}) {
    this.screen = screen
    this.elements = elements
    this.pictureInPictureEnabled = enabled
    this.refuses = refuses
    this.activation = false
    const adopt = (each, root) => {
      each.document = this
      each.root = root
      for (const inner of each.shadowRoot?.elements ?? []) adopt(inner, each.shadowRoot)
    }
    for (const element of elements) adopt(element, this)
  }

  get pictureInPictureElement() { return this.screen.pip?.document === this ? this.screen.pip : null }
  querySelectorAll() { return this.elements }
  // What is at a point: elements with that `at`, and shadow hosts with
  // something there, which stand for what is inside them.
  elementsFromPoint(x, y) { return elementsAt(this.elements, x, y) }
  exitPictureInPicture() {
    this.screen.pip = null
    return Promise.resolve()
  }
}

const elementsAt = (elements, x, y) => elements.filter((each) => (each.at?.x === x && each.at?.y === y) || (each.shadowRoot && elementsAt(each.shadowRoot.elements, x, y).length))

// An element with an open shadow root holding `elements`. Like Chromium's,
// the shadow root's elementsFromPoint lists the host too, after its own.
function host(elements) {
  const element = { root: null, getRootNode: () => element.root }
  element.shadowRoot = { elements, querySelectorAll: () => elements, elementsFromPoint: (x, y) => [...elementsAt(elements, x, y), element] }
  return element
}

// A frame (Electron's WebFrameMain) showing `document`; it runs scripts as
// executeJavaScript would, a gesture counting as a click on it.
function fakeFrame(document, url = 'https://a.test/') {
  return {
    document,
    url,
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
