// Sites' icons, for bookmarks and the new tab's shortcuts, and the start of a
// site's home page, where its icons are named (see iconAddresses in
// src/tiles.js). Fetched through a session's fetch, never with its cookies,
// and read only so far, so a site can't fill memory. Plain Node, so it is
// tested in test/icons.test.js; main gives it Electron's session and image
// scaling.
const ICON_DOWNLOAD_LIMIT = 1024 * 1024
// An icon Electron can't scale (SVG, ICO) is kept as it is, if this small.
const ICON_LIMIT = 64 * 1024
// The most of a page read for its <head>; Gemini's ends 900 KB in.
const PAGE_HEAD_LIMIT = 2 * 1024 * 1024
const HEAD_END = '</head>'
const TIMEOUT = 10000

const get = (ses, url) => ses.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT) })
// A chunk of a body as a Buffer, without copying it: fetch gives Uint8Arrays,
// which search their elements, not text.
const bytesOf = (chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)

// The icon at `url` as a data: URL: `scale(data)` makes one of a picture it
// can read (PNG, JPEG...) and answers '' for others, which are kept if small.
// '' if it can't be had. A bigger file is dropped as it arrives.
async function fetchIcon(url, ses, scale) {
  try {
    if (!/^(https?|data):/i.test(url)) return ''
    const response = await get(ses, url)
    const type = (response.headers.get('content-type') || '').split(';')[0].trim()
    if (!response.ok || !/^image\/[\w.+-]+$/.test(type)) return ''
    const chunks = []
    let received = 0
    for await (const chunk of response.body) {
      received += chunk.byteLength
      if (received > ICON_DOWNLOAD_LIMIT) return ''
      chunks.push(bytesOf(chunk))
    }
    const data = Buffer.concat(chunks)
    return scale(data) || (data.length <= ICON_LIMIT ? `data:${type};base64,${data.toString('base64')}` : '')
  } catch {
    return ''
  }
}

// The start of the web page at `url`, up to the end of its <head> (or the
// limit), and where it ended up after redirects: { html, url }; null if it
// isn't HTML or can't be had. The end of the head can arrive split across
// two chunks, so each is searched with the end of the one before.
async function fetchPageHead(url, ses) {
  try {
    const response = await get(ses, url)
    if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return null
    const chunks = []
    let received = 0
    for await (const chunk of response.body) {
      const bytes = bytesOf(chunk)
      const before = chunks.at(-1)?.subarray(-(HEAD_END.length - 1)) ?? Buffer.alloc(0)
      chunks.push(bytes)
      received += bytes.length
      // Latin-1 reads each byte as one character, so a character split
      // across chunks can't hide the tag; any case, as in HTML.
      if (received > PAGE_HEAD_LIMIT || Buffer.concat([before, bytes]).toString('latin1').toLowerCase().includes(HEAD_END)) break
    }
    return { html: Buffer.concat(chunks).toString('utf8'), url: response.url || url }
  } catch {
    return null
  }
}

module.exports = { ICON_DOWNLOAD_LIMIT, ICON_LIMIT, PAGE_HEAD_LIMIT, fetchIcon, fetchPageHead }
