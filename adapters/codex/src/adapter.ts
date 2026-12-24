import { createFollower, limitsFrom } from './thread'
import { defaultTuning, settingsFrom } from '../../../plugins/adacompact/core/settings'
import type { Tool } from '../../../plugins/adacompact/core/runner'
import { NAME, texts } from '../../../plugins/adacompact/core/texts'
import type { Settings, Setup, Tuning } from '../../../plugins/adacompact/core/types'
import { RpcError, type Peer } from './rpc'

/*
 * adacompact as a driver of `codex app-server`: this program starts the app server's thread itself, sends
 * the person's messages itself, and adds the tool to the thread's tool list. It is the road for a script
 * that runs Codex with nobody at a screen. Inside a Codex session a person opened, the plugin (server.ts)
 * is the road. Both follow their thread with the same code (thread.ts).
 */

export { limitsFrom }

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

/** The fields the agent may send. There is no "keep" field: the compaction takes no text. */
export const inputSchema = (settings: Settings) => ({
  type: 'object' as const,
  properties: settings.requests
    ? {
        action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
        note: { type: 'string', description: texts.noteField(settings.noteMaxChars) },
        ...(settings.allowForce ? { force: { type: 'boolean', description: texts.forceField } } : {}),
      }
    : { action: { type: 'string', enum: ['usage'] } },
  required: ['action'],
})

/** The tool as it goes into thread/start's dynamicTools. */
export const toolSpec = (settings: Settings) => ({
  type: 'function' as const,
  name: NAME,
  description: texts.description(false, settings.requests, false),
  inputSchema: inputSchema(settings),
})

/** The server's approval requests, each with its "no". Nothing this driver runs is approved by it. */
const DECLINES: Readonly<Record<string, unknown>> = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  execCommandApproval: { decision: { denied: { rejection: `the ${NAME} driver approves nothing` } } },
  applyPatchApproval: { decision: { denied: { rejection: `the ${NAME} driver approves nothing` } } },
  'mcpServer/elicitation/request': { action: 'decline', content: null, _meta: null },
}

export const createDriver = (options: DriverOptions): Driver => {
  const { peer } = options
  const requestMs = options.requestTimeoutMs ?? 30000
  const log = options.log ?? (() => undefined)
  const { settings, problems } = settingsFrom(options.settings)
  const setup: Setup = { settings, tuning: options.tuning ?? defaultTuning, endsTurn: false, takesKeep: false }
  const isOff = !settings.requests && !settings.headsUp && !settings.net && !settings.resumeAfterLimit
  const follower = createFollower({
    peer,
    setup,
    isGuest: false,
    stateDir: options.stateDir,
    now: options.now,
    after: options.after,
    compactTimeoutMs: options.compactTimeoutMs,
    afterReadingMs: options.afterReadingMs,
    requestTimeoutMs: options.requestTimeoutMs,
    status: options.status,
    notify: options.notify,
    agentText: options.agentText,
    log: options.log,
  })

  const onToolCall = async (params: unknown): Promise<unknown> => {
    const reply = (ok: boolean, line: string) => ({ contentItems: [{ type: 'inputText', text: line }], success: ok })
    if (!isObject(params) || params.tool !== NAME || (params.namespace ?? null) !== null) {
      return reply(false, `no tool of that name is offered by the ${NAME} driver`)
    }
    const made = follower.tool()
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
      const answer = await made.called(input, params.threadId !== follower.threadId())
      return reply(answer.ok, answer.text)
    } catch {
      return reply(false, `${NAME}: the tool failed on its own error. Nothing is queued; carry on working.`)
    }
  }

  peer.onNotification((method, params) => {
    if (!isObject(params)) return
    if (method === 'account/rateLimits/updated') {
      // A sparse update: the next look reads the whole snapshot again.
      follower.limitsChanged()
      return
    }
    // Other threads are the agent's helpers: their turns and readings are not the main conversation's.
    const id = follower.threadId()
    if (id === undefined || params.threadId !== id) return
    void follower.inOrder(() => follower.take(method, params)).catch((error: unknown) => log(`${NAME}: ${String(error)}`))
  })

  peer.onRequest(async (method, params) => {
    if (method === 'item/tool/call') return follower.inOrder(() => onToolCall(params))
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
      await follower.open(id)
      if (problems.length > 0) options.notify?.(texts.logProblems(problems))
      return id
    },
    say: message => follower.say(message),
    isQuiet: () => follower.isQuiet(),
    tool: () => follower.tool(),
  }
}
