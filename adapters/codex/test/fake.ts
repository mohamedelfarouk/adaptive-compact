import { PassThrough } from 'node:stream'

import { createDriver, type Driver, type DriverOptions } from '../src/adapter'
import type { Link } from '../src/link'
import { createPeer } from '../src/rpc'
import { createServer, type Server, type ServerOptions } from '../src/server'

/*
 * A scripted stand-in for `codex app-server` on streams in memory. It answers the driver's requests with
 * fixed results, and the test sends the notifications and the server's own requests by hand, in the order
 * the real server would. Its clock and timers are the test's: nothing here sleeps.
 */

export const T0 = Date.UTC(2026, 11, 24, 1, 0, 0)
export const THREAD = 'thread-1'

type Sent = { readonly id?: number | string; readonly method: string; readonly params: Record<string, unknown> }
/** silent: the server takes the request and does not answer it yet; the test answers by hand with answer(). */
type Answer = { readonly result?: unknown; readonly error?: { readonly code: number; readonly message: string }; readonly silent?: boolean }

/** Let the streams, the driver's order of events and the core's line all run dry. */
export const tick = async (): Promise<void> => {
  for (let round = 0; round < 12; round += 1) await new Promise<void>(resolve => setImmediate(resolve))
}

export class FakeServer {
  readonly toServer = new PassThrough()
  readonly toClient = new PassThrough()
  readonly received: Sent[] = []
  /** Answers by method; anything not named gets an empty result. */
  readonly answers: Record<string, (params: Record<string, unknown>) => Answer> = {
    initialize: () => ({ result: { userAgent: 'fake', codexHome: 'home', platformFamily: 'unix', platformOs: 'linux' } }),
    'thread/start': () => ({ result: { thread: { id: THREAD } } }),
    'turn/start': () => ({ result: { turn: { id: 'pending' } } }),
    'account/rateLimits/read': () => ({ result: { rateLimits: { limitId: 'codex', primary: null, secondary: null } } }),
    'thread/loaded/list': () => ({ result: { data: this.loaded, nextCursor: null } }),
    'thread/resume': params => ({
      result: {
        thread: {
          id: params.threadId,
          parentThreadId: this.parents[String(params.threadId)] ?? null,
          status: { type: 'active', activeFlags: [] },
          path: this.paths[String(params.threadId)] ?? null,
        },
      },
    }),
  }
  /** What a guest finds: the threads this server holds, which of them are a helper agent's, and where their records are. */
  loaded: string[] = [THREAD]
  readonly parents: Record<string, string> = {}
  readonly paths: Record<string, string> = {}
  private items = 0
  private callId = 1000
  private calls = new Map<number, (answer: unknown) => void>()

  constructor() {
    let buffer = ''
    this.toServer.setEncoding('utf8')
    this.toServer.on('data', (chunk: string) => {
      buffer += chunk
      let end = buffer.indexOf('\n')
      while (end >= 0) {
        this.take(JSON.parse(buffer.slice(0, end)) as Record<string, unknown>)
        buffer = buffer.slice(end + 1)
        end = buffer.indexOf('\n')
      }
    })
  }

  private take(message: Record<string, unknown>): void {
    if (typeof message.method !== 'string') {
      const resolve = this.calls.get(Number(message.id))
      this.calls.delete(Number(message.id))
      resolve?.(message.error ?? message.result)
      return
    }
    const params = (message.params ?? {}) as Record<string, unknown>
    const id = message.id as number | string | undefined
    this.received.push({ ...(id === undefined ? {} : { id }), method: message.method, params })
    if (id === undefined) return
    const answer = this.answers[message.method]?.(params) ?? { result: {} }
    if (answer.silent === true) return
    this.write({ id, ...answer })
  }

  /** Answer by hand the last request of a method that was taken silently. */
  answer(method: string, result: unknown): void {
    const last = this.sent(method).at(-1)
    if (last?.id !== undefined) this.write({ id: last.id, result })
  }

  private write(message: Record<string, unknown>): void {
    this.toClient.write(`${JSON.stringify(message)}\n`)
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.write({ method, params, emittedAtMs: T0 })
  }

  /** The server's own request; resolves with the driver's answer. */
  call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = (this.callId += 1)
    return new Promise(resolve => {
      this.calls.set(id, resolve)
      this.write({ id, method, params })
    })
  }

  sent(method: string): Sent[] {
    return this.received.filter(message => message.method === method)
  }

  /** The text of each turn/start the driver sent. */
  turnTexts(): string[] {
    return this.sent('turn/start').map(message => {
      const input = message.params.input as { text: string }[]
      return input[0]?.text ?? ''
    })
  }

  /** The text of each line injected into the thread. */
  injected(): string[] {
    return this.sent('thread/inject_items').map(message => {
      const items = message.params.items as { content: { text: string }[] }[]
      return items[0]?.content[0]?.text ?? ''
    })
  }

  /** The role each injected line was given. */
  injectedRoles(): string[] {
    return this.sent('thread/inject_items').map(message => (message.params.items as { role: string }[])[0]?.role ?? '')
  }

  // ---- what the real server says, in its own words ----

  turnStarted(id: string, thread = THREAD): void {
    this.notify('turn/started', { threadId: thread, turn: { id, status: 'inProgress', items: [], error: null } })
  }

  turnCompleted(id: string, status = 'completed', error: string | null = null, thread = THREAD): void {
    this.notify('turn/completed', { threadId: thread, turn: { id, status, items: [], error: error === null ? null : { message: error } } })
  }

  usage(tokens: number, turnId: string, window = 400000, thread = THREAD): void {
    const breakdown = { totalTokens: tokens, inputTokens: tokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
    this.notify('thread/tokenUsage/updated', { threadId: thread, turnId, tokenUsage: { total: breakdown, last: breakdown, modelContextWindow: window } })
  }

  compactionItem(phase: 'started' | 'completed', turnId: string, thread = THREAD): void {
    this.notify(`item/${phase}`, { threadId: thread, turnId, item: { type: 'contextCompaction', id: 'item-c' }, completedAtMs: T0, startedAtMs: T0 })
  }

  /** A message of the conversation as every client of the thread sees it: started, then completed. */
  userMessage(turnId: string, text: string, clientId: string | null = null, thread = THREAD): void {
    const item = { type: 'userMessage', id: `user-${(this.items += 1)}`, clientId, content: [{ type: 'text', text, text_elements: [] }] }
    this.notify('item/started', { threadId: thread, turnId, item, startedAtMs: T0 })
    this.notify('item/completed', { threadId: thread, turnId, item, completedAtMs: T0 })
  }

  /** Any other item's start, by its type. */
  itemStarted(turnId: string, type: string, thread = THREAD): void {
    this.notify('item/started', { threadId: thread, turnId, item: { type, id: `item-${(this.items += 1)}` }, startedAtMs: T0 })
  }

  status(type: 'active' | 'idle', thread = THREAD): void {
    this.notify('thread/status/changed', { threadId: thread, status: type === 'active' ? { type, activeFlags: [] } : { type } })
  }

  /** A person's turn as the real server reports it to a client that joined: active, started, the message. */
  personTurn(id: string, text: string, thread = THREAD): void {
    this.status('active', thread)
    this.turnStarted(id, thread)
    this.userMessage(id, text, null, thread)
  }

  /** The turn's end as the real server reports it: idle first, then completed. */
  turnDone(id: string, status = 'completed', thread = THREAD): void {
    this.status('idle', thread)
    this.turnCompleted(id, status, null, thread)
  }

  /** The mark the tool put on the turn/start it sent, by its place in the order sent. */
  markOf(index: number): string | null {
    const mark = this.sent('turn/start')[index]?.params.clientUserMessageId
    return typeof mark === 'string' ? mark : null
  }

  toolCall(turnId: string, args: unknown): Promise<unknown> {
    return this.call('item/tool/call', { threadId: THREAD, turnId, callId: 'call-1', namespace: null, tool: 'adacompact', arguments: args })
  }
}

export class Clock {
  now = T0
  private timers: { due: number; run: () => void }[] = []
  readonly after = (ms: number, run: () => void): void => {
    this.timers.push({ due: this.now + ms, run })
  }

  /** Move the clock on and run every timer that falls due, in order. */
  async pass(ms: number): Promise<void> {
    const end = this.now + ms
    while (true) {
      this.timers.sort((a, b) => a.due - b.due)
      const next = this.timers[0]
      if (next === undefined || next.due > end) break
      this.timers.shift()
      this.now = next.due
      next.run()
      await tick()
    }
    this.now = end
    await tick()
  }
}

/** A driver on a fresh fake server, started and ready. Settings default to no heads-up lines, so a test sees only its own lines. */
export const started = async (more: Partial<DriverOptions> = {}): Promise<{ server: FakeServer; clock: Clock; driver: Driver }> => {
  const server = new FakeServer()
  const clock = new Clock()
  const peer = createPeer(server.toClient, server.toServer, { timer: () => () => undefined })
  const driver = createDriver({ peer, now: () => clock.now, after: clock.after, settings: { headsUp: false }, ...more })
  await driver.start()
  await tick()
  return { server, clock, driver }
}

// ---- the plugin: Codex as the caller of a tool server ----

type McpAnswer = { readonly result?: Record<string, unknown>; readonly error?: { readonly code: number; readonly message: string } }

/** Codex's side of the Model Context Protocol on streams in memory: it sends requests and collects the answers. */
export class FakeCodex {
  readonly toPlugin = new PassThrough()
  readonly fromPlugin = new PassThrough()
  /** Every line the plugin wrote, whole. */
  readonly lines: Record<string, unknown>[] = []
  private id = 0
  private waiting = new Map<number, (answer: McpAnswer) => void>()

  constructor() {
    let buffer = ''
    this.fromPlugin.setEncoding('utf8')
    this.fromPlugin.on('data', (chunk: string) => {
      buffer += chunk
      let end = buffer.indexOf('\n')
      while (end >= 0) {
        const message = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>
        buffer = buffer.slice(end + 1)
        end = buffer.indexOf('\n')
        this.lines.push(message)
        const resolve = this.waiting.get(Number(message.id))
        this.waiting.delete(Number(message.id))
        resolve?.(message as McpAnswer)
      }
    })
  }

  request(method: string, params?: Record<string, unknown>): Promise<McpAnswer> {
    const id = (this.id += 1)
    return new Promise(resolve => {
      this.waiting.set(id, resolve)
      this.toPlugin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`)
    })
  }

  /** A call of the tool as Codex 0.177.4 sends it: the conversation and the turn in the call's "_meta". */
  call(args: unknown, turnId = 'turn-1', thread: string | null = THREAD): Promise<McpAnswer> {
    const meta =
      thread === null
        ? { progressToken: 1 }
        : { threadId: thread, sessionId: thread, 'x-codex-turn-metadata': { thread_id: thread, session_id: thread, turn_id: turnId }, progressToken: 1 }
    return this.request('tools/call', { _meta: meta, name: 'adacompact', arguments: args })
  }
}

/** The text and the error flag of a tool call's answer. */
export const said = (answer: { readonly result?: Record<string, unknown> }): { text: string; isError: boolean } => {
  const content = (answer.result?.content ?? []) as { text?: string }[]
  return { text: content[0]?.text ?? '', isError: answer.result?.isError === true }
}

export type Plugin = { server: FakeServer; clock: Clock; codex: FakeCodex; plugin: Server; links: { opened: number; closed: number } }

/** The plugin's server between a fake Codex and a fake app server. Settings default to no heads-up lines. */
export const plugged = (more: Partial<ServerOptions> = {}, servers: FakeServer[] = [new FakeServer()]): Plugin => {
  const clock = new Clock()
  const codex = new FakeCodex()
  const links = { opened: 0, closed: 0 }
  const connect = async (): Promise<Link> => {
    const server = servers[Math.min(links.opened, servers.length - 1)] as FakeServer
    links.opened += 1
    const peer = createPeer(server.toClient, server.toServer, { timer: () => () => undefined })
    return { peer, server: {}, close: () => void (links.closed += 1) }
  }
  const plugin = createServer({
    input: codex.toPlugin,
    output: codex.fromPlugin,
    connect,
    now: () => clock.now,
    after: clock.after,
    settings: { headsUp: false },
    readTail: async () => '',
    ...more,
  })
  return { server: servers[0] as FakeServer, clock, codex, plugin, links }
}
