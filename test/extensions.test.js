const test = require('node:test')
const assert = require('node:assert/strict')
const { describe, optionsUrl, iconFile, warnings, asks } = require('../src/extensions')

const extension = (manifest, extra = {}) => ({ id: 'abc', name: manifest.name, version: manifest.version, manifest, ...extra })

test('describe gives what Settings lists, without unresolved message names', () => {
  assert.deepEqual(describe(extension({ name: 'Dark Reader', version: '4.9.1', description: 'Dark mode for every website.', options_ui: { page: 'ui/options.html' } })), {
    id: 'abc', name: 'Dark Reader', version: '4.9.1', description: 'Dark mode for every website.', options: true,
  })
  assert.deepEqual(describe(extension({ name: '__MSG_appName__', description: '__MSG_appDesc__' }, { version: '1.0' })), {
    id: 'abc', name: 'abc', version: '1.0', description: '', options: false,
  })
})

test('optionsUrl is the extension\'s options page, either way the manifest names it', () => {
  assert.equal(optionsUrl(extension({ options_ui: { page: 'options.html' } })), 'chrome-extension://abc/options.html')
  assert.equal(optionsUrl(extension({ options_page: '/settings/index.html' })), 'chrome-extension://abc/settings/index.html')
  assert.equal(optionsUrl(extension({})), null)
})

test('iconFile picks the smallest icon at least that big, else the biggest', () => {
  const manifest = { icons: { 16: 'icons/16.png', 48: 'icons/48.png', 128: '/icons/128.png' } }
  assert.equal(iconFile(manifest, 32), 'icons/48.png')
  assert.equal(iconFile(manifest, 16), 'icons/16.png')
  assert.equal(iconFile(manifest, 256), 'icons/128.png')
  assert.equal(iconFile({}, 32), null)
  assert.equal(iconFile({ icons: { big: 'x.png', 0: 'y.png' } }, 32), null)
})

test('warnings word what an extension may do, every site before the rest', () => {
  assert.deepEqual(warnings({ permissions: ['storage', 'tabs', 'contextMenus'], origins: ['<all_urls>'] }), [
    'Read and change all your data on all websites',
    'Read your browsing history',
  ])
  assert.deepEqual(warnings({ permissions: ['notifications', 'clipboardWrite'] }), ['Modify data you copy and paste', 'Display notifications'])
  assert.deepEqual(warnings({}), [])
})

test('warnings name up to three sites, then say a number of them', () => {
  assert.deepEqual(warnings({ origins: ['https://*.github.com/*', 'https://github.com/*'] }), ['Read and change your data on github.com'])
  assert.deepEqual(warnings({ origins: ['https://b.com/*', 'https://a.com:8080/*'] }), ['Read and change your data on a.com and b.com'])
  assert.deepEqual(warnings({ origins: ['https://a.com/*', 'https://b.com/*', 'https://c.com/*'] }), ['Read and change your data on a.com, b.com and c.com'])
  assert.deepEqual(warnings({ origins: ['https://a.com/*', 'https://b.com/*', 'https://c.com/*', 'https://d.com/*'] }), ['Read and change your data on a number of websites'])
  // Files are no site; every host of a scheme is every site.
  assert.deepEqual(warnings({ origins: ['file:///*'] }), [])
  assert.deepEqual(warnings({ origins: ['https://*/*'] }), ['Read and change all your data on all websites'])
})

test('asks counts host permissions and content scripts as sites, and Manifest V2 sites among permissions', () => {
  assert.deepEqual(asks({
    manifest_version: 3,
    permissions: ['storage'],
    host_permissions: ['https://a.com/*'],
    content_scripts: [{ matches: ['https://b.com/*'] }, {}],
  }), { permissions: ['storage'], origins: ['https://a.com/*', 'https://b.com/*'] })
  assert.deepEqual(asks({ manifest_version: 2, permissions: ['tabs', 'http://*/*'] }), { permissions: ['tabs', 'http://*/*'], origins: ['tabs', 'http://*/*'] })
  assert.deepEqual(asks({}), { permissions: [], origins: [] })
})
