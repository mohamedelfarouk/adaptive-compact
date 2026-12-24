import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { stateFrom } from '../../../plugins/adacompact/core/machine'
import { createTool, type Compacted, type Host, type Submitted, type Tool } from '../../../plugins/adacompact/core/runner'
import { NAME } from '../../../plugins/adacompact/core/texts'
import type { Limit, Sender, Setup, State, TurnEnd } from '../../../plugins/adacompact/core/types'
import { RpcError, type Peer } from './rpc'

/*
 * One thread of a Codex app server, followed for the core: the app server's notifications become the
 * core's events, and the core's effects become the app server's requests. It decides nothing.
 *
 * It is used in two ways. As the owner (the driver, adapter.ts) this program started the thread and sends
 * the person's messages itself, so it knows whose every turn is. As a guest (the plugin, server.ts) the
 * thread belongs to a Codex session that another client runs: the person's messages are seen as items of
 * the thread, and a turn's sender is read from its first item.
 *
 * Two things differ from Claude Code and are told to the core through its Setup: the compaction of the app
 * server takes no text (takesKeep false), and the answer to a tool call cannot end the turn (endsTurn false).
 */

export type FollowOptions = {
  readonly peer: Peer
  readonly setup: Setup
  /** The thread is another client's. See the note above. */
  readonly isGuest: boolean
  /** Where the record of each thread is kept, one JSON file per thread. Left out, nothing is kept. */
  readonly stateDir?: string
  readonly now?: () => number
  readonly after?: (ms: number, run: () => void) => void
  /** How long a compaction may take before it counts as failed. */
  readonly compactTimeoutMs?: number
  /** After the compaction ends, how long to wait for a reading that gives the size after it. */
  readonly afterReadingMs?: number
  /** How long any other request may wait for its answer. */
  readonly requestTimeoutMs?: number
  /** A name for each message this program submits, so that its own turns can be told from a person's. */
  readonly mark?: () => string
  readonly status?: (text: string | undefined) => void
  readonly notify?: (text: string) => void
  /** The agent's own words, each message whole. */
  readonly agentText?: (text: string) => void
  /** Lines about this program itself. */
  readonly log?: (text: string) => void
}

export type Follower = {
  /** Take the thread's id and build the tool from the record kept for it. */
  open(threadId: string): Promise<Tool>
  /** A notification of the app server that names this thread. Call it through inOrder. */
  take(method: string, params: Record<string, unknown>): Promise<void>
  /** The account's limits changed: the next look reads them again. */
  limitsChanged(): void
  /**
   * A guest hears of a tool call on another channel than the thread's events, so the call may come before
   * the news of its turn. This brings the core up to the turn the call was made in.
   */
  atTurn(turnId: string | undefined): Promise<void>
  /** A size read from elsewhere when the thread was joined. It counts only while the server has given none. */
  seed(reading: { readonly tokens: number; readonly window?: number }): Promise<void>
  /** The owner's way to send the person's message: into the running turn, or as a turn of its own. */
  say(text: string): Promise<void>
  /** No turn runs, no compaction runs, nothing is held, and the core has nothing in hand. */
  isQuiet(): boolean
  tool(): Tool | undefined
  threadId(): string | undefined
  /** Run one piece of work after everything taken so far. The core must see events in the order they came. */
  inOrder<T>(run: () => Promise<T>): Promise<T>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const endOf = (status: unknown): TurnEnd =>
  status === 'completed' ? 'answer' : status === 'interrupted' ? 'interrupted' : status === 'failed' ? 'error' : 'other'

/** A reset time in milliseconds. The app server's times are Unix seconds; a value already in milliseconds is kept. */
const toMs = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : undefined

/** account/rateLimits/read's answer as the core's limits: one for each window of each bucket. */
export const limitsFrom = (response: unknown): Limit[] => {
  if (!isObject(response)) return []
  const byId = isObject(response.rateLimitsByLimitId) ? Object.values(response.rateLimitsByLimitId) : []
  const snapshots = byId.length > 0 ? byId : [response.rateLimits]
  const out: Limit[] = []
  for (const snapshot of snapshots) {
    if (!isObject(snapshot)) continue
    const name = text(snapshot.limitName) ?? text(snapshot.limitId) ?? 'codex'
    for (const which of ['primary', 'secondary'] as const) {
      const window = snapshot[which]
      if (!isObject(window) || typeof window.usedPercent !== 'number') continue
      const minutes = typeof window.windowDurationMins === 'number' ? window.windowDurationMins : undefined
      const resetsAt = toMs(window.resetsAt)
      out.push({
        kind: `${name} ${minutes === undefined ? which : `${minutes}-minute window`}`,
        percentUsed: window.usedPercent,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      })
    }
  }
  return out
}

const userText = (value: string) => ({ type: 'text', text: value, text_elements: [] })

/** The compaction this tool started, from thread/compact/start to the end of its own turn. */
type Ours = {
  /** The compaction runs as a turn of its own; its id once the server names it. */
  turn?: string
  /** The contextCompaction item has completed: readings from now on give the size after. */
  itemDone: boolean
  after?: number
  readonly before?: number
  readonly finish: (out: Compacted | Error) => void
}

export const createFollower = (options: FollowOptions): Follower => {
  const { peer, setup, isGuest } = options
  const now = options.now ?? Date.now
  const after = options.after ?? ((ms: number, run: () => void) => void setTimeout(run, ms))
  const requestMs = options.requestTimeoutMs ?? 30000
  const log = options.log ?? (() => undefined)
  let marks = 0
  const mark = options.mark ?? (() => `${NAME}:${Date.now().toString(36)}:${(marks += 1)}`)

  let threadId: string | undefined
  let tool: Tool | undefined
  /** The main conversation's turn now running, as the core was told. */
  let running: string | undefined
  let isThreadActive = false
  /** turn/start requests sent and not yet answered. */
  let starting = 0
  let reading: { tokens?: number; window?: number } = {}
  /** A contextCompaction item is open: a reading then is the summary's own request, not the conversation. */
  let isCompactionOpen = false
  let ours: Ours | undefined
  /** The owner's own messages and the tool's lines that arrived while the compaction ran. */
  const heldMessages: string[] = []
  const heldLines: string[] = []
  let limitsSeen: { at: number; limits: Limit[] } | undefined

  // ---- what only a guest keeps ----
  /** A turn has started and its first item has not yet said whose it is. */
  let unnamed: string | undefined
  /** A compaction's own turn that this tool did not start: kept away from the core, like its own. */
  let foreign: string | undefined
  /** The marks and the texts of the messages this tool submitted and has not yet seen as items. */
  const ownMarks = new Set<string>()
  const ownTexts = new Set<string>()
  /** No turn of this thread has been told to the core yet. */
  let isFirstTurn = true

  let chain: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
    const done = chain.then(run)
    chain = done.catch(() => undefined)
    return done
  }

  const fileOf = (id: string): string | undefined =>
    options.stateDir === undefined ? undefined : join(options.stateDir, `${id.replace(/[^\w.-]/g, '_')}.json`)

  /**
   * A line of the tool's own, added to what the model reads without starting a turn. It goes in the
   * developer's role, not the user's: the person did not type it.
   */
  const inject = async (line: string): Promise<void> => {
    await peer.request(
      'thread/inject_items',
      { threadId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: line }] }] },
      requestMs,
    )
  }

  const startTurn = async (message: string): Promise<Submitted> => {
    starting += 1
    const own = isGuest ? mark() : undefined
    if (own !== undefined) {
      ownMarks.add(own)
      ownTexts.add(message)
    }
    try {
      await peer.request(
        'turn/start',
        { threadId, input: [userText(message)], ...(own === undefined ? {} : { clientUserMessageId: own }) },
        requestMs,
      )
      return {}
    } catch (error) {
      if (own !== undefined) {
        ownMarks.delete(own)
        ownTexts.delete(message)
      }
      // An error the server states is its refusal; a closed stream or a lost answer is not, and throws.
      if (error instanceof RpcError) return { refused: error.message }
      throw error
    } finally {
      starting -= 1
    }
  }

  /** After the compaction: first the core's own lines, then the owner's held messages, each as it came. */
  const release = async (): Promise<void> => {
    await new Promise<void>(resolve => setImmediate(resolve))
    await tool?.settled()
    await inOrder(async () => {
      for (const line of heldLines.splice(0)) await inject(line).catch(() => undefined)
      for (const message of heldMessages.splice(0)) {
        const out = await startTurn(message).catch((error: unknown) => ({ refused: String(error) }))
        if (out.refused !== undefined) log(`${NAME}: your message could not be sent: ${out.refused}`)
      }
    })
  }

  const finishOurs = (out: Compacted | Error): void => {
    const mine = ours
    if (mine === undefined) return
    ours = undefined
    isCompactionOpen = false
    // A compaction that ran leaves the size unknown until the next reading, unless the reading after it came.
    if (!(out instanceof Error)) {
      reading = out.after === undefined ? { window: reading.window } : { tokens: out.after, window: reading.window }
    }
    mine.finish(out)
    void release()
  }

  /** The compaction's own turn has ended. The size after may still come in a reading; it is waited for a moment. */
  const ourTurnEnded = (mine: Ours, status: unknown, why: string | undefined): void => {
    if (status !== 'completed') {
      finishOurs(new Error(why ?? `the compaction ended as "${String(status)}"`))
      return
    }
    if (mine.after !== undefined) {
      finishOurs({ before: mine.before, after: mine.after })
      return
    }
    after(options.afterReadingMs ?? 3000, () => {
      if (ours === mine) finishOurs({ before: mine.before, after: mine.after })
    })
  }

  const isBusy = (): boolean => running !== undefined || unnamed !== undefined || ours !== undefined || starting > 0 || isThreadActive

  const host: Host = {
    now: () => now(),
    after: (ms, run) => after(ms, run),
    reading: async () => ({ tokens: reading.tokens, window: reading.window }),
    limits: async () => {
      const at = now()
      if (limitsSeen !== undefined && at - limitsSeen.at < 60000) return limitsSeen.limits
      try {
        const out = await peer.request('account/rateLimits/read', { threadId }, requestMs)
        limitsSeen = { at, limits: limitsFrom(out) }
        return limitsSeen.limits
      } catch {
        return limitsSeen?.limits ?? []
      }
    },
    isBusy,
    // The keep text never comes: with takesKeep false the core refuses a request that carries one.
    compact: async () => {
      if (ours !== undefined) throw new Error('a compaction is already running')
      let finish: (out: Compacted | Error) => void = () => undefined
      const done = new Promise<Compacted>((resolve, reject) => {
        finish = out => (out instanceof Error ? reject(out) : resolve(out))
      })
      const mine: Ours = { itemDone: false, before: reading.tokens, finish }
      ours = mine
      isCompactionOpen = true
      const limitMs = options.compactTimeoutMs ?? 15 * 60000
      after(limitMs, () => {
        if (ours === mine) finishOurs(new Error(`the compaction did not finish within ${Math.round(limitMs / 1000)} seconds`))
      })
      try {
        await peer.request('thread/compact/start', { threadId }, requestMs)
      } catch (error) {
        if (ours === mine) finishOurs(error instanceof Error ? error : new Error(String(error)))
      }
      return done
    },
    submit: async message => {
      // The wake-up is the tool's own message; the core is told so before the turn it starts.
      await tool?.message('own', false)
      return startTurn(message)
    },
    append: async line => {
      // During the compaction a line would land in what is being summarised; it waits for the end.
      if (ours !== undefined) heldLines.push(line)
      else await inject(line)
    },
    status: value => options.status?.(value),
    notify: value => options.notify?.(value),
    save: async (state: State) => {
      const file = threadId === undefined ? undefined : fileOf(threadId)
      if (file === undefined || options.stateDir === undefined) return
      await mkdir(options.stateDir, { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify(state))
      await rename(`${file}.tmp`, file)
    },
  }

  /** A guest's turn is now known to be a turn of the conversation: the core is told, with its sender when one is known. */
  const begin = async (made: Tool, id: string, from: Sender | undefined): Promise<void> => {
    if (unnamed === id) unnamed = undefined
    isFirstTurn = false
    // The tool's own message was told to the core before it was submitted.
    if (from !== undefined && from !== 'own') await made.message(from, false)
    running = id
    await made.turnStarted(id)
  }

  const take = async (method: string, params: Record<string, unknown>): Promise<void> => {
    const made = tool
    if (made === undefined) return
    const turn = isObject(params.turn) ? params.turn : undefined
    const item = isObject(params.item) ? params.item : undefined
    const ofTurn = text(params.turnId)

    switch (method) {
      case 'turn/started': {
        const id = text(turn?.id)
        if (id === undefined || id === running) return
        if (isGuest) {
          // Whose turn it is, or whether it is a compaction's own, is read from its first item.
          unnamed = id
          return
        }
        // While our compaction runs, no turn/start of ours is in flight: a turn that starts now is the compaction's.
        if (ours !== undefined && (ours.turn === undefined || ours.turn === id) && starting === 0) {
          ours.turn = id
          return
        }
        running = id
        await made.turnStarted(id)
        return
      }
      case 'turn/completed': {
        const id = text(turn?.id)
        if (id === undefined) return
        const error = isObject(turn?.error) ? text(turn.error.message) : undefined
        if (ours !== undefined && ours.turn === id) {
          ourTurnEnded(ours, turn?.status, error)
          return
        }
        if (foreign === id) {
          foreign = undefined
          return
        }
        if (unnamed === id) {
          unnamed = undefined
          // It ended before any item named it. With our compaction asked for and no turn of its own yet, it was that.
          if (ours !== undefined && ours.turn === undefined) {
            ours.turn = id
            ourTurnEnded(ours, turn?.status, error)
            return
          }
          await begin(made, id, undefined)
        }
        if (id !== running) return
        running = undefined
        await made.turnEnded(id, endOf(turn?.status))
        return
      }
      case 'thread/status/changed':
        isThreadActive = isObject(params.status) && params.status.type === 'active'
        return
      case 'thread/tokenUsage/updated': {
        const usage = isObject(params.tokenUsage) ? params.tokenUsage : undefined
        const last = isObject(usage?.last) ? usage.last : undefined
        if (last === undefined || typeof last.totalTokens !== 'number' || isCompactionOpen) return
        const window = typeof usage?.modelContextWindow === 'number' ? usage.modelContextWindow : reading.window
        reading = { tokens: last.totalTokens, window }
        if (ours !== undefined) {
          if (ours.itemDone) ours.after = last.totalTokens
          return
        }
        await made.measure()
        return
      }
      case 'item/started': {
        if (item?.type === 'contextCompaction') {
          isCompactionOpen = true
          if (unnamed !== undefined && unnamed === ofTurn) {
            // A turn whose first item is the compaction is the compaction's own turn.
            unnamed = undefined
            if (ours !== undefined && ours.turn === undefined) ours.turn = ofTurn
            else foreign = ofTurn
          }
          return
        }
        if (!isGuest || ofTurn === undefined) return
        if (item?.type === 'userMessage') {
          // The tool's own message carries the mark it was sent with; a server that drops the mark still gives the text.
          const own = text(item.clientId)
          const first = Array.isArray(item.content) && isObject(item.content[0]) ? text(item.content[0].text) : undefined
          const isMarked = own !== undefined && ownMarks.delete(own)
          const isSame = first !== undefined && ownTexts.delete(first)
          const from: Sender = isMarked || isSame ? 'own' : 'person'
          if (unnamed === ofTurn) await begin(made, ofTurn, from)
          else if (from === 'person' && running === ofTurn) await made.message('person', true)
          return
        }
        if (unnamed === ofTurn) await begin(made, ofTurn, item?.type === 'hookPrompt' ? 'other' : undefined)
        return
      }
      case 'item/completed':
        if (item?.type === 'agentMessage' && typeof item.text === 'string') options.agentText?.(item.text)
        if (item?.type !== 'contextCompaction') return
        isCompactionOpen = false
        reading = { window: reading.window }
        if (ours !== undefined) {
          ours.itemDone = true
          return
        }
        // A compaction this tool did not start. In a turn of its own, somebody asked for it; inside a turn
        // of the conversation, Codex compacted by itself.
        if (made.state().phase !== 'compacting') await made.hostCompacted(foreign !== undefined && foreign === ofTurn ? 'person' : 'host')
        return
      case 'thread/compacted':
        // The older form of the same news. Only used for our own compaction, where the item may be missing.
        if (ours !== undefined) ours.itemDone = true
        return
    }
  }

  return {
    open: async id => {
      threadId = id
      let saved: unknown
      const file = fileOf(id)
      if (file !== undefined) {
        try {
          saved = JSON.parse(await readFile(file, 'utf8')) as unknown
        } catch {
          // No record, or one that cannot be read: the tool starts clean.
        }
      }
      const made = createTool(host, setup, stateFrom(saved))
      tool = made
      await made.loaded()
      return made
    },
    take,
    limitsChanged: () => {
      limitsSeen = undefined
    },
    atTurn: async turnId => {
      const made = tool
      if (made === undefined || turnId === undefined || turnId === running) return
      if (unnamed === turnId) {
        await begin(made, turnId, undefined)
        return
      }
      if (running !== undefined) {
        // The turn before ended without its news reaching this side.
        const old = running
        running = undefined
        await made.turnEnded(old, 'other')
      }
      // The first turn a guest sees is the one in which the agent first called the tool: a person started it.
      await begin(made, turnId, isFirstTurn ? 'person' : undefined)
    },
    seed: async seen => {
      if (reading.tokens !== undefined || ours !== undefined) return
      reading = { tokens: seen.tokens, window: seen.window ?? reading.window }
      await tool?.measure()
    },
    say: message =>
      inOrder(async () => {
        const made = tool
        if (made === undefined || threadId === undefined) throw new Error('the thread has not started')
        // A person's message always goes to the core first: it may drop a waiting request.
        if (ours !== undefined) {
          // The compaction's turn takes no input; the message is sent as soon as it is over.
          await made.message('person', false)
          heldMessages.push(message)
          return
        }
        if (running !== undefined) {
          await made.message('person', true)
          try {
            await peer.request('turn/steer', { threadId, input: [userText(message)], expectedTurnId: running }, requestMs)
            return
          } catch (error) {
            log(`${NAME} driver: the message could not join the running turn (${String(error)}); it starts one`)
          }
        } else await made.message('person', false)
        const out = await startTurn(message)
        if (out.refused !== undefined) log(`${NAME} driver: the server refused the message: ${out.refused}`)
      }),
    isQuiet: () =>
      tool !== undefined && tool.state().phase === 'idle' && !isBusy() && heldMessages.length === 0 && heldLines.length === 0,
    tool: () => tool,
    threadId: () => threadId,
    inOrder,
  }
}
