// Picture in picture: a page's video in a small window of its own that floats
// over other windows, Chromium's own (requestPictureInPicture). Lit asks each
// frame of a page through script(); which video it takes is plain, so it is
// tested in test/pip.test.js. Tab (src/tab.js) puts it all together.

// A video smaller than this on its page (in CSS pixels squared) is not taken
// there on its own when its tab is left: a thumbnail or a muted preview.
const AUTO_AREA = 200 * 112

// Each video in reach of picture in picture, ranked: one playing first, then
// one with sound, then the biggest. `videos` are { video, playing, audible,
// area }. With `auto`, only one big enough playing with sound counts, for
// leaving its tab. Answers the first, or null.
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

// Runs in a frame of the page, in its own world: Lit's isolated worlds can't
// reach a frame inside a page. Uses nothing outside itself but `choose`.
// `action` is:
//   'showing' answers whether one of its videos is in picture in picture
//   'scan'   answers { showing, rank } (rank null when it has no video)
//   'enter'  puts its best video in picture in picture, or the one at `at`
//            ({ x, y }) if there is one; answers whether it did
//   'leave'  takes its video out; answers whether it had one
function inFrame(action, auto, at, choose, autoArea) {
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
  const videos = found.filter((video) => video.readyState >= 1 && video.videoWidth > 0 && !video.disablePictureInPicture).map((video) => {
    const { width, height } = video.getBoundingClientRect()
    return { video, playing: !video.paused && !video.ended, audible: !video.muted && video.volume > 0, area: width * height }
  })
  const best = choose(videos, auto, autoArea)
  if (action === 'scan') {
    return { showing: Boolean(document.pictureInPictureElement), rank: best && { playing: best.playing, audible: best.audible, area: best.area } }
  }
  const pointed = at && document.elementsFromPoint(at.x, at.y).find((element) => element instanceof HTMLVideoElement)
  const video = videos.find((each) => each.video === pointed)?.video || best?.video
  return video ? video.requestPictureInPicture().then(() => true, () => false) : false
}

// The code to run in a frame (see inFrame).
const script = (action, { auto = false, at = null } = {}) =>
  `(${inFrame})(${JSON.stringify(action)}, ${auto}, ${JSON.stringify(at)}, ${choose}, ${AUTO_AREA})`

module.exports = { choose, script, AUTO_AREA }
