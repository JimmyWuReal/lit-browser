const test = require('node:test')
const assert = require('node:assert/strict')
const { chromeUserAgent } = require('../src/user-agent')

const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.100 Safari/537.36'

test('leaves out the app and Electron tokens', () => {
  assert.equal(chromeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Lit/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36'), chrome)
  assert.equal(chromeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) lit-browser/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36'), chrome)
})

test('keeps a Chrome user agent as it is', () => {
  assert.equal(chromeUserAgent(chrome), chrome)
})
