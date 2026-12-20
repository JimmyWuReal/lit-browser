const test = require('node:test')
const assert = require('node:assert/strict')
const { create, MAX_TASKS } = require('../src/chat-tasks')

function send(tasks, text) {
  assert.ok(tasks.begin())
  tasks.current.messages.push({ role: 'user', text })
  return tasks.current
}

test('New keeps conversations, isolated by window and agent, until cleared', () => {
  const tasks = create('claude')
  const first = send(tasks, 'Fix\n  tests')
  first.session = 'resume-me'
  tasks.reset()
  const second = send(tasks, 'More')
  assert.equal(tasks.summary()[1].title, 'Fix tests')
  assert.equal(create('claude').open(first.id), false)
  assert.equal(create('codex').open(first.id), false)
  assert.ok(tasks.open(first.id))
  assert.equal(tasks.current.session, 'resume-me')
  send(tasks, 'Again')
  assert.deepEqual(tasks.summary().map((task) => task.id), [first.id, second.id])
  assert.ok(tasks.remove(first.id))
  assert.equal(tasks.current.messages.length, 0)
  assert.equal(tasks.open(first.id), false)
  assert.ok(tasks.open(second.id))
})

test('a blank task takes no slot and eviction skips running tasks', () => {
  const tasks = create('codex')
  const busy = []
  for (let i = 0; i < MAX_TASKS; i++) {
    tasks.reset()
    const task = send(tasks, String(i))
    task.running = true
    busy.push(task)
  }
  tasks.reset()
  tasks.reset()
  assert.equal(tasks.full, true)
  assert.equal(tasks.begin(), false)
  assert.equal(tasks.remove(busy[0].id), false)
  busy[1].running = busy[2].running = false
  send(tasks, 'next')
  assert.equal(tasks.summary().length, MAX_TASKS)
  assert.equal(tasks.open(busy[1].id), false)
  assert.ok(tasks.open(busy[0].id))
})
