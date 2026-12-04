// Import from other browsers, for Settings' Import section (src/import.js
// reads them). `createBrowserImport` takes `settingsState`, what Settings
// draws (see src/main.js); setPasswords, setBookmarks and setVisited, which
// save into a profile (src/profile-data.js); and `browsers`, which tests give
// in place of the real ones.
const { shell } = require('electron')
const historyStore = require('./history')
const importStore = require('./import')
const { encrypt } = require('./keychain')
const { BROWSERS: CHROMIUM } = require('./chrome')
const { firefox } = require('./firefox')
const { safari } = require('./safari')

// The browsers it imports from.
const BROWSERS = [...CHROMIUM, firefox, safari]

function createBrowserImport({ settingsState, setPasswords, setBookmarks, setVisited, browsers = BROWSERS }) {
  // Import from other browsers, for Settings' Import section. What there is:
  // { sources: [{ id, browser, name, denied, keychain, bookmarks, history:
  // { week, month, quarter, all }, passwords: { logins, never, locked,
  // unreadable } }],
  // picked, ranges, limit, room }: each of the browsers' profiles that has
  // anything, its id being "<browser>/<profile>", `denied` when macOS keeps Lit
  // out (Safari without Full Disk Access), `keychain` whether macOS asks before
  // Lit reads its passwords, each count null when it can't be read and
  // `passwords` false for a browser whose passwords Lit can't read; `picked`
  // is the source used last, `ranges` the history choices, `limit` how many
  // pages Lit keeps and `room` how many more `profile`'s history can take. Or
  // { error }.
  const sourceId = (source) => `${source.browser.id}/${source.id}`
  function importSources(profile) {
    const found = importStore.listSources(browsers)
    if (!found.length) return { error: 'No other browser on this Mac has anything to import.' }
    const count = (read) => {
      try {
        return read()
      } catch {
        return null
      }
    }
    const recent = found.reduce((best, source, i) => (source.used > found[best].used ? i : best), 0)
    return {
      ranges: importStore.RANGES.map(({ value, label }) => ({ value, label })),
      limit: historyStore.LIMIT,
      room: Math.max(0, historyStore.LIMIT - profile.visited.length),
      picked: recent,
      sources: found.map((source) => {
        const { browser, id, name, denied = false } = source
        const passwords = !browser.logins ? false : count(() => {
          const read = browser.logins(id)
          return { ...importStore.countLogins(read), locked: read.locked || 0, unreadable: read.unreadable || 0 }
        })
        return {
          id: sourceId(source),
          browser: browser.name,
          name,
          denied,
          keychain: browser.keychain,
          bookmarks: denied ? null : count(() => importStore.countBookmarks(browser.bookmarks(id))),
          history: denied ? null : count(() => browser.countHistory(id)),
          passwords,
        }
      }),
    }
  }

  // Imports what `choice` asks for, { source, bookmarks, history, passwords }
  // (a source's id from importSources, true for bookmarks and passwords, a
  // RANGES value or null for history), into `profile`. Passwords go first, as
  // the Keychain may ask about them. Answers with the Settings state, plus
  // `imported`: { bookmarks, history, passwords }, how many of each were added,
  // for those asked for and imported. Each kind that fails says why in `error`;
  // the rest still import.
  let importing = false
  async function importFrom(profile, choice) {
    const range = importStore.RANGES.some((item) => item.value === choice?.history) ? choice.history : null
    const source = importStore.listSources(browsers).find((each) => sourceId(each) === choice?.source)
    if (!source || source.denied) return settingsState(profile, 'That browser’s profile is gone.')
    if (importing) return settingsState(profile, 'Already importing.')
    importing = true
    const { browser, id } = source
    const name = `${browser.name}’s`
    try {
      const imported = {}
      const errors = []
      if (choice.passwords === true && browser.logins) {
        try {
          const found = browser.logins(id)
          // Only logins Lit doesn't have yet need the key; sites never to save
          // on don't, so they come either way.
          const fresh = importStore.newLogins(profile.passwords, found.logins)
          let decrypt = null
          if (fresh.length) {
            try {
              decrypt = await browser.unlock(id)
            } catch {
              errors.push(browser.keychain
                ? `Passwords weren’t imported, as the Keychain didn’t give Lit ${name} key.`
                : `Couldn’t read ${name} passwords.`)
            }
          }
          if (!profile.deleted) {
            const result = importStore.mergeLogins(profile.passwords, { logins: decrypt ? fresh : [], never: found.never }, decrypt, encrypt)
            if (result.error) errors.push(result.error)
            else if (!setPasswords(profile, result.store)) errors.push('Couldn’t save passwords.')
            else {
              // Not counted when the logins couldn't be.
              if (decrypt || !fresh.length) imported.passwords = result.added
              if (result.unreadable) errors.push(`${result.unreadable === 1 ? 'One password' : `${result.unreadable} passwords`} couldn’t be read.`)
            }
          }
        } catch {
          errors.push(`Couldn’t read ${name} passwords.`)
        }
      }
      if (choice.bookmarks === true && !profile.deleted) {
        try {
          const { list, added } = importStore.mergeBookmarks(profile.bookmarks, browser.bookmarks(id))
          if (setBookmarks(profile, list)) imported.bookmarks = added
          else errors.push('Couldn’t save bookmarks.')
        } catch {
          errors.push(`Couldn’t read ${name} bookmarks.`)
        }
      }
      // Only while history is saved, as Settings offers it.
      if (range && profile.settings.saveHistory && !profile.deleted) {
        try {
          const { entries, added } = importStore.mergeHistory(profile.visited, browser.history(id, importStore.since(range, Date.now())))
          if (setVisited(profile, entries, { now: true })) imported.history = added
          else errors.push('Couldn’t save history.')
        } catch {
          errors.push(`Couldn’t read ${name} history.`)
        }
      }
      return { ...settingsState(profile, errors.join(' ') || undefined), imported }
    } finally {
      importing = false
    }
  }

  // Opens where macOS grants Full Disk Access, which reading Safari takes.
  function openDiskAccess() {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles').catch(() => {})
  }

  return { importSources, importFrom, openDiskAccess }
}

module.exports = { createBrowserImport }
