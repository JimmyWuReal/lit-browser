// One explicit request, one snapshot of the main document. Node references
// and originals stay in an isolated world. Only plain strings cross to main.
const WORLD = 1004
const languages = {
  ar: 'Arabic', bn: 'Bengali', 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)',
  cs: 'Czech', da: 'Danish', nl: 'Dutch', en: 'English', fil: 'Filipino', fi: 'Finnish',
  fr: 'French', de: 'German', el: 'Greek', he: 'Hebrew', hi: 'Hindi', hu: 'Hungarian',
  id: 'Indonesian', it: 'Italian', ja: 'Japanese', ko: 'Korean', ms: 'Malay', no: 'Norwegian',
  fa: 'Persian', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', es: 'Spanish',
  sv: 'Swedish', ta: 'Tamil', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', vi: 'Vietnamese',
}

function collect(id, url) {
  if (location.href !== url || !document.body) return []
  const entries = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let size = 0
  for (let node; (node = walker.nextNode());) {
    const original = node.data
    const parent = node.parentElement
    if (!/\p{L}/u.test(original) || !parent || parent.isContentEditable || parent.translate === false ||
        parent.closest('script,style,noscript,textarea,select,option,code,pre,kbd,samp,[hidden],[inert],[aria-hidden="true"],[role="textbox"],.notranslate')) continue
    range.selectNodeContents(node)
    if (!range.getClientRects().length || getComputedStyle(parent).visibility !== 'visible') continue
    if (parent.closest('[translate="no" i]') || getComputedStyle(parent).webkitTextSecurity !== 'none') continue
    size += original.length
    if (size > 200000 || entries.length >= 10000) return 'large'
    entries.push({ node, original, parent })
  }
  // Never replace markup, or overwrite an edit the site made in the meantime.
  globalThis.litTranslation = (request, results) => {
    if (request !== id) return false
    let changed = false
    for (const [index, entry] of entries.entries()) {
      const { node, original, translated } = entry
      if (!node.isConnected || node.parentElement !== entry.parent || entry.parent.isContentEditable) continue
      if (results && node.data === original) {
        entry.translated = original.replace(original.trim(), () => results[index])
        node.data = entry.translated
        changed = true
      } else if (!results && node.data === translated) node.data = original
    }
    if (!results) delete globalThis.litTranslation
    return changed
  }
  return entries.map(({ original }) => original.trim())
}

// Repeated q fields keep text nodes separate, even when a translation
// rearranges punctuation or line breaks. Apply only after every batch succeeds.
async function translate(texts, target, signal) {
  const url = 'https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=' + target
  // Split unusually long nodes without cutting a surrogate pair.
  const parts = texts.map((text) => text.match(/[\s\S]{1,4500}/gu))
  const translated = new Map()
  let batch = []
  let length = 0
  async function send() {
    const body = new URLSearchParams()
    for (const text of batch) body.append('q', text)
    const response = await fetch(url, { method: 'POST', body, redirect: 'error', signal })
    if (!response.ok) throw new Error('Translation failed')
    const rows = await response.json()
    if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('Missing translations')
    for (const [i, row] of rows.entries()) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0].trim()) throw new Error('Invalid translation')
      translated.set(batch[i], row[0])
    }
    batch = []
    length = 0
  }
  for (const text of new Set(parts.flat())) {
    if (batch.length && (length + text.length > 4500 || batch.length >= 100)) await send()
    batch.push(text)
    length += text.length
  }
  if (batch.length) await send()
  return parts.map((chunks) => chunks.map((text) => translated.get(text)).join(' '))
}

function run(page, code) {
  return page.executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
}

async function apply(page, { id, url, target, controller }) {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
  const texts = await run(page, `(${collect})(${id}, ${JSON.stringify(url)})`)
  signal.throwIfAborted()
  if (texts === 'large') return 'large'
  if (!texts.length) return false
  const results = await translate(texts, target, signal)
  signal.throwIfAborted()
  return run(page, `globalThis.litTranslation?.(${id}, ${JSON.stringify(results)})`)
}

function restore(page, id) {
  return run(page, `globalThis.litTranslation?.(${id})`)
}

module.exports = { languages, translate, apply, restore }
