// Theme: light or dark, and the accent color, from the Theme and Accent
// color settings (Appearance). Lit's pages draw with the tokens in
// src/theme.css; main sets light or dark for the whole app (and so for web
// pages too) with nativeTheme, and sends the accent to its pages, which
// src/preload.js puts on each one. Plain Node, so it is tested in
// test/theme.test.js.

const MODES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

// The accents to pick from, then any color as #rrggbb. Orange is the flame
// in Lit's icon. Graphite is no color: white in the dark theme and black in
// the light one, as Lit looked before it had an accent.
const ACCENTS = [
  { value: 'orange', label: 'Orange', color: '#ff6a2b' },
  { value: 'red', label: 'Red', color: '#f04646' },
  { value: 'pink', label: 'Pink', color: '#ec4c9a' },
  { value: 'purple', label: 'Purple', color: '#8b5cf6' },
  { value: 'blue', label: 'Blue', color: '#3b82f6' },
  { value: 'teal', label: 'Teal', color: '#14b8a6' },
  { value: 'green', label: 'Green', color: '#22c55e' },
  { value: 'yellow', label: 'Yellow', color: '#f5b70a' },
  { value: 'graphite', label: 'Graphite', color: null },
]
const DEFAULT_ACCENT = 'orange'

const isHex = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const isAccent = (value) => ACCENTS.some((accent) => accent.value === value) || isHex(value)

// sRGB relative luminance of #rrggbb, 0 to 1.
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// White on `hex`, or black on a light one (yellow, a pastel). Strict
// contrast would pick black for every mid-tone too, which looks wrong on
// a blue or an orange button.
const textOn = (hex) => (luminance(hex) > 0.45 ? '#000' : '#fff')

// What a page's :root gets for the setting: { accent, onAccent }, as CSS
// values. Graphite takes the theme's own strongest text and its window.
function accentStyle(value) {
  const preset = ACCENTS.find((accent) => accent.value === value)
  if (preset && !preset.color) return { accent: 'var(--strong)', onAccent: 'var(--bg)' }
  const color = preset ? preset.color : isHex(value) ? value.toLowerCase() : ACCENTS[0].color
  return { accent: color, onAccent: textOn(color) }
}

// The same in plain colors, for a web page, which has no theme.css (the
// swipe arrow, src/page.js): Graphite is white in the dark theme, black in
// the light one.
function solidAccent(value, dark) {
  const style = accentStyle(value)
  if (!style.accent.startsWith('var(')) return style
  return dark ? { accent: '#fff', onAccent: '#000' } : { accent: '#000', onAccent: '#fff' }
}

// A window's color before its page draws, matching --bg in src/theme.css.
const windowColor = (dark, isPrivate = false) => (isPrivate ? (dark ? '#0c0a12' : '#ebe7f5') : dark ? '#000000' : '#ececee')

module.exports = { MODES, ACCENTS, DEFAULT_ACCENT, isAccent, accentStyle, solidAccent, windowColor, textOn }
