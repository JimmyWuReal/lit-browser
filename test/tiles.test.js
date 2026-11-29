const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tiles = require('../src/tiles')

const page = (id) => ({ id, title: id, url: `https://${id}.com/`, icon: '' })

test('clean keeps pages only, up to the most there is room for', () => {
  const saved = [page('a'), { id: 'f', title: 'Folder', items: [page('b')] }, { url: 'two words' }, page('c')]
  assert.deepEqual(tiles.clean(saved).map((item) => item.id), ['a', 'c'])
  const many = Array.from({ length: tiles.MAX + 5 }, (_, at) => page(`site${at}`))
  assert.equal(tiles.clean(many).length, tiles.MAX)
  assert.deepEqual(tiles.clean('nope'), [])
})

test('save and load round-trip, and a missing file is no shortcuts', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lit-tiles-'))
  const file = path.join(folder, 'tiles.json')
  assert.deepEqual(tiles.load(file), [])
  tiles.save(file, [page('a'), page('b')])
  assert.deepEqual(tiles.load(file), [page('a'), page('b')])
  fs.rmSync(folder, { recursive: true })
})

test('label is the name, or else the site without www', () => {
  assert.equal(tiles.label({ title: ' GitHub ', url: 'https://github.com/' }), 'GitHub')
  assert.equal(tiles.label({ title: '', url: 'https://www.chess.com/play' }), 'chess.com')
  assert.equal(tiles.label({ title: ' ', url: 'http://localhost:3000/' }), 'localhost')
  assert.equal(tiles.label({ title: '', url: 'file:///tmp/a.html' }), 'file:///tmp/a.html')
})

test('icons are looked for in what the page names, biggest first, then /favicon.ico', () => {
  const html = `<head>
    <link rel="icon" href="/small.png" sizes="16x16">
    <link rel="apple-touch-icon" href="/touch.png" sizes="180x180">
    <LINK REL='shortcut icon' HREF=big.png sizes="48x48">
    <link rel="icon" type="image/svg+xml" href="https://cdn.example/logo.svg?v=1&amp;x=2">
    <link rel="stylesheet" href="/style.css">
    <link rel="icon" href="/small.png">
  </head>`
  assert.deepEqual(tiles.iconAddresses(html, 'https://example.com/app/'), [
    'https://cdn.example/logo.svg?v=1&x=2',
    'https://example.com/app/big.png',
    'https://example.com/small.png',
    'https://example.com/touch.png',
    'https://example.com/favicon.ico',
  ])
  assert.deepEqual(tiles.iconAddresses('', 'http://localhost:3000/a'), ['http://localhost:3000/favicon.ico'])
  assert.deepEqual(tiles.iconAddresses('<link rel="icon" href="/a.png">', 'file:///tmp/a.html'), [])
})

test('any page of the same site can give a shortcut its icon', () => {
  assert.equal(tiles.sameSite('https://x.com/', 'https://x.com/home'), true)
  assert.equal(tiles.sameSite('https://x.com/', 'http://x.com/'), false)
  assert.equal(tiles.sameSite('https://x.com/', 'https://www.x.com/'), false)
  assert.equal(tiles.sameSite('file:///tmp/a.html', 'file:///tmp/a.html'), false)
  assert.equal(tiles.sameSite('https://x.com/', 'not an address'), false)
})

test('a page naming endless sizes is read without failing', () => {
  const sizes = Array.from({ length: 200000 }, () => '16x16').join(' ')
  assert.deepEqual(tiles.iconAddresses(`<link rel="icon" href="/a.png" sizes="${sizes} 64x64">`, 'https://example.com/'), ['https://example.com/a.png', 'https://example.com/favicon.ico'])
})
