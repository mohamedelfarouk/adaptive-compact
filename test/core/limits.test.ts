import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HOUR, MINUTE, reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "The limits": L1 to L3, W1 and W2, and what force may skip. */

test('L1: at most three compactions in any 60 minutes; the fourth is refused with the minutes to wait', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  for (let index = 0; index < 3; index += 1) {
    assert.equal(run.compactOnce().ok, true)
    run.pass(10 * MINUTE)
  }
  // The three ran at 0, 10 and 20 minutes; it is now minute 30.
  run.startTurn('person')
  const answer = run.ask()
  assert.deepEqual([answer.ok, answer.code], [false, 'too-many'])
  assert.equal(
    answer.text,
    "adacompact: 3 compactions have run in the last hour, the most this session's settings allow. Nothing is queued. " +
      'Carry on working; ask again in 30 minutes.',
  )
  run.pass(30 * MINUTE)
  assert.equal(run.ask().ok, true, 'once the oldest has left the hour, a request is taken again')
})

test('L2: at least twenty minutes since the last compaction, whoever ran it', () => {
  const run = new Run()
  run.compactOnce()
  run.pass(5 * MINUTE)
  run.startTurn('person')
  const soon = run.ask()
  assert.deepEqual([soon.ok, soon.code], [false, 'too-soon'])
  assert.equal(
    soon.text,
    'adacompact: the last compaction was 5 minutes ago, and the settings ask for 20 minutes between two. Nothing is queued. ' +
      'Carry on working; ask again in 15 minutes.',
  )
  run.pass(15 * MINUTE)
  assert.equal(run.ask().ok, true)

  const other = new Run()
  other.startTurn('person')
  other.send({ type: 'host-compacted', by: 'host' })
  other.pass(19 * MINUTE)
  assert.equal(other.ask().code, 'too-soon', "the host's own compaction counts for the gap")
  other.pass(MINUTE)
  assert.equal(other.ask().ok, true)
})

test('L3: three requests in a row that did not run close the tool for an hour', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  for (let index = 0; index < 3; index += 1) {
    run.askAndStart()
    run.send({ type: 'failed', why: 'the summary request failed' })
    run.send({ type: 'submitted', tag: 'wake' })
    run.pass(MINUTE)
  }
  assert.equal(run.state.failuresInARow, 3)
  run.startTurn('person')
  const answer = run.ask()
  assert.deepEqual([answer.ok, answer.code], [false, 'closed'])
  assert.equal(
    answer.text,
    'adacompact: the last 3 requests did not run, so the tool is closed for 59 minutes more. Nothing is queued. Carry on working without compacting.',
  )
  assert.match(run.call({ action: 'usage' }).text, /a request would be refused now \(closed\)$/)
  run.pass(58 * MINUTE)
  assert.equal(run.ask().code, 'closed', 'a minute before the hour is over it is still closed')
  run.pass(MINUTE)
  assert.equal(run.ask().ok, true, 'it opens again when the time is over')
})

test('L3: any compaction of the session that succeeds opens the tool again', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  for (let index = 0; index < 3; index += 1) {
    run.askAndStart()
    run.send({ type: 'declined', why: 'a hook said no' })
    run.send({ type: 'submitted', tag: 'wake' })
  }
  run.startTurn('person')
  assert.equal(run.ask().code, 'closed')
  run.send({ type: 'host-compacted', by: 'person' })
  assert.equal(run.state.failuresInARow, 0)
  assert.equal(run.ask({}, reading(160000)).ok, true)
})

test('L3: a request that ran in between starts the count again', () => {
  const run = new Run(setupWith({ minGapMinutes: 0, maxPerHour: 12 }))
  for (const ok of [false, false, true, false, false]) {
    run.askAndStart()
    run.send(ok ? { type: 'compacted', before: 160000, after: 20000 } : { type: 'failed', why: 'x' })
    run.send({ type: 'submitted', tag: 'wake' })
  }
  assert.equal(run.state.failuresInARow, 2)
  run.startTurn('person')
  assert.equal(run.ask().ok, true)
})

test('W1: under twenty percent of the ceiling a request is refused; force skips the check', () => {
  const run = new Run()
  run.startTurn('person')
  const early = run.ask({}, reading(60000))
  assert.deepEqual([early.ok, early.code], [false, 'too-early'])
  assert.equal(
    early.text,
    'adacompact: the context is at 16 percent, under the 20 percent that makes a compaction worth it. Nothing is queued. ' +
      'Carry on working (force: true skips this check).',
  )
  assert.equal(run.ask({ force: true }, reading(60000)).ok, true)
})

test('W1 is measured against the ceiling, not the window', () => {
  const run = new Run()
  run.startTurn('person')
  // 80,000 tokens is 8 percent of the window and 21 percent of the point where the host compacts.
  assert.equal(run.ask({}, reading(80000)).ok, true)
  const noAuto = new Run()
  noAuto.startTurn('person')
  assert.equal(noAuto.ask({}, reading(80000, null)).code, 'too-early', 'with no compaction by the host, the window is the ceiling')
})

test('W2: a compaction that would free too little is refused once the size after the last one is known', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  run.compactOnce({}, reading(300000))
  run.startTurn('own')
  run.measure(90000)
  assert.equal(run.state.floorTokens, 90000, 'the first reading after a compaction is what a compaction cannot go under')
  const small = run.ask({}, reading(120000))
  assert.deepEqual([small.ok, small.code], [false, 'small-gain'])
  assert.equal(
    small.text,
    'adacompact: a compaction now would free about 30,000 tokens, under the 40,000 that make it worth it. Nothing is queued. ' +
      'Carry on working (force: true skips this check).',
  )
  assert.equal(run.ask({}, reading(130000)).ok, true)
})

test('where the person switched force off, it changes nothing and the refusal does not offer it', () => {
  const run = new Run(setupWith({ allowForce: false }))
  run.startTurn('person')
  const answer = run.ask({ force: true }, reading(60000))
  assert.equal(answer.code, 'too-early')
  assert.equal(answer.text.includes('force'), false)
})

test('force never skips the rate limit', () => {
  const run = new Run()
  run.compactOnce()
  run.pass(5 * MINUTE)
  run.startTurn('person')
  assert.equal(run.ask({ force: true }).code, 'too-soon')
})

test('there is no count for the life of a session: twenty compactions over ten hours all run', () => {
  const run = new Run()
  for (let index = 0; index < 20; index += 1) {
    assert.equal(run.compactOnce().ok, true, `compaction ${index + 1}`)
    run.pass(30 * MINUTE)
  }
  assert.equal(run.of('compact').length, 20)
  assert.equal(run.state.compactedAt.length <= 3, true, 'and the record of them stays small')
})

test('the minutes in a refusal are rounded up, so "ask again in" is never too early', () => {
  const run = new Run()
  run.compactOnce()
  run.pass(19 * MINUTE + 1000)
  run.startTurn('person')
  assert.match(run.ask().text, /ask again in 1 minute\.$/)
  run.pass(HOUR)
  assert.equal(run.ask().ok, true)
})
