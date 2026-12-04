const test = require('node:test')
const assert = require('node:assert/strict')
const { createSiteCookies } = require('../src/site-cookies')

// A session's cookie jar, as far as Settings uses it. Removing a cookie takes
// every one of its name sent to the address, as Chromium does.
function fakeProfile(cookies) {
  const jar = cookies.map((cookie) => ({ path: '/', value: 'v', session: true, ...cookie }))
  const sentTo = (url, cookie) => {
    const host = new URL(url).hostname
    const domain = cookie.domain.replace(/^\./, '')
    return cookie.domain.startsWith('.') ? host === domain || host.endsWith(`.${domain}`) : host === domain
  }
  const cookieJar = {
    jar,
    get: async () => jar.map((cookie) => ({ ...cookie })),
    async remove(url, name) {
      jar.splice(0, jar.length, ...jar.filter((cookie) => !(cookie.name === name && sentTo(url, cookie))))
    },
    async set({ url, name, value, path, domain }) {
      jar.push({ name, value, path, domain: domain ?? new URL(url).hostname, session: true })
    },
  }
  return { name: 'Personal', session: { cookies: cookieJar } }
}
const names = (profile) => profile.session.cookies.jar.map((cookie) => `${cookie.domain} ${cookie.name}`).sort()

test('cookies are listed by domain', async () => {
  const profile = fakeProfile([{ domain: 'a.com', name: 'sid' }, { domain: '.a.com', name: 'pref' }, { domain: 'b.com', name: 'x' }])
  const { cookiesState } = createSiteCookies({ profileCount: () => 1 })
  const { domains } = await cookiesState(profile)
  assert.deepEqual(domains.map((domain) => domain.domain), ['a.com', 'b.com'])
  const broken = { session: { cookies: { get: async () => { throw new Error('No') } } } }
  assert.deepEqual(await cookiesState(broken), { domains: [], error: 'Couldn’t read cookies.' })
})

test('removing one cookie puts back the others of its name it took', async () => {
  const profile = fakeProfile([{ domain: 'a.com', name: 'sid' }, { domain: '.a.com', name: 'sid' }, { domain: 'b.com', name: 'x' }])
  const { removeCookies } = createSiteCookies({ profileCount: () => 1 })
  const state = await removeCookies(null, profile, { domain: 'a.com', name: 'sid', path: '/', hostOnly: true })
  assert.equal(state.error, undefined)
  assert.deepEqual(names(profile), ['.a.com sid', 'b.com x'])
})

test('removing a domain’s cookies leaves the rest', async () => {
  const profile = fakeProfile([{ domain: 'a.com', name: 'sid' }, { domain: '.a.com', name: 'pref' }, { domain: 'b.com', name: 'x' }])
  const { removeCookies } = createSiteCookies({ profileCount: () => 1 })
  await removeCookies(null, profile, { domain: 'a.com' })
  assert.deepEqual(names(profile), ['b.com x'])
})

test('a cookie that stays says so, and a target that names nothing removes nothing', async () => {
  const profile = fakeProfile([{ domain: 'a.com', name: 'sid' }])
  profile.session.cookies.remove = async () => {}
  const { removeCookies } = createSiteCookies({ profileCount: () => 1 })
  assert.match((await removeCookies(null, profile, { domain: 'a.com' })).error, /couldn’t be removed/)
  const state = await removeCookies(null, profile, { domain: 'a.com', name: 'sid' })
  assert.equal(state.error, undefined)
  assert.deepEqual(names(profile), ['a.com sid'])
})

test('removals run one at a time', async () => {
  const profile = fakeProfile([{ domain: 'a.com', name: 'sid' }, { domain: 'b.com', name: 'x' }])
  const order = []
  const { remove } = profile.session.cookies
  profile.session.cookies.remove = async (url, name) => {
    order.push(`start ${name}`)
    await new Promise((resolve) => setTimeout(resolve, name === 'sid' ? 20 : 0))
    await remove(url, name)
    order.push(`end ${name}`)
  }
  const { removeCookies } = createSiteCookies({ profileCount: () => 1 })
  await Promise.all([removeCookies(null, profile, { domain: 'a.com' }), removeCookies(null, profile, { domain: 'b.com' })])
  assert.deepEqual(order, ['start sid', 'end sid', 'start x', 'end x'])
  assert.deepEqual(names(profile), [])
})
