/*
 * The vocabulary of the protocol (docs/PROTOCOL.md). Nothing in this folder knows any agent program.
 */

/** One reading of the context, as far as the host can tell. */
export type Reading = {
  /** Tokens the last request of the main conversation carried. Unknown right after a compaction. */
  readonly tokens?: number
  /** The model's window, in tokens. */
  readonly window?: number
  /** The size at which the host compacts by itself. Absent where that is switched off or unknown. */
  readonly autoAt?: number
}

/** One usage limit of the account, where the host has them. */
export type Limit = {
  readonly kind: string
  /** 0 to 100. */
  readonly percentUsed: number
  /** When it resets, in milliseconds since the epoch. */
  readonly resetsAt?: number
}

/** The limits and switches. They belong to the person who installs the tool. Nothing the agent sends changes one. */
export type Settings = {
  /** The agent may ask for a compaction. */
  readonly requests: boolean
  /** The agent is told when the context passes the three marks. */
  readonly headsUp: boolean
  /** The three marks, in percent of the ceiling. */
  readonly rangeLow: number
  readonly rangeHigh: number
  readonly lastCall: number
  /** L1: compactions by this tool in any 60 minutes. */
  readonly maxPerHour: number
  /** L2: least time since the last compaction of any kind. */
  readonly minGapMinutes: number
  /** L3: requests in a row that did not run before the tool closes for a while. */
  readonly maxFailuresInARow: number
  readonly coolDownMinutes: number
  /** W1: least fill, in percent of the ceiling. */
  readonly minPercent: number
  /** W2: least gain, in tokens. */
  readonly minSavingTokens: number
  /** Whether "force" may skip W1 and W2. It never skips L1 to L3. */
  readonly allowForce: boolean
  readonly keepMaxChars: number
  readonly noteMaxChars: number
  /** How long to wait after the turn ends before starting. */
  readonly settleSeconds: number
  /** The net: compact above a hard mark when the agent never asked. Off unless the person turns it on. */
  readonly net: boolean
  readonly netPercent: number
  /** Tell the agent to carry on once a usage limit that stopped the session has reset. Off unless turned on. */
  readonly resumeAfterLimit: boolean
  readonly resumeMaxPerDay: number
  readonly resumeDelaySeconds: number
  readonly resumeMaxWaitHours: number
}

/** Fixed timings and bounds of the tool itself. They are not the person's settings; tests vary them. */
export type Tuning = {
  /** While the host is busy: how long between two looks, and how many looks. */
  readonly busyCheckSeconds: number
  readonly maxBusyChecks: number
  /** How long to wait for the wake-up to start a turn before submitting it once more. */
  readonly wakeCheckSeconds: number
  /** How many turns that are not a person's a request waits through. */
  readonly maxDefers: number
  /** After a reload or a restart, a request older than this is dropped without a wake-up. */
  readonly staleMinutes: number
  readonly journalLines: number
}

export type Setup = {
  readonly settings: Settings
  readonly tuning: Tuning
  /** The host can end the turn from the tool's own answer. */
  readonly endsTurn: boolean
  /** The host's compaction takes a text of what the summary must keep. Where it cannot, a request with "keep" is refused. */
  readonly takesKeep: boolean
}

/** Who sent a message: a person (or the program driving the session), something else, or this tool. */
export type Sender = 'person' | 'other' | 'own'

/** How a turn of the main conversation ended. An adapter maps its host's own reasons onto these four. */
export type TurnEnd = 'answer' | 'interrupted' | 'error' | 'other'

export type Mark = 'low' | 'high' | 'last'

/** What was asked, by whom and in which turn. */
export type Request = {
  /** agent: the agent asked. net: the person's net fired. */
  readonly kind: 'agent' | 'net'
  readonly keep?: string
  readonly note?: string
  readonly turn: string
  readonly askedAt: number
  readonly tokens?: number
  readonly percent?: number
  /** The host compacted the conversation by itself after this was asked. */
  readonly hostCompacted?: boolean
}

/**
 * idle: nothing is in hand.
 * waiting: asked; the asking turn is still running.
 * settling: that turn ended with an answer; a short wait runs before the start (also between two looks at a busy host).
 * compacting: the host is compacting.
 * waking: the wake-up is submitted and not yet confirmed.
 */
export type Phase = 'idle' | 'waiting' | 'settling' | 'compacting' | 'waking'

export type Counts = {
  readonly asked: number
  readonly ran: number
  readonly notRun: number
  readonly stoodDown: number
  readonly headsUps: number
  readonly netRuns: number
  readonly limitWakes: number
}

/**
 * Everything the tool remembers. It is plain data on purpose: the host keeps it with the conversation,
 * so a reload or a restart loses nothing, and a host whose hooks are short-lived programs can save it
 * after one event and load it before the next.
 */
export type State = {
  /** The shape's version. A record of another version is not read. */
  readonly v: 1
  readonly phase: Phase
  readonly request?: Request
  /** The main turn now running, or the last one that ran. */
  readonly turn?: string
  readonly isTurnRunning: boolean
  /** Who the next turn belongs to, from the last message that starts a turn of its own. */
  readonly nextTurnBy?: Sender
  /** A person's message arrived while the host was compacting. */
  readonly personSince: boolean
  readonly busyChecks: number
  readonly defers: number
  /** The wake-up in hand while it is not confirmed. */
  readonly wake?: { readonly text: string; readonly tries: number }
  /** A wake-up the host refused: given to the agent when its next turn begins. */
  readonly pendingNote?: string
  /** The number of the wait in force. A timer that comes back with another number is stale and ignored. */
  readonly timer: number
  readonly limitTimer: number
  /** When this tool's own compactions ran, within the last hour. */
  readonly compactedAt: readonly number[]
  /** When the conversation was last compacted, by anyone. */
  readonly lastCompactionAt?: number
  readonly failuresInARow: number
  readonly closedUntil?: number
  /** The size of the first request after the last compaction: what a compaction cannot go under. */
  readonly floorTokens?: number
  readonly awaitsFloor: boolean
  /** The marks already said in this cycle. */
  readonly said: readonly Mark[]
  /** A wake-up planned for after a usage limit. */
  readonly limitWake?: { readonly at: number; readonly kind: string; readonly rearms: number }
  readonly limitWakes: readonly number[]
  readonly counts: Counts
  readonly journal: readonly string[]
}

/** What can happen. An adapter turns its host's events into these; the tool's own timers and calls add the rest. */
export type Event =
  /** The tool was loaded, or loaded again. isBusy: the host says a turn is running. */
  | { readonly type: 'loaded'; readonly isBusy: boolean; readonly now: number }
  /** A message arrived. intoTurn: it enters the running turn; otherwise it starts a turn of its own. */
  | { readonly type: 'message'; readonly from: Sender; readonly intoTurn: boolean; readonly now: number }
  | { readonly type: 'turn-started'; readonly turn: string; readonly now: number }
  | {
      readonly type: 'turn-ended'
      readonly turn: string
      readonly reason: TurnEnd
      readonly reading: Reading
      readonly limits: readonly Limit[]
      readonly now: number
    }
  /** The agent called the tool. */
  | {
      readonly type: 'tool'
      readonly input: unknown
      readonly isSubagent: boolean
      readonly reading: Reading
      readonly limits: readonly Limit[]
      readonly now: number
    }
  /** A fresh reading of the context, during a turn or between two. */
  | { readonly type: 'measured'; readonly reading: Reading; readonly now: number }
  /** A wait is over. */
  | {
      readonly type: 'timer'
      readonly id: 'flow' | 'limit'
      readonly token: number
      readonly isBusy: boolean
      readonly limits: readonly Limit[]
      readonly now: number
    }
  /** How the compaction this tool started went. */
  | { readonly type: 'compacted'; readonly before?: number; readonly after?: number; readonly now: number }
  | { readonly type: 'declined'; readonly why: string; readonly now: number }
  | { readonly type: 'failed'; readonly why: string; readonly now: number }
  /** A compaction this tool did not start has run: a person's, the host's own, or another tool's. */
  | { readonly type: 'host-compacted'; readonly by: 'person' | 'host' | 'other'; readonly now: number }
  /** What became of a message this tool submitted. isRefusal: the host chose not to take it. */
  | { readonly type: 'submitted'; readonly tag: 'wake' | 'limit'; readonly now: number }
  | {
      readonly type: 'not-submitted'
      readonly tag: 'wake' | 'limit'
      readonly why: string
      readonly isRefusal: boolean
      readonly now: number
    }
  /** The person asked the tool what it is doing. */
  | { readonly type: 'command'; readonly reading: Reading; readonly limits: readonly Limit[]; readonly now: number }

export type ReplyCode =
  | 'usage'
  | 'queued'
  | 'cancelled'
  | 'nothing-waiting'
  | 'too-late'
  | 'unknown-action'
  | 'not-main'
  | 'switched-off'
  | 'unknown-field'
  | 'bad-text'
  | 'too-long'
  | 'no-keep'
  | 'busy'
  | 'closed'
  | 'too-many'
  | 'too-soon'
  | 'too-early'
  | 'small-gain'
  | 'no-turn'

/** What the tool wants done. The core only names these; an adapter carries them out on its host. */
export type Effect =
  /** The answer to the agent's tool call. endsTurn: end the turn with it, where the host can. */
  | { readonly type: 'reply'; readonly ok: boolean; readonly code: ReplyCode; readonly text: string; readonly endsTurn: boolean }
  /** Wait, then send the event "timer" with the same id and token. */
  | { readonly type: 'wait'; readonly id: 'flow' | 'limit'; readonly token: number; readonly ms: number }
  /** Call the host's own compaction, then send "compacted", "declined" or "failed". */
  | { readonly type: 'compact'; readonly keep?: string }
  /** Submit a message that starts a turn, then send "submitted" or "not-submitted" with the same tag. */
  | { readonly type: 'submit'; readonly tag: 'wake' | 'limit'; readonly text: string }
  /** Add a line to the end of the conversation, which the agent reads at its next request. It starts no turn. */
  | { readonly type: 'append'; readonly text: string }
  /** A short status for the person, where the host has a place for one. No text clears it. */
  | { readonly type: 'status'; readonly text?: string }
  /** A line on the screen for the person. */
  | { readonly type: 'notify'; readonly text: string }
  /** The answer to the person's own command. */
  | { readonly type: 'report'; readonly text: string }

export type Reply = Extract<Effect, { type: 'reply' }>
export type Step = { readonly state: State; readonly effects: readonly Effect[] }
