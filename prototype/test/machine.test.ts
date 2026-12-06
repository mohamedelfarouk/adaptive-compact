import assert from 'node:assert/strict'
import { test } from 'node:test'

import { initialState, step, type Setup, type Step } from '../src/core/machine.js'
import { defaultPolicy, policyFrom } from '../src/core/policy.js'
import type { Effect, Event, Reply, State } from '../src/core/types.js'

/*
 * The decisions, one rule per test. Tests 1 to 16 are the behaviour of version 0.1.0 (the 273 lines),
 * read off its code. Tests 17 to 23 are the changes made on purpose in the rewrite.
 */

const inPlace: Setup = { policy: defaultPolicy, mode: 'in-place' }
const freshStart: Setup = { policy: defaultPolicy, mode: 'fresh-start' }

const KEEP = 'Keep the three rules, the port decision and the list of files read.'
const NOTE = 'State is in docs/state.md. Next: write the rollback checklist.'
const LONG_NOTE = NOTE.repeat(4)
const T0 = 1_000_000
const MINUTE = 60_000

const call = (input: Record<string, unknown>, percent: number | undefined = 60, now = T0, isSubagent = false): Event => ({
  type: 'tool-called',
  input,
  isSubagent,
  usage: { percent },
  now,
})
const ask = (extra: Record<string, unknown> = {}, percent: number | undefined = 60, now = T0): Event =>
  call({ action: 'request', instructions: KEEP, resume: NOTE, ...extra }, percent, now)

const started: Event = { type: 'turn-started', turn: 't1' }
const answered: Event = { type: 'turn-ended', turn: 't1', reason: 'answer' }
const ready: Event = { type: 'ready' }

const play = (events: readonly Event[], setup: Setup = inPlace, from: State = initialState) => {
  let state = from
  let last: Step = { state, effects: [] }
  const effects: Effect[] = []
  for (const event of events) {
    last = step(state, event, setup)
    state = last.state
    effects.push(...last.effects)
  }
  return { state, last, effects }
}

const replyOf = (from: { readonly effects: readonly Effect[] }): Reply => {
  const reply = from.effects.find((effect): effect is Reply => effect.type === 'reply')
  assert.ok(reply, 'the tool must answer')
  return reply
}
const kinds = (effects: readonly Effect[]): string[] => effects.map(effect => effect.type)
const textOf = (effects: readonly Effect[], type: 'submit' | 'append'): string => {
  const found = effects.find(effect => effect.type === type)
  assert.ok(found !== undefined && (found.type === 'submit' || found.type === 'append'), `an effect "${type}"`)
  return found.text
}
const journalOf = (effects: readonly Effect[]): string[] =>
  effects.flatMap(effect => (effect.type === 'journal' ? [effect.line] : []))

// ------------------------------------------------------------ version 0.1.0's behaviour

test('1. a request is refused when either text is under 40 characters', () => {
  for (const extra of [{ instructions: 'too short' }, { resume: 'too short' }, { instructions: 42 }]) {
    const { last } = play([started, ask(extra)])
    assert.equal(replyOf(last).code, 'too-short')
    assert.equal(last.state.phase, 'idle')
  }
})

test('2. under 20% of the context a request is refused, unless forced; an unknown share passes', () => {
  assert.equal(replyOf(play([started, ask({}, 12)]).last).code, 'too-early')
  assert.equal(replyOf(play([started, ask({ force: true }, 12)]).last).code, 'queued')
  assert.equal(replyOf(play([started, ask({}, undefined)]).last).code, 'queued')
})

test('3. within 20 minutes of the last compaction a request is refused, unless forced', () => {
  const after: State = { ...initialState, compactions: 1, lastCompactedAt: T0 }
  assert.equal(replyOf(play([started, ask({}, 60, T0 + 19 * MINUTE)], inPlace, after).last).code, 'too-soon')
  assert.equal(replyOf(play([started, ask({ force: true }, 60, T0 + 19 * MINUTE)], inPlace, after).last).code, 'queued')
  assert.equal(replyOf(play([started, ask({}, 60, T0 + 20 * MINUTE)], inPlace, after).last).code, 'queued')
})

test('4. the eighth compaction is the last one, forced or not', () => {
  const full: State = { ...initialState, compactions: 8 }
  assert.equal(replyOf(play([started, ask({ force: true })], inPlace, full).last).code, 'limit-reached')
})

test('5. a request made before the tool has seen a turn begin is refused', () => {
  assert.equal(replyOf(play([ask()]).last).code, 'no-turn')
})

test('6. a good request is queued, and the answer tells the agent to end the turn', () => {
  const { last } = play([started, ask()])
  const reply = replyOf(last)
  assert.equal(reply.code, 'queued')
  assert.match(reply.text, /noted, at 60% of the context\. End this turn now, with no further tool call\./)
  assert.equal(last.state.phase, 'waiting')
  assert.deepEqual(journalOf(last.effects), ['asked at 60% of the context'])
})

test('7. a second request in the same turn replaces the first', () => {
  const { state } = play([started, ask(), ask({ resume: `${NOTE} Second version.` })])
  assert.equal(state.request?.resume, `${NOTE} Second version.`)
})

test('8. cancel drops a waiting request, and says so when nothing was waiting', () => {
  const cancel = call({ action: 'cancel' })
  const dropped = play([started, ask(), cancel])
  assert.equal(replyOf(dropped.last).code, 'cancelled')
  assert.equal(dropped.state.phase, 'idle')
  assert.equal(dropped.state.request, undefined)
  assert.equal(replyOf(play([started, cancel]).last).code, 'nothing-waiting')
})

test('9. a turn that is interrupted, or ends on an error, drops the request', () => {
  for (const reason of ['interrupted', 'error', 'other'] as const) {
    const { state, last } = play([started, ask(), { type: 'turn-ended', turn: 't1', reason }])
    assert.equal(state.phase, 'idle')
    assert.deepEqual(journalOf(last.effects), [`dropped: the turn ended as "${reason}"`])
    assert.ok(!kinds(last.effects).includes('wait'))
  }
})

test('10. the end of a different turn does not start the compaction', () => {
  const { state } = play([started, ask(), { type: 'turn-ended', turn: 't0', reason: 'answer' }])
  assert.equal(state.phase, 'idle')
})

test('11. when the asking turn ends with an answer, the tool waits, then compacts with the agent\'s own instructions', () => {
  const ended = play([started, ask(), answered])
  assert.deepEqual(ended.last.effects, [{ type: 'wait', ms: 1500 }])
  const begun = step(ended.state, ready, inPlace)
  assert.equal(begun.state.phase, 'compacting')
  assert.deepEqual(begun.effects.at(-1), { type: 'compact', instructions: KEEP })
})

test('12. if another turn begins before the compaction starts, it stands down and says so in the conversation', () => {
  const { state, last, effects } = play([started, ask(), answered, { type: 'turn-started', turn: 't2' }])
  assert.equal(state.phase, 'idle')
  assert.match(textOf(last.effects, 'append'), /did not run, because another turn began before it could start/)
  assert.ok(!kinds(effects).includes('compact'))
  assert.ok(!kinds(effects).includes('submit'))
  assert.deepEqual(step(state, ready, inPlace).effects, [], 'the timer that was already set then does nothing')
})

test('13. after the compaction the note is submitted, labelled as the tool\'s and not the user\'s', () => {
  const { state, last } = play([started, ask(), answered, ready, { type: 'compacted', before: 400_000, after: 25_000, now: T0 + 5000 }])
  const text = textOf(last.effects, 'submit')
  assert.ok(
    text.startsWith(
      '[selfcompact] The compaction you asked for has run (number 1 by this tool). Before: 400000 tokens, 60% of the window. After: 25000 tokens.',
    ),
  )
  assert.match(text, /It comes from the selfcompact tool, not from the user\./)
  assert.ok(text.endsWith(NOTE))
  assert.equal(state.compactions, 1)
  assert.equal(state.lastCompactedAt, T0 + 5000)
  assert.equal(state.phase, 'idle')
  assert.deepEqual(journalOf(last.effects), ['compacted: 400000 -> 25000 tokens'])
})

test('14. a compaction the host declines is not counted, and the note still goes in with the truth', () => {
  const { state, last } = play([started, ask(), answered, ready, { type: 'declined', why: 'not enough messages to compact' }])
  assert.match(textOf(last.effects, 'submit'), /did NOT run: not enough messages to compact\. The conversation is as it was\./)
  assert.equal(state.compactions, 0)
  assert.equal(state.lastCompactedAt, undefined)
})

test('15. a compaction that fails is tried again after three seconds, up to the cap, then reported with the note', () => {
  const setup: Setup = { policy: { ...defaultPolicy, maxTries: 3 }, mode: 'in-place' }
  const failed: Event = { type: 'failed', why: 'the session is busy' }
  let at = play([started, ask(), answered, ready], setup).last
  for (const attempt of [1, 2]) {
    at = step(at.state, failed, setup)
    assert.deepEqual(at.effects, [{ type: 'wait', ms: 3000 }], `after try ${attempt} it waits`)
    at = step(at.state, ready, setup)
    assert.equal(at.state.tries, attempt + 1)
  }
  at = step(at.state, failed, setup)
  assert.match(textOf(at.effects, 'submit'), /did NOT run after 3 tries: the session is busy\. The conversation is as it was\./)
  assert.equal(at.state.compactions, 0)
  assert.equal(at.state.phase, 'idle')
})

test('16. usage reports the context, the host\'s own lines, the count and whether a request waits; no action means usage', () => {
  const before: State = { ...initialState, compactions: 2, lastCompactedAt: T0 }
  const event: Event = {
    type: 'tool-called',
    input: {},
    isSubagent: false,
    usage: { percent: 41, tokens: 410_000, window: 1_000_000, notes: ['weekly limit: 12% used'] },
    now: T0 + 10 * MINUTE,
  }
  const reply = replyOf(step(before, event, inPlace))
  assert.equal(reply.code, 'usage')
  assert.equal(
    reply.text,
    'context: 41% (410000 of 1000000 tokens)\nweekly limit: 12% used\n' +
      'compactions by this tool: 2 of at most 8, the last 10 min ago\nno request is waiting',
  )
  assert.equal(replyOf(play([started, call({ action: 'explode' })]).last).code, 'unknown-action')
})

test('16b. a subagent may not use the tool', () => {
  const { last } = play([started, call({ action: 'request', instructions: KEEP, resume: NOTE }, 60, T0, true)])
  assert.equal(replyOf(last).code, 'not-main')
  assert.equal(last.state.phase, 'idle')
})

// ------------------------------------------------------------ changed on purpose in the rewrite

test('17. new: three compactions in a row that did not run close the tool; one that runs opens it again', () => {
  const closed: State = { ...initialState, failuresInARow: 3 }
  assert.equal(replyOf(play([started, ask({ force: true })], inPlace, closed).last).code, 'too-many-failures')
  const nearly: State = { ...initialState, failuresInARow: 2 }
  const { state } = play([started, ask(), answered, ready, { type: 'compacted', before: 9, after: 1, now: T0 }], inPlace, nearly)
  assert.equal(state.failuresInARow, 0)
})

test('18. new: a declined or failed compaction counts toward that cap', () => {
  const declined = play([started, ask(), answered, ready, { type: 'declined', why: 'nothing to compact' }])
  assert.equal(declined.state.failuresInARow, 1)
  const setup: Setup = { policy: { ...defaultPolicy, maxTries: 1 }, mode: 'in-place' }
  const failed = play([started, ask(), answered, ready, { type: 'failed', why: 'busy' }], setup)
  assert.equal(failed.state.failuresInARow, 1)
})

test('19. new: a turn that begins while the host is compacting gets the note in the conversation, with no prompt submitted', () => {
  const { last, state } = play([
    started,
    ask(),
    answered,
    ready,
    { type: 'turn-started', turn: 't2' },
    { type: 'compacted', before: 400_000, after: 25_000, now: T0 },
  ])
  assert.ok(textOf(last.effects, 'append').endsWith(NOTE))
  assert.ok(!kinds(last.effects).includes('submit'))
  assert.equal(state.compactions, 1)
  assert.equal(state.hasTurnBegunSince, false, 'the flag is cleared for the next request')
})

test('20. new: the person can switch force off, and nothing the agent sends changes a limit', () => {
  const strict: Setup = { policy: policyFrom({ allowForce: false }), mode: 'in-place' }
  assert.equal(replyOf(play([started, ask({ force: true }, 12)], strict).last).code, 'too-early')
  const full: State = { ...initialState, compactions: 8 }
  const sneaky = ask({ force: true, maxCompactions: 99, policy: { maxCompactions: 99 } })
  assert.equal(replyOf(play([started, sneaky], inPlace, full).last).code, 'limit-reached')
})

test('21. new: fresh start needs only the note, a long one, and the handover carries it; nothing is submitted', () => {
  assert.equal(replyOf(play([started, call({ action: 'request', resume: NOTE })], freshStart).last).code, 'too-short')
  const begun = play([started, call({ action: 'request', resume: LONG_NOTE }), answered, ready], freshStart)
  const handOver = begun.last.effects.find(effect => effect.type === 'hand-over')
  assert.ok(handOver !== undefined && handOver.type === 'hand-over')
  assert.ok(handOver.note.endsWith(LONG_NOTE))
  assert.match(handOver.note, /not from the user/)
  const done = step(begun.state, { type: 'handed-over', now: T0 + 1 }, freshStart)
  assert.equal(done.state.compactions, 1)
  assert.ok(!kinds(done.effects).includes('submit'))
})

test('22. new: the state is plain data, so it can be saved and loaded between any two events', () => {
  const events = [started, ask(), answered, ready, { type: 'compacted', before: 9, after: 1, now: T0 + 1 } as const]
  let live = initialState
  let stored = initialState
  for (const event of events) {
    live = step(live, event, inPlace).state
    stored = JSON.parse(JSON.stringify(step(stored, event, inPlace).state)) as State
  }
  assert.deepEqual(stored, JSON.parse(JSON.stringify(live)))
  assert.equal(stored.compactions, 1)
})

test('23. new: a report about a compaction means nothing when none is running, and a request is refused while one is', () => {
  const stray = step(initialState, { type: 'compacted', before: 1, after: 1, now: T0 }, inPlace)
  assert.deepEqual(stray.effects, [])
  assert.equal(stray.state.compactions, 0)
  const running = play([started, ask(), answered, ready, { type: 'turn-started', turn: 't2' }])
  assert.equal(replyOf(step(running.state, ask(), inPlace)).code, 'busy')
  assert.equal(replyOf(step(running.state, call({ action: 'cancel' }), inPlace)).code, 'too-late')
})

test('24. settings: a limit that is not a whole number of zero or more is refused by its name', () => {
  assert.throws(() => policyFrom({ maxCompactions: -1 }), /"maxCompactions"/)
  assert.throws(() => policyFrom({ minGapMs: 1.5 }), /"minGapMs"/)
  assert.throws(() => policyFrom({ minPercent: 101 }), /"minPercent"/)
  assert.equal(policyFrom({ minGapMs: 0 }).minGapMs, 0)
  assert.equal(policyFrom().maxCompactions, 8)
})
