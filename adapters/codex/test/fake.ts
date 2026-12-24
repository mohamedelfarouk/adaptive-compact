import { PassThrough } from 'node:stream'

import { createDriver, type Driver, type DriverOptions } from '../src/adapter'
import { createPeer } from '../src/rpc'

/*
 * A scripted stand-in for `codex app-server` on streams in memory. It answers the driver's requests with
 * fixed results, and the test sends the notifications and the server's own requests by hand, in the order
 * the real server would. Its clock and timers are the test's: nothing here sleeps.
 */

export const T0 = Date.UTC(2026, 11, 24, 1, 0, 0)
export const THREAD = 'thread-1'

type Sent = { readonly id?: number | string; readonly method: string; readonly params: Record<string, unknown> }
type Answer = { readonly result?: unknown; readonly error?: { readonly code: number; readonly message: string } }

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
  }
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
    this.write({ id, ...answer })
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

  // ---- what the real server says, in its own words ----

  turnStarted(id: string): void {
    this.notify('turn/started', { threadId: THREAD, turn: { id, status: 'inProgress', items: [], error: null } })
  }

  turnCompleted(id: string, status = 'completed', error: string | null = null): void {
    this.notify('turn/completed', { threadId: THREAD, turn: { id, status, items: [], error: error === null ? null : { message: error } } })
  }

  usage(tokens: number, turnId: string, window = 400000): void {
    const breakdown = { totalTokens: tokens, inputTokens: tokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
    this.notify('thread/tokenUsage/updated', { threadId: THREAD, turnId, tokenUsage: { total: breakdown, last: breakdown, modelContextWindow: window } })
  }

  compactionItem(phase: 'started' | 'completed', turnId: string): void {
    this.notify(`item/${phase}`, { threadId: THREAD, turnId, item: { type: 'contextCompaction', id: 'item-c' }, completedAtMs: T0, startedAtMs: T0 })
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
