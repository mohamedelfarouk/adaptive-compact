import assert from 'node:assert/strict'
import { test } from 'node:test'

import { initialState, step } from '../../plugins/adacompact/core/machine'
import type { Effect, Event, Limit, Reading, Setup, State, TurnEnd } from '../../plugins/adacompact/core/types'
import { HOUR, MINUTE, setupWith, T0 } from './helpers'

/*
 * Many random orders of events, with the safety rules checked after every step. A rule that holds in
 * each hand-written test can still break in an order nobody thought of; this walk goes looking for it.
 * The walk plays the host: it keeps its own record of what happened and never asks the machine what
 * is allowed.
 */

/** A small random generator with a seed, so that a failing walk can be run again exactly. */
const generator = (seed: number): (() => number) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Timeless<E> = E extends unknown ? Omit<E, 'now'> : never

type Walk = {
  state: State
  now: number
  turn: string | undefined
  turns: number
  lastEnd: TurnEnd | undefined
  timers: { id: 'flow' | 'limit'; token: number; due: number }[]
  isCompacting: boolean
  submits: ('wake' | 'limit')[]
  // the walk's own record, for the rules
  hasRequest: boolean
  personSinceRequest: boolean
  wakesForRequest: number
  compactsForRequest: number
  ownRuns: number[]
  lastCompaction: number | undefined
  failuresInARow: number
  closedUntil: number | undefined
  compacts: number
  wakes: number
  replies: number
  calls: number
}

/** lean: how far the walk leans towards turns that die on a full usage limit (0: seldom, 1: mostly). */
const walk = (seed: number, setup: Setup, steps: number, lean = 0): Walk => {
  const random = generator(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T
  const chance = (p: number): boolean => random() < p
  const { settings, tuning } = setup
  const where = (): string => `seed ${seed}, step ${stepNumber}`
  let stepNumber = 0

  const w: Walk = {
    state: initialState,
    now: T0,
    turn: undefined,
    turns: 0,
    lastEnd: undefined,
    timers: [],
    isCompacting: false,
    submits: [],
    hasRequest: false,
    personSinceRequest: false,
    wakesForRequest: 0,
    compactsForRequest: 0,
    ownRuns: [],
    lastCompaction: undefined,
    failuresInARow: 0,
    closedUntil: undefined,
    compacts: 0,
    wakes: 0,
    replies: 0,
    calls: 0,
  }

  const tokens = (): number => pick([20000, 60000, 90000, 150000, 160000, 230000, 300000, 340000, 366000])
  const readingNow = (): Reading => (chance(0.05) ? { window: 1000000 } : { tokens: tokens(), window: 1000000, ...(chance(0.85) ? { autoAt: 367000 } : {}) })
  const limitsNow = (): Limit[] =>
    chance(0.25 + lean * 0.6)
      ? [{ kind: 'five_hour', percentUsed: pick([40, 99, 100, 100]), resetsAt: w.now + pick([-MINUTE, 20 * MINUTE, 20 * MINUTE, 2 * HOUR, 9 * HOUR]) }]
      : []

  const send = (event: Timeless<Event>): void => {
    const before = w.state
    const next = step(before, { ...event, now: w.now } as Event, setup)
    w.state = JSON.parse(JSON.stringify(next.state)) as State

    // A new request was taken (the agent's, or the net's): the walk's record for it starts here.
    const isAsked = event.type === 'tool' && next.effects.some(effect => effect.type === 'reply' && effect.code === 'queued')
    const isNet = event.type === 'turn-ended' && before.phase === 'idle' && w.state.request?.kind === 'net'
    if (isAsked || isNet) {
      w.hasRequest = true
      w.personSinceRequest = false
      w.wakesForRequest = 0
      w.compactsForRequest = 0
    }

    for (const effect of next.effects) apply(effect, event)
    check()
  }

  const apply = (effect: Effect, cause: Timeless<Event>): void => {
    switch (effect.type) {
      case 'wait':
        assert.equal(effect.ms >= 0, true, `${where()}: a wait cannot be negative`)
        w.timers.push({ id: effect.id, token: effect.token, due: w.now + effect.ms })
        return
      case 'reply':
        w.replies += 1
        return
      case 'compact': {
        w.compacts += 1
        w.compactsForRequest += 1
        // Who decides what: the moment is the agent's (or the person's net), never a size alone.
        assert.equal(cause.type, 'timer', `${where()}: a compaction starts only when the settle wait is over`)
        assert.notEqual(w.state.request, undefined, `${where()}: a compaction without a request`)
        assert.equal(w.hasRequest, true, `${where()}: a compaction nobody asked for`)
        if (w.state.request?.kind === 'net') assert.equal(settings.net, true, `${where()}: the net fired although it is off`)
        else assert.equal(settings.requests, true, `${where()}: a request ran although requests are off`)
        assert.equal(w.turn, undefined, `${where()}: a compaction started while a turn runs`)
        assert.equal(w.lastEnd, 'answer', `${where()}: a compaction after a turn that did not end with an answer`)
        assert.equal(w.personSinceRequest, false, `${where()}: a compaction started after a person's message`)
        assert.equal(w.isCompacting, false, `${where()}: two compactions at once`)
        assert.equal(w.compactsForRequest, 1, `${where()}: one request, one compaction`)
        // L3
        assert.equal(w.closedUntil === undefined || w.now >= w.closedUntil, true, `${where()}: a compaction while the tool is closed`)
        // L2
        if (w.lastCompaction !== undefined) {
          assert.equal(w.now - w.lastCompaction >= settings.minGapMinutes * MINUTE, true, `${where()}: two compactions closer than the gap`)
        }
        // L1
        const recent = w.ownRuns.filter(at => w.now - at < HOUR)
        assert.equal(recent.length < settings.maxPerHour, true, `${where()}: more than ${settings.maxPerHour} compactions in an hour`)
        w.isCompacting = true
        return
      }
      case 'submit':
        if (effect.tag === 'wake') {
          w.wakes += 1
          w.wakesForRequest += 1
          assert.equal(w.personSinceRequest, false, `${where()}: a wake-up submitted on top of a person's message`)
          assert.equal(w.wakesForRequest <= 2, true, `${where()}: a wake-up submitted more than twice`)
          assert.match(effect.text, /^\[adacompact\] /, `${where()}: the wake-up names the tool`)
          assert.match(effect.text, /This message comes from the adacompact tool, not from the user\./)
        } else {
          assert.equal(settings.resumeAfterLimit, true, `${where()}: a line after a usage limit although that is off`)
          assert.equal(w.turn, undefined, `${where()}: a line after a usage limit while a turn runs`)
        }
        w.submits.push(effect.tag)
        return
      default:
        return
    }
  }

  /** What must be true after every step. */
  const check = (): void => {
    const { state } = w
    // The record stays small, whatever happens.
    assert.equal(state.journal.length <= tuning.journalLines, true, `${where()}: the journal grew past its bound`)
    assert.equal(state.compactedAt.length <= 24, true)
    assert.equal(state.limitWakes.length <= 48, true)
    assert.equal(state.said.length <= 3, true)
    // The record holds the two texts of a request in hand, and the note once more inside a wake-up that waits.
    const most = 20000 + settings.keepMaxChars + 2 * settings.noteMaxChars
    assert.equal(JSON.stringify(state).length < most, true, `${where()}: the record grew past ${most} characters`)
    // Nothing is ever left hanging: whatever is in hand, something that ends it is on its way.
    const hasTimer = w.timers.some(timer => timer.id === 'flow' && timer.token === state.timer)
    if (state.phase === 'waiting') assert.equal(w.turn !== undefined, true, `${where()}: a request waits and no turn runs`)
    if (state.phase === 'settling') assert.equal(hasTimer, true, `${where()}: settling with no wait running`)
    if (state.phase === 'compacting') assert.equal(w.isCompacting, true, `${where()}: compacting with no compaction running`)
    if (state.phase === 'waking') assert.equal(hasTimer, true, `${where()}: waking with no check running`)
    if (state.phase === 'idle') assert.equal(state.request, undefined, `${where()}: idle with a request in hand`)
    else assert.notEqual(state.request, undefined, `${where()}: ${state.phase} with no request`)
    if (state.limitWake !== undefined) {
      assert.equal(w.timers.some(timer => timer.id === 'limit' && timer.token === state.limitTimer), true, `${where()}: a wake-up after a limit is planned and no wait runs`)
    }
    assert.equal(state.isTurnRunning, w.turn !== undefined, `${where()}: the record and the host disagree on whether a turn runs`)
  }

  const startTurn = (by: 'person' | 'other' | 'own' | undefined): void => {
    if (by !== undefined) {
      if (by === 'person') w.personSinceRequest = true
      send({ type: 'message', from: by, intoTurn: false })
    } else {
      // A turn nobody announced counts as a person's.
      w.personSinceRequest = true
    }
    w.turns += 1
    w.turn = `turn-${w.turns}`
    send({ type: 'turn-started', turn: w.turn })
  }

  const actions: (() => void)[] = [
    // a turn begins
    () => {
      if (w.turn !== undefined || w.isCompacting) return
      startTurn(pick(['person', 'person', 'other', undefined] as const))
    },
    // the running turn ends
    () => {
      if (w.turn === undefined) return
      const turn = w.turn
      w.turn = undefined
      w.lastEnd = chance(lean * 0.5) ? 'error' : pick(['answer', 'answer', 'answer', 'answer', 'interrupted', 'error'] as const)
      send({ type: 'turn-ended', turn, reason: w.lastEnd, reading: readingNow(), limits: limitsNow() })
    },
    // the agent calls the tool
    () => {
      if (w.turn === undefined && !chance(0.1)) return
      const input = pick<unknown>([
        { action: 'usage' },
        { action: 'request' },
        { action: 'request' },
        { action: 'request', keep: 'k'.repeat(pick([10, 12000, 12001])), note: 'n'.repeat(pick([10, 5000, 5001])) },
        { action: 'request', force: true },
        { action: 'request', resume: 'old name' },
        { action: 'cancel' },
        { action: 'nonsense' },
        'not an object',
        { action: 'request', note: 7 },
      ])
      w.calls += 1
      send({ type: 'tool', input, isSubagent: chance(0.05), reading: readingNow(), limits: limitsNow() })
    },
    // a person types while a turn runs, or with none running (which starts one)
    () => {
      if (w.isCompacting) {
        w.personSinceRequest = true
        send({ type: 'message', from: 'person', intoTurn: false })
        return
      }
      if (w.turn !== undefined) {
        w.personSinceRequest = true
        send({ type: 'message', from: 'person', intoTurn: true })
      } else startTurn('person')
    },
    // a reading of the context
    () => send({ type: 'measured', reading: readingNow() }),
    // time passes, and every wait that is over comes back
    () => {
      w.now += pick([1000, 2000, 2000, 3000, 30000, 5 * MINUTE, 25 * MINUTE, 25 * MINUTE, 2 * HOUR])
      // One at a time, the earliest first; a wait that an earlier one started is seen too.
      for (;;) {
        const due = w.timers.filter(timer => timer.due <= w.now).sort((a, b) => a.due - b.due)[0]
        if (due === undefined) break
        w.timers.splice(w.timers.indexOf(due), 1)
        // A wait that the machine has since replaced comes back stale; the one in force must still be on its way.
        send({ type: 'timer', id: due.id, token: due.token, isBusy: w.turn !== undefined || chance(0.1), limits: limitsNow() })
      }
    },
    // the host's compaction comes back
    () => {
      if (!w.isCompacting) return
      w.isCompacting = false
      const how = pick(['compacted', 'compacted', 'compacted', 'compacted', 'declined', 'failed'] as const)
      if (how === 'compacted') {
        w.ownRuns.push(w.now)
        w.lastCompaction = w.now
        w.failuresInARow = 0
        w.closedUntil = undefined
        send({ type: 'compacted', before: 300000, after: 20000 })
      } else {
        w.failuresInARow += 1
        if (w.failuresInARow >= settings.maxFailuresInARow) w.closedUntil = w.now + settings.coolDownMinutes * MINUTE
        send(how === 'declined' ? { type: 'declined', why: 'a hook said no' } : { type: 'failed', why: 'overloaded' })
      }
    },
    // a message the tool submitted is taken, refused or lost
    () => {
      const tag = w.submits.shift()
      if (tag === undefined) return
      const how = pick(['taken', 'taken', 'taken', 'taken', 'taken', 'refused', 'lost'] as const)
      if (how === 'taken') {
        send({ type: 'submitted', tag })
        if (w.turn === undefined && !w.isCompacting) startTurn('own')
      } else send({ type: 'not-submitted', tag, why: how, isRefusal: how === 'refused' })
    },
    // somebody else compacts: the person, the host itself, another tool
    () => {
      if (!chance(0.3) || w.isCompacting || w.turn === undefined) return
      w.lastCompaction = w.now
      w.failuresInARow = 0
      w.closedUntil = undefined
      send({ type: 'host-compacted', by: pick(['person', 'host', 'other'] as const) })
    },
    // the tool is loaded again: its waits and whatever it had in the air are gone
    () => {
      if (!chance(0.15)) return
      w.timers = []
      w.isCompacting = false
      w.submits = []
      send({ type: 'loaded', isBusy: w.turn !== undefined })
    },
    // the person asks what the tool is doing
    () => {
      if (chance(0.2)) send({ type: 'command', reading: readingNow(), limits: limitsNow() })
    },
  ]

  // How often each thing happens, in the order of the list above. The weights only decide where the
  // walk spends its time; every order of events stays possible.
  const weights = [3, 4, 4, 0.6, 1, 6, 5, 5, 0.4, 0.4, 0.3]
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  for (stepNumber = 1; stepNumber <= steps; stepNumber += 1) {
    let at = random() * total
    let index = 0
    while (index < weights.length - 1 && at >= (weights[index] ?? 0)) {
      at -= weights[index] ?? 0
      index += 1
    }
    actions[index]?.()
  }
  assert.equal(w.replies, w.calls, `seed ${seed}: every call of the tool gets exactly one answer`)
  return w
}

test('600 random walks of 400 events keep every safety rule, with the default settings', () => {
  let compacts = 0
  let wakes = 0
  for (let seed = 1; seed <= 600; seed += 1) {
    const done = walk(seed, setupWith(), 400)
    compacts += done.compacts
    wakes += done.wakes
  }
  // The walks must really reach the interesting places, or they prove nothing.
  assert.equal(compacts > 600, true, `only ${compacts} compactions in all walks`)
  assert.equal(wakes > 600, true, `only ${wakes} wake-ups in all walks`)
})

test('300 random walks with the net and the wake-up after a usage limit switched on', () => {
  let netRuns = 0
  let limitWakes = 0
  for (let seed = 1001; seed <= 1300; seed += 1) {
    const done = walk(seed, setupWith({ net: true, resumeAfterLimit: true, minGapMinutes: 5 }, { endsTurn: true }), 400, seed % 2)
    netRuns += done.state.counts.netRuns
    limitWakes += done.state.counts.limitWakes
  }
  assert.equal(netRuns > 20, true, `the net ran only ${netRuns} times in all walks`)
  assert.equal(limitWakes > 20, true, `only ${limitWakes} wake-ups after a limit in all walks`)
})

test('200 random walks with everything switched off: nothing is ever compacted or submitted', () => {
  for (let seed = 2001; seed <= 2200; seed += 1) {
    const done = walk(seed, setupWith({ requests: false, headsUp: false }), 300)
    assert.equal(done.compacts, 0, `seed ${seed}`)
    assert.equal(done.wakes, 0, `seed ${seed}`)
    assert.equal(done.state.counts.headsUps, 0, `seed ${seed}`)
  }
})

test('200 random walks with tight limits (one an hour, a long gap, one failure closes the tool)', () => {
  for (let seed = 3001; seed <= 3200; seed += 1) {
    walk(seed, setupWith({ maxPerHour: 1, minGapMinutes: 45, maxFailuresInARow: 1, coolDownMinutes: 120 }), 400)
  }
})
