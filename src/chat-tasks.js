// One agent's conversations in one window. The blank composer costs no
// history slot until its first send. Never evict a task while it runs.
const chat = require('./chat')

const MAX_TASKS = 20
let nextId = 0

function create(agent) {
  const fresh = () => ({ ...chat.conversation(agent), id: ++nextId, unseen: false })
  const list = []
  let blank = fresh()
  let current = blank

  function open(id) {
    const task = list.find((each) => each.id === id)
    if (!task) return false
    current = task
    current.unseen = false
    return true
  }

  function remove(id) {
    const index = list.findIndex((task) => task.id === id)
    if (index < 0 || list[index].running) return false
    if (list[index] === current) current = blank
    list.splice(index, 1)
    return true
  }

  // Most recently messaged first. At capacity a follow-up always fits.
  const oldestIdle = () => list.findLastIndex((task) => !task.running)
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
    get full() { return list.length >= MAX_TASKS && oldestIdle() < 0 },
    ids: () => [blank.id, ...list.map((task) => task.id)],
    reset() { current = blank },
    open, remove, begin, summary,
  }
}

module.exports = { create, MAX_TASKS }
