import type { Readable, Writable } from 'node:stream'

/*
 * A JSON-RPC peer over a pair of streams, one JSON message per line. The Codex app server leaves the
 * "jsonrpc" field out; the Model Context Protocol wants it in, so an option adds it. The peer knows no
 * method of either. The streams are given, so the tests can pass streams in memory and the programs the
 * pipes of a child process or their own standard input and output.
 */

/** An error the other side stated in its answer, or one this side states in its own. */
export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message)
    this.name = 'RpcError'
  }
}

/** The stream closed or a wait ran out: the other side never answered. */
export class RpcGone extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RpcGone'
  }
}

export type PeerOptions = {
  /** Called with every line that arrives, before it is read: the driver prints them for evidence. */
  readonly onLine?: (line: string) => void
  /** A timer that can be called off. Default setTimeout. */
  readonly timer?: (ms: number, run: () => void) => () => void
  /** Write "jsonrpc": "2.0" into every message sent. */
  readonly stamped?: boolean
}

export type Peer = {
  /** Send a request; resolves with its result, rejects with RpcError for a stated error and RpcGone otherwise. */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  notify(method: string, params?: unknown): void
  /** One handler for every notification. */
  onNotification(handler: (method: string, params: unknown) => void): void
  /** One handler for the other side's own requests. Its result is the answer; a throw becomes an error answer. */
  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void
  readonly isClosed: () => boolean
  /** Resolves once the input has ended. */
  readonly closed: Promise<void>
}

type Pending = { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void; readonly stop: () => void }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const defaultTimer = (ms: number, run: () => void): (() => void) => {
  const handle = setTimeout(run, ms)
  return () => clearTimeout(handle)
}

export const createPeer = (input: Readable, output: Writable, options: PeerOptions = {}): Peer => {
  const timer = options.timer ?? defaultTimer
  const pending = new Map<number, Pending>()
  let nextId = 1
  let isClosed = false
  let buffer = ''
  let onNotification: (method: string, params: unknown) => void = () => undefined
  let onRequest: (method: string, params: unknown) => Promise<unknown> = async method => {
    throw new RpcError(-32601, `method not handled: ${method}`)
  }
  let markClosed: () => void = () => undefined
  const closed = new Promise<void>(resolve => {
    markClosed = resolve
  })

  const write = (message: Record<string, unknown>): void => {
    if (isClosed) return
    try {
      output.write(`${JSON.stringify(options.stamped === true ? { jsonrpc: '2.0', ...message } : message)}\n`)
    } catch {
      // A broken pipe shows itself as the input closing; nothing more to do here.
    }
  }

  const close = (why: string): void => {
    if (isClosed) return
    isClosed = true
    for (const [id, waiting] of pending) {
      pending.delete(id)
      waiting.stop()
      waiting.reject(new RpcGone(why))
    }
    markClosed()
  }

  const answer = (id: unknown, method: string, params: unknown): void => {
    void (async () => {
      try {
        const result = await onRequest(method, params)
        write({ id, result: result ?? null })
      } catch (error) {
        const code = error instanceof RpcError ? error.code : -32603
        write({ id, error: { code, message: error instanceof Error ? error.message : String(error) } })
      }
    })()
  }

  const take = (line: string): void => {
    options.onLine?.(line)
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      // A line that is not JSON (a stray print of the server) carries nothing for this side.
      return
    }
    if (!isObject(message)) return
    const { id, method } = message
    if (typeof method === 'string') {
      if (id === undefined || id === null) onNotification(method, message.params)
      else answer(id, method, message.params)
      return
    }
    if (typeof id !== 'number') return
    const waiting = pending.get(id)
    if (waiting === undefined) return
    pending.delete(id)
    waiting.stop()
    const { error } = message
    if (isObject(error)) {
      const code = typeof error.code === 'number' ? error.code : -32000
      waiting.reject(new RpcError(code, typeof error.message === 'string' ? error.message : 'error', error.data))
    } else waiting.resolve(message.result)
  }

  input.setEncoding('utf8')
  input.on('data', (chunk: string) => {
    buffer += chunk
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, '')
      buffer = buffer.slice(end + 1)
      if (line.trim() !== '') take(line)
      end = buffer.indexOf('\n')
    }
  })
  input.on('end', () => close('the stream closed'))
  input.on('close', () => close('the stream closed'))
  input.on('error', error => close(`the stream failed: ${error.message}`))
  output.on('error', error => close(`the stream failed: ${error.message}`))

  return {
    request: (method, params, timeoutMs) =>
      new Promise<unknown>((resolve, reject) => {
        if (isClosed) {
          reject(new RpcGone('the stream closed'))
          return
        }
        const id = nextId
        nextId += 1
        const stop =
          timeoutMs === undefined
            ? () => undefined
            : timer(timeoutMs, () => {
                if (!pending.delete(id)) return
                reject(new RpcGone(`no answer to ${method} within ${timeoutMs} ms`))
              })
        pending.set(id, { resolve, reject, stop })
        write(params === undefined ? { id, method } : { id, method, params })
      }),
    notify: (method, params) => {
      write(params === undefined ? { method } : { method, params })
    },
    onNotification: handler => {
      onNotification = handler
    },
    onRequest: handler => {
      onRequest = handler
    },
    isClosed: () => isClosed,
    closed,
  }
}
