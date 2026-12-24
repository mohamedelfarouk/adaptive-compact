import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { stateFrom } from '../../../plugins/adacompact/core/machine'
import { createTool, type Compacted, type Host, type Submitted, type Tool } from '../../../plugins/adacompact/core/runner'
import { defaultTuning, settingsFrom } from '../../../plugins/adacompact/core/settings'
import { NAME, texts } from '../../../plugins/adacompact/core/texts'
import type { Limit, Settings, Setup, State, Tuning, TurnEnd } from '../../../plugins/adacompact/core/types'
import { RpcError, type Peer } from './rpc'

/*
 * adacompact for the Codex app server: the thin layer between the rules (the core, which knows no agent
 * program) and the JSON-RPC protocol of `codex app-server`. It decides nothing. It is a driver: it starts
 * the thread itself, sends the person's messages itself, and adds the tool to the thread's tool list.
 *
 * Two things differ from Claude Code and are told to the core through its Setup: the compaction of the app
 * server takes no text (takesKeep false), and the answer to a tool call cannot end the turn (endsTurn false).
 */

export type DriverOptions = {
  readonly peer: Peer
  /** The person's settings as given; settingsFrom checks them. */
  readonly settings?: Readonly<Record<string, unknown>>
  readonly model?: string
  readonly cwd?: string
  readonly sandbox?: string
  readonly approval?: string
  /** Where the record of each thread is kept, one JSON file per thread. Left out, nothing is kept. */
  readonly stateDir?: string
  readonly now?: () => number
  readonly after?: (ms: number, run: () => void) => void
  readonly tuning?: Tuning
  /** How long a compaction may take before it counts as failed. */
  readonly compactTimeoutMs?: number
  /** After the compaction ends, how long to wait for a reading that gives the size after it. */
  readonly afterReadingMs?: number
  /** How long any other request may wait for its answer. */
  readonly requestTimeoutMs?: number
  readonly status?: (text: string | undefined) => void
  readonly notify?: (text: string) => void
  /** The agent's own words, each message whole. */
  readonly agentText?: (text: string) => void
  /** Lines about the driver itself, for the person's screen. */
  readonly log?: (text: string) => void
}

export type Driver = {
  /** initialize, then thread/start. Resolves to the thread's id. */
  start(): Promise<string>
  /** The person's message: into the running turn, or as a turn of its own. */
  say(text: string): Promise<void>
  /** No turn runs, no compaction runs, nothing is held, and the core has nothing in hand. */
  isQuiet(): boolean
  tool(): Tool | undefined
  readonly problems: readonly string[]
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** The tool as it goes into thread/start's dynamicTools. There is no "keep" field: the compaction takes no text. */
export const toolSpec = (settings: Settings) => ({
  type: 'function' as const,
  name: NAME,
  description: texts.description(false, settings.requests, false),
  inputSchema: {
    type: 'object',
    properties: settings.requests
      ? {
          action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
          note: { type: 'string', description: texts.noteField(settings.noteMaxChars) },
          ...(settings.allowForce ? { force: { type: 'boolean', description: texts.forceField } } : {}),
        }
      : { action: { type: 'string', enum: ['usage'] } },
    required: ['action'],
  },
})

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

/** The server's approval requests, each with its "no". Nothing this driver runs is approved by it. */
const DECLINES: Readonly<Record<string, unknown>> = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  execCommandApproval: { decision: { denied: { rejection: `the ${NAME} driver approves nothing` } } },
  applyPatchApproval: { decision: { denied: { rejection: `the ${NAME} driver approves nothing` } } },
  'mcpServer/elicitation/request': { action: 'decline', content: null, _meta: null },
}

const userText = (value: string) => ({ type: 'text', text: value, text_elements: [] })

/** The compaction this tool started, from thread/compact/start to the end of its own turn. */
type Ours = {
  /** The compaction runs as a turn of its own; its id once turn/started names it. */
  turn?: string
  /** The contextCompaction item has completed: readings from now on give the size after. */
  itemDone: boolean
  after?: number
  readonly before?: number
  readonly finish: (out: Compacted | Error) => void
}

export const createDriver = (options: DriverOptions): Driver => {
  const { peer } = options
  const now = options.now ?? Date.now
  const after = options.after ?? ((ms: number, run: () => void) => void setTimeout(run, ms))
  const requestMs = options.requestTimeoutMs ?? 30000
  const log = options.log ?? (() => undefined)
  const { settings, problems } = settingsFrom(options.settings)
  const setup: Setup = { settings, tuning: options.tuning ?? defaultTuning, endsTurn: false, takesKeep: false }
  const isOff = !settings.requests && !settings.headsUp && !settings.net && !settings.resumeAfterLimit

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
  /** The person's messages and the tool's lines that arrived while the compaction ran. */
  const heldMessages: string[] = []
  const heldLines: string[] = []
  let limitsSeen: { at: number; limits: Limit[] } | undefined

  // Notifications and the server's requests are handled one after another, in the order they came:
  // the core must see a turn start before the tool call made in it, and its end after both.
  let chain: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
    const done = chain.then(run)
    chain = done.catch(() => undefined)
    return done
  }

  const fileOf = (id: string): string | undefined =>
    options.stateDir === undefined ? undefined : join(options.stateDir, `${id.replace(/[^\w.-]/g, '_')}.json`)

  const inject = async (line: string): Promise<void> => {
    await peer.request(
      'thread/inject_items',
      { threadId, items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: line }] }] },
      requestMs,
    )
  }

  const startTurn = async (message: string): Promise<Submitted> => {
    starting += 1
    try {
      await peer.request('turn/start', { threadId, input: [userText(message)] }, requestMs)
      return {}
    } catch (error) {
      // An error the server states is its refusal; a closed stream or a lost answer is not, and throws.
      if (error instanceof RpcError) return { refused: error.message }
      throw error
    } finally {
      starting -= 1
    }
  }

  /** After the compaction: first the core's own lines, then the person's messages, each as it came. */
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

  const isBusy = (): boolean => running !== undefined || ours !== undefined || starting > 0 || isThreadActive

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

  const onNotification = async (method: string, params: Record<string, unknown>): Promise<void> => {
    if (method === 'account/rateLimits/updated') {
      // A sparse update: the next look reads the whole snapshot again.
      limitsSeen = undefined
      return
    }
    // Other threads are the agent's helpers: their turns and readings are not the main conversation's.
    if (threadId === undefined || params.threadId !== threadId) return
    const made = tool
    if (made === undefined) return
    const turn = isObject(params.turn) ? params.turn : undefined
    const item = isObject(params.item) ? params.item : undefined

    switch (method) {
      case 'turn/started': {
        const id = text(turn?.id)
        if (id === undefined) return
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
        if (ours !== undefined && ours.turn === id) {
          const error = isObject(turn?.error) ? text(turn.error.message) : undefined
          ourTurnEnded(ours, turn?.status, error)
          return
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
      case 'item/started':
        if (item?.type === 'contextCompaction') isCompactionOpen = true
        return
      case 'item/completed':
        if (item?.type === 'agentMessage' && typeof item.text === 'string') options.agentText?.(item.text)
        if (item?.type !== 'contextCompaction') return
        isCompactionOpen = false
        reading = { window: reading.window }
        if (ours !== undefined) {
          ours.itemDone = true
          return
        }
        // A compaction this tool did not start: Codex compacted the thread by itself.
        if (made.state().phase !== 'compacting') await made.hostCompacted('host')
        return
      case 'thread/compacted':
        // The older form of the same news. Only used for our own compaction, where the item may be missing.
        if (ours !== undefined) ours.itemDone = true
        return
    }
  }

  const onToolCall = async (params: unknown): Promise<unknown> => {
    const reply = (ok: boolean, line: string) => ({ contentItems: [{ type: 'inputText', text: line }], success: ok })
    if (!isObject(params) || params.tool !== NAME || (params.namespace ?? null) !== null) {
      return reply(false, `no tool of that name is offered by the ${NAME} driver`)
    }
    const made = tool
    if (made === undefined) return reply(false, `${NAME}: the session has not started yet. Ask again in your next turn.`)
    let input = params.arguments
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input) as unknown
      } catch {
        // Left as it is: the core reads anything that is not an object as a "usage" call.
      }
    }
    try {
      const answer = await made.called(input, params.threadId !== threadId)
      return reply(answer.ok, answer.text)
    } catch {
      return reply(false, `${NAME}: the tool failed on its own error. Nothing is queued; carry on working.`)
    }
  }

  peer.onNotification((method, params) => {
    if (!isObject(params)) return
    void inOrder(() => onNotification(method, params)).catch((error: unknown) => log(`${NAME}: ${String(error)}`))
  })

  peer.onRequest(async (method, params) => {
    if (method === 'item/tool/call') return inOrder(() => onToolCall(params))
    const no = DECLINES[method]
    if (no !== undefined) {
      log(`${NAME} driver: declined ${method}`)
      return no
    }
    log(`${NAME} driver: refused a request it does not handle: ${method}`)
    throw new RpcError(-32601, `the ${NAME} driver does not handle ${method}`)
  })

  return {
    problems,
    start: async () => {
      await peer.request(
        'initialize',
        {
          clientInfo: { name: NAME, title: NAME, version: '0.2.0' },
          // The tool list of thread/start is part of the experimental API.
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
        requestMs,
      )
      peer.notify('initialized')
      const started = await peer.request(
        'thread/start',
        {
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          approvalPolicy: options.approval ?? 'never',
          sandbox: options.sandbox ?? 'read-only',
          dynamicTools: isOff ? [] : [toolSpec(settings)],
        },
        requestMs,
      )
      const id = isObject(started) && isObject(started.thread) ? text(started.thread.id) : undefined
      if (id === undefined) throw new Error('thread/start gave no thread id')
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
      if (problems.length > 0) options.notify?.(texts.logProblems(problems))
      return id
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
  }
}
