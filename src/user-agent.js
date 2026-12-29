// The user agent Lit's pages and requests send. Electron's own adds its app's
// name and an Electron/x token to Chrome's, and sites such as Google's sign-in
// take that for an old or embedded browser and serve a basic page (or turn the
// sign-in away). Without them it reads as the Chrome it is built on.
function chromeUserAgent(agent) {
  return agent.split(' ').filter((token) => !/^(Electron|lit-browser|Lit)\//i.test(token)).join(' ')
}

module.exports = { chromeUserAgent }
