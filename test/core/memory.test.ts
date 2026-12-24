import assert from 'node:assert/strict'
import { test } from 'node:test'

import { initialState, stateFrom, step } from '../../plugins/adacompact/core/machine'
import { defaultSettings, settingsFrom } from '../../plugins/adacompact/core/settings'
import { count, span, texts } from '../../plugins/adacompact/core/texts'
import { MINUTE, reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "What the tool remembers", and the settings and the sentences. */

test('the record is plain data: it survives being saved and read back at every step', () => {
  // Run.send reads the record back from JSON after every event, so every other test already runs on
  // saved-and-loaded records. This one checks that what comes back is equal to what went in.
  let state = initialState
  const setup = setupWith()
  const events = [
    { type: 'turn-started', turn: 'a', now: 1 },
    { type: 'tool', input: { action: 'request', note: 'n' }, isSubagent: false, reading: reading(160000), limits: [], now: 2 },
    { type: 'turn-ended', turn: 'a', reason: 'answer', reading: reading(160000), limits: [], now: 3 },
  ] as const
  for (const event of events) {
    state = step(state, event, setup).state
    const readBack = stateFrom(JSON.parse(JSON.stringify(state)))
    assert.deepEqual(JSON.parse(JSON.stringify(readBack)), JSON.parse(JSON.stringify(state)))
  }
})

test('a record of another shape is not read: the tool starts clean', () => {
  assert.equal(stateFrom(undefined), initialState)
  assert.equal(stateFrom('nonsense'), initialState)
  assert.equal(stateFrom({ v: 0, phase: 'idle', journal: [] }), initialState)
  assert.equal(stateFrom({ v: 1, phase: 'idle' }), initialState)
  const kept = stateFrom({ ...initialState, compactedAt: [5], counts: { asked: 2 } })
  assert.deepEqual(kept.compactedAt, [5])
  assert.equal(kept.counts.asked, 2)
  assert.equal(kept.counts.ran, 0, 'a count the record lacks reads as zero')
})

test('loaded again in the settle time: the wait is started again, and the request still runs', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ keep: 'k' })
  run.endTurn()
  const stale = run.state.timer
  run.send({ type: 'loaded', isBusy: false })
  assert.equal(run.state.phase, 'settling')
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'flow', token: run.state.timer, ms: 2000 })
  run.send({ type: 'timer', id: 'flow', token: stale, isBusy: false, limits: [] })
  assert.equal(run.of('compact').length, 0, 'the old wait, if it still comes back, is stale')
  run.fire()
  assert.deepEqual(run.of('compact'), [{ type: 'compact', keep: 'k' }])
})

test('loaded again while the host was compacting: the agent is woken and told the outcome is not known', () => {
  const run = new Run()
  run.askAndStart({ note: 'next: step 4' })
  run.send({ type: 'loaded', isBusy: false })
  assert.equal(run.of('compact').length, 1, 'no second compaction')
  assert.equal(run.state.phase, 'waking')
  assert.equal(
    run.lastOf('submit')?.text,
    '[adacompact] adacompact was loaded again while your compaction was under way, so it cannot say whether it ran. Action "usage" reads the context.\n' +
      'This message comes from the adacompact tool, not from the user. Carry on from where you stopped. If nothing is left to do, say so in one line and stop.\n\n' +
      'Your note to yourself, written before the compaction:\nnext: step 4',
  )
})

test('loaded again while the request waits and its turn still runs: the request stays', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.send({ type: 'loaded', isBusy: true })
  assert.equal(run.state.phase, 'waiting')
  run.endTurn()
  run.fire()
  assert.equal(run.of('compact').length, 1)
})

test('loaded again while the request waits and its turn is gone: the request is dropped', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.send({ type: 'loaded', isBusy: false })
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.state.isTurnRunning, false)
})

test('loaded again while the wake-up is not confirmed: the check runs again', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  run.send({ type: 'loaded', isBusy: false })
  assert.equal(run.state.phase, 'waking')
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'flow', token: run.state.timer, ms: 30000 })
})

test('after a restart, a request older than ten minutes is dropped without a wake-up', () => {
  for (const until of ['settling', 'compacting', 'waking'] as const) {
    const run = new Run()
    run.startTurn('person')
    run.ask({ note: 'old' })
    run.endTurn()
    if (until !== 'settling') run.fire()
    if (until === 'waking') run.send({ type: 'compacted', before: 160000, after: 20000 })
    assert.equal(run.state.phase, until)
    const submitted = run.of('submit').length
    run.pass(11 * MINUTE)
    run.send({ type: 'loaded', isBusy: false })
    assert.equal(run.state.phase, 'idle', until)
    assert.equal(run.of('submit').length, submitted, `${until}: nothing is submitted for a stale request`)
    assert.equal(run.of('wait', run.last).length, 0)
  }
})

test('a planned wake-up after a usage limit survives a reload, and a stale one does not', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), [{ kind: 'five_hour', percentUsed: 100, resetsAt: run.now + 60 * MINUTE }])
  run.pass(20 * MINUTE)
  run.send({ type: 'loaded', isBusy: false })
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'limit', token: run.state.limitTimer, ms: 40 * MINUTE + 90000 })
  run.pass(8 * 60 * MINUTE)
  run.send({ type: 'loaded', isBusy: false })
  assert.equal(run.state.limitWake, undefined)
})

test('the journal keeps the last forty lines and no more', () => {
  const run = new Run(setupWith({ minGapMinutes: 0, maxPerHour: 12 }))
  for (let index = 0; index < 30; index += 1) {
    run.compactOnce()
    run.pass(6 * MINUTE)
  }
  assert.equal(run.state.journal.length, 40)
  assert.match(run.state.journal.at(-1) ?? '', /^2026-12-24T\d\d:\d\d:\d\dZ the wake-up was submitted$/)
})

test("the person's command reports the state, the settings, the counts and the journal", () => {
  const run = new Run()
  run.compactOnce({ note: 'n' })
  run.pass(3 * MINUTE)
  run.send({ type: 'command', reading: reading(90000), limits: [] })
  const report = run.lastOf('report')?.text ?? ''
  assert.match(report, /^adacompact: nothing is in hand\ncontext: 90,000 tokens\n/)
  assert.match(report, /limits: at most 3 an hour, 10 minutes apart, closed for 60 minutes after 3 failures in a row/)
  assert.match(report, /so far: asked 1, ran 1, did not run 0, stood down 0, heads-up lines 0, net 0, after a limit 0/)
  assert.match(report, /the last compaction of any kind: 3 minutes ago/)
  assert.match(report, /journal \(times in UTC\):\n.* asked at 43 percent\n.* compacted: 160000 -> 20000 tokens\n.* the wake-up was submitted$/)
})

// ---- the settings ----

test('settings: nothing given is the defaults, with no problem', () => {
  assert.deepEqual(settingsFrom(), { settings: defaultSettings, problems: [] })
  assert.deepEqual(settingsFrom({ maxPerHour: 2, net: true }).settings, { ...defaultSettings, maxPerHour: 2, net: true })
})

test('settings: a value that cannot be used never removes a limit; the default stays and the problem is named', () => {
  const checked = settingsFrom({ maxPerHour: 0, minGapMinutes: 'none', requests: 'yes', keepMaxChars: 2.5, netPercent: 120 })
  assert.equal(checked.settings.maxPerHour, 3)
  assert.equal(checked.settings.minGapMinutes, 10)
  assert.equal(checked.settings.requests, true)
  assert.equal(checked.settings.keepMaxChars, 12000)
  assert.equal(checked.settings.netPercent, 80)
  assert.equal(checked.problems.length, 5)
  assert.equal(checked.problems[1], '"maxPerHour" must be a whole number from 1 to 12, not 0; the default 3 is in force')
})

test('settings: the three marks must rise', () => {
  const checked = settingsFrom({ rangeLow: 70, rangeHigh: 60 })
  assert.deepEqual([checked.settings.rangeLow, checked.settings.rangeHigh, checked.settings.lastCall], [40, 60, 90])
  assert.equal(checked.problems.length, 1)
})

// ---- the sentences ----

test('numbers and stretches of time are written the same way everywhere', () => {
  assert.equal(count(0), '0')
  assert.equal(count(999), '999')
  assert.equal(count(1000), '1,000')
  assert.equal(count(1234567), '1,234,567')
  assert.equal(count(undefined), 'unknown')
  assert.equal(span(1), '1 minute')
  assert.equal(span(60000), '1 minute')
  assert.equal(span(60001), '2 minutes')
  assert.equal(span(59 * MINUTE), '59 minutes')
  assert.equal(span(60 * MINUTE), '1 h')
  assert.equal(span(130 * MINUTE), '2 h 10 min')
})

test("the tool's description stays small, since it is always in the agent's context", () => {
  assert.equal(
    texts.description(false, true),
    'Compacts this conversation at a moment you choose and wakes you afterwards, so the work goes on with nobody at the keyboard. ' +
      'action "usage": how full the context is. action "request": ask for a compaction that runs when this turn ends. ' +
      'Optional "keep": what the summary must keep. Optional "note": a short note given back to you afterwards. ' +
      'Ask only at a stopping point, with your state written down and nothing running in the background. ' +
      'action "cancel": drop a waiting request.',
  )
  assert.equal(texts.description(true, true).length < 600, true)
  assert.equal(
    texts.description(false, true, false),
    'Compacts this conversation at a moment you choose and wakes you afterwards, so the work goes on with nobody ' +
      'at the keyboard. action "usage": how full the context is. action "request": ask for a compaction that runs when ' +
      'this turn ends. Optional "note": a short note given back to you afterwards, word for word. ' +
      'Ask only at a stopping point, with your state written down and nothing running in the background. ' +
      'action "cancel": drop a waiting request.',
  )
  assert.equal(
    texts.description(true, false),
    "Reads how full the context of this conversation is (action \"usage\"). Compaction requests are switched off in this session's settings.",
  )
})

test('no sentence of the tool holds a long dash or a character outside plain ASCII', () => {
  const sample = [
    texts.description(true, true),
    texts.description(false, false),
    texts.keepField(1500),
    texts.noteField(1000),
    texts.forceField,
    texts.queued({ percent: 43, tokens: 160000, ceiling: 367000, hasAuto: true }, true, true, 2),
    texts.queued(undefined, false, false, 2),
    texts.cancelled,
    texts.nothingWaiting,
    texts.tooLate,
    texts.unknownAction('x'),
    texts.notMain,
    texts.switchedOff,
    texts.unknownField(['a', 'b']),
    texts.badText('keep'),
    texts.tooLong('keep', 2000, 1500),
    texts.busy,
    texts.closed(3, 60000),
    texts.tooMany(3, 60000),
    texts.tooSoon(60000, 20, 60000),
    texts.tooEarly(10, 20, true),
    texts.smallGain(1000, 40000, false),
    texts.noTurn,
    texts.wake(texts.ran(1, 2), 'note'),
    texts.wake(texts.declined('x'), undefined),
    texts.wake(texts.failed('x'), undefined),
    texts.wake(texts.stayedBusy, undefined),
    texts.wake(texts.already, undefined),
    texts.wake(texts.unknown, undefined),
    texts.limitReset,
    texts.stoodDown,
    texts.dropped,
    texts.stillStands,
    texts.deferredTooOften(5),
    texts.pending('x'),
    texts.headsUp('low', { percent: 40, tokens: 1, ceiling: 2, hasAuto: true }, true),
    texts.headsUp('high', { percent: 60, tokens: 1, ceiling: 2, hasAuto: true }, true),
    texts.headsUp('last', { percent: 90, tokens: 1, ceiling: 2, hasAuto: true }, true),
    texts.headsUp('last', { percent: 90, tokens: 1, ceiling: 2, hasAuto: false }, true),
    texts.headsUp('low', { percent: 40, tokens: 1, ceiling: 2, hasAuto: false }, false),
    texts.statusAsked,
    texts.statusCompacting,
    texts.statusNet,
    texts.logStoodDown,
    texts.logDropped,
    texts.logUndelivered,
    texts.logRefused('x'),
    texts.logLimitSet('five_hour', 60000),
    texts.logLimitTooFar('seven_day', 6),
    texts.logLimitCap(5),
    texts.logProblems(['a', 'b']),
  ]
  for (const text of sample) assert.match(text, /^[\x20-\x7e\n]+$/, text)
})
