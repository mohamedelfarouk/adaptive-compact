/*
 * The vocabulary of the protocol. Nothing in this file knows any agent.
 */

/** How full the context is, as far as the host can tell. */
export type Usage = {
  readonly percent?: number
  readonly tokens?: number
  readonly window?: number
  /** Extra lines a host wants the agent to see with a usage reading, such as its rate limits. */
  readonly notes?: readonly string[]
}

/** How a turn of the main conversation ended. An adapter maps its host's own reasons onto these four. */
export type TurnEnd = 'answer' | 'interrupted' | 'error' | 'other'

/**
 * in-place: the host compacts the running conversation with the agent's instructions.
 * fresh-start: the host cannot, so it begins a new session from the agent's note alone.
 */
export type Mode = 'in-place' | 'fresh-start'

/** The limits. They belong to the person who installs the tool. Nothing the agent sends can change them. */
export type Policy = {
  /** Hard: compactions in one session. */
  readonly maxCompactions: number
  /** Hard: compactions the host declined or failed, one after another, before the tool closes. */
  readonly maxFailuresInARow: number
  /** Soft: the least time between two compactions. */
  readonly minGapMs: number
  /** Soft: the least share of the context that must be used. */
  readonly minPercent: number
  /** Hard: the least length of the keep-instructions and of the note, in place. */
  readonly minTextLength: number
  /** Hard: the least length of the note when it is all that survives (fresh start). */
  readonly minNoteLength: number
  /** Whether the agent may pass force to skip the two soft limits. */
  readonly allowForce: boolean
  /** How long to wait after the turn ends before starting. */
  readonly settleMs: number
  /** How long to wait before trying again when the host was not ready. */
  readonly retryMs: number
  /** How many times to try before reporting a failure. */
  readonly maxTries: number
}

/** What the agent asked for, and in which turn. */
export type Request = {
  readonly instructions: string
  readonly resume: string
  readonly turn: string
  readonly percent?: number
}

/**
 * idle: nothing is asked.
 * waiting: asked; the asking turn is still running.
 * settling: that turn ended with an answer; a short delay runs before the start (also between tries).
 * compacting: the host is compacting, or handing over.
 */
export type Phase = 'idle' | 'waiting' | 'settling' | 'compacting'

/**
 * Everything the tool remembers. It is plain data on purpose: a host whose hooks are short-lived
 * programs saves it to a file after one event and loads it before the next.
 */
export type State = {
  readonly phase: Phase
  readonly request?: Request
  /** The main turn now running, or the last one that ran. */
  readonly turn?: string
  readonly isTurnRunning: boolean
  /** A turn began while the host was compacting: a person is back. */
  readonly hasTurnBegunSince: boolean
  readonly tries: number
  readonly compactions: number
  readonly failuresInARow: number
  readonly lastCompactedAt?: number
}

/** What can happen. Adapters turn their host's events into these; the tool's own timers and calls add the rest. */
export type Event =
  | { readonly type: 'turn-started'; readonly turn: string }
  | { readonly type: 'turn-ended'; readonly turn: string; readonly reason: TurnEnd }
  | {
      readonly type: 'tool-called'
      readonly input: unknown
      readonly isSubagent: boolean
      readonly usage: Usage
      readonly now: number
    }
  | { readonly type: 'ready' }
  | { readonly type: 'compacted'; readonly before?: number; readonly after?: number; readonly now: number }
  | { readonly type: 'declined'; readonly why: string }
  | { readonly type: 'failed'; readonly why: string }
  | { readonly type: 'handed-over'; readonly now: number }
  | { readonly type: 'note-delivered' }
  | { readonly type: 'note-undelivered'; readonly why: string }

export type ReplyCode =
  | 'usage'
  | 'queued'
  | 'cancelled'
  | 'nothing-waiting'
  | 'too-late'
  | 'unknown-action'
  | 'not-main'
  | 'busy'
  | 'too-short'
  | 'limit-reached'
  | 'too-many-failures'
  | 'too-early'
  | 'too-soon'
  | 'no-turn'

/** What the tool wants done. The core only names these; an adapter carries them out on its host. */
export type Effect =
  /** The answer to the agent's tool call. */
  | { readonly type: 'reply'; readonly ok: boolean; readonly code: ReplyCode; readonly text: string }
  /** Wait, then send the event "ready". */
  | { readonly type: 'wait'; readonly ms: number }
  | { readonly type: 'compact'; readonly instructions: string }
  | { readonly type: 'hand-over'; readonly note: string }
  /** Put a prompt in, so the agent goes on with nobody at the keyboard. */
  | { readonly type: 'submit'; readonly text: string }
  /** Add a line to the conversation without starting a turn. */
  | { readonly type: 'append'; readonly text: string }
  /** A short status for the person, where the host has a place for one. No text clears it. */
  | { readonly type: 'status'; readonly text?: string }
  /** A line for the person. */
  | { readonly type: 'notify'; readonly text: string }
  | { readonly type: 'journal'; readonly line: string }

export type Reply = Extract<Effect, { type: 'reply' }>
