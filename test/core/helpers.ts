import { initialState, step } from '../../plugins/adacompact/core/machine'
import { defaultSettings, defaultTuning } from '../../plugins/adacompact/core/settings'
import type {
  Effect,
  Event,
  Limit,
  Reading,
  Reply,
  Sender,
  Settings,
  Setup,
  State,
  Tuning,
  TurnEnd,
} from '../../plugins/adacompact/core/types'

export const MINUTE = 60 * 1000
export const HOUR = 60 * MINUTE
/** A fixed start: 24 December 2026, 01:00 UTC. */
export const T0 = Date.UTC(2026, 11, 24, 1, 0, 0)

/** A session whose host compacts by itself at 367,000 tokens on a window of 1,000,000 (Claude Code's default on a 1M model). */
export const reading = (tokens: number | undefined, autoAt: number | null = 367000, window = 1000000): Reading => ({
  ...(tokens === undefined ? {} : { tokens }),
  window,
  // null: the host does not compact by itself
  ...(autoAt === null ? {} : { autoAt }),
})

export const setupWith = (settings: Partial<Settings> = {}, more: { tuning?: Partial<Tuning>; endsTurn?: boolean; takesKeep?: boolean } = {}): Setup => ({
  settings: { ...defaultSettings, ...settings },
  tuning: { ...defaultTuning, ...more.tuning },
  endsTurn: more.endsTurn ?? false,
  takesKeep: more.takesKeep ?? true,
})

type Timeless<E> = E extends unknown ? Omit<E, 'now'> : never

/** One conversation driven by hand: events go in, the state and the effects are kept to look at. */
export class Run {
  state: State = initialState
  /** Every effect since the start. */
  all: Effect[] = []
  /** The effects of the last event. */
  last: readonly Effect[] = []
  now = T0
  private turns = 0

  constructor(readonly setup: Setup = setupWith()) {}

  send(event: Timeless<Event>): readonly Effect[] {
    const next = step(this.state, { ...event, now: this.now } as Event, this.setup)
    // The record must be plain data: what comes back from a save is what went in.
    this.state = JSON.parse(JSON.stringify(next.state)) as State
    this.last = next.effects
    this.all.push(...next.effects)
    return next.effects
  }

  pass(ms: number): this {
    this.now += ms
    return this
  }

  /** A turn begins. "by" says who sent the message that starts it; left out, nobody is known to have. */
  startTurn(by?: Sender, turn?: string): string {
    const id = turn ?? `turn-${(this.turns += 1)}`
    if (by !== undefined) this.send({ type: 'message', from: by, intoTurn: false })
    this.send({ type: 'turn-started', turn: id })
    return id
  }

  endTurn(reason: TurnEnd = 'answer', at: Reading = reading(160000), limits: readonly Limit[] = [], turn?: string): readonly Effect[] {
    return this.send({ type: 'turn-ended', turn: turn ?? this.state.turn ?? 'none', reason, reading: at, limits })
  }

  call(input: unknown, at: Reading = reading(160000), isSubagent = false, limits: readonly Limit[] = []): Reply {
    const effects = this.send({ type: 'tool', input, isSubagent, reading: at, limits })
    const answer = effects.find((effect): effect is Reply => effect.type === 'reply')
    if (answer === undefined) throw new Error('the tool gave no answer')
    return answer
  }

  ask(more: Record<string, unknown> = {}, at: Reading = reading(160000)): Reply {
    return this.call({ action: 'request', ...more }, at)
  }

  /** The wait in force is over. */
  fire(isBusy = false, limits: readonly Limit[] = []): readonly Effect[] {
    return this.send({ type: 'timer', id: 'flow', token: this.state.timer, isBusy, limits })
  }

  fireLimit(isBusy = false, limits: readonly Limit[] = []): readonly Effect[] {
    return this.send({ type: 'timer', id: 'limit', token: this.state.limitTimer, isBusy, limits })
  }

  measure(tokens: number, autoAt: number | null = 367000, window = 1000000): readonly Effect[] {
    return this.send({ type: 'measured', reading: reading(tokens, autoAt, window) })
  }

  /** A whole request up to the host's compaction: a turn, the request, the turn's end, the settle time. */
  askAndStart(more: Record<string, unknown> = {}, at: Reading = reading(160000)): Reply {
    this.startTurn('person')
    const answer = this.ask(more, at)
    if (!answer.ok) return answer
    this.endTurn('answer', at)
    this.fire()
    return answer
  }

  /** A whole request that ran, up to the agent being awake again. */
  compactOnce(more: Record<string, unknown> = {}, at: Reading = reading(160000)): Reply {
    const answer = this.askAndStart(more, at)
    if (!answer.ok) return answer
    this.send({ type: 'compacted', before: at.tokens, after: 20000 })
    this.send({ type: 'submitted', tag: 'wake' })
    return answer
  }

  of<T extends Effect['type']>(type: T, from: readonly Effect[] = this.all): Extract<Effect, { type: T }>[] {
    return from.filter((effect): effect is Extract<Effect, { type: T }> => effect.type === type)
  }

  lastOf<T extends Effect['type']>(type: T): Extract<Effect, { type: T }> | undefined {
    return this.of(type, this.last)[0]
  }
}
