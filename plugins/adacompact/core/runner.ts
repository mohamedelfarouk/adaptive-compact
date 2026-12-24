import { initialState, step } from './machine'
import type { Effect, Event, Limit, Reading, Reply, Sender, Setup, State, TurnEnd } from './types'

/*
 * The thin runner between the pure decisions and a host. It takes events one at a time, asks the
 * machine what to do, and carries each effect out through the host. It decides nothing itself.
 */

/** What a compaction came to. "declined" means the host chose not to run it; a throw means it could not. */
export type Compacted = { readonly declined?: string; readonly before?: number; readonly after?: number }

/** What became of a submitted message. "refused" means the host chose not to take it; a throw means it could not. */
export type Submitted = { readonly refused?: string }

/** What an adapter gives the tool. Each call is one thing the host can do; the tool adds nothing to them. */
export type Host = {
  now(): Promise<number> | number
  /** Run the callback once, after the delay. */
  after(ms: number, run: () => void): void
  reading(): Promise<Reading>
  limits(): Promise<readonly Limit[]>
  /** A turn or a background agent is running. */
  isBusy(): Promise<boolean> | boolean
  /** The host's own compaction, with the agent's "keep" text when there is one. */
  compact(keep: string | undefined): Promise<Compacted>
  /** Submit a message that starts a turn. It resolves once the host has taken it. */
  submit(text: string): Promise<Submitted>
  /** Add a line to the end of the conversation without starting a turn. */
  append(text: string): Promise<void>
  status?(text: string | undefined): void
  notify?(text: string): void
  /** Called after every event that changed the record, for the host to keep it. */
  save?(state: State): Promise<void> | void
}

export type Tool = {
  /** The tool was loaded, or loaded again. */
  loaded(): Promise<void>
  /** A message arrived. intoTurn: it enters the running turn. */
  message(from: Sender, intoTurn: boolean): Promise<void>
  turnStarted(turn: string): Promise<void>
  turnEnded(turn: string, reason: TurnEnd): Promise<void>
  /** The agent called the tool. Resolves to the tool's answer. */
  called(input: unknown, isSubagent: boolean): Promise<Reply>
  /** Read the context now and let the rules see it. */
  measure(): Promise<void>
  /** A compaction this tool did not start has run. */
  hostCompacted(by: 'person' | 'host' | 'other'): Promise<void>
  /** The person asked what the tool is doing. Resolves to the report. */
  command(): Promise<string>
  state(): State
  /** Resolves when every event taken so far has been handled. */
  settled(): Promise<void>
}

const short = (error: unknown): string => String(error instanceof Error ? error.message : error).slice(0, 200)

export const createTool = (host: Host, setup: Setup, saved: State = initialState): Tool => {
  let state = saved
  let line: Promise<unknown> = Promise.resolve()

  const quiet = async <T>(run: () => Promise<T> | T, otherwise: T): Promise<T> => {
    try {
      return await run()
    } catch {
      return otherwise
    }
  }

  const perform = async (effect: Effect): Promise<void> => {
    switch (effect.type) {
      case 'reply':
      case 'report':
        return
      case 'status':
        await quiet(() => host.status?.(effect.text), undefined)
        return
      case 'notify':
        await quiet(() => host.notify?.(effect.text), undefined)
        return
      case 'append':
        // A line for the agent: nothing else depends on it.
        await quiet(() => host.append(effect.text), undefined)
        return
      case 'wait':
        host.after(effect.ms, () => {
          void (async () => {
            const isBusy = await quiet(() => host.isBusy(), false)
            const limits = await quiet(() => host.limits(), [] as readonly Limit[])
            await take({ type: 'timer', id: effect.id, token: effect.token, isBusy, limits, now: await host.now() })
          })()
        })
        return
      case 'compact':
        // Not awaited: messages may arrive while the host compacts, and the machine must see them.
        void (async () => {
          try {
            const done = await host.compact(effect.keep)
            if (done.declined !== undefined) await take({ type: 'declined', why: done.declined, now: await host.now() })
            else await take({ type: 'compacted', before: done.before, after: done.after, now: await host.now() })
          } catch (error) {
            await take({ type: 'failed', why: short(error), now: await host.now() })
          }
        })()
        return
      case 'submit':
        void (async () => {
          try {
            const done = await host.submit(effect.text)
            if (done.refused !== undefined) {
              await take({ type: 'not-submitted', tag: effect.tag, why: done.refused, isRefusal: true, now: await host.now() })
            } else await take({ type: 'submitted', tag: effect.tag, now: await host.now() })
          } catch (error) {
            await take({ type: 'not-submitted', tag: effect.tag, why: short(error), isRefusal: false, now: await host.now() })
          }
        })()
        return
    }
  }

  /** Events are handled strictly one after another, in the order they arrive. */
  const take = (event: Event): Promise<readonly Effect[]> => {
    const handled = line.then(async () => {
      const next = step(state, event, setup)
      if (next.state !== state) {
        state = next.state
        await quiet(() => host.save?.(state), undefined)
      }
      for (const effect of next.effects) await perform(effect)
      return next.effects
    })
    line = handled.catch(() => undefined)
    return handled
  }

  return {
    loaded: async () => {
      const isBusy = await quiet(() => host.isBusy(), false)
      await take({ type: 'loaded', isBusy, now: await host.now() })
    },
    message: async (from, intoTurn) => {
      await take({ type: 'message', from, intoTurn, now: await host.now() })
    },
    turnStarted: async turn => {
      await take({ type: 'turn-started', turn, now: await host.now() })
    },
    turnEnded: async (turn, reason) => {
      const reading = await quiet(() => host.reading(), {} as Reading)
      const limits = await quiet(() => host.limits(), [] as readonly Limit[])
      await take({ type: 'turn-ended', turn, reason, reading, limits, now: await host.now() })
    },
    called: async (input, isSubagent) => {
      const reading = await quiet(() => host.reading(), {} as Reading)
      const limits = await quiet(() => host.limits(), [] as readonly Limit[])
      const effects = await take({ type: 'tool', input, isSubagent, reading, limits, now: await host.now() })
      const answer = effects.find((effect): effect is Reply => effect.type === 'reply')
      if (answer === undefined) throw new Error('adacompact: the tool gave no answer')
      return answer
    },
    measure: async () => {
      const reading = await quiet(() => host.reading(), {} as Reading)
      if (reading.tokens === undefined) return
      await take({ type: 'measured', reading, now: await host.now() })
    },
    hostCompacted: async by => {
      await take({ type: 'host-compacted', by, now: await host.now() })
    },
    command: async () => {
      const reading = await quiet(() => host.reading(), {} as Reading)
      const limits = await quiet(() => host.limits(), [] as readonly Limit[])
      const effects = await take({ type: 'command', reading, limits, now: await host.now() })
      const report = effects.find((effect): effect is Extract<Effect, { type: 'report' }> => effect.type === 'report')
      return report?.text ?? ''
    },
    state: () => state,
    settled: async () => {
      // An effect may queue a further event; wait until the line stops growing.
      let seen: Promise<unknown> | undefined
      while (seen !== line) {
        seen = line
        await seen
        await Promise.resolve()
        await Promise.resolve()
      }
    },
  }
}
