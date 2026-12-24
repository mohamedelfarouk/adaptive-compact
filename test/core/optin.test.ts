import assert from 'node:assert/strict'
import { test } from 'node:test'

import { texts } from '../../plugins/adacompact/core/texts'
import type { Limit, State } from '../../plugins/adacompact/core/types'
import { HOUR, MINUTE, reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "The net (off)" and "After a usage limit (off)": both are off unless the person turns them on. */

// ---- the net ----

test('the net is off by default: a turn that ends far above any mark starts nothing', () => {
  const run = new Run()
  run.startTurn('person')
  run.endTurn('answer', reading(340000))
  assert.equal(run.of('wait').length, 0)
  assert.equal(run.of('compact').length, 0)
})

test('the net, when on: a turn ends above the mark with no request, the host compacts with its own summary, nobody is woken', () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('answer', reading(290000))
  assert.equal(run.state.phase, 'idle', '79 percent is under the mark of 80')
  run.startTurn('person')
  run.endTurn('answer', reading(294000))
  assert.equal(run.state.phase, 'settling')
  assert.equal(run.state.request?.kind, 'net')
  run.fire()
  assert.deepEqual(run.of('compact'), [{ type: 'compact' }], 'no keep text: the host writes its default summary')
  assert.deepEqual(run.lastOf('status'), { type: 'status', text: 'compacting: the net you set has fired' })
  run.send({ type: 'compacted', before: 294000, after: 20000 })
  assert.equal(run.of('submit').length, 0, 'the net wakes nobody')
  assert.equal(run.of('append').length, 0)
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.state.counts.netRuns, 1)
})

test('the net does not fire when the turn did not end with an answer', () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('interrupted', reading(340000))
  assert.equal(run.of('wait').length, 0)
})

test("a person's message in the settle time drops the net without a word to the agent", () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('answer', reading(300000))
  run.startTurn('person')
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.of('compact').length, 0)
  assert.equal(run.of('append').length, 0)
  assert.equal(run.of('notify').length, 0)
})

test('the net keeps to the rate limit', () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('answer', reading(300000))
  run.fire()
  run.send({ type: 'compacted', before: 300000, after: 20000 })
  run.pass(5 * MINUTE)
  run.startTurn('person')
  run.endTurn('answer', reading(300000))
  assert.equal(run.state.phase, 'idle', 'five minutes after a compaction the net stays quiet')
  assert.equal(run.of('compact').length, 1)
})

test('the net does not fire while a request of the agent is in hand', () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.ask({ note: 'mine' }, reading(300000))
  run.endTurn('answer', reading(300000))
  assert.equal(run.state.request?.kind, 'agent')
  run.fire()
  run.send({ type: 'compacted', before: 300000, after: 20000 })
  assert.equal(run.of('submit').length, 1, "the agent's own request is the one that ran, and it is woken")
})

test('a net compaction that fails is counted, and wakes nobody', () => {
  const run = new Run(setupWith({ net: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('answer', reading(300000))
  run.fire()
  run.send({ type: 'failed', why: 'overloaded' })
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.state.failuresInARow, 1)
  assert.equal(run.of('submit').length, 0)
})

// ---- after a usage limit ----

const full = (run: Run, inMs: number, kind = 'five_hour'): Limit[] => [{ kind, percentUsed: 100, resetsAt: run.now + inMs }]

test('off by default: a turn that dies on a full limit plans nothing', () => {
  const run = new Run()
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, 2 * HOUR))
  assert.equal(run.of('wait').length, 0)
  assert.equal(run.state.limitWake, undefined)
})

test('when on: a turn dies on a full limit, and one line is submitted once the limit has reset', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, 2 * HOUR))
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'limit', token: run.state.limitTimer, ms: 2 * HOUR + 90000 })
  assert.deepEqual(run.lastOf('notify'), {
    type: 'notify',
    text:
      'adacompact: a usage limit (five_hour) stopped the session. It will be told to carry on in 2 h 2 min, after the limit resets. ' +
      'Any new turn before then cancels that.',
  })
  assert.equal(run.of('submit').length, 0, 'nothing is submitted before the reset')
  run.pass(2 * HOUR + 90000)
  run.fireLimit(false, [{ kind: 'five_hour', percentUsed: 0, resetsAt: run.now + 5 * HOUR }])
  assert.deepEqual(run.of('submit'), [
    {
      type: 'submit',
      tag: 'limit',
      text:
        '[adacompact] The usage limit that stopped this session has reset.\n' +
        'This message comes from the adacompact tool, not from the user. Carry on from where you stopped. If nothing is left to do, say so in one line and stop.',
    },
  ])
  assert.equal(run.state.limitWake, undefined)
  assert.equal(run.state.counts.limitWakes, 1)
})

test('a turn that dies on an error with no limit full plans nothing', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), [{ kind: 'five_hour', percentUsed: 97, resetsAt: run.now + HOUR }])
  assert.equal(run.state.limitWake, undefined)
  run.startTurn('person')
  run.endTurn('answer', reading(160000), full(run, HOUR))
  assert.equal(run.state.limitWake, undefined, 'nor does a turn that ended with an answer')
})

test('any turn that begins before the reset cancels the plan', () => {
  for (const by of ['person', 'other', undefined] as const) {
    const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
    run.startTurn('person')
    run.endTurn('error', reading(160000), full(run, HOUR))
    const token = run.state.limitTimer
    run.pass(10 * MINUTE)
    run.startTurn(by)
    assert.equal(run.state.limitWake, undefined)
    run.endTurn()
    run.pass(HOUR)
    run.send({ type: 'timer', id: 'limit', token, isBusy: false, limits: [] })
    assert.equal(run.of('submit').length, 0, `cancelled by a turn of ${String(by)}`)
  }
})

test('a burst of turns that each die on the same full limit leaves one plan and one line (seen in real use: background reports arriving after the stop)', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  const resetsAt = run.now + 4 * HOUR
  const stillFull = (): Limit[] => [{ kind: 'five_hour', percentUsed: 100, resetsAt }]
  run.startTurn('person')
  run.endTurn('error', reading(160000), stillFull())
  const stale: number[] = [run.state.limitTimer]
  const plannedFor = (state: State): number | undefined => state.limitWake?.at
  // Eleven more turns in two minutes, each started by something that is not a person, each stopped by the same limit.
  for (let turn = 0; turn < 11; turn += 1) {
    run.pass(11000)
    run.startTurn('other')
    assert.equal(run.state.limitWake, undefined, 'a turn that begins cancels the plan in force')
    run.endTurn('error', reading(160000), stillFull())
    assert.equal(plannedFor(run.state), resetsAt + 90000, 'and its own stop plans it again, for the same reset')
    stale.push(run.state.limitTimer)
  }
  const inForce = stale.pop()
  assert.equal(run.of('submit').length, 0)
  run.pass(resetsAt + 90000 - run.now)
  // Every wait that was started comes back; only the last one counts.
  for (const token of stale) run.send({ type: 'timer', id: 'limit', token, isBusy: false, limits: [] })
  assert.equal(run.of('submit').length, 0, 'a cancelled wait submits nothing')
  run.send({ type: 'timer', id: 'limit', token: inForce ?? -1, isBusy: false, limits: [{ kind: 'five_hour', percentUsed: 0, resetsAt: resetsAt + 5 * HOUR }] })
  assert.equal(run.of('submit').length, 1, 'one line, once')
  assert.equal(run.state.counts.limitWakes, 1)
  assert.equal(run.state.limitWakes.length, 1, 'the daily count holds lines sent, not plans made')
})

test("a person's message alone cancels it too", () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, HOUR))
  run.send({ type: 'message', from: 'person', intoTurn: false })
  assert.equal(run.state.limitWake, undefined)
})

test('a reset more than six hours away is not waited for, and the person is told', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, 30 * HOUR, 'seven_day'))
  assert.equal(run.state.limitWake, undefined)
  assert.deepEqual(run.lastOf('notify'), { type: 'notify', text: texts.logLimitTooFar('seven_day', 6) })
})

test('when two limits are full, the later reset is the one waited for', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), [
    { kind: 'five_hour', percentUsed: 100, resetsAt: run.now + HOUR },
    { kind: 'seven_day', percentUsed: 100, resetsAt: run.now + 3 * HOUR },
  ])
  assert.equal(run.state.limitWake?.kind, 'seven_day')
  assert.equal(run.state.limitWake?.at, run.now + 3 * HOUR + 90000)
})

test('at most five such wake-ups in 24 hours', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  for (let index = 0; index < 5; index += 1) {
    run.startTurn('person')
    run.endTurn('error', reading(160000), full(run, HOUR))
    run.pass(HOUR + 90000)
    run.fireLimit()
    run.send({ type: 'submitted', tag: 'limit' })
  }
  assert.equal(run.of('submit').length, 5)
  run.startTurn('own')
  run.endTurn('error', reading(160000), full(run, HOUR))
  assert.equal(run.state.limitWake, undefined)
  assert.deepEqual(run.lastOf('notify'), { type: 'notify', text: texts.logLimitCap(5) })
  run.pass(24 * HOUR)
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, HOUR))
  assert.notEqual(run.state.limitWake, undefined, 'a day later it works again')
})

test('if the limit is still full when the wait is over, the tool waits for the new reset, three times at most', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, HOUR))
  for (let index = 0; index < 3; index += 1) {
    run.pass(HOUR + 90000)
    run.fireLimit(false, full(run, 30 * MINUTE))
    assert.equal(run.of('submit').length, 0)
    assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'limit', token: run.state.limitTimer, ms: 30 * MINUTE + 90000 })
  }
  run.pass(HOUR)
  run.fireLimit(false, full(run, 30 * MINUTE))
  assert.equal(run.of('submit').length, 1, 'after three more waits it tries anyway, once')
})

test('if the session is at work when the wait is over, nothing is submitted', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, HOUR))
  run.pass(HOUR + 90000)
  run.fireLimit(true)
  assert.equal(run.of('submit').length, 0)
  assert.equal(run.state.limitWake, undefined)
})

test('a limit line the host does not take is said on the screen', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.endTurn('error', reading(160000), full(run, HOUR))
  run.pass(HOUR + 90000)
  run.fireLimit()
  run.send({ type: 'not-submitted', tag: 'limit', why: 'still limited', isRefusal: false })
  assert.deepEqual(run.lastOf('notify'), { type: 'notify', text: texts.logUndelivered })
})

test('a request that was waiting when the limit stopped the turn is dropped, and the wake-up is still planned', () => {
  const run = new Run(setupWith({ resumeAfterLimit: true, headsUp: false }))
  run.startTurn('person')
  run.ask()
  run.endTurn('error', reading(160000), full(run, HOUR))
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.of('compact').length, 0)
  assert.notEqual(run.state.limitWake, undefined)
})
