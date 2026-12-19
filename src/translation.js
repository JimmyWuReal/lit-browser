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
  if (location.href !== url || !document.body) return null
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
  // Back may restore the document itself, after the tab forgot the job.
  const restore = () => globalThis.litTranslation?.(id)
  addEventListener('pagehide', restore, { once: true })
  globalThis.litTranslation = (request, results) => {
    if (request !== id) return false
    let changed = false
    for (const [index, entry] of entries.entries()) {
      const { node, original, translated } = entry
      if (!node.isConnected) continue
      // Sites can wrap or move text after translation. Follow the same node
      // on restore, but leave any text the site has since changed alone.
      if (!results) {
        if (node.data === translated) node.data = original
      } else if (node.data === original && node.parentElement === entry.parent && !entry.parent.isContentEditable) {
        if (results[index] === original.trim()) continue
        entry.translated = original.replace(original.trim(), () => results[index])
        node.data = entry.translated
        changed = true
      }
    }
    if (!results || !changed) {
      removeEventListener('pagehide', restore)
      delete globalThis.litTranslation
    }
    return changed
  }
  return { texts: entries.map(({ original }) => original.trim()), lang: document.documentElement.lang }
}

async function request(batch, source, target, signal) {
  const url = new URL('https://translate.googleapis.com/translate_a/t?client=gtx')
  url.searchParams.set('sl', source)
  url.searchParams.set('tl', target)
  const body = new URLSearchParams()
  for (const text of batch) body.append('q', text)
  const response = await fetch(url.href, { method: 'POST', body, redirect: 'error', signal })
  if (!response.ok) throw new Error('Translation failed')
  const rows = await response.json()
  if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('Missing translations')
  return rows
}

// Short labels rarely identify their language reliably. Prefer the declared
// language, otherwise ask once with a sample of the same eligible text.
async function sourceLanguage(texts, lang, target, signal) {
  let source = lang?.toLowerCase().split('-')[0]
  if (!Object.hasOwn(languages, source) || source === target) {
    if (texts.length === 1) return 'auto'
    const [row] = await request([texts.join(' ').slice(0, 2000)], 'auto', target, signal)
    source = Array.isArray(row) && row[1]
  }
  return source && source !== target ? source : 'auto'
}

// Repeated q fields keep text nodes separate, even when a translation
// rearranges punctuation or line breaks. Apply only after every batch succeeds.
async function translate(texts, target, signal, lang) {
  const source = await sourceLanguage(texts, lang, target, signal)
  // Split unusually long nodes without cutting a surrogate pair.
  const parts = texts.map((text) => text.match(/[\s\S]{1,4500}/gu))
  const translated = new Map()
  let batch = []
  let length = 0
  async function send() {
    const rows = await request(batch, source, target, signal)
    for (const [i, row] of rows.entries()) {
      // With sl=auto Google returns [text, language], otherwise just text.
      const text = source === 'auto' && Array.isArray(row) ? row[0] : row
      if (typeof text !== 'string' || !text.trim()) throw new Error('Invalid translation')
      translated.set(batch[i], text)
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
  const snapshot = await run(page, `(${collect})(${id}, ${JSON.stringify(url)})`)
  signal.throwIfAborted()
  if (snapshot === 'large') return 'large'
  if (!snapshot?.texts.length) return false
  const results = await translate(snapshot.texts, target, signal, snapshot.lang)
  signal.throwIfAborted()
  const changed = await run(page, `globalThis.litTranslation?.(${id}, ${JSON.stringify(results)})`)
  return changed || 'unchanged'
}

function restore(page, id) {
  return run(page, `globalThis.litTranslation?.(${id})`)
}

module.exports = { languages, translate, apply, restore }
