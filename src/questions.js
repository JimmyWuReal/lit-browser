// Questions agents ask the person, with the ask_user tool (ASK_TOOL, served
// by src/agents.js). Each opens a non-modal window of Lit's own
// (src/question.html), never a web page, saying which agent asks and as
// which profile. It can be the first tool used, before the agent has a
// window or tabs. It closes once answered or cancelled, as its time runs
// out (the Wait for answers setting), or as `signal` aborts: the agent
// cancelled the call, was stopped or went.
const path = require('node:path')

// How long a question waits for an answer, in minutes: the choices for the
// setting, and its default.
const WAITS = [5, 10, 30, 60]
const WAIT = 10
// Leave Codex a minute beyond the longest wait for a reply.
const TOOL_TIME = (Math.max(...WAITS) + 1) * 60
// The most a question, an option and a typed answer can be, in characters,
// and how many options a question can give.
const MOST = { question: 1000, option: 80, answer: 2000, options: 6 }
const ASK_TOOL = {
  name: 'ask_user',
  description: 'Asks the person using Lit a question in a window of Lit’s own, and answers what they pick or type. Give a few short options when there are clear choices; they can always type an answer of their own instead, or cancel. Ask only for a decision or a fact only they have, not for what you can find out yourself. Never ask for a password, passcode, API key, token, one-time code, card number or any other secret: Lit tells them not to answer such a question. It waits until they answer, up to a time they set, and works before you have opened any tab.',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', maxLength: MOST.question, description: 'The question, short and plain, with what they need to answer it.' },
      options: { type: 'array', maxItems: MOST.options, items: { type: 'string', maxLength: MOST.option }, description: `Up to ${MOST.options} short answers to pick from, a few words each. Leave out for an open question.` },
    },
    required: ['question'],
    additionalProperties: false,
  },
}

// A mistake in the agent's question, answered as the tool's error.
class QuestionError extends Error {}

// Text an agent gave, with control characters as spaces: all but line breaks
// in a question (`lines`), and those too in an option.
// eslint-disable-next-line no-control-regex
const clean = (text, lines) => text.replace(/\r\n?/g, '\n').replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, ' ').trim()

// The question the agent asked, as { question, options }; throws a
// QuestionError saying what is wrong with it.
function parseQuestion({ question, options = [] } = {}) {
  if (typeof question !== 'string' || !clean(question, true)) throw new QuestionError('Give a question to ask.')
  const text = clean(question, true).replace(/\n{3,}/g, '\n\n')
  if (text.length > MOST.question) throw new QuestionError(`Keep the question under ${MOST.question} characters.`)
  if (!Array.isArray(options)) throw new QuestionError('`options` is a list of short answers.')
  if (options.length > MOST.options) throw new QuestionError(`Give at most ${MOST.options} options.`)
  const picks = options.map((option) => (typeof option === 'string' ? clean(option, false).replace(/\s+/g, ' ') : ''))
  if (picks.some((option) => !option)) throw new QuestionError('Each option is some text.')
  if (picks.some((option) => option.length > MOST.option)) throw new QuestionError(`Keep each option under ${MOST.option} characters.`)
  if (new Set(picks.map((option) => option.toLowerCase())).size < picks.length) throw new QuestionError('Each option is different.')
  return { question: text, options: picks }
}

// What the page sent as the answer to `asked` ({ option } by its place, or
// { text }), as the agent reads it, or null for none it could give.
function answerOf(asked, answer) {
  if (Number.isInteger(answer?.option) && answer.option >= 0 && answer.option < asked.options.length) {
    return `The person picked: ${JSON.stringify(asked.options[answer.option])}`
  }
  const text = typeof answer?.text === 'string' ? answer.text.trim() : ''
  if (!text || text.length > MOST.answer) return null
  return `The person answered: ${JSON.stringify(text)}`
}

const unanswered = (text) => ({ content: [{ type: 'text', text }], isError: true })

function createQuestions({ BrowserWindow, preload, windowColor, colorOf }) {
  // Asks the question in `args` for the agent `name`, let in as `profile`,
  // over its window `parent`, if any. `stop()` stops an agent from outside;
  // one from the sidebar (`sidebar`) has Stop there, and in its window.
  return async function askUser({ name, profile, sidebar, parent, stop, args }, signal) {
    let asked
    try {
      asked = parseQuestion(args)
    } catch (error) {
      if (error instanceof QuestionError) return unanswered(error.message)
      throw error
    }
    if (signal.aborted || parent?.isDestroyed()) return unanswered('Cancelled.')
    const minutes = profile.settings.agentQuestionWait ?? WAIT
    const win = new BrowserWindow({
      width: 440, height: 320, useContentSize: true, show: false,
      // Over the agent's window, unless that is in the Dock, where the
      // question would stay out of sight with it.
      parent: parent?.isMinimized() ? undefined : parent,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      title: 'Lit • Agent question', titleBarStyle: 'hiddenInset',
      backgroundColor: windowColor(), webPreferences: { preload },
    })
    const contents = win.webContents
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // ⌘W, which the menu keeps for tabs.
    contents.on('before-input-event', (event, { type, key, meta }) => {
      if (type !== 'keyDown' || !meta || key.toLowerCase() !== 'w') return
      event.preventDefault()
      win.close()
    })

    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(unanswered(`No answer within ${minutes} minutes.`)), minutes * 60_000)
      const stopped = () => finish(unanswered('Cancelled.'))
      const cancel = () => finish(unanswered('The person cancelled without answering.'))
      const failed = () => finish(unanswered('Lit couldn’t show the question.'))
      function finish(result) {
        clearTimeout(timer)
        signal.removeEventListener('abort', stopped)
        win.removeListener('closed', cancel)
        resolve(result)
        if (!win.isDestroyed()) win.destroy()
      }
      signal.addEventListener('abort', stopped, { once: true })
      win.once('closed', cancel)
      contents.once('render-process-gone', failed)
      // Scope replies to this window. Other Lit pages can't read or answer.
      contents.ipc.handle('question-get', () => ({
        ...asked, name, sidebar, minutes, maxAnswer: MOST.answer,
        profile: { name: profile.name, color: colorOf(profile) },
      }))
      contents.ipc.on('question-answer', (_, answer) => {
        const text = answerOf(asked, answer)
        if (text) finish({ content: [{ type: 'text', text }] })
      })
      contents.ipc.on('question-cancel', cancel)
      if (!sidebar) contents.ipc.on('question-stop', () => stop())
      contents.ipc.once('question-size', (_, height) => {
        if (win.isDestroyed() || !Number.isFinite(height)) return
        win.setContentSize(440, Math.min(620, Math.max(280, Math.ceil(height))))
        // Never redirect keystrokes from another app into an agent's reply.
        win.showInactive()
      })
      win.loadFile(path.join(__dirname, 'question.html')).catch(failed)
    })
  }
}

module.exports = { TOOL_TIME, ASK_TOOL, WAITS, WAIT, createQuestions, parseQuestion, answerOf }
