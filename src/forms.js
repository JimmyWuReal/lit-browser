// Runs in every web page's top frame, in a world apart from the page's own
// scripts, for saved addresses and cards (src/autofill.js). It tells main when
// someone clicks a field of an address or card form, fills the one they pick,
// and says what a form held when it was sent, so main can offer to save it.
// It knows nothing saved until something is picked. Frames inside a page get
// none of this, so a card form in a payment provider's frame isn't filled.
// Sandboxed, so it can require nothing but electron. Telling what a field is
// for is plain (no DOM), so it is tested in test/forms.test.js.
//
// Fields are named by their autocomplete names (the HTML standard's), which
// main's values use too.

const ADDRESS_KINDS = ['name', 'given-name', 'family-name', 'organization', 'street-address', 'address-line1', 'address-line2', 'address-line3',
  'address-level2', 'address-level1', 'postal-code', 'country', 'tel', 'email']
const CARD_KINDS = ['cc-name', 'cc-given-name', 'cc-family-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc']
const groupOf = (kind) => (ADDRESS_KINDS.includes(kind) ? 'address' : CARD_KINDS.includes(kind) ? 'card' : null)
// What a site's autocomplete may say for the same thing.
const ALIASES = { 'country-name': 'country', 'tel-national': 'tel' }
// Autocomplete names for anything else: such a field is never filled.
const OTHERS = /^(username|(current|new)-password|one-time-code|webauthn|nickname|honorific-(prefix|suffix)|additional-name|organization-title|address-level[34]|tel-(country-code|area-code|local(-prefix|-suffix)?|extension)|cc-(type|additional-name)|transaction-(currency|amount)|language|bday(-day|-month|-year)?|sex|url|photo|impp)$/

// Words in a field's name, id, label or placeholder, as the site wrote them in
// any case: billingFirstName and billing_first_name both read 'billing first
// name', and address2 'address 2'.
const words = (text) => text
  .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
  .replace(/(\p{L})(\d)|(\d)(\p{L})/gu, '$1$3 $2$4')
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()

// What fields with no autocomplete name are, by their words, first match
// first. Never anything that reads as one of SKIP.
const SKIP = /\b(user ?name|login|nick ?name|middle|search|coupon|promo|voucher|gift|captcha|otp|one time|password|referral|quantity|qty)\b/
const CSC = /\b(cvc ?2?|cvv ?2?|cvn|csc|cid|security code|card verification|verification (code|number|value))\b|安全碼|安全码|檢查碼|驗證碼|验证码/
const MONTH = /\b(month|mm|exp(iry|iration)? ?m)\b|月/
const YEAR = /\b(year|yy|yyyy|exp(iry|iration)? ?y)\b|年/
const EXPIRY = /\b(exp|expiry|expiration|expires|valid (thru|through|until)|good thru)\b|有效期|到期/
const CARDISH = /\b(cc|card|credit|debit|payment)\b|卡/
const DAY = /\b(dd|day|birth|dob)\b/
const RULES = [
  ['cc-name', /\b(name on (the )?card|card ?holder|cardholder|cc name|card name|holder name|nameoncard)\b|持卡人/],
  ['cc-number', /\b(card ?(number|no|num|nr)|cc ?(number|num|no)|ccnum|cardnumber|credit ?card|debit ?card)\b|卡號|卡号/],
  ['email', /\b(e ?mail)\b|電子郵件|电子邮件|郵箱|邮箱|メール/],
  ['tel', /\b(phone|mobile|telephone|tel|cell|cellphone)\b|電話|电话|手機|手机/],
  ['organization', /\b(company|organi[sz]ation|business|firm)\b|公司/],
  ['postal-code', /\b(zip|zipcode|postal|postcode|post code)\b|郵遞區號|郵政編碼|邮编|邮政编码|郵便番号/],
  ['country', /\b(country|nation)\b|國家|国家/],
  ['address-line3', /\b(address|addr) ?(line)? ?3\b/],
  ['address-line2', /\b((address|addr) ?(line)? ?2|apt|apartment|suite|unit|building|bldg|floor|flat)\b/],
  ['address-line1', /\b(address|addr|street) ?(line)? ?1\b/],
  ['address-level1', /\b(state|province|region|county|prefecture)\b|縣市|省|州/],
  ['address-level2', /\b(city|town|suburb|locality|municipality)\b|城市|鄉鎮/],
  ['street-address', /\b(address|addr|street)\b|地址|住址/],
  ['given-name', /\b(first ?name|given ?name|fname|forename)\b|名字/],
  ['family-name', /\b(last ?name|family ?name|surname|lname)\b|姓氏/],
  ['name', /\b(full ?name|name|recipient)\b|姓名|收件人|氏名/],
]
// The parts of where an address is, emptied when a picked one has nothing for
// them; and what can be typed in several boxes of a few characters each.
const PLACE = ['street-address', 'address-line1', 'address-line2', 'address-line3', 'address-level2', 'address-level1', 'postal-code', 'country']
const SPLITS = ['cc-number', 'tel']
// Fields that can hold any of these. Others (dates, checkboxes) never do.
const TYPES = ['text', 'email', 'tel', 'number', 'search', '']

// What a field is for: { kind, token, explicit }, or null for anything else.
// `field` is { autocomplete, type, tag, text }: `tag` 'input', 'select' or
// 'textarea', and `text` its name, id, label and placeholder together.
// `token` keeps forms' shipping and billing parts apart; `explicit` is a
// kind the site named itself.
function kindOf({ autocomplete = '', type = 'text', tag = 'input', text = '' }) {
  // A month field is a card's expiry only when the site says so.
  const monthField = tag === 'input' && type === 'month'
  if (tag === 'input' && !TYPES.includes(type) && !monthField) return null
  const tokens = autocomplete.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const token = tokens.filter((each) => /^section-|^(shipping|billing)$/.test(each)).join(' ')
  const named = tokens.map((each) => ALIASES[each] || each).findLast((each) => groupOf(each) || OTHERS.test(each))
  if (named) return groupOf(named) && (!monthField || named === 'cc-exp') ? { kind: named, token, explicit: true } : null
  if (monthField) return null
  const said = words(text)
  if (SKIP.test(said)) return null
  const found = (kind) => ({ kind, token, explicit: false })
  if (CSC.test(said)) return found('cc-csc')
  const month = MONTH.test(said)
  const year = YEAR.test(said)
  const forCard = EXPIRY.test(said) || CARDISH.test(said)
  if (month && year && !DAY.test(said)) return found('cc-exp')
  if ((month || year) && forCard && !DAY.test(said)) return found(month ? 'cc-exp-month' : 'cc-exp-year')
  if (EXPIRY.test(said) && tag !== 'select') return found('cc-exp')
  const [kind] = RULES.find(([, pattern]) => pattern.test(said)) || []
  if (kind) return found(kind)
  if (type === 'email') return found('email')
  if (type === 'tel') return found('tel')
  return null
}

// Which part of a form each field is in, as an index into `fields` ({ kind,
// token } or null, in the page's order): a number per field, null for one
// that is neither an address's nor a card's. A part ends where its kind of
// field comes again (a billing address after a shipping one), unless right
// after another of the same (a phone number or card number split in boxes),
// or where the site names another part.
function sectionsOf(fields) {
  const result = fields.map(() => null)
  let next = 0
  for (const group of ['address', 'card']) {
    let section = -1
    let seen = new Set()
    let token = ''
    let last = null
    fields.forEach((field, i) => {
      if (!field || groupOf(field.kind) !== group) return
      const repeats = seen.has(field.kind) && last !== field.kind
      if (section < 0 || repeats || (field.token && token && field.token !== token)) {
        section = next++
        seen = new Set()
        token = ''
      }
      seen.add(field.kind)
      token ||= field.token
      last = field.kind
      result[i] = section
    })
  }
  return result
}

// Whether a part is worth filling: a card's has its number; an address's
// has three kinds of field, or the one clicked is named so by the site.
function fills(group, kinds, explicit) {
  return group === 'card' ? kinds.has('cc-number') : kinds.size >= 3 || explicit
}

// What a field of `kind` gets from `values` (by autocomplete name, as main
// sends them): its street in lines, in one, or split; its card's expiry in the
// form the field asks for. `field` is { tag, type, maxLength, placeholder },
// and `kinds` every kind in its part of the form.
function valueFor(kind, values, { tag = 'input', type = 'text', maxLength = -1, placeholder = '' }, kinds) {
  const street = (values['street-address'] || '').split('\n').filter(Boolean)
  const year = values['cc-exp-year'] || ''
  const short = tag !== 'select' && (maxLength === 2 || /^\s*(yy|aa|jj)\s*$/i.test(placeholder))
  switch (kind) {
    case 'street-address': return street.join(tag === 'textarea' ? '\n' : ', ')
    case 'address-line1': return kinds.has('address-line2') ? street[0] || '' : street.join(', ')
    case 'address-line2': return kinds.has('address-line3') ? street[1] || '' : street.slice(1).join(', ')
    case 'address-line3': return street.slice(2).join(', ')
    case 'cc-exp-year': return short ? year.slice(2) : year
    case 'cc-exp': {
      if (!year || !values['cc-exp-month']) return ''
      if (type === 'month') return `${year}-${values['cc-exp-month']}`
      const separator = maxLength === 4 ? '' : placeholder.match(/\s*[/\-.]\s*/)?.[0] ?? '/'
      // A year as the placeholder writes it, else four digits if they fit.
      const said = placeholder.match(/(yyyy|aaaa|jjjj)|(yy|aa|jj)/i)
      const long = said ? Boolean(said[1]) : maxLength >= 2 + separator.length + 4
      return `${values['cc-exp-month']}${separator}${long ? year : year.slice(2)}`
    }
    case 'cc-csc': return ''
    default: return values[kind] ?? ''
  }
}

// The option of a select to pick for `value`, as an index into `options`
// ([{ value, text }]), or -1. Months match by number or name, years by two
// digits or four, countries by name or two-letter code.
const loose = (text) => String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const MONTH_NAMES = Array.from({ length: 12 }, (_, i) => loose(new Date(2000, i, 1).toLocaleString('en', { month: 'long' })))
function countryName(code) {
  try {
    return /^[a-z]{2}$/i.test(code) ? loose(new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase())) : ''
  } catch {
    return ''
  }
}
// The month an option's words name (April, Apr, 04 - April, 4), 1 to 12, or 0.
function monthNamed(text) {
  const words = loose(text).split(' ')
  const named = MONTH_NAMES.findIndex((name) => words.some((word) => word.length >= 3 && name.startsWith(word)))
  if (named >= 0) return named + 1
  const number = words.find((word) => /^\d{1,2}$/.test(word))
  return number && Number(number) >= 1 && Number(number) <= 12 ? Number(number) : 0
}
function optionFor(options, kind, value) {
  if (!value) return -1
  const wanted = loose(value)
  // A month by what its option says, as some sites count their values from 0.
  if (kind === 'cc-exp-month') {
    const month = Number(value)
    if (!(month >= 1 && month <= 12)) return -1
    const said = options.findIndex((option) => monthNamed(option.text) === month)
    return said >= 0 ? said : options.findIndex((option) => !monthNamed(option.text) && Number(option.value) === month)
  }
  const exact = options.findIndex((option) => loose(option.value) === wanted || loose(option.text) === wanted)
  if (exact >= 0) return exact
  if (kind === 'cc-exp-year') return options.findIndex((option) => [option.value, option.text].some((each) => loose(each) === value.slice(2)))
  if (kind === 'country') {
    return options.findIndex((option) => countryName(option.value) === wanted || countryName(option.text) === wanted || (countryName(value) && [loose(option.value), loose(option.text)].includes(countryName(value))))
  }
  // A region as 'CA - California' or 'California (CA)'.
  return options.findIndex((option) => {
    const text = loose(option.text)
    return text.startsWith(`${wanted} `) || text.endsWith(` ${wanted}`) || (!wanted.includes(' ') && text.split(' ').includes(wanted))
  })
}

// Whether a form sending to `url` would send it where someone on the network
// can read it: plain http, but to this Mac. A card never goes in such a form,
// even on a secure page (src/autofill.js has the same rule for pages).
function insecureUrl(url) {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'http:' && !(hostname === 'localhost' || hostname.endsWith('.localhost') || /^127(\.\d+){3}$/.test(hostname) || hostname === '[::1]')
  } catch {
    return false
  }
}

// What a sent form's select holds: its option's text for a country or region
// (its value may be a code), the month its text names, its value otherwise.
function selectedOf(kind, { value, text }) {
  if (kind === 'cc-exp-month' && monthNamed(text)) return String(monthNamed(text))
  return kind === 'country' || kind === 'address-level1' ? text || value : value || text
}

function start({ ipcRenderer }) {
  // A form's own action and fields, which a field named `action` or
  // `elements` would otherwise stand in for.
  const native = (name) => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name).get
  const actionOf = (form) => native('action').call(form)
  const elementsOf = (form) => [...native('elements').call(form)]
  // Shown, at a size that can be seen, and not moved off the page's left or
  // top: a page could hide fields there to be filled with more than it shows.
  function visible(field) {
    if (!field.isConnected || !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const { width, height, right, bottom } = field.getBoundingClientRect()
    return width > 1 && height > 1 && right + scrollX > 0 && bottom + scrollY > 0
  }
  const CONTROLS = 'input, select, textarea'
  const isControl = (element) => element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement
  const usable = (field) => isControl(field) && !field.disabled && !field.readOnly && visible(field)

  // A field's words: its name, id, placeholder and labels, or else the text
  // just before it, as forms often label a field that way.
  function textOf(field) {
    const labelled = (field.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && field.getRootNode().getElementById?.(id)?.textContent)
    const labels = [...(field.labels || [])].map((label) => label.textContent)
    const said = [field.getAttribute('aria-label'), ...labelled, ...labels].filter(Boolean)
    const before = said.length ? '' : field.previousElementSibling?.textContent || ''
    return [field.name, field.id, field.getAttribute('placeholder'), ...said, before.length < 60 ? before : ''].filter(Boolean).join(' ')
  }
  const describe = (field) => kindOf({ autocomplete: field.getAttribute('autocomplete') || '', type: field.type, tag: field.localName, text: textOf(field) })

  // The fields that go with one: its form's, else those in no form around it.
  function fieldsWith(element) {
    const form = element instanceof HTMLFormElement ? element : element.form ?? element.closest?.('form')
    const all = form ? elementsOf(form) : [...element.getRootNode().querySelectorAll(CONTROLS)].filter((each) => !each.form)
    return all.filter(usable)
  }

  // The part of the form `target` is in, when it is one to fill: { group,
  // fields: [{ field, kind }], kinds }, or null. Never in a form that asks for a
  // password: its fields are for signing in (see src/page.js).
  function partAt(target) {
    if (!usable(target) || (target instanceof HTMLInputElement && !TYPES.includes(target.type))) return null
    const all = fieldsWith(target)
    if (all.some((field) => field.type === 'password')) return null
    const described = all.map(describe)
    const sections = sectionsOf(described)
    const at = all.indexOf(target)
    if (at < 0 || sections[at] === null) return null
    const fields = all.flatMap((field, i) => (sections[i] === sections[at] ? [{ field, kind: described[i].kind }] : []))
    const kinds = new Set(fields.map((each) => each.kind))
    const group = groupOf(described[at].kind)
    if (group === 'card' && sendsInsecurely(target.form ?? target.closest('form'))) return null
    return fills(group, kinds, described[at].explicit) ? { group, fields, kinds } : null
  }
  // Whether a form, or any of its buttons, sends where a card isn't safe.
  function sendsInsecurely(form) {
    if (!form) return false
    const actions = [actionOf(form), ...elementsOf(form).filter((each) => each.hasAttribute('formaction')).map((each) => each.formAction)]
    return actions.some(insecureUrl)
  }

  // The list of saved addresses or cards shows when someone clicks such a
  // field, tabs into it or presses ↓ in it; never because the page moved
  // focus there. Main answers with autofill-fill, naming this `request`.
  let request = 0
  let asked = null
  let anchor = null
  function ask(target) {
    // A select's or month field's own keys and picker stay its own.
    const part = target instanceof HTMLSelectElement || target.type === 'month' ? null : partAt(target)
    if (!part) return dismiss()
    asked = { target, group: part.group }
    anchor = target
    const { left, top, bottom, width } = target.getBoundingClientRect()
    ipcRenderer.send('autofill-field', { request: ++request, group: part.group, x: left, top, y: bottom, width })
  }
  function dismiss() {
    if (!anchor) return
    anchor = null
    ipcRenderer.send('autofill-field-left')
  }
  const targetOf = (event) => event.composedPath()[0]
  addEventListener('click', (event) => { if (event.isTrusted && isControl(targetOf(event))) ask(targetOf(event)) }, true)
  addEventListener('keyup', (event) => { if (event.isTrusted && event.key === 'Tab') ask(targetOf(event)) }, true)
  addEventListener('keydown', (event) => {
    // With the list open, main takes the key.
    if (event.isTrusted && event.key === 'ArrowDown' && !event.isComposing) ask(targetOf(event))
  }, true)
  addEventListener('focusout', dismiss, true)
  addEventListener('scroll', dismiss, true)
  addEventListener('resize', dismiss)

  // Fields filled here and not typed in since, which picking another address
  // fills again; others are filled only while empty, or when clicked.
  const filled = new WeakSet()
  addEventListener('input', (event) => {
    if (!event.isTrusted) return
    filled.delete(targetOf(event))
    dismiss()
  }, true)

  // This world's own setter, so frameworks that watch theirs see a change.
  function put(field, kind, value) {
    if (field instanceof HTMLSelectElement) {
      const index = optionFor([...field.options].map((option) => ({ value: option.value, text: option.text })), kind, value)
      if (index < 0) return false
      if (field.selectedIndex === index) return true
      field.selectedIndex = index
    } else {
      field.value = field.maxLength > 0 ? value.slice(0, field.maxLength) : value
    }
    filled.add(field)
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }
  // Fills the whole part `target` is in from `values`, over what was there, so
  // an address or card is never mixed with another: what `values` has nothing
  // for is emptied if it filled it before or it is part of the place, while
  // a name, email or phone typed stays.
  // A box of a number split in several gets its share. Answers the kinds of
  // the selects it couldn't fill.
  function fill(target, group, values, only = null) {
    const part = partAt(target)
    if (part?.group !== group) return new Set()
    const missed = new Set()
    const { fields, kinds } = part
    for (const [i, { field, kind }] of fields.entries()) {
      if (only && !only.has(kind)) continue
      const value = valueFor(kind, values, { tag: field.localName, type: field.type, maxLength: field.maxLength, placeholder: field.getAttribute('placeholder') || '' }, kinds)
      if (!value) {
        // What the last one picked filled and this one has nothing for goes,
        // as does any part of a place it has nothing for, so two never mix.
        if (!only && (filled.has(field) || PLACE.includes(kind))) clear(field)
        filled.delete(field)
        continue
      }
      // A number split in boxes: this box's share is what the boxes before
      // it left.
      const run = fields.slice(0, i).reverse()
      const before = run.findIndex((each) => each.kind !== kind)
      const boxes = (before < 0 ? run : run.slice(0, before)).reverse()
      const split = SPLITS.includes(kind) && (boxes.length || fields[i + 1]?.kind === kind) && [...boxes.map((each) => each.field), field].every((each) => each.maxLength > 0)
      const share = split ? splitShare(value, boxes.map((each) => each.field.maxLength), field.maxLength) : value
      if (!put(field, kind, share) && field instanceof HTMLSelectElement) missed.add(kind)
    }
    return missed
  }
  // Empties a field, or a select back to its option for none, if it has one.
  function clear(field) {
    if (field instanceof HTMLSelectElement) {
      const none = [...field.options].findIndex((option) => !option.value)
      if (none >= 0 && field.selectedIndex !== none) {
        field.selectedIndex = none
        field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        field.dispatchEvent(new Event('change', { bubbles: true }))
      }
    } else if (field.value) put(field, '', '')
  }
  // A split value's part for a box after boxes of `lengths`, of `length`.
  function splitShare(value, lengths, length) {
    const plain = value.replace(/[\s-]/g, '')
    const start = lengths.reduce((sum, each) => sum + Math.max(each, 0), 0)
    return length > 0 ? plain.slice(start, start + length) : plain.slice(start)
  }
  ipcRenderer.on('autofill-fill', (_event, { request: answering, site, values }) => {
    if (answering !== request || site !== location.origin || !asked) return
    const { target, group } = asked
    asked = null
    dismiss()
    const missed = fill(target, group, values)
    // A region's list often comes only once its country is chosen.
    if (missed.size) setTimeout(() => fill(target, group, values, missed), 300)
  })

  // What a form held as it was sent: each address part's values and the
  // card's, by autocomplete name, for main to offer to save. Only what main
  // says may be saved now leaves the page: asked each time, as Settings can
  // change it, and now, as the page may be about to go.
  function sent(element) {
    const all = fieldsWith(element)
    const described = all.map(describe)
    if (!described.some(Boolean)) return
    const saves = ipcRenderer.sendSync('autofill-saves')
    if (!saves?.address && !saves?.card) return
    const sections = sectionsOf(described)
    const parts = new Map()
    all.forEach((field, i) => {
      // A card's security code is never sent, nor saved.
      if (sections[i] === null || described[i].kind === 'cc-csc') return
      const { kind } = described[i]
      const option = field instanceof HTMLSelectElement ? field.selectedOptions[0] : null
      const value = (option ? selectedOf(kind, { value: option.value, text: option.text }) : field.value).trim()
      if (!value) return
      if (!parts.has(sections[i])) parts.set(sections[i], { group: groupOf(kind), values: {} })
      const { values } = parts.get(sections[i])
      // A split number comes together again.
      values[kind] = (kind === 'cc-number' || kind === 'tel') && values[kind] ? values[kind] + value : value
    })
    const addresses = saves.address ? [...parts.values()].filter((part) => part.group === 'address' && (part.values['street-address'] || part.values['address-line1'])).map((part) => part.values).slice(0, 3) : []
    const card = saves.card ? [...parts.values()].find((part) => part.group === 'card' && part.values['cc-number'])?.values || null : null
    if (addresses.length || card) ipcRenderer.send('autofill-submitted', { addresses, card })
  }
  addEventListener('submit', (event) => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) sent(event.target)
  }, true)
  // Checkouts that send their form themselves, with a button outside of one,
  // or one the page handles: what is around the button is sent.
  const SENDS = /\b(pay|place order|order|buy|purchase|checkout|check out|continue|next|save|submit|confirm|complete|done|add)\b|付款|結帳|结账|下一步|送出|提交|確認|确认|儲存|保存/i
  addEventListener('click', (event) => {
    if (!event.isTrusted) return
    const button = event.composedPath().find((each) => each instanceof Element && each.matches('button, input[type=submit], input[type=button], [role=button]'))
    if (!button || button.type === 'reset') return
    // A form's own submit button sends a submit, unless the page stops it.
    const form = button.form ?? button.closest('form')
    if (form && button.type === 'submit') return setTimeout(() => { if (event.defaultPrevented) sent(button) })
    if (SENDS.test([button.textContent, button.value, button.getAttribute('aria-label')].join(' '))) sent(button)
  }, true)
}

if (typeof window !== 'undefined') {
  if (window === window.top && /^https?:$/.test(location.protocol)) start(require('electron'))
} else module.exports = { kindOf, sectionsOf, fills, valueFor, optionFor, monthNamed, selectedOf, insecureUrl, words }
