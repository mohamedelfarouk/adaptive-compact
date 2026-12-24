import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { THREAD } from './fake'

/*
 * The road the other tests of the plugin replace with a stand-in: the tool server as a program of its own,
 * which starts Codex's proxy as a child process and speaks to it through real pipes. Here the proxy is the
 * stand-in program (standin.ts), started the way a person's system starts Codex: on Windows through a .cmd
 * file, which only a shell can start, elsewhere through a file with its start line. Every path has a space
 * in it, as a home folder with a first and a last name has.
 *
 * It is the one part of the plugin that differs from system to system, and no Codex and no account is
 * needed for it, so these tests say on which systems that part works.
 */

const isWin = process.platform === 'win32'
const NOTE = 'state in NOTES.md; next: run the tests'

type Answer = { readonly result?: Record<string, unknown>; readonly error?: { readonly code: number; readonly message: string } }
type Seen = { readonly pid?: number; readonly argv?: string[]; readonly did?: string; readonly id?: number; readonly method?: string; readonly params?: Record<string, unknown> }

/** A folder for one test, with a file that starts the stand-in where the tool expects Codex. */
const world = (config: Record<string, unknown>, settings: Record<string, unknown> = { headsUp: false, settleSeconds: 0 }) => {
  const dir = mkdtempSync(join(tmpdir(), 'adacompact stand in '))
  const standin = join(__dirname, 'standin.js')
  const codex = join(dir, isWin ? 'codex.cmd' : 'codex')
  if (isWin) writeFileSync(codex, `@echo off\r\n"${process.execPath}" "${standin}" %*\r\n`)
  else {
    writeFileSync(codex, `#!/bin/sh\nexec "${process.execPath}" "${standin}" "$@"\n`)
    chmodSync(codex, 0o755)
  }
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config))
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings))
  let told = 0
  /** What the stand-in was started with, was sent and did, so far. */
  const seen = (): Seen[] => {
    if (!existsSync(join(dir, 'seen.jsonl'))) return []
    const text = readFileSync(join(dir, 'seen.jsonl'), 'utf8')
    // Only whole lines: the stand-in may be in the middle of writing the last one.
    return text
      .slice(0, text.lastIndexOf('\n') + 1)
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => JSON.parse(line) as Seen)
  }
  return {
    dir,
    codex,
    sock: join(dir, 'control socket.sock'),
    seen,
    /** Have the stand-in say something, in the words of the scripted app server. */
    tell: (call: string, ...args: unknown[]): void => {
      told += 1
      appendFileSync(join(dir, 'do.jsonl'), `${JSON.stringify({ call, args })}\n`)
    },
    /** How many of the things it was told the stand-in has said. */
    isAllSaid: (): boolean => seen().filter(message => message.did !== undefined).length >= told,
    remove: (): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  }
}

/** The tool server as its own process, and Codex's side of the tool protocol on its pipes. */
const tool = (made: ReturnType<typeof world>, codex = made.codex) => {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env,
      ADACOMPACT_CODEX_BIN: codex,
      ADACOMPACT_CODEX_SOCK: made.sock,
      ADACOMPACT_STATE_DIR: join(made.dir, 'state'),
      ADACOMPACT_SETTINGS: join(made.dir, 'settings.json'),
      STANDIN_DIR: made.dir,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const waiting = new Map<number, (answer: Answer) => void>()
  let rest = ''
  let log = ''
  let id = 0
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    rest += chunk
    for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
      const line = rest.slice(0, at)
      rest = rest.slice(at + 1)
      if (line.trim() === '') continue
      const message = JSON.parse(line) as Answer & { id: number }
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => (log += chunk))
  const ask = (method: string, params: Record<string, unknown> = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const mine = (id += 1)
      const timer = setTimeout(() => reject(new Error(`no answer to ${method} within 20 seconds; the tool said: ${log.slice(-400)}`)), 20000)
      waiting.set(mine, answer => {
        clearTimeout(timer)
        resolve(answer)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`)
    })
  return {
    child,
    ask,
    /** A call of the tool as Codex sends it: the conversation and the turn in the call's "_meta". */
    call: async (args: Record<string, unknown>, turnId: string): Promise<{ text: string; isError: boolean }> => {
      const meta = { threadId: THREAD, sessionId: THREAD, 'x-codex-turn-metadata': { thread_id: THREAD, session_id: THREAD, turn_id: turnId } }
      const answer = await ask('tools/call', { _meta: meta, name: 'adacompact', arguments: args })
      const content = (answer.result?.content ?? []) as { text?: string }[]
      return { text: content[0]?.text ?? '', isError: answer.result?.isError === true }
    },
    log: (): string => log,
    /** Codex lets the tool go by closing its input. */
    end: (): Promise<number | null> =>
      new Promise(resolve => {
        child.once('exit', code => resolve(code))
        child.stdin.end()
      }),
  }
}

const until = async <T>(what: string, look: () => T | undefined, ms = 20000): Promise<T> => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const found = look()
    if (found !== undefined) return found
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`waited ${ms / 1000} seconds for ${what}`)
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const sizeRow = (tokens: number): string =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens }, model_context_window: 400000 } } })

test('the tool starts the proxy as a program of its own, through paths with spaces, and takes a session the whole road through it', async () => {
  const record = join(tmpdir(), `adacompact record ${process.pid}.jsonl`)
  writeFileSync(record, `${sizeRow(90000)}\n${sizeRow(150000)}\n`)
  const made = world({ paths: { [THREAD]: record } })
  const server = tool(made)
  try {
    const started = await server.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    assert.equal((started.result?.serverInfo as { name: string }).name, 'adacompact')

    // The first call starts the proxy, joins the session and reads its size from the record on disk.
    const first = await server.call({ action: 'usage' }, 'turn-1')
    assert.equal(first.isError, false, first.text)
    assert.match(first.text, /^context: 150,000 tokens\n {2}37 percent of the model's window \(400,000 tokens\)/)
    const start = made.seen()[0]
    assert.deepEqual(start?.argv, ['app-server', 'proxy', '--sock', made.sock])
    assert.deepEqual(
      made.seen().slice(1, 4).map(message => message.method),
      ['initialize', 'initialized', 'thread/loaded/list'],
    )

    // A request, the turn's end, the compaction, and the wake-up with the note.
    const asked = await server.call({ action: 'request', note: NOTE }, 'turn-1')
    assert.equal(asked.isError, false, asked.text)
    made.tell('turnDone', 'turn-1')
    await until('the compaction to be asked for', () => made.seen().find(message => message.method === 'thread/compact/start'))
    made.tell('status', 'active')
    made.tell('turnStarted', 'turn-c')
    made.tell('compactionItem', 'started', 'turn-c')
    made.tell('usage', 170000, 'turn-c')
    made.tell('compactionItem', 'completed', 'turn-c')
    made.tell('usage', 21000, 'turn-c')
    made.tell('turnDone', 'turn-c')
    const wake = await until('the wake-up to be sent', () => made.seen().find(message => message.method === 'turn/start'))
    const text = (wake.params?.input as { text: string }[])[0]?.text ?? ''
    assert.match(text, /has run/)
    assert.ok(text.includes(NOTE), text)
    const mark = wake.params?.clientUserMessageId
    assert.equal(typeof mark, 'string')

    // The woken turn, as every client of the session sees it; the count is then one.
    made.tell('status', 'active')
    made.tell('turnStarted', 'turn-w')
    made.tell('userMessage', 'turn-w', text, mark)
    await until('the stand-in to have said the woken turn', () => (made.isAllSaid() ? true : undefined))
    const after = await server.call({ action: 'usage' }, 'turn-w')
    assert.match(after.text, /in the last hour: 1 of at most 3/)
    assert.ok(existsSync(join(made.dir, 'state', `${THREAD}.json`)), 'the session\'s state is kept in the folder that was named')

    // Codex lets the tool go: it stops, and so does the program it started.
    assert.equal(await server.end(), 0)
    await until('the proxy to be gone', () => (isRunning(start?.pid ?? 0) ? undefined : true))
  } finally {
    server.child.kill()
    made.remove()
    rmSync(record, { force: true })
  }
})

test('a proxy that cannot reach a server is passed on in a sentence, with its own last words, and the tool lives on', async () => {
  const made = world({ refuse: 'Error: no app-server control socket found' })
  const server = tool(made)
  try {
    const out = await server.call({ action: 'usage' }, 'turn-1')
    assert.equal(out.isError, true)
    assert.match(out.text, /could not reach the Codex background server \(.*no app-server control socket found\)/)
    assert.deepEqual((await server.ask('ping')).result, {})
    // The next call tries again: a second start of the proxy.
    await server.call({ action: 'usage' }, 'turn-1')
    assert.equal(made.seen().filter(message => message.argv !== undefined).length, 2)
    assert.equal(await server.end(), 0)
  } finally {
    server.child.kill()
    made.remove()
  }
})

test('a Codex program that is not there is said in a sentence, and the tool lives on', async () => {
  const made = world({})
  const server = tool(made, join(made.dir, 'no such codex'))
  try {
    const out = await server.call({ action: 'usage' }, 'turn-1')
    assert.equal(out.isError, true, out.text)
    assert.match(out.text, /could not reach the Codex background server/)
    // Where no shell stands between, the system's own reason is in the sentence. A shell says it in its own language.
    if (!isWin) assert.match(out.text, /could not be started: ENOENT/)
    assert.deepEqual((await server.ask('ping')).result, {})
    assert.equal(await server.end(), 0)
  } finally {
    server.child.kill()
    made.remove()
  }
})
