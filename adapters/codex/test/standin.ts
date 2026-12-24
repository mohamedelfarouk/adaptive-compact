import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { FakeServer } from './fake'
import { FarEnd, fromServer } from './far'

/*
 * A stand-in for `codex app-server proxy` as a program of its own: the server's end of a WebSocket on its
 * standard streams, with the scripted app server of these tests behind it. A test starts it where the
 * tool would start Codex, so the road through a real child process and real pipes is run on whatever
 * system the tests run on, with no Codex and no account.
 *
 * It lives in one folder, named by STANDIN_DIR:
 *   config.json  what it is: the threads it holds, where their records are, or a sentence to refuse with
 *   seen.jsonl   what it was started with, then every message it was sent and every step it did, one JSON line each
 *   do.jsonl     what the test tells it to say next: { "call": <a method of the scripted server>, "args": [...] }
 */

type Config = { readonly loaded?: string[]; readonly paths?: Record<string, string>; readonly refuse?: string }
type Step = { readonly call: string; readonly args?: unknown[] }

const dir = process.env.STANDIN_DIR ?? ''
if (dir === '') {
  process.stderr.write('standin: STANDIN_DIR is not set\n')
  process.exit(2)
}

const args = process.argv.slice(2)
appendFileSync(join(dir, 'seen.jsonl'), `${JSON.stringify({ pid: process.pid, argv: args })}\n`)

const config = (existsSync(join(dir, 'config.json')) ? JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) : {}) as Config

if (args[0] !== 'app-server' || args[1] !== 'proxy') {
  process.stderr.write(`error: unrecognized subcommand '${args.join(' ')}'\n`)
  process.exit(2)
}
if (config.refuse !== undefined) {
  process.stderr.write(`${config.refuse}\n`)
  process.exit(1)
}

const server = new FakeServer()
if (config.loaded !== undefined) server.loaded = config.loaded
Object.assign(server.paths, config.paths ?? {})

const far = new FarEnd(undefined, frame => {
  if (frame.opcode === 8) process.exit(0)
  if (frame.opcode !== 1) return
  appendFileSync(join(dir, 'seen.jsonl'), `${frame.text}\n`)
  server.toServer.write(`${frame.text}\n`)
})
process.stdin.pipe(far.toServer)
far.toClient.pipe(process.stdout)
process.stdin.on('end', () => process.exit(0))
// The tool went away with its pipe: there is nobody left to speak to.
process.stdout.on('error', () => process.exit(0))

let unsent = ''
server.toClient.setEncoding('utf8')
server.toClient.on('data', (chunk: string) => {
  unsent += chunk
  for (let end = unsent.indexOf('\n'); end >= 0; end = unsent.indexOf('\n')) {
    far.send(fromServer(1, unsent.slice(0, end)))
    unsent = unsent.slice(end + 1)
  }
})

let done = 0
const say = server as unknown as Record<string, ((...given: unknown[]) => void) | undefined>
setInterval(() => {
  if (!existsSync(join(dir, 'do.jsonl'))) return
  // Only whole lines: the test may be in the middle of writing the last one.
  const text = readFileSync(join(dir, 'do.jsonl'), 'utf8')
  const lines = text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(line => line.trim() !== '')
  for (const line of lines.slice(done)) {
    done += 1
    const step = JSON.parse(line) as Step
    say[step.call]?.(...(step.args ?? []))
    appendFileSync(join(dir, 'seen.jsonl'), `${JSON.stringify({ did: step.call })}\n`)
  }
}, 15)
