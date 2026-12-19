const test = require('node:test')
const assert = require('node:assert/strict')
const { translate } = require('../src/translation')

test('translation batches unique nodes in order, keeping repeated and long text', async (t) => {
  const sent = []
  t.mock.method(global, 'fetch', async (url, { body, signal, redirect }) => {
    assert.equal(new URL(url).searchParams.get('tl'), 'zh-TW')
    assert.equal(redirect, 'error')
    assert.ok(signal)
    const texts = body.getAll('q')
    sent.push(texts)
    return Response.json(texts.map((text) => text.toUpperCase()))
  })
  const long = 'b'.repeat(4500)
  assert.deepEqual(await translate(['one', 'two', 'one', long + 'hello'], 'zh-TW', new AbortController().signal, 'en-US'),
    ['ONE', 'TWO', 'ONE', long.toUpperCase() + ' HELLO'])
  assert.deepEqual(sent, [['one', 'two'], [long], ['hello']])
})

test('an incomplete or refused translation never yields partial text', async (t) => {
  for (const response of [Response.json([['hello']]), Response.json([['a'], [null]]), new Response(null, { status: 429 })]) {
    const mock = t.mock.method(global, 'fetch', async () => response)
    await assert.rejects(translate(['bonjour', 'monde'], 'en', undefined, 'fr'))
    mock.mock.restore()
  }
})

test('one sample supplies the source language for short labels', async (t) => {
  const requests = []
  t.mock.method(global, 'fetch', async (url, { body }) => {
    requests.push([new URL(url).searchParams.get('sl'), body.getAll('q')])
    return Response.json(requests.length === 1 ? [['Hello everyone', 'fr']] : ['Hello', 'everyone'])
  })
  assert.deepEqual(await translate(['Bonjour', 'tout le monde'], 'en'), ['Hello', 'everyone'])
  assert.deepEqual(requests, [['auto', ['Bonjour tout le monde']], ['fr', ['Bonjour', 'tout le monde']]])
})
