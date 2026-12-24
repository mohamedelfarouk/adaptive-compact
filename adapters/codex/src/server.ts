import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

import { defaultTuning, settingsFrom } from '../../../plugins/adacompact/core/settings'
import { NAME, texts } from '../../../plugins/adacompact/core/texts'
import type { Settings, Setup, Tuning } from '../../../plugins/adacompact/core/types'
import { inputSchema, valueOf } from './input'
import { openLink, type Link } from './link'
import { readingFromRecord, tailOf } from './record'
import { createPeer, RpcError } from './rpc'
import { createFollower, type Follower } from './thread'
import { VERSION, words } from './words'

/*
 * adacompact as a plugin of Codex: the program Codex starts for a session, speaking the Model Context
 * Protocol on its standard streams. It offers the one tool. The session itself lives on a Codex app
 * server; this program joins it there as a second client (link.ts), follows the session's thread
 * (thread.ts) and runs the same rules as on every host (the core). It decides nothing.
 *
 * The size of the session at the moment of joining is read once from the session's own record (record.ts),
 * so that the rules hold from the first call on.
 *
 * Four rules of its own, each from a test against Codex CLI 0.177.4:
 * - A call names its conversation (the "_meta" of tools/call). A call that names none is refused.
 * - A thread is joined only when the server reached already holds it. Joining one it does not hold would
 *   make that server load a second copy of the session.
 * - A question the server puts to its clients, an approval above all, is the person's to answer. This
 *   program receives the same question and never answers it.
 * - A session that has been quiet for a while, with nothing in hand, is let go of. The server holds a
 *   session for as long as a client follows it, so a tool that stayed would keep every session it once
 *   joined loaded after the person has closed it. When the session goes on, the tool joins it again.
 */

export type ServerOptions = {
  /** The streams Codex talks to this program on. */
  readonly input: Readable
  readonly output: Writable
  /** Opens the way into the app server the session runs on. */
  readonly connect: () => Promise<Link>
  /** The person's settings as given; settingsFrom checks them. */
  readonly settings?: Readonly<Record<string, unknown>>
  /** Where the record of each thread is kept, one JSON file per thread. Left out, nothing is kept. */
  readonly stateDir?: string
  readonly now?: () => number
  readonly after?: (ms: number, run: () => void) => void
  readonly tuning?: Tuning
  readonly compactTimeoutMs?: number
  readonly afterReadingMs?: number
  readonly requestTimeoutMs?: number
  /** A session that has been quiet this long with nothing in hand is let go of. Default two minutes; 0 keeps every session. */
  readonly letGoAfterMs?: number
  readonly version?: string
  /** Reads the end of the session's record on disk. Tests pass their own. */
  readonly readTail?: (path: string) => Promise<string>
  /** Lines about this program itself. Codex keeps what a tool server writes to its standard error. */
  readonly log?: (line: string) => void
}

export type Server = {
  readonly problems: readonly string[]
  /** Resolves when Codex has closed this program's input. */
  readonly closed: Promise<void>
  /** The follower of a thread this program has joined. */
  follower(threadId: string): Follower | undefined
  stop(): void
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const short = (error: unknown): string => String(error instanceof Error ? error.message : error).slice(0, 200)

/** The protocol versions this program has been run against. A client that names another is answered with the newest. */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

/**
 * The tool as the Model Context Protocol lists it. The hints say what a call does: it changes the
 * conversation it is made in, destroys nothing and reaches nothing outside. With them Codex does not put
 * an approval question in front of a call, which nobody would be there to answer in an unattended session.
 */
export const mcpTool = (settings: Settings) => ({
  name: NAME,
  title: 'Adaptive Compaction',
  description: `${texts.description(false, settings.requests, false)} ${words.firstCall}`,
  inputSchema: inputSchema(settings),
  annotations: { title: 'Adaptive Compaction', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
})

/** Where a call came from, as Codex writes it into the call. */
export const callerOf = (params: Record<string, unknown>): { threadId?: string; turnId?: string } => {
  const meta = isObject(params._meta) ? params._meta : {}
  const turn = isObject(meta['x-codex-turn-metadata']) ? meta['x-codex-turn-metadata'] : {}
  return { threadId: text(meta.threadId) ?? text(turn.thread_id), turnId: text(turn.turn_id) }
}

class NotHere extends Error {}

/** A conversation Codex keeps no record of on disk (a temporary one): the server cannot hand it to a second client. */
class NotSaved extends Error {}

/** What Codex 0.180 answers when a second client asks to join a conversation that has no record. */
const hasNoRecord = (error: unknown): boolean => /no rollout found/i.test(short(error))

/** A thread this program follows. `rest` counts the looks at it, so that an old timer knows it is old. */
type Joined = { readonly follower: Follower; isSubagent: boolean; rest: number }

export const createServer = (options: ServerOptions): Server => {
  const log = options.log ?? (() => undefined)
  const after = options.after ?? ((ms: number, run: () => void) => void setTimeout(run, ms))
  const requestMs = options.requestTimeoutMs ?? 30000
  const letGoMs = options.letGoAfterMs ?? 120000
  const { settings, problems } = settingsFrom(options.settings)
  const setup: Setup = { settings, tuning: options.tuning ?? defaultTuning, endsTurn: false, takesKeep: false }
  const isOff = !settings.requests && !settings.headsUp && !settings.net && !settings.resumeAfterLimit
  const mcp = createPeer(options.input, options.output, { stamped: true })

  let link: Promise<Link> | undefined
  /** Threads being joined or joined, by id; and the ones whose follower is ready to take the thread's events. */
  const joining = new Map<string, Promise<Joined>>()
  const ready = new Map<string, Joined>()
  /** Threads this program followed and let go of while they were quiet. Only these are joined again without a call. */
  const released = new Set<string>()

  /** Nothing runs, nothing is asked for and nothing is waited for: the thread needs no follower now. */
  const isAtRest = (joined: Joined): boolean =>
    joined.follower.isQuiet() && joined.follower.tool()?.state().limitWake === undefined

  /** Lets go of a thread. The server may then unload it once the person's own clients have gone; its record stays on disk. */
  const letGo = async (threadId: string, joined: Joined): Promise<void> => {
    if (ready.get(threadId) !== joined || link === undefined) return
    ready.delete(threadId)
    joining.delete(threadId)
    released.add(threadId)
    try {
      const made = await link
      await made.peer.request('thread/unsubscribe', { threadId }, requestMs)
      log(`${NAME}: session ${threadId} has been quiet for ${Math.round(letGoMs / 1000)} seconds, so the tool let go of it; it joins again when the session goes on`)
    } catch (error) {
      log(`${NAME}: ${short(error)}`)
    }
  }

  /** Looks at a thread after anything happened in it: when it is at rest, a timer starts that lets go of it if it stays so. */
  const look = (threadId: string, joined: Joined): void => {
    joined.rest += 1
    const mine = joined.rest
    if (letGoMs <= 0 || ready.get(threadId) !== joined || !isAtRest(joined)) return
    after(letGoMs, () => {
      if (ready.get(threadId) !== joined || joined.rest !== mine) return
      void joined.follower.inOrder(async () => {
        if (joined.rest === mine && isAtRest(joined)) await letGo(threadId, joined)
      })
    })
  }

  const wire = (made: Link): void => {
    made.peer.onNotification((method, params) => {
      if (!isObject(params)) return
      if (method === 'account/rateLimits/updated') {
        // A sparse update: the next look reads the whole snapshot again.
        for (const joined of ready.values()) joined.follower.limitsChanged()
        return
      }
      const threadId = text(params.threadId) ?? ''
      const status = method === 'thread/status/changed' && isObject(params.status) ? text(params.status.type) : undefined
      if (method === 'thread/closed' || status === 'notLoaded') {
        // The server has unloaded the session: there is nothing left to follow, and nothing to come back to.
        released.delete(threadId)
        ready.delete(threadId)
        joining.delete(threadId)
        return
      }
      if (status === 'active' && released.has(threadId)) {
        // A session this program let go of goes on: it is joined again, as at its first call.
        void joinedTo(threadId).then(
          () => log(`${NAME}: session ${threadId} goes on, so the tool joined it again`),
          (error: unknown) => {
            if (!(error instanceof NotHere) && !(error instanceof NotSaved)) log(`${NAME}: ${short(error)}`)
          },
        )
        return
      }
      const joined = ready.get(threadId)
      if (joined === undefined) return
      void joined.follower
        .inOrder(() => joined.follower.take(method, params))
        .then(() => look(threadId, joined))
        .catch((error: unknown) => log(`${NAME}: ${short(error)}`))
    })
    // An approval, or any other question to the person, is never answered from here: not with a yes, not with a no.
    made.peer.onRequest(() => new Promise<never>(() => undefined))
  }

  const linked = (): Promise<Link> => {
    if (link !== undefined) return link
    const opening = options.connect().then(made => {
      wire(made)
      // A server that goes away takes its threads with it; the next call starts again from the kept records.
      void made.peer.closed.then(() => {
        if (link !== opening) return
        link = undefined
        joining.clear()
        ready.clear()
        released.clear()
        log(`${NAME}: the connection to the Codex server closed`)
      })
      return made
    })
    link = opening
    opening.catch(() => {
      if (link === opening) link = undefined
    })
    return opening
  }

  const isLoaded = async (made: Link, threadId: string): Promise<boolean> => {
    let cursor: string | undefined
    for (let page = 0; page < 100; page += 1) {
      const out = await made.peer.request('thread/loaded/list', cursor === undefined ? {} : { cursor }, requestMs)
      if (!isObject(out)) return false
      if (Array.isArray(out.data) && out.data.includes(threadId)) return true
      cursor = text(out.nextCursor)
      if (cursor === undefined) return false
    }
    return false
  }

  const join = async (threadId: string): Promise<Joined> => {
    released.delete(threadId)
    const made = await linked()
    if (!(await isLoaded(made, threadId))) throw new NotHere()
    const follower = createFollower({
      peer: made.peer,
      setup,
      isGuest: true,
      stateDir: options.stateDir,
      now: options.now,
      after: options.after,
      compactTimeoutMs: options.compactTimeoutMs,
      afterReadingMs: options.afterReadingMs,
      requestTimeoutMs: options.requestTimeoutMs,
      log,
      // The core changed by a timer of its own, with no news from the thread: the thread may be at rest now.
      status: () => {
        const known = ready.get(threadId)
        if (known !== undefined && known.follower === follower) look(threadId, known)
      },
    })
    await follower.open(threadId)
    const joined: Joined = { follower, isSubagent: false, rest: 0 }
    // Ready before the join is asked for: the thread's events may arrive ahead of the answer.
    ready.set(threadId, joined)
    try {
      const out = await made.peer.request('thread/resume', { threadId, excludeTurns: true }, requestMs)
      const thread = isObject(out) && isObject(out.thread) ? out.thread : {}
      joined.isSubagent = typeof thread.parentThreadId === 'string'
      if (isObject(thread.status)) await follower.inOrder(() => follower.take('thread/status/changed', { status: thread.status }))
      const path = text(thread.path)
      if (path !== undefined && path !== '') {
        try {
          const seen = readingFromRecord(await (options.readTail ?? tailOf)(path))
          if (seen !== undefined) await follower.inOrder(() => follower.seed(seen))
        } catch {
          // The record could not be read: the size is known after the model's next request.
        }
      }
    } catch (error) {
      ready.delete(threadId)
      throw hasNoRecord(error) ? new NotSaved() : error
    }
    return joined
  }

  const joinedTo = (threadId: string): Promise<Joined> => {
    const known = joining.get(threadId)
    if (known !== undefined) return known
    const fresh = join(threadId)
    joining.set(threadId, fresh)
    fresh.catch(() => {
      if (joining.get(threadId) === fresh) joining.delete(threadId)
    })
    return fresh
  }

  const onCall = async (params: unknown): Promise<unknown> => {
    const reply = (ok: boolean, line: string) => ({ content: [{ type: 'text', text: line }], isError: !ok })
    if (!isObject(params) || params.name !== NAME) return reply(false, words.noTool(isObject(params) ? String(params.name) : ''))
    const { threadId, turnId } = callerOf(params)
    if (threadId === undefined) return reply(false, words.noThread)
    let joined: Joined
    try {
      joined = await joinedTo(threadId)
    } catch (error) {
      if (error instanceof NotHere) return reply(false, words.notHere)
      if (error instanceof NotSaved) return reply(false, words.notSaved)
      log(`${NAME}: ${short(error)}`)
      return reply(false, words.noServer(short(error)))
    }
    let input = params.arguments
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input) as unknown
      } catch {
        // Left as it is: the core reads anything that is not an object as a "usage" call.
      }
    }
    try {
      const answer = await joined.follower.inOrder(async () => {
        await joined.follower.atTurn(turnId)
        const made = joined.follower.tool()
        if (made === undefined) throw new Error('no tool')
        return made.called(input, joined.isSubagent)
      })
      look(threadId, joined)
      return reply(answer.ok, answer.text)
    } catch (error) {
      log(`${NAME}: ${short(error)}`)
      return reply(false, words.failed)
    }
  }

  mcp.onRequest(async (method, params) => {
    switch (method) {
      case 'initialize': {
        const asked = isObject(params) ? text(params.protocolVersion) : undefined
        return {
          protocolVersion: asked !== undefined && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: NAME, title: 'Adaptive Compaction', version: options.version ?? VERSION },
          instructions: words.instructions,
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: isOff ? [] : [mcpTool(settings)] }
      case 'tools/call':
        return onCall(params)
      default:
        throw new RpcError(-32601, `method not found: ${method}`)
    }
  })

  if (problems.length > 0) log(texts.logProblems(problems))

  return {
    problems,
    closed: mcp.closed,
    follower: threadId => ready.get(threadId)?.follower,
    stop: () => {
      void link?.then(made => made.close()).catch(() => undefined)
    },
  }
}

// ---- the program ----

export type ServerFlags = {
  readonly codex: string
  readonly sock?: string
  readonly stateDir: string
  readonly settingsFile: string
  readonly settings: Readonly<Record<string, unknown>>
}

/**
 * The program's flags, with the environment behind them: a plugin's files are the same for everyone, so
 * what one person changes comes from the environment or from a settings file in their own home folder.
 */
export const serverFlagsFrom = (args: readonly string[], env: Readonly<Record<string, string | undefined>>, home: string): ServerFlags => {
  const settings: Record<string, unknown> = {}
  const named: Record<string, string> = {}
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '--set') {
      const pair = args[(index += 1)] ?? ''
      const at = pair.indexOf('=')
      if (at <= 0) throw new Error(`--set takes name=value, not "${pair}"`)
      settings[pair.slice(0, at)] = valueOf(pair.slice(at + 1))
    } else if (['--codex', '--sock', '--state-dir', '--settings'].includes(arg)) {
      const value = args[(index += 1)]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      named[arg.slice(2)] = value
    } else throw new Error(`unknown flag "${arg}"`)
  }
  const pick = (flag: string, name: string): string | undefined => {
    const value = named[flag] ?? env[name]
    return value === undefined || value === '' ? undefined : value
  }
  const base = join(home, `.${NAME}`)
  return {
    codex: pick('codex', 'ADACOMPACT_CODEX_BIN') ?? 'codex',
    sock: pick('sock', 'ADACOMPACT_CODEX_SOCK'),
    stateDir: pick('state-dir', 'ADACOMPACT_STATE_DIR') ?? join(base, 'codex'),
    settingsFile: pick('settings', 'ADACOMPACT_SETTINGS') ?? join(base, 'settings.json'),
    settings,
  }
}

/** The settings file's content with the flags' settings over it. A file that is missing gives none; one that cannot be read is named. */
export const settingsOf = (flags: ServerFlags, read: (file: string) => string, log: (line: string) => void): Record<string, unknown> => {
  let fromFile: Record<string, unknown> = {}
  let raw: string | undefined
  try {
    raw = read(flags.settingsFile)
  } catch {
    // No settings file: the defaults stand.
  }
  if (raw !== undefined) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (isObject(parsed) && !Array.isArray(parsed)) fromFile = parsed
      else log(`${NAME}: ${flags.settingsFile} is not a JSON object; the defaults stand`)
    } catch {
      log(`${NAME}: ${flags.settingsFile} is not valid JSON; the defaults stand`)
    }
  }
  return { ...fromFile, ...flags.settings }
}

const main = async (): Promise<void> => {
  const log = (line: string): void => void process.stderr.write(`${line}\n`)
  const flags = serverFlagsFrom(process.argv.slice(2), process.env, homedir())
  const server = createServer({
    input: process.stdin,
    output: process.stdout,
    connect: () => openLink({ codex: flags.codex, sock: flags.sock }),
    settings: settingsOf(flags, file => readFileSync(file, 'utf8'), log),
    stateDir: flags.stateDir,
    log,
  })
  await server.closed
  server.stop()
  // Timers of a wait in force would keep the program alive after Codex has let it go.
  setTimeout(() => process.exit(0), 200)
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${NAME}: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
