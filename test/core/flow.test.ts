import assert from 'node:assert/strict'
import { test } from 'node:test'

import { texts } from '../../plugins/adacompact/core/texts'
import { reading, Run, setupWith } from './helpers'

/* PROTOCOL.md, "When a request runs" and "Who decides what". */

test('the request starts only after its turn ended with an answer and the settle time passed', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ keep: 'the open bugs' })
  assert.equal(run.of('compact').length, 0)
  run.endTurn('answer')
  assert.equal(run.state.phase, 'settling')
  assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'flow', token: run.state.timer, ms: 2000 })
  assert.equal(run.of('compact').length, 0, 'not before the settle time is over')
  run.fire()
  assert.equal(run.state.phase, 'compacting')
  assert.deepEqual(run.of('compact'), [{ type: 'compact', keep: 'the open bugs' }])
  assert.deepEqual(run.lastOf('status'), { type: 'status', text: 'compacting: asked by the agent itself' })
})

test('with no keep text the host is asked for its own summary', () => {
  const run = new Run()
  run.askAndStart({ note: 'next: step 4' })
  assert.deepEqual(run.of('compact'), [{ type: 'compact' }])
})

for (const reason of ['interrupted', 'error', 'other'] as const) {
  test(`a turn that ended as "${reason}" drops the request, and the agent is told`, () => {
    const run = new Run()
    run.startTurn('person')
    run.ask()
    run.endTurn(reason)
    assert.equal(run.state.phase, 'idle')
    assert.equal(run.of('wait').length, 0)
    assert.equal(run.of('compact').length, 0)
    assert.deepEqual(run.of('append'), [{ type: 'append', text: texts.dropped }])
    assert.deepEqual(run.of('notify'), [{ type: 'notify', text: texts.logDropped }])
  })
}

test('the end of another turn than the asking one drops the request', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.endTurn('answer', reading(160000), [], 'some-other-turn')
  assert.equal(run.state.phase, 'idle')
  assert.equal(run.of('compact').length, 0)
})

test('a new turn that begins while the asking turn never reported its end drops the request', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.startTurn('other')
  assert.equal(run.state.phase, 'idle')
  run.endTurn()
  assert.equal(run.of('compact').length, 0)
})

test("a person's message while the request waits drops it, and the agent is told in the conversation", () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.send({ type: 'message', from: 'person', intoTurn: true })
  assert.equal(run.state.phase, 'idle')
  assert.deepEqual(run.of('append'), [{ type: 'append', text: texts.stoodDown }])
  assert.equal(
    texts.stoodDown,
    'adacompact: the compaction you asked for did not run, because a message from the user arrived first. Nothing was ' +
      'changed. Answer the user; ask again at a later stopping point if you still want it.',
  )
  run.endTurn()
  assert.equal(run.of('compact').length, 0)
  assert.equal(run.state.counts.stoodDown, 1)
})

test("a person's message in the settle time drops the request", () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.endTurn()
  const token = run.state.timer
  run.send({ type: 'message', from: 'person', intoTurn: false })
  assert.equal(run.state.phase, 'idle')
  // The settle timer still comes back; it is stale now and starts nothing.
  run.send({ type: 'timer', id: 'flow', token, isBusy: false, limits: [] })
  assert.equal(run.of('compact').length, 0)
  assert.equal(run.of('submit').length, 0)
})

test('a turn whose sender is not known, beginning in the settle time, is treated as a person', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.endTurn()
  run.startTurn()
  assert.equal(run.state.phase, 'idle')
  assert.deepEqual(run.of('append'), [{ type: 'append', text: texts.stoodDown }])
})

test('a turn that is not a person\'s, beginning in the settle time, makes the request wait for that turn', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ note: 'next: step 4' })
  run.endTurn()
  const second = run.startTurn('other')
  assert.equal(run.state.phase, 'waiting')
  assert.equal(run.state.request?.turn, second)
  assert.deepEqual(run.lastOf('append'), { type: 'append', text: texts.stillStands })
  assert.equal(run.of('compact').length, 0)
  run.endTurn()
  run.fire()
  assert.equal(run.of('compact').length, 1, 'it runs when that turn has ended with an answer')
})

test('the agent may cancel while its request waits through such a turn', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.endTurn()
  run.startTurn('other')
  assert.equal(run.call({ action: 'cancel' }).code, 'cancelled')
  run.endTurn()
  assert.equal(run.of('compact').length, 0)
})

test('after five such turns the request is dropped and the agent is told', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  for (let index = 0; index < 5; index += 1) {
    run.endTurn()
    run.startTurn('other')
    assert.equal(run.state.phase, 'waiting', `turn ${index + 1}`)
  }
  run.endTurn()
  run.startTurn('other')
  assert.equal(run.state.phase, 'idle')
  assert.deepEqual(run.lastOf('append'), { type: 'append', text: texts.deferredTooOften(5) })
  assert.equal(run.of('compact').length, 0)
})

test('while the host is busy nothing is started; after five looks the agent is woken and told', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ note: 'next: step 4' })
  run.endTurn()
  for (let look = 1; look <= 4; look += 1) {
    run.fire(true)
    assert.equal(run.state.phase, 'settling', `look ${look}`)
    assert.deepEqual(run.lastOf('wait'), { type: 'wait', id: 'flow', token: run.state.timer, ms: 3000 })
  }
  run.fire(true)
  assert.equal(run.of('compact').length, 0, 'no compaction is started on a busy host')
  assert.equal(run.state.phase, 'waking')
  assert.equal(
    run.lastOf('submit')?.text,
    '[adacompact] The compaction you asked for did NOT run: the session stayed busy (a turn or a background agent was running). ' +
      'The conversation is as it was.\n' +
      'This message comes from the adacompact tool, not from the user. Carry on from where you stopped. If nothing is left to do, say so in one line and stop.\n\n' +
      'Your note to yourself, written before the compaction:\nnext: step 4',
  )
  assert.equal(run.state.failuresInARow, 0, 'a busy host is not a failed compaction')
})

test('a host that is busy and then free is compacted', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask()
  run.endTurn()
  run.fire(true)
  run.fire(true)
  run.fire(false)
  assert.equal(run.of('compact').length, 1)
})

test('if the host compacted by itself after the request, the tool does not compact a second time', () => {
  const run = new Run()
  run.startTurn('person')
  run.ask({ note: 'next: step 4' })
  run.send({ type: 'host-compacted', by: 'host' })
  run.endTurn()
  run.fire()
  assert.equal(run.of('compact').length, 0)
  assert.equal(run.state.phase, 'waking', 'and the agent is still woken')
  assert.match(
    run.lastOf('submit')?.text ?? '',
    /^\[adacompact\] The compaction you asked for was not run by adacompact, because the session compacted by itself after you asked\.\n/,
  )
  assert.match(run.lastOf('submit')?.text ?? '', /next: step 4$/)
})

test('a compaction that fails is not tried again, and the agent is told the truth', () => {
  const run = new Run()
  run.askAndStart({ note: 'next: step 4' })
  run.send({ type: 'failed', why: 'overloaded' })
  assert.equal(run.of('compact').length, 1, 'one call, no second try')
  assert.match(
    run.lastOf('submit')?.text ?? '',
    /^\[adacompact\] The compaction you asked for did NOT run: the host reported an error \(overloaded\)\. The conversation is as it was\.\n/,
  )
  assert.equal(run.state.failuresInARow, 1)
  assert.equal(run.state.counts.notRun, 1)
})

test('a compaction the host declined is reported with its reason', () => {
  const run = new Run()
  run.askAndStart()
  run.send({ type: 'declined', why: 'a PreCompact hook blocked it' })
  assert.match(
    run.lastOf('submit')?.text ?? '',
    /^\[adacompact\] The compaction you asked for did NOT run: a PreCompact hook blocked it\. The conversation is as it was\.\n/,
  )
})

test('an outcome that arrives when no compaction is running changes nothing', () => {
  const run = new Run()
  run.startTurn('person')
  const before = JSON.stringify(run.state)
  run.send({ type: 'compacted', before: 1, after: 1 })
  run.send({ type: 'failed', why: 'x' })
  run.send({ type: 'declined', why: 'x' })
  assert.equal(JSON.stringify(run.state), before)
  assert.equal(run.of('submit').length, 0)
})

test('the tool never compacts because a size was reached', () => {
  const run = new Run()
  run.startTurn('person')
  for (const tokens of [100000, 200000, 300000, 360000]) run.measure(tokens)
  run.endTurn('answer', reading(366000))
  assert.equal(run.of('compact').length, 0)
  assert.equal(run.of('wait').length, 0)
  assert.equal(run.state.phase, 'idle')
})

test('with requests switched off nothing can lead to a compaction', () => {
  const run = new Run(setupWith({ requests: false }))
  run.startTurn('person')
  run.ask({ force: true })
  run.endTurn()
  run.fire()
  assert.equal(run.of('compact').length, 0)
})
