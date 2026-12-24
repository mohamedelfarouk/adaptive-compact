import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { openLink, proxyArgs, type Child } from '../src/link'
import { readingFromRecord, tailOf } from '../src/record'
import { acceptFor, frame, openSocket } from '../src/ws'
import { tick } from './fake'

/*
 * The way into a running app server, piece by piece: the WebSocket on a pair of byte streams, the link
 * that runs Codex's proxy under it, and the reader of a session's record. The other end of the socket is
 * played here by hand, frame by frame, as RFC 6455 writes them.
 */

/** One frame as a server sends it: not masked. */
const fromServer = (opcode: number, payload: Buffer | string, isLast = true): Buffer => {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
  const head = Buffer.alloc(body.length < 126 ? 2 : body.length < 65536 ? 4 : 10)
  head[0] = (isLast ? 0x80 : 0) | opcode
  if (body.length < 126) head[1] = body.length
  else if (body.length < 65536) {
    head[1] = 126
    head.writeUInt16BE(body.length, 2)
  } else {
    head[1] = 127
    head.writeBigUInt64BE(BigInt(body.length), 2)
  }
  return Buffer.concat([head, body])
}

type Seen = { readonly opcode: number; readonly isMasked: boolean; readonly text: string }

/** The far end: it reads the handshake and every frame the client writes, and writes what the test tells it to. */
class FarEnd {
  readonly toServer = new PassThrough()
  readonly toClient = new PassThrough()
  head = ''
  readonly frames: Seen[] = []
  private buffer: Buffer = Buffer.alloc(0)

  constructor(private readonly answer: (key: string) => string | undefined = key => `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${acceptFor(key)}\r\n\r\n`) {
    this.toServer.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.read()
    })
  }

  private read(): void {
    if (this.head === '') {
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      this.head = this.buffer.subarray(0, end).toString('latin1')
      this.buffer = this.buffer.subarray(end + 4)
      const key = /sec-websocket-key: (.+)/i.exec(this.head)?.[1]?.trim() ?? ''
      const out = this.answer(key)
      if (out !== undefined) this.toClient.write(out)
    }
    while (this.buffer.length >= 2) {
      const first = this.buffer[0] ?? 0
      const second = this.buffer[1] ?? 0
      let length = second & 0x7f
      let at = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        at = 10
      }
      const isMasked = (second & 0x80) !== 0
      const mask = isMasked ? this.buffer.subarray(at, at + 4) : Buffer.alloc(4)
      if (isMasked) at += 4
      if (this.buffer.length < at + length) return
      const body = Buffer.from(this.buffer.subarray(at, at + length).map((byte, index) => byte ^ (mask[index % 4] ?? 0)))
      this.buffer = this.buffer.subarray(at + length)
      this.frames.push({ opcode: first & 0x0f, isMasked, text: body.toString('utf8') })
    }
  }

  send(bytes: Buffer): void {
    this.toClient.write(bytes)
  }

  texts(): string[] {
    return this.frames.filter(one => one.opcode === 1).map(one => one.text)
  }
}

const linesOf = (lines: NodeJS.ReadableStream): string[] => {
  const out: string[] = []
  let buffer = ''
  lines.setEncoding('utf8')
  lines.on('data', (chunk: string) => {
    buffer += chunk
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      out.push(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\n')
    }
  })
  return out
}

const noTimer = (): (() => void) => () => undefined

test('the handshake key and its answer are the ones of the standard', () => {
  // The example of RFC 6455, section 1.3.
  assert.equal(acceptFor('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
})

test('the socket opens with a version 13 upgrade and then carries messages both ways', async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  assert.match(far.head, /^GET \/ HTTP\/1\.1\r\n/)
  assert.match(far.head, /Upgrade: websocket/)
  assert.match(far.head, /Sec-WebSocket-Version: 13/)
  const got = linesOf(socket.lines)
  far.send(fromServer(1, '{"id":1,"result":{}}'))
  socket.send.write('{"id":2,"method":"x"}\n')
  await tick()
  assert.deepEqual(got, ['{"id":1,"result":{}}'])
  assert.deepEqual(far.frames, [{ opcode: 1, isMasked: true, text: '{"id":2,"method":"x"}' }])
})

test('what a client sends is masked, at every length form, and a line split over two writes is one message', async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  const sizes = [1, 125, 126, 65535, 65536, 70000]
  for (const size of sizes) socket.send.write(`${'x'.repeat(size)}\n`)
  socket.send.write('{"half":')
  socket.send.write('true}\n\n')
  await tick()
  assert.deepEqual(far.texts().map(text => text.length), [...sizes, '{"half":true}'.length])
  assert.ok(far.frames.every(one => one.isMasked))
  assert.equal(far.texts().at(-1), '{"half":true}')
})

test('the mask is applied byte by byte', () => {
  const out = frame(1, Buffer.from('abcd'), Buffer.from([1, 2, 3, 4]))
  assert.deepEqual([...out], [0x81, 0x84, 1, 2, 3, 4, 0x61 ^ 1, 0x62 ^ 2, 0x63 ^ 3, 0x64 ^ 4])
})

test('a message in parts arrives as one line, long messages arrive whole, and a line break inside becomes a space', async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  const got = linesOf(socket.lines)
  far.send(fromServer(1, '{"a":', false))
  far.send(fromServer(0, '1,', false))
  far.send(fromServer(0, '"b":2}'))
  far.send(fromServer(1, `{"long":"${'y'.repeat(70000)}"}`))
  far.send(fromServer(1, '{\n  "pretty": true\r\n}'))
  await tick()
  assert.equal(got[0], '{"a":1,"b":2}')
  assert.equal(got[1]?.length, 70000 + '{"long":""}'.length)
  assert.equal(got[2], '{   "pretty": true }')
})

test('frames that come in pieces, or several in one piece, are read the same', async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  const got = linesOf(socket.lines)
  const both = Buffer.concat([fromServer(1, '{"n":1}'), fromServer(1, `{"n":"${'z'.repeat(300)}"}`), fromServer(1, '{"n":3}')])
  for (const byte of both.subarray(0, 40)) far.send(Buffer.from([byte]))
  far.send(both.subarray(40))
  await tick()
  assert.deepEqual(got.map(line => line.length), ['{"n":1}'.length, 300 + '{"n":""}'.length, '{"n":3}'.length])
})

test('a ping is answered with a pong of the same bytes, and a pong is passed over', async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  const got = linesOf(socket.lines)
  far.send(fromServer(9, 'are you there'))
  far.send(fromServer(10, 'nobody asked'))
  far.send(fromServer(1, '{"after":true}'))
  await tick()
  assert.deepEqual(far.frames, [{ opcode: 10, isMasked: true, text: 'are you there' }])
  assert.deepEqual(got, ['{"after":true}'])
})

test("the server's close ends the lines, and this side's close says so to the server", async () => {
  const far = new FarEnd()
  const socket = await openSocket(far.toClient, far.toServer, { timer: noTimer })
  let ended = false
  socket.lines.on('end', () => {
    ended = true
  })
  socket.lines.resume()
  far.send(fromServer(8, ''))
  await tick()
  assert.equal(ended, true)

  const other = new FarEnd()
  const mine = await openSocket(other.toClient, other.toServer, { timer: noTimer })
  mine.close()
  await tick()
  assert.deepEqual(other.frames.map(one => one.opcode), [8])
})

test('a handshake that is not accepted is refused with the server\'s own first line', async () => {
  const wrongKey = new FarEnd(() => 'HTTP/1.1 101 Switching Protocols\r\nsec-websocket-accept: bm90IHRoZSByaWdodCBvbmU=\r\n\r\n')
  await assert.rejects(openSocket(wrongKey.toClient, wrongKey.toServer, { timer: noTimer }), /refused the handshake: HTTP\/1\.1 101/)
  const notFound = new FarEnd(() => 'HTTP/1.1 404 Not Found\r\n\r\n')
  await assert.rejects(openSocket(notFound.toClient, notFound.toServer, { timer: noTimer }), /refused the handshake: HTTP\/1\.1 404 Not Found/)
})

test('a server that never answers the handshake is given up on, and a stream that closes first says so', async () => {
  const silent = new FarEnd(() => undefined)
  let fire: () => void = () => undefined
  const waiting = openSocket(silent.toClient, silent.toServer, {
    timer: (_ms, run) => {
      fire = run
      return () => undefined
    },
  })
  await tick()
  fire()
  await assert.rejects(waiting, /did not answer the handshake/)

  const gone = new FarEnd(() => undefined)
  const closing = openSocket(gone.toClient, gone.toServer, { timer: noTimer })
  gone.toClient.end()
  await assert.rejects(closing, /the stream closed/)
})

// ---- the link ----

/** A stand-in for the proxy process: its pipes are the far end's streams, and the far end answers `initialize`. */
const proxy = (far: FarEnd): { child: Child; stopped: () => number; exit: () => void; stderr: PassThrough } => {
  let stops = 0
  let onExit: () => void = () => undefined
  const stderr = new PassThrough()
  const child: Child = {
    stdin: far.toServer,
    stdout: far.toClient,
    stderr,
    stop: () => {
      stops += 1
    },
    onExit: run => {
      onExit = run
    },
  }
  return { child, stopped: () => stops, exit: () => onExit(), stderr }
}

/** Answers each request the far end has not answered yet. */
const answering = (far: FarEnd, result: (method: string) => unknown): (() => void) => {
  let done = 0
  return () => {
    for (const text of far.texts().slice(done)) {
      done += 1
      const message = JSON.parse(text) as { id?: number; method: string }
      if (message.id !== undefined) far.send(fromServer(1, JSON.stringify({ id: message.id, result: result(message.method) })))
    }
  }
}

test('the proxy is asked for the shared server, or for the socket that was named', () => {
  assert.deepEqual(proxyArgs(undefined), ['app-server', 'proxy'])
  assert.deepEqual(proxyArgs(''), ['app-server', 'proxy'])
  assert.deepEqual(proxyArgs('/run/x.sock'), ['app-server', 'proxy', '--sock', '/run/x.sock'])
})

test('the link starts the proxy, opens the socket, initializes with the experimental API and says "initialized"', async () => {
  const far = new FarEnd()
  const made = proxy(far)
  const started: { command: string; args: readonly string[] }[] = []
  const answer = answering(far, () => ({ userAgent: 'far', codexHome: 'home' }))
  const pump = setInterval(answer, 1)
  try {
    const link = await openLink({
      codex: 'codex-here',
      sock: 'a.sock',
      start: (command, args) => {
        started.push({ command, args })
        return made.child
      },
    })
    await tick()
    assert.deepEqual(started, [{ command: 'codex-here', args: ['app-server', 'proxy', '--sock', 'a.sock'] }])
    assert.deepEqual(link.server, { userAgent: 'far', codexHome: 'home' })
    const sent = far.texts().map(text => JSON.parse(text) as { method: string; params?: { capabilities?: { experimentalApi?: boolean } } })
    assert.deepEqual(sent.map(message => message.method), ['initialize', 'initialized'])
    assert.equal(sent[0]?.params?.capabilities?.experimentalApi, true)
    // The same peer then carries the requests of the thread.
    const loaded = await link.peer.request('thread/loaded/list', {})
    assert.deepEqual(loaded, { userAgent: 'far', codexHome: 'home' })
    link.close()
    assert.equal(made.stopped(), 1)
  } finally {
    clearInterval(pump)
  }
})

test('a proxy that cannot reach a server fails the link with its own last words, and is stopped', async () => {
  const far = new FarEnd(() => undefined)
  const made = proxy(far)
  const opening = openLink({ start: () => made.child })
  made.stderr.write('warning: something else\nError: no app-server control socket found\n')
  await tick()
  far.toClient.end()
  await assert.rejects(opening, /the stream closed \(Error: no app-server control socket found\)/)
  assert.equal(made.stopped(), 1)
})

test('when the proxy exits the peer closes, so the plugin knows the server is gone', async () => {
  const far = new FarEnd()
  const made = proxy(far)
  const answer = answering(far, () => ({}))
  const pump = setInterval(answer, 1)
  try {
    const link = await openLink({ start: () => made.child })
    assert.equal(link.peer.isClosed(), false)
    made.exit()
    await link.peer.closed
    assert.equal(link.peer.isClosed(), true)
  } finally {
    clearInterval(pump)
  }
})

// ---- the record ----

const sizeRow = (tokens: unknown, window?: number): string =>
  JSON.stringify({ timestamp: 't', type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens }, ...(window === undefined ? {} : { model_context_window: window }) } } })

test('the size now is the last size line of the record', () => {
  const record = [sizeRow(1000, 258400), '{"type":"response_item","payload":{"type":"message"}}', sizeRow(13819, 258400), '{"type":"event_msg","payload":{"type":"task_complete"}}', ''].join('\n')
  assert.deepEqual(readingFromRecord(record), { tokens: 13819, window: 258400 })
  assert.deepEqual(readingFromRecord(sizeRow(500)), { tokens: 500 })
})

test('lines that are cut off, are not size lines, or carry no number are passed over', () => {
  assert.equal(readingFromRecord(''), undefined)
  assert.equal(readingFromRecord('{"type":"response_item","payload":{"type":"message","text":"about \\"token_count\\" in words"}}'), undefined)
  assert.equal(readingFromRecord(sizeRow('many')), undefined)
  assert.equal(readingFromRecord(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: null } })), undefined)
  // The end of a file starts in the middle of a line, and the newest line may be half written.
  const cut = `nt":{"type":"token_count","info":{"last_token_usage":{"total_tokens":77}}}}\n${sizeRow(900, 1000)}\n${sizeRow(950, 1000).slice(0, 60)}`
  assert.deepEqual(readingFromRecord(cut), { tokens: 900, window: 1000 })
})

test('only the end of a record is read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'adacompact-record-'))
  try {
    const file = join(dir, 'rollout.jsonl')
    await writeFile(file, `${'x'.repeat(5000)}\n${sizeRow(42, 100)}\n`)
    const tail = await tailOf(file, 200)
    assert.equal(tail.length, 200)
    assert.deepEqual(readingFromRecord(tail), { tokens: 42, window: 100 })
    assert.equal((await tailOf(file)).length, 5000 + 1 + sizeRow(42, 100).length + 1)
    await assert.rejects(tailOf(join(dir, 'missing.jsonl')))
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
