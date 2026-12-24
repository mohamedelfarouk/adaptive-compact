// A check of the tests themselves: each entry below plants one fault in the core's decision function,
// and the test suite must then fail. A fault that the tests do not notice is a rule without a test.
// Run with: npm run mutations   (it rewrites core/machine.ts for each fault and always puts it back)

import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'plugins/adacompact/core/machine.ts'
const original = readFileSync(FILE, 'utf8')

/** [the rule the fault breaks, the text to find, what to put in its place] */
const FAULTS = [
  ['L1: no cap per hour', 'if (recent.length >= settings.maxPerHour) {', 'if (false) {'],
  ['L2: no gap between two compactions', 'if (state.lastCompactionAt !== undefined && now - state.lastCompactionAt < gap) {', 'if (state.lastCompactionAt !== undefined && now - state.lastCompactionAt < gap - gap) {'],
  ['L3: never closed after failures', 'if (state.closedUntil !== undefined && state.closedUntil > now) {', 'if (state.closedUntil !== undefined && state.closedUntil > now + DAY * 10000) {'],
  ['L3: failures do not close the tool', 'closedUntil: failures >= settings.maxFailuresInARow ? now + settings.coolDownMinutes * MINUTE : state.closedUntil,', 'closedUntil: state.closedUntil,'],
  ['W1: any fill is worth it', 'if (fill !== undefined && fill.percent < settings.minPercent) {', 'if (fill !== undefined && fill.percent < 0) {'],
  ['W2: any gain is worth it', 'if (gain < settings.minSavingTokens) {', 'if (false) {'],
  ['force skips the rate limit too', '): Verdict => {\n', '): Verdict => {\n  if (isForced) return undefined\n'],
  ["a person's message does not drop a waiting request", "  if (next.phase === 'waiting' || next.phase === 'settling') return standDown(next, now, setup)\n", ''],
  ["a person's message while compacting goes unseen", "  if (next.phase === 'compacting' || next.phase === 'waking') return { state: { ...next, personSince: true }, effects: [] }\n", ''],
  ["the wake-up is submitted over a person's message", '  if (state.personSince) {\n    const next = noted(cleared(state), now, "the wake-up was added', '  if (false) {\n    const next = noted(cleared(state), now, "the wake-up was added'],
  ['a turn that did not end with an answer still starts the compaction', "if (reason !== 'answer' || next.request.turn !== turn) {", 'if (next.request.turn !== turn) {'],
  ['the end of any turn starts the compaction', "if (reason !== 'answer' || next.request.turn !== turn) {", "if (reason !== 'answer') {"],
  ['a busy host is compacted', 'if (event.isBusy) {\n      const looks', 'if (false) {\n      const looks'],
  ['a busy host is looked at for ever', 'if (looks >= tuning.maxBusyChecks) {', 'if (false) {'],
  ['a second compaction after the host compacted by itself', 'if (request.hostCompacted === true) {', 'if (false) {'],
  ['a subagent may ask', "  if (event.isSubagent) return refuse('not-main', texts.notMain)\n", ''],
  ['a keep text is taken where the host cannot use one', "  if (keep !== '' && !takesKeep) return refuse('no-keep', texts.noKeep)\n", ''],
  ['the cap on keep is not applied', "  if (keep.length > settings.keepMaxChars) return refuse('too-long', texts.tooLong('keep', keep.length, settings.keepMaxChars))\n", ''],
  ['the cap on note is not applied', "  if (note.length > settings.noteMaxChars) return refuse('too-long', texts.tooLong('note', note.length, settings.noteMaxChars))\n", ''],
  ['unknown fields are taken in silence', "  if (unknown.length > 0) return refuse('unknown-field', texts.unknownField(unknown, takesKeep))\n", ''],
  ['requests run although switched off', "  if (!settings.requests) return refuse('switched-off', texts.switchedOff)\n", ''],
  ['a request is taken while no turn runs', "if (state.turn === undefined || !state.isTurnRunning) return refuse('no-turn', texts.noTurn)", "if (state.turn === undefined) return refuse('no-turn', texts.noTurn)"],
  ['a request is taken while a compaction is on its way', "  if (state.phase === 'settling' || state.phase === 'compacting' || state.phase === 'waking') return refuse('busy', texts.busy)\n", ''],
  ['a stale timer is obeyed', '  if (event.token !== state.timer) return { state, effects: [] }\n', ''],
  ['the net wakes the agent', "    if (request.kind === 'net') return { state: cleared(next), effects: [{ type: 'status' }] }\n    return deliver(next, request, texts.ran(event.before, event.after), now, setup)", '    return deliver(next, request, texts.ran(event.before, event.after), now, setup)'],
  ['the net fires although it is off', "if (settings.net && reason === 'answer' && fill !== undefined && fill.percent >= settings.netPercent) {", "if (reason === 'answer' && fill !== undefined && fill.percent >= settings.netPercent) {"],
  ['the net ignores the limits', '      if (verdict(next, reading, now, true, setup) === undefined) {', '      if (true) {'],
  ['a heads-up line is said again and again', 'for (const mark of MARKS) if (fill.percent >= at[mark] && !next.said.includes(mark)) due = mark', 'for (const mark of MARKS) if (fill.percent >= at[mark]) due = mark'],
  ['heads-up lines although switched off', "if (!settings.headsUp || next.phase !== 'idle') return { state: next, effects: [] }", "if (next.phase !== 'idle') return { state: next, effects: [] }"],
  ['a heads-up line while a request is in hand', "if (!settings.headsUp || next.phase !== 'idle') return { state: next, effects: [] }", 'if (!settings.headsUp) return { state: next, effects: [] }'],
  ['a heads-up line although the gain is small', 'const isWorthIt = fill.tokens - (next.floorTokens ?? 0) >= settings.minSavingTokens', 'const isWorthIt = true'],
  ['a line invites a request that would be refused', 'const isOpen = !settings.requests || verdict(next, reading, now, false, setup) === undefined', 'const isOpen = true'],
  ['with requests off a limit holds the lines back', 'const isOpen = !settings.requests || verdict(next, reading, now, false, setup) === undefined', 'const isOpen = verdict(next, reading, now, false, setup) === undefined'],
  ['the last line is held back with the others', "if (!mayAskNow && (due !== 'last' || !settings.requests)) return { state: next, effects: [] }", 'if (!mayAskNow) return { state: next, effects: [] }'],
  ['the last line is said although requests are off and there is little to gain', "if (!mayAskNow && (due !== 'last' || !settings.requests)) return { state: next, effects: [] }", "if (!mayAskNow && due !== 'last') return { state: next, effects: [] }"],
  ['the last line invites a request that would be refused', 'texts.headsUp(due, fill, settings.requests, mayAskNow)', 'texts.headsUp(due, fill, settings.requests)'],
  ['a compaction does not start a new cycle of lines', '  said: [],\n  awaitsFloor: true,', '  awaitsFloor: true,'],
  ["the host's own compaction is not counted for the gap", '  let next = afterCompaction(state, event.now)\n', '  let next = state\n'],
  ['the line after a usage limit although switched off', "if (settings.resumeAfterLimit && reason === 'error' && next.limitWake === undefined) {", "if (reason === 'error' && next.limitWake === undefined) {"],
  ['the line after a usage limit after any ending', "if (settings.resumeAfterLimit && reason === 'error' && next.limitWake === undefined) {", 'if (settings.resumeAfterLimit && next.limitWake === undefined) {'],
  ['a new turn does not cancel the line after a usage limit', "    next = noted({ ...next, limitWake: undefined, limitTimer: next.limitTimer + 1 }, now, 'the wake-up after a usage limit is cancelled: a turn began', tuning.journalLines)\n", ''],
  ['a far reset is waited for', '} else if (full.resetsAt - now > settings.resumeMaxWaitHours * HOUR) {', '} else if (full.resetsAt - now > settings.resumeMaxWaitHours * HOUR * 1000) {'],
  ['no cap per day on lines after a limit', 'if (recent.length >= settings.resumeMaxPerDay) {', 'if (false) {'],
  ['a limit that is not full counts as full', 'if (limit.percentUsed < 100 || limit.resetsAt === undefined || limit.resetsAt <= now) continue', 'if (limit.resetsAt === undefined || limit.resetsAt <= now) continue'],
  ['a third wake-up', "    if (state.wake.tries < 2) {\n      const timer = state.timer + 1\n      const next: State = { ...state, wake: { text: state.wake.text, tries: state.wake.tries + 1 }, timer }\n      return {\n        state: noted(next, now, 'no turn began", "    if (state.wake.tries < 3) {\n      const timer = state.timer + 1\n      const next: State = { ...state, wake: { text: state.wake.text, tries: state.wake.tries + 1 }, timer }\n      return {\n        state: noted(next, now, 'no turn began"],
  ['a refused wake-up is submitted again', '  if (event.isRefusal) {\n    return giveUpWaking', "  if (event.isRefusal && event.why === '') {\n    return giveUpWaking"],
  ['a wake-up that is lost is not kept for the next turn', '  const next = noted({ ...cleared(state), pendingNote: text }, now, line, tuning.journalLines)', '  const next = noted(cleared(state), now, line, tuning.journalLines)'],
  ['a turn of unknown origin is not treated as a person', "if (request !== undefined && request.kind === 'agent' && by === 'other') {", "if (request !== undefined && request.kind === 'agent' && by !== 'person') {"],
  ['a request waits through any number of turns', 'if (next.defers >= tuning.maxDefers) {', 'if (false) {'],
  ['a stale request is woken after a restart', '  if (isStale) {', '  if (false) {'],
  ['the journal grows without bound', '.slice(-lines),', ','],
  ['a refusal ends the turn', 'const reply = (ok: boolean, code: ReplyCode, text: string, endsTurn = false)', 'const reply = (ok: boolean, code: ReplyCode, text: string, endsTurn = true)'],
  ['a reload during a compaction tells the agent nothing', "      const step = deliver(next, request, texts.unknown, now, setup)\n      return { state: step.state, effects: [...effects, ...step.effects] }", "      return { state: cleared(next), effects }"],
  ['a turn that begins while compacting is not seen as a person', "      return { state: by === 'other' || by === 'own' ? next : { ...next, personSince: true }, effects }", '      return { state: next, effects }'],
]

const run = command => {
  try {
    execSync(command, { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

const survivors = []
const only = process.argv[2]
let count = 0
try {
  for (const [name, find, replace] of FAULTS) {
    if (only !== undefined && !name.includes(only)) continue
    const parts = original.split(find)
    if (parts.length !== 2) {
      console.log(`?? "${name}": the text to change occurs ${parts.length - 1} times, not once. Fix this list.`)
      process.exitCode = 2
      continue
    }
    count += 1
    writeFileSync(FILE, parts.join(replace))
    const compiles = run('npx tsc -p .')
    const passes = compiles && run('node --test "build/test/**/*.test.js"')
    if (passes) survivors.push(name)
    if (!compiles) {
      // A fault that does not compile says nothing about the tests: it must be written so that it does.
      console.log(`?? "${name}": the planted fault does not compile. Fix this list.`)
      process.exitCode = 2
      count -= 1
      continue
    }
    console.log(`${passes ? 'NOT CAUGHT' : 'caught    '}  ${name}`)
  }
} finally {
  writeFileSync(FILE, original)
  run('npx tsc -p .')
}

console.log(`\n${count - survivors.length} of ${count} planted faults were caught by the tests.`)
if (survivors.length > 0) {
  console.log(`Not caught:\n${survivors.map(name => `  - ${name}`).join('\n')}`)
  process.exitCode = 1
}
