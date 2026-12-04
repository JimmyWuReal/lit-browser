const test = require('node:test')
const assert = require('node:assert/strict')
const { createSharePicker } = require('../src/share-picker')

// A window's share picker, its active tab (id 1) showing `page`. Only the
// requests it refuses before asking macOS are tested here.
function pickerOf({ screenSharing = true, popup = null } = {}) {
  const page = {}
  const tabs = [{ id: 1, page }, { id: 2, page: {} }]
  const did = []
  const picker = createSharePicker({
    profile: { settings: { screenSharing } },
    ses: {},
    openWindows: new Set(),
    popups: {},
    tabOf: (contents) => tabs.find((tab) => tab.page === contents),
    activeId: () => 1,
    popupOpen: () => popup,
    openPopup: (name) => did.push(['openPopup', name]),
    closePopup: () => did.push(['closePopup']),
    grantShare: () => did.push(['grantShare']),
  })
  return { picker, page, tabs, did }
}
const details = { mediaTypes: ['video'], isMainFrame: true, requestingUrl: 'https://meet.example/' }

test('a page not in the window is left to other windows', () => {
  const { picker } = pickerOf()
  assert.equal(picker.askShare({}, 'https://meet.example', details, () => assert.fail('not answered here')), false)
})

test('sharing off, another popup open, or a tab not on show is refused at once', () => {
  for (const [options, tab] of [[{ screenSharing: false }, 0], [{ popup: 'settings' }, 0], [{}, 1]]) {
    const { picker, tabs, did } = pickerOf(options)
    const answers = []
    assert.equal(picker.askShare(tabs[tab].page, 'https://meet.example', details, (allowed) => answers.push(allowed)), true)
    assert.deepEqual(answers, [false])
    assert.deepEqual(did, [])
    assert.equal(picker.sharing(), false)
    assert.equal(picker.shareState(), null)
  }
})

test('with nothing asked, the picker has nothing to choose or drop', async () => {
  const { picker, did } = pickerOf()
  await picker.chooseShare('tabs', 2, false, 'page')
  picker.dropShare()
  picker.shareTabsChanged()
  assert.deepEqual(did, [])
  assert.equal(picker.isSharing(1), false)
  assert.equal(picker.asksToShare({}), false)
})
