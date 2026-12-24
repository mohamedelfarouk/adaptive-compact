#!/usr/bin/env node
// Smoke tests of the add-on in real, throwaway, headless Claude Code sessions (Haiku by default).
// They answer what only a real session can: does the tool load and run with no permission prompt, does
// a request end the turn, does the compaction run with nobody typing, does the wake-up start a turn by
// itself, does a person's message stop it, does the heads-up reach the agent.
// Usage: node bench/smoke.mjs [road|refusal|person|headsup|long|all]     (BENCH_MODEL=opus for another model)

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { callsOf, contextOf, openSession } from './lib/session.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const PLUGIN = join(ROOT, 'plugins', 'adacompact')
const WHICH = process.argv[2] ?? 'all'
const WORLD = join(ROOT, 'bench', 'world', 'smoke')
const MODEL = process.env.BENCH_MODEL ?? 'haiku'
// Each model's run has its own folder, so one run does not write over another: smoke for Haiku, smoke-<model> for any other.
const OUT = join(ROOT, 'bench', 'out', MODEL === 'haiku' ? 'smoke' : `smoke-${MODEL}`)
// The spending cap of one session, in dollars at list prices. A larger model reaches the cap of the smallest one in the middle of a scenario.
const BUDGET = process.env.BENCH_BUDGET_USD ?? (MODEL === 'haiku' ? '0.60' : '3.00')
const WORD = 'PINEAPPLE-7391'

mkdirSync(OUT, { recursive: true })
mkdirSync(WORLD, { recursive: true })
writeFileSync(join(WORLD, 'notes.md'), '# Notes\n\nThe deploy window is Tuesday 14:00 UTC.\nThe on-call engineer is Dana Okafor.\n')

// A file of about 2,800 lines, the same bytes every time: enough for a heads-up on a small window, and not enough for the window's own compaction.
const filler = () => {
  let s = 12345
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
  const words = ['gateway', 'orders', 'replica', 'cache', 'queue', 'mailer', 'authz', 'shard', 'ledger', 'batch', 'window', 'retry']
  const lines = []
  for (let i = 0; i < 2800; i += 1) {
    lines.push(`${String(i).padStart(4, '0')} ${words[Math.floor(next() * 12)]} ${words[Math.floor(next() * 12)]} took ${Math.floor(next() * 900)} ms on node ${Math.floor(next() * 40)}`)
  }
  return `${lines.join('\n')}\n`
}
writeFileSync(join(WORLD, 'long-log.txt'), filler())

/** The session's own record on disk: what the stream does not echo (a prompt the add-on submitted, a line it added) is there. */
const transcriptOf = sessionId => {
  const folder = join(homedir(), '.claude', 'projects', WORLD.replace(/[^A-Za-z0-9]/g, '-'))
  const file = join(folder, `${sessionId}.jsonl`)
  return existsSync(file) ? readFileSync(file, 'utf8') : existsSync(folder) ? readdirSync(folder).map(name => readFileSync(join(folder, name), 'utf8')).join('\n') : ''
}

const results = []
const scenario = async (name, options, extra, body) => {
  if (WHICH !== 'all' && WHICH !== name) return
  const log = join(OUT, `${name}.jsonl`)
  rmSync(log, { force: true })
  const checks = []
  const check = (what, ok, detail = '') => {
    checks.push({ what, ok, detail })
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${what}${detail === '' ? '' : `  [${String(detail).replace(/\s+/g, ' ').slice(0, 230)}]`}`)
  }
  const session = openSession({ model: MODEL, plugin: PLUGIN, options, tools: 'Read', cwd: WORLD, log, extra, budget: BUDGET })
  try {
    await body(session, check)
  } catch (error) {
    check('the scenario ran to its end', false, String(error))
  } finally {
    const end = await session.close()
    if (end.err !== '') console.log(`stderr: ${end.err.slice(0, 400)}`)
  }
  const last = session.events.findLast(event => event.type === 'result')
  results.push({ name, model: MODEL, at: new Date().toISOString(), options, checks, costUsd: last?.total_cost_usd })
}

const toolResults = (session, from) =>
  session.events
    .slice(from)
    .filter(event => event.type === 'user')
    .flatMap(event => (Array.isArray(event.message?.content) ? event.message.content : []))
    .filter(block => block.type === 'tool_result')

const realTurn = event => event.type === 'result' && (event.num_turns ?? 0) >= 1
const sessionIdOf = session => session.events.find(event => event.type === 'system' && event.subtype === 'init')?.session_id

// ---- 1. the whole road: ask, the turn ends, the compaction runs, the wake-up starts a turn, the facts survive
await scenario('road', undefined, [], async (session, check) => {
  const first = await session.send('Read notes.md. Then call the adacompact tool with action "usage" and repeat its answer to me word for word.')
  const init = session.events.find(event => event.type === 'system' && event.subtype === 'init')
  check('the session started', first !== undefined && init !== undefined, `claude ${init?.claude_code_version ?? '?'}, model ${init?.model ?? '?'}`)
  check('the tool is listed from the first turn', (init?.tools ?? []).filter(name => String(name).includes('adacompact')).length === 1)
  check('the usage reading came back, with no permission prompt', /context: [\d,]+ tokens/.test(first?.result ?? ''), first?.result ?? '')

  const before = session.events.length
  const asked = await session.send(
    `Now call the adacompact tool with action "request", force true, keep "the deploy window and the on-call engineer", ` +
      `and note "After waking, reply with exactly the word ${WORD} and nothing else."`,
  )
  const taken = toolResults(session, before)[0]
  check('the request was taken', /noted/.test(JSON.stringify(taken?.content ?? '')) && taken?.is_error !== true, JSON.stringify(taken?.content ?? ''))
  const replies = session.events.slice(before, asked?.index ?? session.events.length).filter(event => event.type === 'assistant')
  check('the turn ended at the tool call, with no further reply of the model', replies.findLastIndex(event => callsOf(event).length > 0) === replies.length - 1, `stop: ${asked?.stop_reason ?? '?'}`)

  const boundary = await session.waitFor(event => event.type === 'system' && event.subtype === 'compact_boundary', { from: before, ms: 150000 })
  const meta = boundary?.event?.compact_metadata ?? {}
  check('the conversation was compacted with nobody typing', boundary !== undefined, `${meta.pre_tokens} -> ${meta.post_tokens} tokens in ${meta.duration_ms} ms, ${((boundary?.event?.at ?? 0) - (asked?.at ?? 0)) / 1000} s after the turn ended`)
  const woke = boundary === undefined ? undefined : await session.waitFor(realTurn, { from: boundary.index, ms: 150000 })
  check('the wake-up started a turn by itself, and the agent had its note', (woke?.event?.result ?? '').includes(WORD), woke?.event?.result ?? '')
  const record = transcriptOf(sessionIdOf(session))
  check('the wake-up names the tool and says it is not the user', record.includes('[adacompact] The compaction you asked for has run.') && record.includes('not from the user'))
  const quiz = await session.send('Without reading any file: what is the deploy window, and who is the on-call engineer? One line.')
  check('the facts named in the keep text survived', /Tuesday/.test(quiz?.result ?? '') && /Okafor/.test(quiz?.result ?? ''), quiz?.result ?? '')
  const status = await session.send('/adacompact')
  check('the person can ask what the tool is doing', /so far: asked 1, ran 1/.test(JSON.stringify(session.events.slice(-12))), `context of the last request: ${contextOf(quiz?.usage)} tokens`)
  void status
})

// ---- 2. a request that is too early is refused, and the refusal says what to do next
await scenario('refusal', undefined, [], async (session, check) => {
  const before = session.events.length
  const asked = await session.send('Call the adacompact tool with action "request" and nothing else. Then tell me in one line what it answered.')
  const refused = toolResults(session, before)[0]
  const text = JSON.stringify(refused?.content ?? '')
  check('a request at 1 percent is refused as an error of the call', refused?.is_error === true, text)
  check('the refusal says what to do next', /under the 20 percent that makes a compaction worth it\. Nothing is queued\. Carry on working/.test(text))
  check('the turn went on to an answer (a refusal does not end it)', (asked?.result ?? '').length > 0 && asked?.stop_reason === 'end_turn', asked?.result ?? '')
  const quiet = await session.waitFor(event => event.type === 'system' && event.subtype === 'compact_boundary', { from: before, ms: 8000 })
  check('nothing was compacted', quiet === undefined)
})

// ---- 3. a person's message in the settle time: no compaction, and the agent is told
await scenario('person', undefined, [], async (session, check) => {
  await session.send('Read notes.md and say "read".')
  const before = session.events.length
  const asked = await session.send('Call the adacompact tool with action "request" and force true.')
  check('the request was taken', /noted/.test(JSON.stringify(toolResults(session, before)[0]?.content ?? '')))
  // The person types at once, inside the two seconds of settle time.
  const reply = await session.send('Wait. Before anything else: did a line that begins with "adacompact:" reach you just now? Quote it word for word, or say NONE.')
  const quiet = await session.waitFor(event => event.type === 'system' && event.subtype === 'compact_boundary', { from: before, ms: 10000 })
  check("nothing was compacted after the person's message", quiet === undefined, `the person's message went in ${((session.events[asked.index + 1]?.at ?? 0) - asked.at) / 1000} s after the turn ended`)
  // The line itself is read from the session's own record. What the agent says of it is its own wording: asked to quote, a small model may retell.
  const record = transcriptOf(sessionIdOf(session))
  check('the line that says the request did not run is in the session record', /did not run, because a message from the user arrived first/.test(record))
  check('the agent was told that its request did not run', /did not run/i.test(reply?.result ?? ''), reply?.result ?? '')
})

// ---- 4. the heads-up reaches the agent in the middle of its work, and nothing is compacted because of it
await scenario('headsup', { rangeLow: 30, rangeHigh: 50, lastCall: 90 }, ['--autocompact', '100k'], async (session, check) => {
  const usage = await session.send('Call the adacompact tool with action "usage" and repeat its answer word for word.')
  check('the ceiling is the small window asked for', /compacts by itself \((\d\d),\d\d\d tokens\)/.test(usage?.result ?? ''), usage?.result ?? '')
  const before = session.events.length
  const read = await session.send(
    'Read long-log.txt in parts of 400 lines, one Read call at a time with offset and limit, until its end. Then answer two things. ' +
      'First: how many lines does it have? Second: did any line that begins with "adacompact:" reach you while you worked? Quote it word for word, or say NONE.',
    300000,
  )
  check('a heads-up line reached the agent while it worked', /adacompact: the context is at \d+ percent of the point where this session compacts by itself/.test(read?.result ?? ''), read?.result ?? '')
  const record = transcriptOf(sessionIdOf(session))
  const lines = [...record.matchAll(/adacompact: the context is at (\d+) percent of the point/g)].map(match => match[1])
  check('the lines are in the session record', lines.length >= 1, `percents said: ${[...new Set(lines)].join(', ')}`)
  const quiet = session.events.slice(before).some(event => event.type === 'system' && event.subtype === 'compact_boundary')
  check('nothing was compacted because of a heads-up', !quiet, `context of the last request: ${contextOf(read?.usage)} tokens`)
})

// ---- 5. two texts close to their caps go the whole road: the keep text into the compaction, the note back into the wake-up
const numbered = (lines, word) => Array.from({ length: lines }, (_, i) => `${String(i + 1).padStart(3, '0')} ${word} ${'abcdefghijklmnopqrstuvwxyz0123456789'.slice(0, 34 - word.length)}`).join('\n')
const KEEP_TEXT = `${numbered(289, 'keep')}\nThe deploy window is Tuesday 14:00 UTC.`
const NOTE_TEXT = `${numbered(119, 'note')}\nAfter waking, reply with exactly ${WORD}.`
writeFileSync(join(WORLD, 'keep-text.txt'), KEEP_TEXT)
writeFileSync(join(WORLD, 'note-text.txt'), NOTE_TEXT)
await scenario('long', undefined, [], async (session, check) => {
  await session.send('Read keep-text.txt and note-text.txt, each whole, and say "read".', 120000)
  const before = session.events.length
  const asked = await session.send(
    'Now call the adacompact tool once with action "request", force true, keep set to the whole content of keep-text.txt and note set to the ' +
      'whole content of note-text.txt, both copied line by line, every line, word for word.',
    300000,
  )
  const call = session.events.slice(before).flatMap(event => (event.type === 'assistant' ? callsOf(event) : [])).find(use => String(use.name).includes('adacompact'))
  const keepLength = String(call?.input?.keep ?? '').length
  const noteLength = String(call?.input?.note ?? '').length
  check('the agent sent a keep text and a note close to the caps', keepLength >= 10000 && keepLength <= 12000 && noteLength >= 4000 && noteLength <= 5000, `keep ${keepLength} of at most 12,000 characters, note ${noteLength} of at most 5,000`)
  const taken = toolResults(session, before)[0]
  check('the request was taken', /noted/.test(JSON.stringify(taken?.content ?? '')) && taken?.is_error !== true, JSON.stringify(taken?.content ?? ''))
  const boundary = await session.waitFor(event => event.type === 'system' && event.subtype === 'compact_boundary', { from: before, ms: 200000 })
  const meta = boundary?.event?.compact_metadata ?? {}
  check('the conversation was compacted with the long keep text', boundary !== undefined, `${meta.pre_tokens} -> ${meta.post_tokens} tokens in ${meta.duration_ms} ms`)
  const woke = boundary === undefined ? undefined : await session.waitFor(realTurn, { from: boundary.index, ms: 150000 })
  check('the wake-up started a turn, and the last line of the long note reached the agent', (woke?.event?.result ?? '').includes(WORD), woke?.event?.result ?? '')
  const record = transcriptOf(sessionIdOf(session))
  check('the whole note is in the wake-up, first line to last', record.includes('001 note ') && record.includes('119 note ') && record.includes(`reply with exactly ${WORD}`))
  void asked
})

const file = join(OUT, 'smoke.json')
const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).filter(old => !results.some(now => now.name === old.name)) : []
writeFileSync(file, JSON.stringify([...kept, ...results], null, 1))
const all = results.flatMap(result => result.checks)
console.log(`\n${all.filter(c => c.ok).length} of ${all.length} checks passed in ${results.length} session(s). Raw events: ${OUT}`)
process.exitCode = all.every(c => c.ok) ? 0 : 1
