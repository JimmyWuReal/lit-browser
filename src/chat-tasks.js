// The sidebar's tasks with one agent in one window: each a conversation
// (see src/chat.js) with an id, and `unseen`, whether it was answered out
// of sight. Only in memory, and at most MAX_TASKS of them. Beside them is a
// blank one, for New, which joins the list with its first message.
// Plain Node, so it is tested in test/chat-tasks.test.js.
const chat = require('./chat')

const MAX_TASKS = 20
let nextId = 0

function create(agent) {
  const fresh = () => ({ ...chat.conversation(agent), id: ++nextId, unseen: false })
  const list = []
  let blank = fresh()
  let current = blank

  // Selects a task. Answers whether it is still there.
  function open(id) {
    const task = list.find((each) => each.id === id)
    if (!task) return false
    current = task
    current.unseen = false
    return true
  }

  // Forgets a task, unless it is running; the selected one leaves the blank.
  function remove(id) {
    const index = list.findIndex((task) => task.id === id)
    if (index < 0 || list[index].running) return false
    if (list[index] === current) current = blank
    list.splice(index, 1)
    return true
  }

  const oldestIdle = () => list.findLastIndex((task) => !task.running)
  // A message is about to go to the selected task, which moves to the top.
  // A new one may push out the idle task messaged longest ago; answers
  // false when there is none, every task still running.
  function begin() {
    if (current === blank) {
      if (list.length >= MAX_TASKS) {
        const index = oldestIdle()
        if (index < 0) return false
        list.splice(index, 1)
      }
      blank = fresh()
    } else {
      list.splice(list.indexOf(current), 1)
    }
    list.unshift(current)
    return true
  }

  // What the sidebar lists, the last messaged first.
  function summary() {
    return list.map((task) => ({
      id: task.id,
      title: task.messages[0].text.replace(/\s+/g, ' ').trim().slice(0, 80),
      running: task.running,
      unseen: task.unseen,
    }))
  }

  return {
    get current() { return current },
    // Whether a new task has no room until one stops.
    get full() { return list.length >= MAX_TASKS && oldestIdle() < 0 },
    ids: () => [blank.id, ...list.map((task) => task.id)],
    reset() { current = blank },
    open, remove, begin, summary,
  }
}

module.exports = { create, MAX_TASKS }
