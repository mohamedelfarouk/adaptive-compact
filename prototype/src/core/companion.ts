import { initialState, step, type Setup } from './machine.js'
import { defaultPolicy } from './policy.js'
import type { Effect, Event, Mode, Policy, Reply, State, TurnEnd, Usage } from './types.js'

/*
 * The thin runner between the pure decisions and a host. It takes events one at a time, asks the
 * machine what to do, and carries each effect out through the host. It decides nothing itself.
 */

/** What a compaction came to. A reason in "declined" means the host chose not to run it; a throw means it could not. */
export type Compacted = { readonly declined?: string; readonly before?: number; readonly after?: number }

/**
 * What an adapter gives the tool. The first block is needed everywhere; a host that lacks one of the
 * optional calls simply leaves it out, and the tool goes without.
 */
export type Host = {
  readonly mode: Mode
  usage(): Promise<Usage>
  now(): Promise<number> | number
  /** Run the callback once, after the delay. */
  after(ms: number, run: () => void): void
  journal(line: string): Promise<void> | void
  /** in-place hosts */
  compact?(instructions: string): Promise<Compacted>
  /** fresh-start hosts: begin a new session from the note */
  handOver?(note: string): Promise<void>
  /** put a prompt in with nobody at the keyboard */
  submit?(text: string): Promise<void>
  /** add a line to the conversation without starting a turn */
  append?(text: string): Promise<void>
  status?(text: string | undefined): void
  notify?(text: string): void
  /** called after every event with the new state, for hosts that must save it between calls */
  save?(state: State): Promise<void> | void
}

export type Companion = {
  /** The agent called the tool. Resolves to the tool's answer. */
  tool(input: unknown, caller?: { readonly isSubagent?: boolean }): Promise<Reply>
  turnStarted(turn: string): Promise<void>
  turnEnded(turn: string, reason: TurnEnd): Promise<void>
  /**
   * The short delay is over. The tool's own timer calls this; a host that loads a saved state in a
   * new process, where no timer survived, calls it itself.
   */
  wake(): Promise<void>
  state(): State
  /** Resolves when every event taken so far has been handled. */
  settled(): Promise<void>
}

const short = (error: unknown): string => String(error instanceof Error ? error.message : error).slice(0, 300)

export const createCompanion = (host: Host, policy: Policy = defaultPolicy, saved: State = initialState): Companion => {
  const setup: Setup = { policy, mode: host.mode }
  let state = saved
  let line: Promise<unknown> = Promise.resolve()

  const perform = async (effect: Effect): Promise<void> => {
    switch (effect.type) {
      case 'reply':
        return
      case 'journal':
        try {
          await host.journal(effect.line)
        } catch {
          // The journal is a convenience: a failed write never stops a compaction.
        }
        return
      case 'status':
        host.status?.(effect.text)
        return
      case 'notify':
        host.notify?.(effect.text)
        return
      case 'wait':
        host.after(effect.ms, () => void take({ type: 'ready' }))
        return
      case 'append':
        try {
          await host.append?.(effect.text)
        } catch {
          // A courtesy line: nothing depends on it.
        }
        return
      case 'compact':
        // Not awaited: turns may begin while the host compacts, and the machine must see them.
        void (async () => {
          try {
            if (host.compact === undefined) throw new Error('this host cannot compact in place')
            const done = await host.compact(effect.instructions)
            if (done.declined !== undefined) await take({ type: 'declined', why: done.declined })
            else await take({ type: 'compacted', before: done.before, after: done.after, now: await host.now() })
          } catch (error) {
            await take({ type: 'failed', why: short(error) })
          }
        })()
        return
      case 'hand-over':
        void (async () => {
          try {
            if (host.handOver === undefined) throw new Error('this host cannot start a fresh session')
            await host.handOver(effect.note)
            await take({ type: 'handed-over', now: await host.now() })
          } catch (error) {
            await take({ type: 'failed', why: short(error) })
          }
        })()
        return
      case 'submit':
        void (async () => {
          try {
            if (host.submit === undefined) throw new Error('this host cannot submit a prompt')
            await host.submit(effect.text)
            await take({ type: 'note-delivered' })
          } catch (error) {
            await take({ type: 'note-undelivered', why: short(error) })
          }
        })()
        return
    }
  }

  /** Events are handled strictly one after another, in the order they arrive. */
  const take = (event: Event): Promise<Reply | undefined> => {
    const handled = line.then(async () => {
      const next = step(state, event, setup)
      state = next.state
      await host.save?.(state)
      for (const effect of next.effects) await perform(effect)
      return next.effects.find((effect): effect is Reply => effect.type === 'reply')
    })
    line = handled.catch(() => undefined)
    return handled
  }

  return {
    tool: async (input, caller) => {
      const event: Event = {
        type: 'tool-called',
        input,
        isSubagent: caller?.isSubagent === true,
        usage: await host.usage(),
        now: await host.now(),
      }
      const answer = await take(event)
      if (answer === undefined) throw new Error('selfcompact: the tool gave no answer')
      return answer
    },
    turnStarted: async turn => {
      await take({ type: 'turn-started', turn })
    },
    turnEnded: async (turn, reason) => {
      await take({ type: 'turn-ended', turn, reason })
    },
    wake: async () => {
      await take({ type: 'ready' })
    },
    state: () => state,
    settled: async () => {
      // An effect may queue a further event; wait until the line stops growing.
      let seen: Promise<unknown> | undefined
      while (seen !== line) {
        seen = line
        await seen
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    },
  }
}
