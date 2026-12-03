const test = require('node:test')
const assert = require('node:assert/strict')
const icons = require('../src/icons')

// A session whose fetch answers with `chunks` (strings or Buffers), sent as
// the body is read, and counts how many were read.
function site(chunks, { type = 'text/html; charset=utf-8', status = 200, url } = {}) {
  const asked = []
  const read = { count: 0 }
  const ses = {
    async fetch(address, options) {
      asked.push({ address, options })
      let at = 0
      const body = new ReadableStream({
        pull(controller) {
          if (at === chunks.length) return controller.close()
          read.count++
          controller.enqueue(new Uint8Array(Buffer.from(chunks[at++])))
        },
      // Nothing read ahead.
      }, { highWaterMark: 0 })
      const response = new Response(body, { status, headers: { 'content-type': type } })
      if (url) Object.defineProperty(response, 'url', { value: url })
      return response
    },
  }
  return { ses, asked, read }
}

test('a page is read up to the end of its head, never with cookies', async () => {
  const { ses, asked, read } = site(['<html><head><link rel=icon href=/a.png>', '</head><body>', 'x'.repeat(1000), 'more'])
  const page = await icons.fetchPageHead('https://a.example/', ses)
  assert.equal(page.html, '<html><head><link rel=icon href=/a.png></head><body>')
  assert.equal(page.url, 'https://a.example/')
  assert.equal(read.count, 2)
  assert.equal(asked[0].options.credentials, 'omit')
})

test('the end of the head is found split across chunks, in any case', async () => {
  const { ses, read } = site(['<head><title>t</title></HE', 'AD><body>', 'never read'])
  const page = await icons.fetchPageHead('https://a.example/', ses)
  assert.equal(read.count, 2)
  assert.equal(page.html, '<head><title>t</title></HEAD><body>')
})

test('a page is read no further than the limit, and keeps where it was redirected to', async () => {
  const chunk = 'x'.repeat(512 * 1024)
  const { ses, read } = site([chunk, chunk, chunk, chunk, chunk, chunk], { url: 'https://www.a.example/' })
  const page = await icons.fetchPageHead('https://a.example/', ses)
  assert.equal(read.count, 5)
  assert.equal(page.url, 'https://www.a.example/')
})

test('what isn\'t an HTML page is nothing', async () => {
  assert.equal(await icons.fetchPageHead('https://a.example/', site(['{}'], { type: 'application/json' }).ses), null)
  assert.equal(await icons.fetchPageHead('https://a.example/', site(['<head></head>'], { status: 404 }).ses), null)
  assert.equal(await icons.fetchPageHead('https://a.example/', { fetch: () => Promise.reject(new Error('offline')) }), null)
})

test('an icon is scaled when it can be, else kept if small', async () => {
  const png = site(['PNG'], { type: 'image/png' })
  assert.equal(await icons.fetchIcon('https://a.example/a.png', png.ses, (data) => `scaled:${data}`), 'scaled:PNG')
  assert.equal(png.asked[0].options.credentials, 'omit')
  const svg = site(['<svg/>'], { type: 'image/svg+xml; charset=utf-8' })
  assert.equal(await icons.fetchIcon('https://a.example/a.svg', svg.ses, () => ''), `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`)
  const big = site(['x'.repeat(icons.ICON_LIMIT + 1)], { type: 'image/x-icon' })
  assert.equal(await icons.fetchIcon('https://a.example/a.ico', big.ses, () => ''), '')
})

test('an icon too big to download, not a picture, or not on the web is nothing', async () => {
  const chunk = 'x'.repeat(512 * 1024)
  const huge = site([chunk, chunk, chunk, chunk], { type: 'image/png' })
  assert.equal(await icons.fetchIcon('https://a.example/a.png', huge.ses, () => 'scaled'), '')
  assert.equal(huge.read.count, 3)
  assert.equal(await icons.fetchIcon('https://a.example/', site(['<html>']).ses, () => 'scaled'), '')
  const local = site(['PNG'], { type: 'image/png' })
  assert.equal(await icons.fetchIcon('file:///etc/a.png', local.ses, () => 'scaled'), '')
  assert.equal(local.asked.length, 0)
})
