import type { Compacted, Host } from '../core/companion.js'
import type { Mode, State, Usage } from '../core/types.js'

/*
 * A host with no agent in it, for tests: a clock moved by hand, a compaction whose outcome the test
 * sets, and a record of everything the tool did.
 */

export type FakeHost = Host & {
  readonly did: string[]
  readonly journalLines: string[]
  readonly submitted: string[]
  readonly appended: string[]
  readonly handedOver: string[]
  readonly saved: State[]
  time: number
  percent: number | undefined
  /** What the next compactions do, in order: an outcome, or an error to throw. The last one repeats. */
  compactions: (Compacted | Error)[]
  canSubmit: boolean
  /** Move the clock and run the timers that fall due. */
  advance(ms: number): void
}

export const fakeHost = (mode: Mode = 'in-place'): FakeHost => {
  const timers: { at: number; run: () => void }[] = []
  const host: FakeHost = {
    mode,
    did: [],
    journalLines: [],
    submitted: [],
    appended: [],
    handedOver: [],
    saved: [],
    time: 1_000_000,
    percent: 60,
    compactions: [{ before: 400_000, after: 25_000 }],
    canSubmit: true,
    usage: async (): Promise<Usage> => ({ percent: host.percent, tokens: 600_000, window: 1_000_000 }),
    now: () => host.time,
    after: (ms, run) => {
      timers.push({ at: host.time + ms, run })
    },
    journal: line => {
      host.journalLines.push(line)
    },
    compact: async instructions => {
      host.did.push(`compact: ${instructions}`)
      const next = host.compactions.length > 1 ? host.compactions.shift() : host.compactions[0]
      if (next === undefined) throw new Error('the test set no compaction outcome')
      if (next instanceof Error) throw next
      return next
    },
    handOver: async note => {
      host.did.push('hand-over')
      host.handedOver.push(note)
    },
    submit: async text => {
      if (!host.canSubmit) throw new Error('the prompt box is closed')
      host.did.push('submit')
      host.submitted.push(text)
    },
    append: async text => {
      host.did.push('append')
      host.appended.push(text)
    },
    save: state => {
      host.saved.push(state)
    },
    advance: ms => {
      host.time += ms
      const due = timers.filter(timer => timer.at <= host.time)
      for (const timer of due) timers.splice(timers.indexOf(timer), 1)
      for (const timer of due) timer.run()
    },
  }
  return host
}
