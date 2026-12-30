// An agent's request_login tool (see src/browser-tools.js): the person signs
// in themselves, on the site's own page in the agent's tab, while the agent
// is paused. The question is drawn by the toolbar, out of the page's reach,
// as the tab's prompt (`tab.login`, see shownPrompt in src/tab.js). What is
// typed never reaches the agent: it learns only how the request ended.
const { originOf } = require('./permissions')

// How long the person is waited for, in milliseconds. Codex gives up on a
// tool sooner unless told (tool_timeout_sec, in src/chat.js and the README).
const TIMEOUT = 10 * 60_000
let nextId = 1

// Asks the person to sign in on `tab`, made the one on show. Answers, once
// it is over, 'resumed', 'cancelled' (by the person, or `signal` as the
// agent gave up), 'late' or 'closed' (the tab). Only Resume gives the tab
// back: otherwise every tab the agent owns becomes the person's. A login may
// open a new tab or reuse one that the agent had open before the handoff.
function requestLogin(agent, tab, signal) {
  const { page } = tab
  const id = nextId++
  // The person's own tab, if this one comes on show in their window.
  const theirs = agent.background ? agent.window.activeTabId() : null
  return new Promise((resolve) => {
    const cancel = () => finish('cancelled')
    const closed = () => finish('closed')
    const timer = setTimeout(() => finish('late'), TIMEOUT)
    function finish(outcome) {
      if (!tab.login) return
      tab.login = null
      clearTimeout(timer)
      page.removeListener('destroyed', closed)
      page.removeListener('render-process-gone', closed)
      signal?.removeEventListener('abort', cancel)
      if (outcome !== 'resumed') {
        tab.agent = null
        for (const each of agent.tabs(true)) each.agent = null
        agent.handOver()
      } else if (agent.window.isHidden()) {
        // Out only for this.
        agent.window.win.hide()
      } else if (theirs !== null && agent.window.isActive(tab.id)) {
        // As was this tab: back to the one they were on, if still there.
        agent.window.selectAgentTab(theirs)
      }
      tab.host.sync()
      resolve(outcome)
    }
    tab.login = {
      cancel,
      // The origin is where the page is now, as signing in can lead to
      // another site. Each page is a prompt of its own, so a click begun
      // over one never answers for the next.
      prompt() {
        const auth = tab.signIns?.[0]
        const site = originOf(auth?.main ? auth.url : tab.url) ?? 'This page'
        return {
          id: `login-${id}-${tab.pageId}-${auth?.id ?? ''}`, kinds: ['login'], site,
          says: `Sign in for ${agent.name} · ${agent.profile.name} profile`,
          allow: !auth && { text: 'Resume', label: `Resume: you are signed in, and ${agent.name} can use this tab again` },
          block: { text: 'Cancel', label: `Cancel sign-in and keep all tabs from ${agent.name}` },
        }
      },
      answer(promptId, choice) {
        if (choice === 'allow' && tab.signIns?.length) return
        if (promptId === this.prompt().id) finish(choice === 'allow' ? 'resumed' : 'cancelled')
      },
    }
    page.once('destroyed', closed)
    page.once('render-process-gone', closed)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted || !agent.select(tab.id, true)) return cancel()
    // In sight, even if the agent works hidden, but without the keyboard, so
    // nothing being typed elsewhere lands in the page.
    agent.window.win.showInactive()
    tab.host.sync()
  })
}

module.exports = { requestLogin, TIMEOUT }
