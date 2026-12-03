// The questions a tab waits on in the toolbar: its permission requests and
// sign-ins, each a queue answered one prompt at a time, oldest first, and its
// offers to save what was typed. Plain data, so it is tested in
// test/prompts.test.js; main calls the callbacks each step hands back, and
// keeps the queues on the tab.
const permissions = require('./permissions')
const { brandOf } = require('./autofill')

// Permission prompts, each { id, site, kinds, callbacks }: `kinds` is the
// whole request, which settles it, while the prompt asks only about the
// undecided ones. The same request asked again joins the one waiting.
// A page can ask to open apps as often as it likes, each scheme a kind of
// its own, so a tab asks about one at a time and refuses others meanwhile.
// The same one asked again takes its place: Allow opens the last link, once.
// Answers the tab's prompts after the request `id` for `kinds` on `site`,
// and the callbacks to refuse.
function ask(prompts, { id, site, kinds }, callback) {
  const same = prompts.find((prompt) => prompt.site === site && prompt.kinds.join() === kinds.join())
  const toApp = permissions.isApp(kinds[0])
  if (!same) {
    if (toApp && prompts.some((prompt) => permissions.isApp(prompt.kinds[0]))) return { prompts, refused: [callback] }
    return { prompts: [...prompts, { id, site, kinds, callbacks: [callback] }], refused: [] }
  }
  const joined = { ...same, callbacks: toApp ? [callback] : [...same.callbacks, callback] }
  return { prompts: prompts.map((prompt) => (prompt === same ? joined : prompt)), refused: toApp ? same.callbacks : [] }
}

// The prompts the saved choices now decide, as `status(prompt)` says
// ('allow', 'block' or 'ask'), are answered; the rest wait. Allow opens an
// app only for the prompt it was clicked on (`answered`): a request waiting
// elsewhere, in a tab that may be hidden, has its own link, and is refused.
// Answers the prompts left and [callbacks, allowed] pairs.
function settle(prompts, status) {
  const left = []
  const answers = []
  for (const prompt of prompts) {
    const answer = status(prompt)
    if (answer === 'ask') left.push(prompt)
    else answers.push([prompt.callbacks, answer === 'allow' && (prompt.answered || !permissions.isApp(prompt.kinds[0]))])
  }
  return { prompts: left, answers }
}

// What the toolbar shows for a tab: its oldest request, asking about
// `undecided(prompt)`, else its offer to save a password, else its offer to
// save an address or card (`fillOffer`, see offerFor in src/autofill.js), or
// undefined.
function shown({ prompts: [prompt], offer, fillOffer }, undecided) {
  if (prompt) {
    const site = permissions.label(prompt.site)
    const kinds = undecided(prompt)
    const does = permissions.describe(kinds)
    return {
      id: prompt.id, site, kinds, says: `wants to ${does}`,
      allow: { text: 'Allow', label: `Allow ${site} to ${does}` },
      block: { text: 'Block', label: `Block ${site} from being able to ${does}` },
    }
  }
  if (offer) {
    const site = permissions.label(offer.site)
    const update = offer.action === 'update'
    const text = update ? 'Update' : 'Save'
    const whose = offer.username ? ` for ${offer.username}` : ''
    return {
      id: offer.id, site, kinds: ['password'], says: `— ${text.toLowerCase()} password${whose}?`,
      allow: { text, label: `${text} password${whose} on ${site}` },
      // A site with a saved password was never refused one.
      block: update ? null : { text: 'Never', label: `Never save passwords for ${site}` },
    }
  }
  if (!fillOffer) return undefined
  const site = permissions.label(fillOffer.site)
  const text = fillOffer.action === 'update' ? 'Update' : 'Save'
  const what = fillOffer.kind === 'card'
    ? `card ${brandOf(fillOffer.card.number)} •••• ${fillOffer.card.number.slice(-4)}`
    : `address ${fillOffer.address.street.split('\n')[0]}`
  return {
    id: fillOffer.id, site, kinds: [fillOffer.kind], says: `— ${text.toLowerCase()} ${what}?`,
    allow: { text, label: `${text} ${what}` },
    block: null,
  }
}

// Sign-in prompts, each { id, callbacks } and what signIn.describe says (see
// src/signin.js). A request the same answer fits (its `key`) joins the one
// waiting, which then says the last try failed if either did.
function askSignIn(signIns, { id, ...request }, callback) {
  const same = signIns.find((prompt) => prompt.key === request.key)
  if (!same) return [...signIns, { id, ...request, callbacks: [callback] }]
  const joined = { ...same, retry: same.retry || request.retry, callbacks: [...same.callbacks, callback] }
  return signIns.map((prompt) => (prompt === same ? joined : prompt))
}

module.exports = { ask, settle, shown, askSignIn }
