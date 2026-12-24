import assert from 'node:assert/strict'
import { test } from 'node:test'

import { reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "The request": the three actions, and each reason a request is refused. */

test('usage reads the context against the ceiling and the window, and says whether a request would pass', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.call({ action: 'usage' }, reading(160000), false, [{ kind: 'five_hour', percentUsed: 63, resetsAt: run.now + 90 * 60000 }])
  assert.equal(answer.ok, true)
  assert.equal(answer.code, 'usage')
  assert.equal(
    answer.text,
    [
      'context: 160,000 tokens',
      '  43 percent of the point where this session compacts by itself (367,000 tokens)',
      "  16 percent of the model's window (1,000,000 tokens)",
      'five_hour: 63 percent used, resets in 1 h 30 min',
      'compactions by adacompact in the last hour: 0 of at most 3',
      'a request would be taken now',
    ].join('\n'),
  )
  assert.equal(run.state.phase, 'idle', 'reading the usage changes nothing')
})

test('usage with no action given is the same reading, and before any response it says so', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.call({}, reading(undefined))
  assert.equal(answer.code, 'usage')
  assert.match(answer.text, /^context: no reading yet \(the model's window is 1,000,000 tokens\)/)
})

test('a request made in a running turn is taken, and waits for that turn to end', () => {
  const run = new Run()
  const turn = run.startTurn('person')
  const answer = run.ask({ keep: 'the three open bugs', note: 'state is in PLAN.md; next is step 4' })
  assert.equal(answer.ok, true)
  assert.equal(answer.code, 'queued')
  assert.equal(answer.endsTurn, false)
  assert.equal(
    answer.text,
    'adacompact: noted, at 43 percent (160,000 tokens). End this turn now, with no further tool call. The compaction starts ' +
      'about 2 seconds after the turn ends, and then you are woken with your note. A message from the user before that drops the request.',
  )
  assert.equal(run.state.phase, 'waiting')
  assert.deepEqual(run.state.request, {
    kind: 'agent',
    keep: 'the three open bugs',
    note: 'state is in PLAN.md; next is step 4',
    turn,
    askedAt: run.now,
    tokens: 160000,
    percent: 43,
  })
  assert.deepEqual(run.lastOf('status'), { type: 'status', text: 'compaction asked: it runs when this turn ends' })
  assert.equal(run.of('compact').length, 0, 'nothing is compacted while the asking turn runs')
})

test('where the host can end the turn from the answer, the answer says so and asks the host to do it', () => {
  const run = new Run(setupWith({}, { endsTurn: true }))
  run.startTurn('person')
  const answer = run.ask()
  assert.equal(answer.endsTurn, true)
  assert.equal(answer.text, 'adacompact: noted, at 43 percent (160,000 tokens). This turn ends now. The compaction follows, and then you are woken.')
  const refusal = run.ask({ keep: 5 })
  assert.equal(refusal.endsTurn, false, 'a refusal never ends the turn')
})

test('where the compaction of the host takes no keep text, a request with one is refused and told where to put it', () => {
  const run = new Run(setupWith({}, { takesKeep: false }))
  run.startTurn('person')
  const refusal = run.ask({ keep: 'the table of results', note: 'carry on with step 3' })
  assert.deepEqual([refusal.ok, refusal.code], [false, 'no-keep'])
  assert.equal(
    refusal.text,
    'adacompact: the compaction of this program takes no "keep" text. Nothing is queued. Put what must survive in the ' +
      '"note", which is given back to you word for word, and ask again.',
  )
  assert.equal(run.state.phase, 'idle', 'nothing is queued')
  const taken = run.ask({ note: 'the table of results is in out/results.md; carry on with step 3' })
  assert.deepEqual([taken.ok, taken.code], [true, 'queued'])
  assert.equal(run.state.request?.keep, undefined)
  const unknown = new Run(setupWith({}, { takesKeep: false }))
  unknown.startTurn('person')
  assert.equal(
    unknown.ask({ resume: 'x' }).text,
    'adacompact: unknown field "resume". A request takes "note" and "force" only. Nothing is queued; ask again with those.',
  )
})

test('both texts are optional: a bare request is taken', () => {
  const run = new Run()
  run.startTurn('person')
  assert.equal(run.ask().ok, true)
  assert.equal(run.state.request?.keep, undefined)
  assert.equal(run.state.request?.note, undefined)
  run.ask({ keep: '   ', note: '' })
  assert.equal(run.state.request?.keep, undefined, 'a text of spaces alone counts as none')
})

test('refused: a subagent may not use the tool', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.call({ action: 'request' }, reading(160000), true)
  assert.deepEqual([answer.ok, answer.code], [false, 'not-main'])
  assert.equal(answer.text, 'adacompact: only the main conversation may use this tool. Carry on without it.')
  assert.equal(run.state.phase, 'idle')
})

test('refused: requests are switched off in the settings, and usage still works', () => {
  const run = new Run(setupWith({ requests: false }))
  run.startTurn('person')
  const answer = run.ask()
  assert.deepEqual([answer.ok, answer.code], [false, 'switched-off'])
  assert.match(answer.text, /switched off in this session's settings\. Carry on working/)
  assert.match(run.call({ action: 'usage' }).text, /requests are switched off in the settings$/)
})

test('refused: a field the tool does not know, such as the old names', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.ask({ instructions: 'keep the plan', resume: 'read the plan' })
  assert.deepEqual([answer.ok, answer.code], [false, 'unknown-field'])
  assert.equal(
    answer.text,
    'adacompact: unknown fields "instructions", "resume". A request takes "keep", "note" and "force" only. Nothing is queued; ask again with those.',
  )
  assert.equal(run.state.phase, 'idle')
})

test('refused: a text over its cap, with the cap and the length named', () => {
  const run = new Run()
  run.startTurn('person')
  const long = run.ask({ keep: 'k'.repeat(12001) })
  assert.deepEqual([long.ok, long.code], [false, 'too-long'])
  assert.equal(
    long.text,
    'adacompact: "keep" is 12,001 characters, over the cap of 12,000. Nothing is queued. Shorten it and ask again; details belong in a file that the note points to.',
  )
  const note = run.ask({ note: 'n'.repeat(5001) })
  assert.match(note.text, /"note" is 5,001 characters, over the cap of 5,000/)
  assert.equal(run.ask({ keep: 'k'.repeat(12000), note: 'n'.repeat(5000) }).ok, true, 'exactly at the cap is taken')
})

test('refused: a text that is not text', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.ask({ note: { step: 4 } })
  assert.deepEqual([answer.ok, answer.code], [false, 'bad-text'])
  assert.equal(answer.text, 'adacompact: "note" must be text. Nothing is queued; ask again.')
})

test('refused: an action the tool does not have', () => {
  const run = new Run()
  run.startTurn('person')
  const answer = run.call({ action: 'compact-now' })
  assert.deepEqual([answer.ok, answer.code], [false, 'unknown-action'])
  assert.equal(answer.text, 'adacompact: unknown action "compact-now". Use usage, request or cancel.')
})

test('refused: the tool was loaded in the middle of the turn and does not know it', () => {
  const run = new Run()
  const answer = run.ask()
  assert.deepEqual([answer.ok, answer.code], [false, 'no-turn'])
  assert.equal(answer.text, 'adacompact: this turn began before the tool was loaded. Nothing is queued; ask again in your next turn.')
})

test('refused: a compaction is already on its way', () => {
  const run = new Run()
  run.askAndStart()
  assert.equal(run.state.phase, 'compacting')
  const answer = run.ask()
  assert.deepEqual([answer.ok, answer.code], [false, 'busy'])
  assert.equal(run.of('compact').length, 1)
})

test('a second request in the same turn replaces the first', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ note: 'first' })
  run.ask({ note: 'second' })
  assert.equal(run.state.request?.note, 'second')
  run.endTurn()
  run.fire()
  assert.equal(run.of('compact').length, 1, 'and only one compaction follows')
})

test('cancel drops a waiting request, says so when nothing waits, and is too late once the host compacts', () => {
  const run = new Run()
  run.startTurn('person')
  assert.equal(run.call({ action: 'cancel' }).code, 'nothing-waiting')
  run.ask()
  const cancelled = run.call({ action: 'cancel' })
  assert.deepEqual([cancelled.ok, cancelled.code], [true, 'cancelled'])
  assert.equal(run.state.phase, 'idle')
  run.endTurn()
  assert.equal(run.of('wait').length, 0, 'a cancelled request starts nothing when the turn ends')

  const late = new Run()
  late.askAndStart()
  const answer = late.call({ action: 'cancel' })
  assert.deepEqual([answer.ok, answer.code], [false, 'too-late'])
})
