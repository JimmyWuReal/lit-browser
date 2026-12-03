// Picture in picture: a page's video in a small window of its own that floats
// over other windows, Chromium's own (requestPictureInPicture). Lit asks each
// frame of a page through script(); which video it takes is plain, so it is
// tested in test/pip.test.js. Tab (src/tab.js) puts it all together.

// The isolated world the scripts run in, apart from the page's own scripts,
// through each frame's preload (see 'run-isolated' in src/page.js). There
// the page can't stand in for the DOM methods they call, and so never runs
// with the click entering needs, which requestPictureInPicture spends.
const WORLD = 1002
// A video smaller than this on its page (in CSS pixels squared) is not taken
// there on its own when its tab is left: a thumbnail or a muted preview.
const AUTO_AREA = 200 * 112

// The best of the videos in reach of picture in picture: one playing first,
// then one with sound, then the biggest; the first of equals. `videos` are
// { playing, audible, area, ... }. With `auto`, only one at least
// `autoArea` big playing with sound counts, for leaving its tab. Answers it,
// or null.
function choose(videos, auto, autoArea) {
  const fits = videos.filter((each) => !auto || (each.playing && each.audible && each.area >= autoArea))
  const rank = (each) => [each.playing, each.audible, each.area]
  const before = (a, b) => {
    const [x, y] = [rank(a), rank(b)]
    const at = x.findIndex((value, i) => value !== y[i])
    return at !== -1 && x[at] > y[at]
  }
  return fits.reduce((best, each) => (!best || before(each, best) ? each : best), null)
}

// Runs in a frame of the page (see WORLD). Uses nothing outside itself but
// `choose`. `action` is:
//   'showing' answers whether one of its videos is in picture in picture
//   'scan'    answers { showing, videos }: each video that can go in, as
//             { playing, audible, area, index } (none when its site's
//             Permissions Policy turns picture in picture off)
//   'enter'   puts video `index` of those in, or with `at` ({ x, y }, a
//             right-click) the one there, else its best; answers whether
//             it did
//   'leave'   takes its video out; answers whether it had one
function inFrame(action, { index, at }, choose) {
  if (action === 'showing') return Boolean(document.pictureInPictureElement)
  if (action === 'leave') {
    return document.pictureInPictureElement ? document.exitPictureInPicture().then(() => true, () => false) : false
  }
  // Videos in open shadow roots too, where players like Reddit's keep theirs.
  const found = []
  const collect = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (element instanceof HTMLVideoElement) found.push(element)
      if (element.shadowRoot) collect(element.shadowRoot)
    }
  }
  collect(document)
  // Picture in picture needs a picture: its size known (HAVE_METADATA), and
  // not turned off by its page.
  const videos = !document.pictureInPictureEnabled ? [] : found.filter((video) => video.readyState >= 1 && video.videoWidth > 0 && !video.disablePictureInPicture).map((video, i) => {
    const { width, height } = video.getBoundingClientRect()
    // Sound of its own, not another player's or the page's Web Audio: a
    // stream's audio track, or audio a file or Media Source has decoded.
    const { srcObject } = video
    const hasAudio = srcObject ? srcObject.getAudioTracks?.().length > 0 : video.webkitAudioDecodedByteCount > 0
    return { video, playing: !video.paused && !video.ended, audible: hasAudio && !video.muted && video.volume > 0, area: width * height, index: i }
  })
  if (action === 'scan') {
    return { showing: Boolean(document.pictureInPictureElement), videos: videos.map(({ video, ...rank }) => rank) }
  }
  // The video at `at`, under anything over it, in open shadow roots too
  // (a shadow root lists its host and what is around it as well, which are
  // not looked into again). A right-click in a frame inside the page may
  // give a point that isn't the frame's own, so that frame may find none
  // there, and takes its best: almost always its only video.
  const videoAt = (root) => {
    for (const element of root.elementsFromPoint(at.x, at.y)) {
      if (element instanceof HTMLVideoElement) return element
      const inner = element.shadowRoot && element.getRootNode() === root && videoAt(element.shadowRoot)
      if (inner) return inner
    }
    return null
  }
  const hit = at && videoAt(document)
  const pointed = at ? videos.find((each) => each.video === hit) || choose(videos, false, 0) : videos[index]
  return pointed ? pointed.video.requestPictureInPicture().then(() => true, () => false) : false
}

// The code to run in a frame (see inFrame). `options` is { index, at }.
const script = (action, options = {}) => `(${inFrame})(${JSON.stringify(action)}, ${JSON.stringify(options)}, ${choose})`

module.exports = { choose, script, WORLD, AUTO_AREA }
