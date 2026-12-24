import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HOUR, MINUTE, reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "The heads-up": the tool tells; it does not act. */

const LOW =
  'adacompact: the context is at 40 percent of the point where this session compacts by itself (147,000 of 367,000 tokens). ' +
  'Nothing needs doing now. At a stopping point of your own you may ask for a compaction with the adacompact tool.'
const HIGH =
  'adacompact: the context is at 60 percent of the point where this session compacts by itself (221,000 of 367,000 tokens). ' +
  'If a stopping point is near, it is a reasonable moment to ask for a compaction with the adacompact tool.'
const LAST =
  'adacompact: the context is at 90 percent of the point where this session compacts by itself (331,000 of 367,000 tokens). ' +
  'The session will soon compact by itself, at a moment it does not choose. To choose the moment, finish the step in hand, ' +
  'write your state down and ask with the adacompact tool.'

test('the three lines, each said once in a cycle, with their exact words', () => {
  const run = new Run()
  run.startTurn('person')
  assert.deepEqual(run.measure(146000), [], 'under the low mark nothing is said')
  assert.deepEqual(run.measure(147000), [{ type: 'append', text: LOW }])
  assert.deepEqual(run.measure(180000), [], 'the low mark is not said twice')
  assert.deepEqual(run.measure(221000), [{ type: 'append', text: HIGH }])
  assert.deepEqual(run.measure(300000), [])
  assert.deepEqual(run.measure(331000), [{ type: 'append', text: LAST }])
  assert.deepEqual(run.measure(360000), [])
  assert.equal(run.of('append').length, 3, 'three lines in a cycle at most')
  assert.equal(run.state.counts.headsUps, 3)
  assert.equal(run.of('compact').length, 0, 'and nothing is ever started by them')
  assert.equal(run.of('submit').length, 0)
})

test('when several marks are passed at once, only the highest is said', () => {
  const run = new Run()
  run.startTurn('person')
  run.measure(100000)
  const effects = run.measure(240000)
  assert.equal(effects.length, 1)
  assert.match(run.lastOf('append')?.text ?? '', /at 65 percent .* reasonable moment/)
  assert.deepEqual(run.measure(250000), [], 'the lower mark is spent with it')
  assert.deepEqual(run.state.said, ['low', 'high'])
})

test('a reading at the end of a turn counts too', () => {
  const run = new Run()
  run.startTurn('person')
  run.endTurn('answer', reading(150000))
  assert.match(run.lastOf('append')?.text ?? '', /^adacompact: the context is at 40 percent/)
})

test('no line while a compaction would gain too little; it is said once the gain is there', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  // On a 200,000 window whose host compacts at 166,000, the size after a compaction is 60,000 here.
  run.compactOnce({}, reading(150000, 166000, 200000))
  run.startTurn('own')
  run.measure(60000, 166000, 200000)
  assert.equal(run.state.floorTokens, 60000)
  assert.deepEqual(run.measure(70000, 166000, 200000), [], '42 percent, but only 10,000 tokens to gain')
  const effects = run.measure(101000, 166000, 200000)
  assert.equal(effects.length, 1, '60 percent and 41,000 to gain')
  assert.match(run.lastOf('append')?.text ?? '', /at 60 percent .*\(101,000 of 166,000 tokens\)/)
})

test('any compaction starts a new cycle: the lines are said again', () => {
  const run = new Run()
  run.startTurn('person')
  run.measure(150000)
  run.measure(225000)
  assert.equal(run.of('append').length, 2)
  run.send({ type: 'host-compacted', by: 'host' })
  assert.deepEqual(run.state.said, [])
  run.measure(30000)
  run.pass(10 * MINUTE)
  run.measure(150000)
  assert.equal(run.of('append').length, 3)

  const own = new Run()
  own.startTurn('person')
  own.measure(150000)
  own.ask({}, reading(150000))
  own.endTurn('answer', reading(150000))
  own.fire()
  own.send({ type: 'compacted', before: 150000, after: 20000 })
  own.startTurn('own')
  assert.deepEqual(own.state.said, [])
})

test('a fill that falls well under the low mark with no compaction heard starts a new cycle too', () => {
  const run = new Run()
  run.startTurn('person')
  run.measure(150000)
  run.measure(100000)
  assert.deepEqual(run.state.said, [])
  assert.equal(run.measure(150000).length, 1)
})

const LAST_HELD =
  'adacompact: the context is at 90 percent of the point where this session compacts by itself (331,000 of 367,000 tokens). ' +
  'The session will soon compact by itself, at a moment it does not choose. The adacompact tool would refuse a request now ' +
  '(action "usage" says why), so finish the step in hand and write your state down.'

test('a line that invites a request waits while a request would be refused, and is said when one would be taken', () => {
  const run = new Run()
  run.compactOnce({}, reading(300000))
  run.startTurn('own')
  run.measure(90000)
  run.pass(4 * MINUTE)
  assert.deepEqual(run.measure(150000), [], 'past the low mark, but four minutes after a compaction a request would be refused as too soon')
  assert.deepEqual(run.state.said, [], 'the mark is not spent while the line waits')
  run.pass(4 * MINUTE)
  assert.deepEqual(run.measure(225000), [], 'eight minutes: still too soon')
  run.pass(2 * MINUTE)
  const effects = run.measure(226000)
  assert.equal(effects.length, 1, 'ten minutes: a request would be taken, so the agent is told')
  assert.match(run.lastOf('append')?.text ?? '', /at 61 percent .* reasonable moment/)
  assert.equal(run.ask({}, reading(226000)).ok, true, 'and the request it invites is taken')
})

test('the same when the hour is full: no invitation until a request would be taken again', () => {
  const run = new Run(setupWith({ minGapMinutes: 0 }))
  for (let index = 0; index < 3; index += 1) {
    assert.equal(run.compactOnce({}, reading(300000)).ok, true)
    run.pass(10 * MINUTE)
  }
  run.startTurn('own')
  run.measure(90000)
  assert.deepEqual(run.measure(150000), [], 'three compactions in the last hour: a fourth would be refused')
  assert.equal(run.ask({}, reading(150000)).code, 'too-many')
  run.pass(31 * MINUTE)
  assert.equal(run.measure(151000).length, 1, 'the first of the three is an hour old: the line is said')
})

test('the last line is said even then, in words that do not invite a request', () => {
  const run = new Run()
  run.compactOnce({}, reading(300000))
  run.startTurn('own')
  run.measure(90000)
  run.pass(3 * MINUTE)
  assert.deepEqual(run.measure(331000), [{ type: 'append', text: LAST_HELD }])
  assert.deepEqual(run.state.said, ['low', 'high', 'last'], 'and it is said once')
  run.pass(HOUR)
  assert.deepEqual(run.measure(340000), [])

  // The same on a host that does not compact by itself.
  const noAuto = new Run()
  noAuto.compactOnce({}, reading(300000, null))
  noAuto.startTurn('own')
  noAuto.measure(90000, null)
  noAuto.pass(3 * MINUTE)
  noAuto.measure(905000, null)
  assert.match(noAuto.lastOf('append')?.text ?? '', /Past the window the session cannot go on without a compaction\. The adacompact tool would refuse a request now/)

  // With too little to gain it is the same: the last line tells, the others wait.
  const small = new Run(setupWith({ minGapMinutes: 0 }))
  small.compactOnce({}, reading(150000, 166000, 200000))
  small.startTurn('own')
  small.measure(120000, 166000, 200000)
  assert.deepEqual(small.measure(130000, 166000, 200000), [], '78 percent, 10,000 to gain: the second line waits')
  small.measure(150000, 166000, 200000)
  assert.match(small.lastOf('append')?.text ?? '', /at 90 percent .* would refuse a request now/)
})

test('with requests switched off the lines are for information, and a limit holds none of them back', () => {
  const run = new Run(setupWith({ requests: false }))
  run.startTurn('person')
  run.send({ type: 'host-compacted', by: 'host' })
  run.measure(90000)
  run.pass(MINUTE)
  assert.equal(run.measure(150000).length, 1, 'one minute after a compaction, the line is still said: it invites nothing')
})

test('with requests switched off a line still waits until there is something to gain, the last one too', () => {
  const run = new Run(setupWith({ requests: false }))
  run.startTurn('person')
  run.send({ type: 'host-compacted', by: 'host' })
  run.measure(120000, 166000, 200000)
  assert.equal(run.state.floorTokens, 120000)
  assert.deepEqual(run.measure(130000, 166000, 200000), [], '78 percent, 10,000 more than right after the compaction')
  assert.deepEqual(run.measure(150000, 166000, 200000), [], '90 percent, 30,000 more: still nothing, and nothing is invited either way')
  assert.equal(run.measure(161000, 166000, 200000).length, 1, '41,000 more: said, for information')
  assert.match(run.lastOf('append')?.text ?? '', /at 96 percent .* This is for your information/)
})

test('with the heads-up switched off nothing is said', () => {
  const run = new Run(setupWith({ headsUp: false }))
  run.startTurn('person')
  for (const tokens of [150000, 225000, 335000]) run.measure(tokens)
  assert.equal(run.of('append').length, 0)
})

test('with requests switched off the line says it is for information only', () => {
  const run = new Run(setupWith({ requests: false }))
  run.startTurn('person')
  run.measure(150000)
  assert.equal(
    run.lastOf('append')?.text,
    'adacompact: the context is at 40 percent of the point where this session compacts by itself (150,000 of 367,000 tokens). ' +
      'This is for your information; compaction requests are switched off in this session.',
  )
})

test('nothing is said while a request is in hand', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({}, reading(140000))
  assert.deepEqual(run.measure(150000), [])
  run.endTurn('answer', reading(150000))
  assert.equal(run.of('append').length, 0)
})

test('where the host does not compact by itself the marks are measured against the window', () => {
  const run = new Run()
  run.startTurn('person')
  assert.deepEqual(run.measure(390000, null), [])
  run.measure(400000, null)
  assert.equal(
    run.lastOf('append')?.text,
    "adacompact: the context is at 40 percent of the model's window (400,000 of 1,000,000 tokens). " +
      'Nothing needs doing now. At a stopping point of your own you may ask for a compaction with the adacompact tool.',
  )
  run.measure(905000, null)
  assert.match(run.lastOf('append')?.text ?? '', /Past the window the session cannot go on without a compaction\./)
})

test("the person's own marks are used", () => {
  const run = new Run(setupWith({ rangeLow: 25, rangeHigh: 50, lastCall: 75 }))
  run.startTurn('person')
  assert.equal(run.measure(92000).length, 1)
  assert.equal(run.measure(184000).length, 1)
  assert.equal(run.measure(276000).length, 1)
})

test('a reading with no size changes nothing', () => {
  const run = new Run()
  run.startTurn('person')
  const before = JSON.stringify(run.state)
  run.send({ type: 'measured', reading: reading(undefined) })
  assert.equal(JSON.stringify(run.state), before)
})
