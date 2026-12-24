// One headless Claude Code session that stays open, driven line by line.
// No dependencies; Node 20 or newer.
//
// The session reads user messages as JSON lines on its input and writes every event as a JSON line
// on its output. It stays alive while the input is open, so what an add-on does BETWEEN turns (a
// compaction, a wake-up that starts a turn by itself) can be watched, which a one-shot run cannot show.

import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const CLAUDE = process.env.CLAUDE_BIN ?? 'claude'

/**
 * model: a model alias. plugin: the add-on's folder, or undefined for none. options: the add-on's settings.
 * tools: the built-in tools to offer ('' for none). cwd: the folder the session works in.
 * log: a file that gets every event as it comes. extra: more command-line arguments.
 */
export const openSession = ({ model = 'haiku', plugin, options, tools = '', cwd, log, extra = [], budget = '0.60' }) => {
  const settings = plugin === undefined || options === undefined ? {} : { pluginConfigs: { adacompact: { options } } }
  const args = [
    '-p',
    '--model', model,
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    // No user, project or local settings, no MCP servers, nothing that prompts, a spending cap.
    '--restricted',
    '--strict-mcp-config',
    '--permission-prompts', 'none',
    '--max-budget-usd', budget,
    '--tools', tools,
    '--settings', JSON.stringify(settings),
    ...(plugin === undefined ? [] : ['--plugin-dir', plugin]),
    ...extra,
  ]
  const child = spawn(CLAUDE, args, { cwd, windowsHide: true })
  const events = []
  const waiters = new Set()
  let buffer = ''
  let err = ''
  let closed = false
  let code

  if (log !== undefined) mkdirSync(dirname(log), { recursive: true })
  const note = line => {
    if (log !== undefined) appendFileSync(log, `${line}\n`)
  }
  note(JSON.stringify({ type: 'bench', what: 'start', at: new Date().toISOString(), args: args.map(a => (a.length > 300 ? `${a.slice(0, 300)}...` : a)) }))

  const wake = () => {
    for (const waiter of [...waiters]) waiter()
  }
  child.stdout.on('data', chunk => {
    buffer += chunk
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (line === '') continue
      try {
        const event = JSON.parse(line)
        event.at = Date.now()
        events.push(event)
        note(JSON.stringify(event))
      } catch {
        note(JSON.stringify({ type: 'bench', what: 'not-json', line: line.slice(0, 300) }))
      }
    }
    wake()
  })
  child.stderr.on('data', chunk => {
    err += chunk
    note(JSON.stringify({ type: 'bench', what: 'stderr', text: String(chunk).slice(0, 500) }))
  })
  child.on('close', exit => {
    closed = true
    code = exit
    note(JSON.stringify({ type: 'bench', what: 'closed', code: exit, at: new Date().toISOString() }))
    wake()
  })
  child.on('error', error => {
    closed = true
    err += String(error)
    wake()
  })

  /** Resolves with the first event at or after index `from` that the test accepts, or undefined when time runs out or the session closes. */
  const waitFor = (test, { from = 0, ms = 120000 } = {}) =>
    new Promise(resolve => {
      let seen = from
      const started = Date.now()
      const look = () => {
        for (; seen < events.length; seen += 1) {
          if (test(events[seen])) {
            done({ event: events[seen], index: seen })
            return
          }
        }
        if (closed) done(undefined)
      }
      const timer = setTimeout(() => done(undefined), ms)
      const done = value => {
        clearTimeout(timer)
        waiters.delete(look)
        resolve(value === undefined ? undefined : { ...value, ms: Date.now() - started })
      }
      waiters.add(look)
      look()
    })

  const say = text => {
    const from = events.length
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`)
    return from
  }

  return {
    events,
    /** Send a user message and wait for the turn it starts to end. Resolves with that turn's result event. */
    send: async (text, ms = 180000) => {
      const from = say(text)
      const found = await waitFor(event => event.type === 'result', { from, ms })
      return found === undefined ? undefined : { ...found.event, index: found.index, waitedMs: found.ms }
    },
    say,
    waitFor,
    /** Close the input, which ends the session, and wait for the process to go. */
    close: () =>
      new Promise(resolve => {
        if (closed) return resolve({ code, err })
        child.on('close', () => resolve({ code, err }))
        child.stdin.end()
        setTimeout(() => {
          if (!closed) child.kill()
        }, 20000)
      }),
    stderr: () => err,
    isClosed: () => closed,
  }
}

/** The text of an assistant event's message. */
export const textOf = event =>
  event?.type === 'assistant' && Array.isArray(event.message?.content)
    ? event.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
    : ''

/** The tool calls of an assistant event's message. */
export const callsOf = event =>
  event?.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content.filter(block => block.type === 'tool_use') : []

/** Tokens the model was sent in the request behind a result or an assistant event. */
export const contextOf = usage =>
  usage === undefined ? undefined : (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
