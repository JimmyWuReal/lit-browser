const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createDownloadList } = require('../src/download-list')

// Stand-ins for Electron's DownloadItem and session: just what the list uses.
// Each download here asks where to save (the Downloads setting), so nothing
// touches the real Downloads folder.
class FakeItem extends EventEmitter {
  constructor(url) {
    super()
    this.url = url
    this.savePath = ''
    this.cancelled = false
  }

  getURL() { return this.url }
  getURLChain() { return [this.url] }
  getFilename() { return 'file.zip' }
  getMimeType() { return 'application/zip' }
  getSavePath() { return this.savePath }
  setSavePath(file) { this.savePath = file }
  getReceivedBytes() { return 10 }
  getTotalBytes() { return 100 }
  getCurrentBytesPerSecond() { return 5 }
  cancel() { this.cancelled = true }
}
const fakeSession = () => ({ started: [], downloadURL(url) { this.started.push(url) } })
const profileOf = (ses) => ({ session: ses, settings: { downloadLocation: 'ask' } })
const listOf = () => {
  const told = { changes: 0 }
  const list = createDownloadList({ isPrivate: () => false, changed: () => told.changes++ })
  return { list, told }
}

test('a download joins its session’s list once it has somewhere to go', () => {
  const { list, told } = listOf()
  const ses = fakeSession()
  const other = fakeSession()
  const item = new FakeItem('https://example.com/file.zip')
  list.trackDownload(item, ses, profileOf(ses), {})
  // Still in its save dialog.
  assert.deepEqual(list.downloadsOf(ses), [])
  item.savePath = '/tmp/file.zip'
  item.emit('done', {}, 'cancelled')
  assert.equal(list.downloadsOf(ses).length, 1)
  assert.equal(list.downloadsOf(ses)[0].state, 'cancelled')
  assert.equal(list.downloadsOf(ses)[0].item, null)
  assert.deepEqual(list.downloadsOf(other), [])
  assert.equal(list.downloadsState(ses).downloads.length, 1)
  assert.ok(told.changes > 0)
})

test('removeDownloads and dropDownloads take downloads off the list', () => {
  const { list } = listOf()
  const ses = fakeSession()
  const closing = fakeSession()
  const kept = new FakeItem('https://example.com/a.zip')
  const onItsWay = new FakeItem('https://example.com/b.zip')
  kept.savePath = '/tmp/a.zip'
  onItsWay.savePath = '/tmp/b.zip'
  list.trackDownload(kept, ses, profileOf(ses), {})
  list.trackDownload(onItsWay, closing, profileOf(closing), {})
  assert.equal(list.downloadsOf(ses).length, 1)
  assert.equal(list.downloadsOf(closing).length, 1)

  list.dropDownloads(closing)
  assert.equal(onItsWay.cancelled, true)
  assert.equal(kept.cancelled, false)
  assert.deepEqual(list.downloadsOf(closing), [])
  // A dropped download never comes back.
  onItsWay.emit('updated', {}, 'progressing')
  assert.deepEqual(list.downloadsOf(closing), [])

  list.removeDownloads(list.downloadsOf(ses))
  assert.deepEqual(list.downloadsOf(ses), [])
  kept.emit('done', {}, 'cancelled')
})

test('an extension’s download gets its id once its item arrives, one address at a time', async () => {
  const { list } = listOf()
  const ses = fakeSession()
  const profile = profileOf(ses)
  const extension = { id: 'ext' }
  const url = 'https://example.com/report.csv'
  const first = list.downloadForExtension(profile, extension, { url, saveAs: true })
  const second = list.downloadForExtension(profile, extension, { url, saveAs: true })
  // The second waits for the first to find its item.
  assert.deepEqual(ses.started, [url])

  const firstItem = new FakeItem(url)
  list.trackDownload(firstItem, ses, profile, null)
  const firstId = await first
  assert.deepEqual(ses.started, [url, url])

  // A page's download of the same address is not the extension's.
  list.trackDownload(new FakeItem(url), ses, profile, {})
  const secondItem = new FakeItem(url)
  list.trackDownload(secondItem, ses, profile, null)
  const secondId = await second
  assert.notEqual(firstId, secondId)
  for (const item of [firstItem, secondItem]) item.emit('done', {}, 'cancelled')
})
