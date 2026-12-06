import { texts } from './texts.js'
import type { Effect, Event, Mode, Policy, ReplyCode, Request, State, TurnEnd, Usage } from './types.js'

/*
 * Every decision the tool makes, as one pure function: the state and an event go in; the next state
 * and what should be done come out. It reads no clock, calls no agent and writes no file, so each
 * rule can be tested alone, and a host can run it from a long-lived add-on or from short-lived hooks.
 *
 * The tool never decides to compact. It acts on one request at a time, made by the agent during the
 * turn that then ends with an answer.
 */

export type Setup = { readonly policy: Policy; readonly mode: Mode }
export type Step = { readonly state: State; readonly effects: readonly Effect[] }

export const initialState: State = {
  phase: 'idle',
  isTurnRunning: false,
  hasTurnBegunSince: false,
  tries: 0,
  compactions: 0,
  failuresInARow: 0,
}

const same = (state: State): Step => ({ state, effects: [] })

const cleared = (state: State): State => ({
  ...state,
  phase: 'idle',
  request: undefined,
  tries: 0,
  hasTurnBegunSince: false,
})

const reply = (ok: boolean, code: ReplyCode, text: string): Effect => ({ type: 'reply', ok, code, text })
const refuse = (state: State, code: ReplyCode, text: string): Step => ({ state, effects: [reply(false, code, text)] })

/** A person is back before the compaction could start: drop the request and say so in the conversation. */
const standDown = (state: State): Step => ({
  state: cleared(state),
  effects: [
    { type: 'status' },
    { type: 'notify', text: texts.logStoodDown },
    { type: 'journal', line: 'stood down: another turn began first' },
    { type: 'append', text: texts.stoodDown },
  ],
})

const turnStarted = (state: State, turn: string): Step => {
  const next: State = { ...state, turn, isTurnRunning: true }
  if (state.phase === 'settling') return standDown(next)
  if (state.phase === 'compacting') return same({ ...next, hasTurnBegunSince: true })
  if (state.phase === 'waiting') {
    // The asking turn never reported its end. Its request cannot be trusted to belong to a finished answer.
    return {
      state: cleared(next),
      effects: [{ type: 'status' }, { type: 'journal', line: 'dropped: a new turn began before the asking turn ended' }],
    }
  }
  return same(next)
}

const turnEnded = (state: State, turn: string, reason: TurnEnd, { policy }: Setup): Step => {
  const next: State = { ...state, isTurnRunning: false }
  if (state.phase !== 'waiting' || state.request === undefined) return same(next)
  if (reason !== 'answer' || state.request.turn !== turn) {
    return {
      state: cleared(next),
      effects: [
        { type: 'status' },
        { type: 'notify', text: texts.logDropped },
        { type: 'journal', line: `dropped: the turn ended as "${reason}"` },
      ],
    }
  }
  return { state: { ...next, phase: 'settling' }, effects: [{ type: 'wait', ms: policy.settleMs }] }
}

const ready = (state: State, { mode }: Setup): Step => {
  if (state.phase !== 'settling' || state.request === undefined) return same(state)
  if (state.isTurnRunning) return standDown(state)
  const next: State = { ...state, phase: 'compacting', tries: state.tries + 1 }
  if (mode === 'fresh-start') {
    return {
      state: next,
      effects: [
        { type: 'status', text: texts.statusHandingOver },
        { type: 'hand-over', note: texts.freshStart(state.request.resume) },
      ],
    }
  }
  return {
    state: next,
    effects: [
      { type: 'status', text: texts.statusCompacting },
      { type: 'compact', instructions: state.request.instructions },
    ],
  }
}

/**
 * The compaction is over, whichever way it went. The agent gets the truth and its own note back, so
 * the work goes on. If a person began a turn meanwhile, the note is added to the conversation and no
 * prompt is submitted: their message comes first.
 */
const finish = (state: State, request: Request, outcome: string, line: string, counted: Partial<State>): Step => {
  const note = texts.note(outcome, request.resume)
  const effects: Effect[] = [{ type: 'status' }, { type: 'journal', line }]
  if (state.hasTurnBegunSince) {
    effects.push({ type: 'append', text: note })
    effects.push({ type: 'journal', line: 'the resume note was added to the conversation, not submitted: a turn began meanwhile' })
  } else {
    effects.push({ type: 'submit', text: note })
  }
  return { state: { ...cleared(state), ...counted }, effects }
}

const toolCalled = (state: State, event: Extract<Event, { type: 'tool-called' }>, { policy, mode }: Setup): Step => {
  if (event.isSubagent) return refuse(state, 'not-main', texts.notMain)
  const input: Record<string, unknown> =
    typeof event.input === 'object' && event.input !== null ? (event.input as Record<string, unknown>) : {}
  const action = typeof input.action === 'string' ? input.action : 'usage'

  if (action === 'usage') {
    return { state, effects: [reply(true, 'usage', texts.usage(state, event.usage, event.now, policy))] }
  }

  if (action === 'cancel') {
    if (state.phase === 'idle') return { state, effects: [reply(true, 'nothing-waiting', texts.nothingWaiting)] }
    if (state.phase !== 'waiting') return refuse(state, 'too-late', texts.tooLate)
    return {
      state: cleared(state),
      effects: [{ type: 'status' }, { type: 'journal', line: 'cancelled by the agent' }, reply(true, 'cancelled', texts.cancelled)],
    }
  }

  if (action !== 'request') return refuse(state, 'unknown-action', texts.unknownAction(action))

  const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : ''
  const resume = typeof input.resume === 'string' ? input.resume.trim() : ''
  const isForced = policy.allowForce && input.force === true
  const { percent }: Usage = event.usage

  if (state.phase === 'settling' || state.phase === 'compacting') return refuse(state, 'busy', texts.busy)
  if (mode === 'in-place' && (instructions.length < policy.minTextLength || resume.length < policy.minTextLength)) {
    return refuse(state, 'too-short', texts.tooShort(policy.minTextLength))
  }
  if (mode === 'fresh-start' && resume.length < policy.minNoteLength) {
    return refuse(state, 'too-short', texts.noteTooShort(policy.minNoteLength))
  }
  if (state.compactions >= policy.maxCompactions) {
    return refuse(state, 'limit-reached', texts.limitReached(policy.maxCompactions))
  }
  if (state.failuresInARow >= policy.maxFailuresInARow) {
    return refuse(state, 'too-many-failures', texts.tooManyFailures(state.failuresInARow))
  }
  if (!isForced && percent !== undefined && percent < policy.minPercent) {
    return refuse(state, 'too-early', texts.tooEarly(percent, policy.minPercent, policy.allowForce))
  }
  if (!isForced && state.lastCompactedAt !== undefined && event.now - state.lastCompactedAt < policy.minGapMs) {
    return refuse(state, 'too-soon', texts.tooSoon(event.now - state.lastCompactedAt, policy.minGapMs, policy.allowForce))
  }
  if (state.turn === undefined || !state.isTurnRunning) return refuse(state, 'no-turn', texts.noTurn)

  // A second request in the same turn replaces the first: the agent's last word stands.
  return {
    state: { ...state, phase: 'waiting', request: { instructions, resume, turn: state.turn, percent } },
    effects: [
      { type: 'status', text: texts.statusAsked },
      { type: 'journal', line: `asked at ${percent ?? '?'}% of the context` },
      reply(true, 'queued', texts.queued(percent, policy.settleMs)),
    ],
  }
}

export const step = (state: State, event: Event, setup: Setup): Step => {
  switch (event.type) {
    case 'turn-started':
      return turnStarted(state, event.turn)
    case 'turn-ended':
      return turnEnded(state, event.turn, event.reason, setup)
    case 'tool-called':
      return toolCalled(state, event, setup)
    case 'ready':
      return ready(state, setup)
    case 'note-delivered':
      return { state, effects: [{ type: 'journal', line: 'the resume note was submitted' }] }
    case 'note-undelivered':
      return {
        state,
        effects: [
          { type: 'journal', line: `the resume note could NOT be submitted: ${event.why}` },
          { type: 'notify', text: texts.logUndelivered },
        ],
      }
    default:
      break
  }

  // The four events below report how a compaction went. They mean nothing unless one is running.
  if (state.phase !== 'compacting' || state.request === undefined) return same(state)
  const { request } = state

  switch (event.type) {
    case 'compacted': {
      const count = state.compactions + 1
      return finish(
        state,
        request,
        texts.ran(count, event.before, request.percent, event.after),
        `compacted: ${event.before ?? '?'} -> ${event.after ?? '?'} tokens`,
        { compactions: count, failuresInARow: 0, lastCompactedAt: event.now },
      )
    }
    case 'handed-over':
      // The new session starts from the note itself, so nothing is submitted here.
      return {
        state: { ...cleared(state), compactions: state.compactions + 1, failuresInARow: 0, lastCompactedAt: event.now },
        effects: [{ type: 'status' }, { type: 'journal', line: 'handed over to a fresh session' }],
      }
    case 'declined':
      return finish(state, request, texts.declined(event.why), `skipped: ${event.why}`, {
        failuresInARow: state.failuresInARow + 1,
      })
    case 'failed': {
      if (state.hasTurnBegunSince) return standDown(state)
      if (state.tries < setup.policy.maxTries) {
        return { state: { ...state, phase: 'settling' }, effects: [{ type: 'wait', ms: setup.policy.retryMs }] }
      }
      return finish(state, request, texts.failed(state.tries, event.why), `failed after ${state.tries} tries: ${event.why}`, {
        failuresInARow: state.failuresInARow + 1,
      })
    }
  }
}
