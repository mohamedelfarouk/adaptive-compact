import type { EngineInterface, PromptOrigin, Register, TurnCompleteReason } from 'claude-code'

import { stateFrom } from '../core/machine'
import { createTool, type Compacted, type Host, type Tool } from '../core/runner'
import { defaultTuning, settingsFrom } from '../core/settings'
import { texts } from '../core/texts'
import type { Limit, Reading, Sender, Setup, State, TurnEnd } from '../core/types'
import type { SavedRecord } from '../types'

/*
 * adacompact for Claude Code: the thin layer between the rules (../core, which knows no agent
 * program) and Claude Code's add-on interface. It decides nothing. It turns what Claude Code reports
 * into the core's events, and carries out what the core asks for with Claude Code's own calls:
 * the compaction is the one /compact makes, the wake-up is a prompt submitted under this add-on's name.
 */

/** The tool as Claude Code lists it. A pattern, because the name is not among the tools known when the types were written. */
const OWN_TOOL = /^mcp__adacompact__adacompact$/
const RECORD = { plugin: 'adacompact', key: 'record' } as const

/** Who is behind a prompt. Anything that is not known to be a machine counts as a person. */
const senderOf = (origin: PromptOrigin): Sender => {
  switch (origin.kind) {
    case 'plugin':
      return origin.name === 'adacompact' ? 'own' : 'other'
    case 'task-notification':
    case 'scheduled-trigger':
    case 'peer':
    case 'peer-send-message':
    case 'projects-relay':
    case 'coordinator':
    case 'observer':
    case 'observer-activity':
      return 'other'
    default:
      return 'person'
  }
}

const endOf = (reason: TurnCompleteReason): TurnEnd =>
  reason === 'answer' ? 'answer' : reason === 'aborted' ? 'interrupted' : reason === 'error' ? 'error' : 'other'

/** The hooks only watch: whatever goes wrong inside the add-on must never reach the session's own work. */
const quietly = async (run: () => Promise<unknown>): Promise<void> => {
  try {
    await run()
  } catch {
    // Nothing to do: the session goes on without this add-on's part.
  }
}

/** What the hooks learn between two calls of the core, shared with the host below. */
type Live = {
  status: 'busy' | 'waiting' | 'idle'
  isMainTurnRunning: boolean
  /** Where Claude Code compacts by itself, read with the context breakdown and kept between readings. */
  autoAt: number | undefined
  /** When that was last read, on the engine's clock. Unset: the next reading reads it first. */
  ceilingAt: number | undefined
  /** When this session started here, on the same clock. */
  startedAt: number | undefined
  /** How the last compaction of the main conversation went, as the session.compact hook heard it. */
  heard: Compacted | undefined
}

/**
 * How long a reading of that point is trusted. It moves: what Claude Code says as a session starts is
 * not yet what holds some seconds into the first turn (seen on 2.1.357: 967,000 tokens, then 367,000).
 * So a young session reads it at every reading, and an older one once a minute.
 */
const CEILING_FRESH_MS = 60_000
const YOUNG_SESSION_MS = 120_000

const isCeilingStale = (live: Live, now: number): boolean =>
  live.ceilingAt === undefined ||
  now - live.ceilingAt >= CEILING_FRESH_MS ||
  live.startedAt === undefined ||
  now - live.startedAt < YOUNG_SESSION_MS

/** Read where Claude Code compacts by itself. A local estimate: it sends no request. */
const readCeiling = async ($: EngineInterface, live: Live): Promise<void> => {
  try {
    live.ceilingAt = await $.clock.now()
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const breakdown = context.breakdown
    if (breakdown === undefined) return
    live.autoAt =
      breakdown.isAutoCompactEnabled && breakdown.autoCompactThreshold !== undefined && breakdown.autoCompactThreshold > 0
        ? breakdown.autoCompactThreshold
        : undefined
  } catch {
    // Without it the model's window is the ceiling.
  }
}

/** Claude Code's own calls, one for each thing the core may ask for. */
const hostOf = ($: EngineInterface, live: Live): Host => ({
  now: () => $.clock.now(),
  after: (ms, run) => {
    void $.clock.after(ms, run)
  },
  reading: async (): Promise<Reading> => {
    if (isCeilingStale(live, await $.clock.now())) await readCeiling($, live)
    const { context } = await $.session.usage()
    return { tokens: context.tokens, window: context.window, autoAt: live.autoAt }
  },
  limits: async (): Promise<readonly Limit[]> => {
    const { rateLimits } = await $.session.usage()
    return rateLimits.map(limit => {
      const resetsAt = limit.resetsAt === undefined ? Number.NaN : Date.parse(limit.resetsAt)
      return { kind: limit.kind, percentUsed: limit.percentUsed, resetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt }
    })
  },
  isBusy: () => live.isMainTurnRunning || live.status !== 'idle',
  compact: async keep => {
    try {
      const out = await $.session.compact(keep === undefined ? {} : { instructions: keep })
      if (out.skip !== undefined) return { declined: out.skip }
      return { before: out.tokensBefore, after: out.tokensAfter }
    } catch (error) {
      // In a headless session (claude -p, the SDK) Claude Code refuses this call and names the way that
      // works there: "compaction here runs inside a turn (a /compact prompt)". So the same compaction is
      // run as the /compact command, with the keep text on its line.
      if (!/headless/i.test(String(error instanceof Error ? error.message : error))) throw error
      live.heard = undefined
      const ran = await $.command.run({ command: 'compact', args: keep === undefined ? '' : keep.replace(/\s*\r?\n\s*/g, ' ') })
      if (live.heard !== undefined) return live.heard
      const said = ran.text === undefined ? '' : `: ${ran.text.slice(0, 160)}`
      return { declined: `the /compact command ran and the conversation was not compacted${said}` }
    }
  },
  submit: async text => {
    const out = await $.prompt.submit({ text })
    return out.drop === undefined ? {} : { refused: out.drop }
  },
  append: async text => {
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  },
  status: text => {
    $.ui.status(text)
  },
  notify: text => {
    $.ui.log(text)
  },
  save: async (state: State) => {
    await $.state.set(RECORD, state as unknown as SavedRecord, { lasts: 'transcript' })
  },
})

export const register: Register = (on, options) => {
  const { settings, problems } = settingsFrom(options)
  const setup: Setup = { settings, tuning: defaultTuning, endsTurn: true, takesKeep: true }
  const isOff = !settings.requests && !settings.headsUp && !settings.net && !settings.resumeAfterLimit
  const live: Live = { status: 'idle', isMainTurnRunning: false, autoAt: undefined, ceilingAt: undefined, startedAt: undefined, heard: undefined }
  /** Made when the session starts, with the engine as that hook was handed it; the timers work through it. */
  let tool: Tool | undefined

  on('session.start', async ($, e, next) => {
    let saved: unknown
    try {
      saved = (await $.state.get(RECORD)).value
      live.status = (await $.session.info()).state?.status ?? 'idle'
    } catch {
      // A record that cannot be read is no record: the tool starts clean.
    }
    const made = createTool(hostOf($, live), setup, stateFrom(saved))
    tool = made

    if (!isOff) {
      await $.tool.register({
        name: 'adacompact',
        description: texts.description(setup.endsTurn, settings.requests),
        inputSchema: {
          type: 'object',
          properties: settings.requests
            ? {
                action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
                keep: { type: 'string', description: texts.keepField(settings.keepMaxChars) },
                note: { type: 'string', description: texts.noteField(settings.noteMaxChars) },
                ...(settings.allowForce ? { force: { type: 'boolean', description: texts.forceField } } : {}),
              }
            : { action: { type: 'string', enum: ['usage'] } },
          required: ['action'],
        },
        isDeferred: false,
      })
    }
    await $.command.register({
      name: 'adacompact',
      description: 'Shows what adacompact is doing: the context, its settings and its journal.',
    })

    await readCeiling($, live)
    live.startedAt = live.ceilingAt
    await made.loaded()
    if (problems.length > 0) $.ui.log(texts.logProblems(problems))
    return next(e)
  })

  on('session.state', ($, e, next) => {
    live.status = e.status
    return next(e)
  })

  // Who sent a message, before it enters: a person's message always wins over a waiting request.
  on('prompt.submit', async ($, e, next) => {
    const made = tool
    if (made !== undefined) await quietly(() => made.message(senderOf(e.origin), e.turnId !== undefined))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    live.isMainTurnRunning = true
    const made = tool
    if (made !== undefined) await quietly(() => made.turnStarted(e.turnId))
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done
    live.isMainTurnRunning = false
    const made = tool
    if (made !== undefined) {
      await readCeiling($, live)
      await quietly(() => made.turnEnded(e.turnId, endOf(e.reason)))
    }
    return done
  })

  // Every compaction of the main conversation is heard here: a person's /compact, Claude Code's own, another add-on's.
  on('session.compact', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined || e.trigger === 'precompute') return out
    live.heard = out.skip !== undefined ? { declined: out.skip } : { before: out.tokensBefore, after: out.tokensAfter }
    const made = tool
    if (made === undefined || out.skip !== undefined) return out
    // While this add-on's own compaction runs, this is that same compaction: its result reaches the core by the call itself.
    if (made.state().phase !== 'compacting') {
      await quietly(() => made.hostCompacted(e.trigger === 'manual' ? 'person' : e.trigger === 'auto' ? 'host' : 'other'))
    }
    return out
  })

  // The context grows with each tool result, so it is read after each tool call of the main conversation.
  // The hook only watches: the call goes on unchanged, and the reading is not waited for.
  if (settings.headsUp) {
    on('tool.call', async ($, e, next) => {
      const out = await next(e)
      const made = tool
      if (e.agentId === undefined && made !== undefined) void quietly(() => made.measure())
      return out
    }).catch(($, e, next) => next(e))
  }

  // The add-on's own tool needs no permission prompt: it changes nothing outside the conversation, and
  // what it may do is the person's own settings.
  on('tool.check', { tool: OWN_TOOL }, () => ({ decision: 'allow' }))

  on('tool.run', { tool: OWN_TOOL }, async ($, e) => {
    if (tool === undefined) return { deny: 'adacompact: the session has not started yet. Ask again in your next turn.' }
    const { tool: _tool, agentId, tool_use_id: _id, ...input } = e as unknown as Record<string, unknown>
    // The agent decides on this answer, so the point is read fresh for it.
    await readCeiling($, live)
    const answer = await tool.called(input, agentId !== undefined)
    if (!answer.ok) return { deny: answer.text }
    return answer.endsTurn ? { result: answer.text, isEnd: true } : { result: answer.text }
  }).catch(() => ({ deny: 'adacompact: the tool failed on its own error. Nothing is queued; carry on working.' }))

  on('command.run', { command: 'adacompact' }, async () => ({
    text: tool === undefined ? 'adacompact: the session has not started yet.' : await tool.command(),
  }))
}
