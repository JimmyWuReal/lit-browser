// Chrome extensions, each profile's own. They install from the Chrome Web
// Store (electron-chrome-web-store) into the profile's Extensions folder,
// and run with the chrome.* APIs electron-chrome-extensions adds to
// Electron's own: tabs and windows (Lit's), the toolbar button and its
// popup, and right-click menu items. Main sets both up in each profile's
// session and ties them to its tabs. This is the plain part: what Settings
// lists of each, which icon it shows, and what Lit says an extension may do
// before it is added. Tested in test/extensions.test.js.

const STORE_URL = 'https://chromewebstore.google.com/'
// The profile's folder holds its extensions here, one folder per extension
// id, each holding a folder per version.
const FOLDER = 'Extensions'
// How often Lit asks the Web Store for newer versions, as Chrome does.
const UPDATE_EVERY = 5 * 60 * 60 * 1000

// A manifest string still naming a message (__MSG_name__) is no use to show.
const shown = (text) => (typeof text === 'string' && !/^__MSG_\w+__$/.test(text) ? text.trim() : '')

// The extension's options page, as an address, or null if it has none.
function optionsUrl({ id, manifest }) {
  const page = manifest.options_ui?.page || manifest.options_page
  return typeof page === 'string' && page ? `chrome-extension://${id}/${page.replace(/^\//, '')}` : null
}

// What Settings lists of a loaded extension (Electron's Extension).
function describe(extension) {
  const { id, name, version, manifest } = extension
  return {
    id,
    name: shown(name) || shown(manifest.name) || id,
    version: version || manifest.version || '',
    description: shown(manifest.description),
    options: optionsUrl(extension) !== null,
  }
}

// The file of the manifest's icon closest to `size` pixels: the smallest at
// least that big, else the biggest; null if it has none.
function iconFile(manifest, size) {
  const icons = Object.entries(manifest?.icons || {})
    .map(([key, file]) => [Number(key), file])
    .filter(([pixels, file]) => pixels > 0 && typeof file === 'string' && file)
    .sort(([a], [b]) => a - b)
  if (!icons.length) return null
  return (icons.find(([pixels]) => pixels >= size) || icons.at(-1))[1].replace(/^\//, '')
}

// Host patterns that reach every site.
const ALL_SITES = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*', '*://*/', 'http://*/', 'https://*/'])
// A pattern's host, for the warning (`*.example.com` says example.com), or
// null for one that is no site, such as a file:// pattern.
function hostOf(pattern) {
  const match = /^(?:\*|https?|wss?|ftp):\/\/([^/]+)/.exec(pattern)
  if (!match || match[1] === '*') return null
  return match[1].replace(/^\*\./, '').replace(/:\d+$/, '')
}

// Chrome's wording for the permissions that get one, in its order.
const PERMISSIONS = [
  [['history'], 'Read and change your browsing history'],
  [['tabs', 'webNavigation'], 'Read your browsing history'],
  [['bookmarks'], 'Read and change your bookmarks'],
  [['topSites'], 'Read a list of your most frequently visited websites'],
  [['declarativeNetRequest', 'declarativeNetRequestWithHostAccess'], 'Block content on any page'],
  [['clipboardRead'], 'Read data you copy and paste'],
  [['clipboardWrite'], 'Modify data you copy and paste'],
  [['downloads'], 'Manage your downloads'],
  [['notifications'], 'Display notifications'],
  [['geolocation'], 'Detect your physical location'],
  [['desktopCapture'], 'Capture content of your screen'],
  [['privacy'], 'Change your privacy-related settings'],
  [['management'], 'Manage your apps, extensions, and themes'],
  [['nativeMessaging'], 'Communicate with cooperating native applications'],
  [['debugger'], 'Access the page debugger backend'],
  [['proxy'], 'Change your proxy settings'],
]

// What an extension may do, as Chrome words it, for the question before it
// is added or given more permissions. `asked` is { permissions, origins }:
// the permissions it asks for and the sites it would reach (its host
// permissions and where its content scripts run).
function warnings({ permissions = [], origins = [] }) {
  const lines = []
  const patterns = origins.filter((pattern) => typeof pattern === 'string')
  if (patterns.some((pattern) => ALL_SITES.has(pattern))) lines.push('Read and change all your data on all websites')
  else {
    const hosts = [...new Set(patterns.map(hostOf).filter(Boolean))].sort()
    if (hosts.length === 1) lines.push(`Read and change your data on ${hosts[0]}`)
    else if (hosts.length === 2) lines.push(`Read and change your data on ${hosts[0]} and ${hosts[1]}`)
    else if (hosts.length === 3) lines.push(`Read and change your data on ${hosts[0]}, ${hosts[1]} and ${hosts[2]}`)
    else if (hosts.length > 3) lines.push('Read and change your data on a number of websites')
  }
  const asked = new Set(permissions)
  for (const [names, line] of PERMISSIONS) if (names.some((name) => asked.has(name))) lines.push(line)
  return lines
}

// What a manifest asks for, as `warnings` takes it.
function asks(manifest) {
  const scripts = Array.isArray(manifest?.content_scripts) ? manifest.content_scripts : []
  return {
    permissions: Array.isArray(manifest?.permissions) ? manifest.permissions : [],
    origins: [
      ...(Array.isArray(manifest?.host_permissions) ? manifest.host_permissions : []),
      // Manifest V2 lists sites among its permissions.
      ...(manifest?.manifest_version === 2 && Array.isArray(manifest.permissions) ? manifest.permissions : []),
      ...scripts.flatMap((script) => (Array.isArray(script?.matches) ? script.matches : [])),
    ],
  }
}

module.exports = { STORE_URL, FOLDER, UPDATE_EVERY, describe, optionsUrl, iconFile, warnings, asks }
