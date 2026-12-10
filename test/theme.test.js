const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ACCENTS, DEFAULT_ACCENT, isAccent, accentStyle, solidAccent, windowColor, textOn } = require('../src/theme')

test('accents are presets or any #rrggbb', () => {
  for (const { value } of ACCENTS) assert.ok(isAccent(value), value)
  assert.ok(isAccent('#12abEF'))
  for (const value of ['', 'teal ', '#123', '#1234567', 'red;', null, 5]) assert.ok(!isAccent(value), String(value))
  assert.ok(ACCENTS.some(({ value }) => value === DEFAULT_ACCENT))
})

test('an accent gets the text that reads on it', () => {
  assert.equal(textOn('#ffffff'), '#000')
  assert.equal(textOn('#000000'), '#fff')
  assert.equal(textOn('#f5b70a'), '#000')
  assert.equal(textOn('#3b82f6'), '#fff')
  assert.equal(textOn('#8b5cf6'), '#fff')
  assert.deepEqual(accentStyle('#8B5CF6'), { accent: '#8b5cf6', onAccent: '#fff' })
  assert.deepEqual(accentStyle('orange'), { accent: '#ff6a2b', onAccent: '#fff' })
})

test('graphite uses the theme’s own colors, and nonsense the default', () => {
  assert.deepEqual(accentStyle('graphite'), { accent: 'var(--strong)', onAccent: 'var(--bg)' })
  assert.deepEqual(accentStyle('nope'), accentStyle(DEFAULT_ACCENT))
})

test('window colors match --bg in theme.css', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/theme.css'), 'utf8')
  const [dark, light] = [...css.matchAll(/^\s+--bg: (#[0-9a-f]+);/gm)].map((match) => match[1])
  const hex = (color) => color.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3')
  assert.equal(windowColor(true), hex(dark))
  assert.equal(windowColor(false), hex(light))
  assert.match(css, new RegExp(`--bg: ${windowColor(true, true)};`))
  assert.match(css, new RegExp(`--bg: ${windowColor(false, true)};`))
})

test('every one of Lit’s pages uses the theme', () => {
  const folder = path.join(__dirname, '../src')
  for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.html'))) {
    assert.match(fs.readFileSync(path.join(folder, name), 'utf8'), /<link rel="stylesheet" href="theme.css">/, name)
  }
})

test('solidAccent gives web pages Graphite as plain black or white', () => {
  assert.deepEqual(solidAccent('graphite', true), { accent: '#fff', onAccent: '#000' })
  assert.deepEqual(solidAccent('graphite', false), { accent: '#000', onAccent: '#fff' })
  assert.deepEqual(solidAccent('orange', true), accentStyle('orange'))
})
