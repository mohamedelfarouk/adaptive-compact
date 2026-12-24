import assert from 'node:assert/strict'
import { test } from 'node:test'

import { texts } from '../../plugins/adacompact/core/texts'
import { Run } from './helpers'

/* PROTOCOL.md, "The wake-up". */

const FIXED =
  'This message comes from the adacompact tool, not from the user. Carry on from where you stopped. If nothing is left to do, say so in one line and stop.'

test('after a compaction that ran, one message is submitted: the outcome, the fixed line, the note', () => {
  const run = new Run()
  run.askAndStart({ note: 'State is in PLAN.md. Next: step 4.' })
  run.send({ type: 'compacted', before: 442565, after: 25339 })
  assert.deepEqual(run.of('submit'), [
    {
      type: 'submit',
      tag: 'wake',
      text:
        '[adacompact] The compaction you asked for has run. Before: 442,565 tokens. After: 25,339 tokens.\n' +
        `${FIXED}\n\n` +
        'Your note to yourself, written before the compaction:\nState is in PLAN.md. Next: step 4.',
    },
  ])
  assert.equal(run.state.phase, 'waking')
  assert.deepEqual(run.lastOf('status'), { type: 'status' }, 'the status line is cleared')
  assert.equal(run.state.counts.ran, 1)
})

test('with no note the wake-up is the two fixed lines alone', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  assert.equal(
    run.lastOf('submit')?.text,
    `[adacompact] The compaction you asked for has run. Before: 160,000 tokens. After: 20,000 tokens.\n${FIXED}`,
  )
})

test('sizes the host did not report are said to be unknown, not guessed', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted' })
  assert.match(run.lastOf('submit')?.text ?? '', /Before: unknown tokens\. After: unknown tokens\./)
})

test('the wake-up is confirmed when the host takes it, or when the turn it starts begins', () => {
  const taken = new Run()
  taken.askAndStart()
  taken.send({ type: 'compacted', before: 160000, after: 20000 })
  taken.send({ type: 'submitted', tag: 'wake' })
  assert.equal(taken.state.phase, 'idle')

  const begun = new Run()
  begun.askAndStart()
  begun.send({ type: 'compacted', before: 160000, after: 20000 })
  begun.startTurn('own')
  assert.equal(begun.state.phase, 'idle')
  assert.match(begun.state.journal.at(-1) ?? '', /the agent is awake$/)
  // The wake check comes back later; it is stale and submits nothing more.
  begun.send({ type: 'timer', id: 'flow', token: begun.state.timer - 1, isBusy: false, limits: [] })
  assert.equal(begun.of('submit').length, 1)
})

test("a person's message while the host compacts: nothing is submitted, the text is added to the conversation", () => {
  const run = new Run()
  run.askAndStart({ note: 'next: step 4' })
  run.send({ type: 'message', from: 'person', intoTurn: false })
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  assert.equal(run.of('submit').length, 0)
  const added = run.lastOf('append')
  assert.match(added?.text ?? '', /^\[adacompact\] The compaction you asked for has run\./)
  assert.match(added?.text ?? '', /next: step 4$/)
  assert.equal(run.state.phase, 'idle')
})

test('a turn of unknown origin that begins while the host compacts counts as a person', () => {
  const run = new Run()
  run.askAndStart()
  run.startTurn()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  assert.equal(run.of('submit').length, 0)
  assert.equal(run.of('append').length, 1)
})

test('if the host refuses the wake-up it is kept, the person sees one line, and the agent gets it at its next turn', () => {
  const run = new Run()
  run.askAndStart({ note: 'next: step 4' })
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  run.send({ type: 'not-submitted', tag: 'wake', why: 'a Stop stands', isRefusal: true })
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.of('submit').length, 1, 'a refusal is not argued with')
  assert.deepEqual(run.lastOf('notify'), {
    type: 'notify',
    text: 'adacompact: the wake-up was refused (a Stop stands). Type "continue" to go on; the agent gets its note then.',
  })
  assert.notEqual(run.state.pendingNote, undefined)
  run.startTurn('person')
  const given = run.lastOf('append')
  assert.match(given?.text ?? '', /^adacompact: the wake-up after your last compaction could not be submitted, so it is given here\.\n\[adacompact\] The compaction you asked for has run\./)
  assert.match(given?.text ?? '', /next: step 4$/)
  assert.equal(run.state.pendingNote, undefined, 'and only once')
})

test('if submitting fails, it is tried once more and then kept', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  run.send({ type: 'not-submitted', tag: 'wake', why: 'timeout', isRefusal: false })
  assert.equal(run.of('submit').length, 2)
  assert.equal(run.state.phase, 'waking')
  run.send({ type: 'not-submitted', tag: 'wake', why: 'timeout', isRefusal: false })
  assert.equal(run.of('submit').length, 2, 'no third try')
  assert.equal(run.state.phase, 'idle')
  assert.deepEqual(run.lastOf('notify'), { type: 'notify', text: texts.logUndelivered })
  assert.notEqual(run.state.pendingNote, undefined)
})

test('if no turn begins after the wake-up and the host is idle, it is submitted once more, then kept', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'flow', token: run.state.timer, ms: 30000 })
  run.fire(false)
  assert.equal(run.of('submit').length, 2)
  run.fire(false)
  assert.equal(run.of('submit').length, 2)
  assert.equal(run.state.phase, 'idle')
  assert.notEqual(run.state.pendingNote, undefined)
})

test('if the host is at work when the wake check comes, nothing is submitted again', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  run.fire(true)
  assert.equal(run.of('submit').length, 1)
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.state.pendingNote, undefined)
})

test("a person's message after the wake-up was submitted stops any second try", () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'compacted', before: 160000, after: 20000 })
  run.send({ type: 'message', from: 'person', intoTurn: false })
  run.fire(false)
  assert.equal(run.of('submit').length, 1)
})

test('a confirmation that arrives late, with nothing in hand, changes nothing', () => {
  const run = new Run()
  run.startTurn('person')
  const before = JSON.stringify(run.state)
  run.send({ type: 'submitted', tag: 'wake' })
  run.send({ type: 'not-submitted', tag: 'wake', why: 'x', isRefusal: false })
  assert.equal(JSON.stringify(run.state), before)
})
