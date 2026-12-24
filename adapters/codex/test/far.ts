import { PassThrough } from 'node:stream'

import { acceptFor } from '../src/ws'

/*
 * The server's end of a WebSocket, played by hand on a pair of byte streams, frame by frame, as RFC 6455
 * writes them. The tests of the socket use it in memory; the stand-in program for Codex's proxy uses it on
 * its standard streams.
 */

/** One frame as a server sends it: not masked. */
export const fromServer = (opcode: number, payload: Buffer | string, isLast = true): Buffer => {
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

export type Seen = { readonly opcode: number; readonly isMasked: boolean; readonly text: string }

/** The far end: it reads the handshake and every frame the client writes, and writes what the test tells it to. */
export class FarEnd {
  readonly toServer = new PassThrough()
  readonly toClient = new PassThrough()
  head = ''
  readonly frames: Seen[] = []
  private buffer: Buffer = Buffer.alloc(0)

  constructor(
    private readonly answer: (key: string) => string | undefined = key => `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${acceptFor(key)}\r\n\r\n`,
    /** Told of each frame as it is read; the stand-in program passes the text frames on. */
    private readonly heard: (frame: Seen) => void = () => undefined,
  ) {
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
      const seen: Seen = { opcode: first & 0x0f, isMasked, text: body.toString('utf8') }
      this.frames.push(seen)
      this.heard(seen)
    }
  }

  send(bytes: Buffer): void {
    this.toClient.write(bytes)
  }

  texts(): string[] {
    return this.frames.filter(one => one.opcode === 1).map(one => one.text)
  }
}
