import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { defaultSettings } from '../../../plugins/adacompact/core/settings'
import { NAME, texts } from '../../../plugins/adacompact/core/texts'
import { callerOf, mcpTool, serverFlagsFrom, settingsOf } from '../src/server'
import { words } from '../src/words'
import { FakeServer, plugged, said, THREAD, tick, T0, type Plugin } from './fake'

/*
 * The plugin's server between a scripted Codex (the caller of the tool) and a scripted app server (where the
 * session lives). The app server's messages have the shapes Codex CLI 0.177.4 sent in the live runs.
 */

const NOTE = 'state in NOTES.md; next: run the tests'
const FILL = { percent: 40, tokens: 160000, ceiling: 400000, hasAuto: false }

/** A line of a session's record on disk that carries a size, as Codex CLI 0.177.4 writes it. */
const row = (tokens: number): string =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens }, model_context_window: 400000 } } })

const stateOf = (made: Plugin, thread = THREAD) => made.plugin.follower(thread)?.tool()?.state()
const lastNote = (made: Plugin, thread = THREAD): string => stateOf(made, thread)?.journal.at(-1) ?? ''

/** The agent's first call in a person's turn (which joins the session), a reading, a request, and the turn's end. */
const askedAndEnded = async (made: Plugin, status = 'completed'): Promise<string> => {
  const { server, codex } = made
  assert.equal(said(await codex.call({ action: 'usage' }, 'turn-1')).isError, false)
  server.usage(160000, 'turn-1')
  await tick()
  const answer = said(await codex.call({ action: 'request', note: NOTE }, 'turn-1'))
  server.turnDone('turn-1', status)
  await tick()
  return answer.text
}

/** The compaction as the real server reports it: a turn of its own, whose only item is the compaction. */
const compactionRuns = async (made: Plugin, turn = 'turn-compact', after: number | null = 21000): Promise<void> => {
  const { server, clock } = made
  server.status('active')
  server.turnStarted(turn)
  server.compactionItem('started', turn)
  server.usage(170000, turn)
  server.compactionItem('completed', turn)
  if (after !== null) server.usage(after, turn)
  server.turnDone(turn)
  await tick()
  await clock.pass(after === null ? 3000 : 0)
}

test('initialize names the tool server, offers tools and says how a session starts to be followed', async () => {
  const { codex } = plugged()
  const out = await codex.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0.177.4' } })
  assert.equal(out.result?.protocolVersion, '2025-06-18')
  assert.deepEqual(out.result?.capabilities, { tools: {} })
  assert.equal((out.result?.serverInfo as { name: string }).name, NAME)
  assert.equal(out.result?.instructions, words.instructions)
  assert.equal(codex.lines[0]?.jsonrpc, '2.0')
  const newer = await codex.request('initialize', { protocolVersion: '2099-01-01', capabilities: {} })
  assert.equal(newer.result?.protocolVersion, '2025-06-18')
})

test('a method this server does not have is answered with "method not found", and a ping with nothing', async () => {
  const { codex } = plugged()
  // Codex 0.177.4 asks "server/discover" before it initializes; the refusal makes it fall back.
  const out = await codex.request('server/discover', { _meta: {} })
  assert.equal(out.error?.code, -32601)
  assert.deepEqual((await codex.request('ping')).result, {})
})

test('the tool is listed with no keep field and with hints that say what a call does', async () => {
  const { codex } = plugged()
  const tools = (await codex.request('tools/list', { _meta: { progressToken: 0 } })).result?.tools as ReturnType<typeof mcpTool>[]
  assert.equal(tools.length, 1)
  assert.deepEqual(tools[0], mcpTool(defaultSettings))
  assert.equal(tools[0]?.name, NAME)
  assert.equal(tools[0]?.description, `${texts.description(false, true, false)} ${words.firstCall}`)
  assert.deepEqual(Object.keys(tools[0]?.inputSchema.properties ?? {}).sort(), ['action', 'force', 'note'])
  // Not read-only (it changes the conversation), not destructive, and it reaches nothing outside the session.
  assert.deepEqual(tools[0]?.annotations, { title: 'Adaptive Compaction', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false })
})

test('with requests switched off the tool only reads, and with everything off no tool is offered', async () => {
  const reads = plugged({ settings: { requests: false } })
  const tools = (await reads.codex.request('tools/list')).result?.tools as ReturnType<typeof mcpTool>[]
  assert.deepEqual(Object.keys(tools[0]?.inputSchema.properties ?? {}), ['action'])
  const off = plugged({ settings: { requests: false, headsUp: false, net: false, resumeAfterLimit: false } })
  assert.deepEqual((await off.codex.request('tools/list')).result?.tools, [])
})

test('where a call came from is read from its "_meta", in either of the two places Codex writes it', () => {
  assert.deepEqual(callerOf({ _meta: { threadId: 'a', 'x-codex-turn-metadata': { thread_id: 'b', turn_id: 't' } } }), { threadId: 'a', turnId: 't' })
  assert.deepEqual(callerOf({ _meta: { 'x-codex-turn-metadata': { thread_id: 'b', turn_id: 't' } } }), { threadId: 'b', turnId: 't' })
  assert.deepEqual(callerOf({ _meta: { progressToken: 1 } }), { threadId: undefined, turnId: undefined })
  assert.deepEqual(callerOf({}), { threadId: undefined, turnId: undefined })
})

test('a call that names no conversation is refused, and the app server is never reached', async () => {
  const made = plugged()
  const out = said(await made.codex.call({ action: 'request', note: NOTE }, 'turn-1', null))
  assert.deepEqual(out, { text: words.noThread, isError: true })
  assert.equal(made.links.opened, 0)
})

test('a call for another tool name is refused', async () => {
  const { codex } = plugged()
  const out = said(await codex.request('tools/call', { _meta: { threadId: THREAD }, name: 'other', arguments: {} }))
  assert.deepEqual(out, { text: words.noTool('other'), isError: true })
})

test('a session the server reached does not hold is never joined', async () => {
  const made = plugged()
  made.server.loaded = ['some-other-thread']
  const out = said(await made.codex.call({ action: 'request', note: NOTE }))
  assert.deepEqual(out, { text: words.notHere, isError: true })
  // Asking the server to resume a thread it does not hold would make it load a second copy of the session.
  assert.equal(made.server.sent('thread/resume').length, 0)
  assert.equal(made.server.sent('thread/compact/start').length, 0)
  assert.equal(made.plugin.follower(THREAD), undefined)
})

test('a conversation Codex keeps no record of is said plainly, and is not followed', async () => {
  const made = plugged()
  // What Codex 0.180 answered a second client in a temporary conversation (seen on 24 December 2026).
  made.server.answers['thread/resume'] = params => ({ error: { code: -32600, message: `no rollout found for thread id ${String(params.threadId)}` } })
  const out = said(await made.codex.call({ action: 'request', note: NOTE }))
  assert.deepEqual(out, { text: words.notSaved, isError: true })
  assert.equal(made.server.sent('thread/compact/start').length, 0)
  assert.equal(made.plugin.follower(THREAD), undefined)
  // Another failure of the same step is still said as it is.
  made.server.answers['thread/resume'] = () => ({ error: { code: -32603, message: 'the server is closing' } })
  assert.match(said(await made.codex.call({ action: 'usage' })).text, /could not reach the Codex background server \(.*the server is closing/)
})

test('the list of held threads is read page by page', async () => {
  const made = plugged()
  made.server.answers['thread/loaded/list'] = params =>
    params.cursor === undefined ? { result: { data: ['a', 'b'], nextCursor: 'page-2' } } : { result: { data: [THREAD], nextCursor: null } }
  assert.equal(said(await made.codex.call({ action: 'usage' })).isError, false)
  assert.deepEqual(made.server.sent('thread/loaded/list').map(message => message.params), [{}, { cursor: 'page-2' }])
})

test('a server that cannot be reached is said plainly, and the next call tries again', async () => {
  let tries = 0
  const made = plugged({
    connect: async () => {
      tries += 1
      throw new Error('no socket')
    },
  })
  assert.deepEqual(said(await made.codex.call({ action: 'usage' })), { text: words.noServer('no socket'), isError: true })
  await made.codex.call({ action: 'usage' })
  assert.equal(tries, 2)
})

test('the first call joins the session once: the experimental join without its history, then the answer', async () => {
  const made = plugged()
  const out = said(await made.codex.call({ action: 'usage' }, 'turn-1'))
  assert.equal(out.isError, false)
  assert.match(out.text, /^context: no reading yet/)
  assert.deepEqual(made.server.sent('thread/resume').map(message => message.params), [{ threadId: THREAD, excludeTurns: true }])
  // The turn the call was made in is the first the core hears of, and it is taken as a person's.
  assert.equal(stateOf(made)?.turn, 'turn-1')
  assert.equal(stateOf(made)?.isTurnRunning, true)
  made.server.usage(160000, 'turn-1')
  await tick()
  const second = said(await made.codex.call({ action: 'usage' }, 'turn-1'))
  assert.match(second.text, /^context: 160,000 tokens\n {2}40 percent of the model's window \(400,000 tokens\)/)
  assert.equal(made.server.sent('thread/resume').length, 1)
  assert.equal(made.links.opened, 1)
})

test('the size at the moment of joining is read from the end of the session\'s own record', async () => {
  const read: string[] = []
  const made = plugged({
    readTail: async path => {
      read.push(path)
      return `{"cut off at the start of the ta\n${row(90000)}\n{"type":"response_item","payload":{"type":"message"}}\n${row(150000)}\n`
    },
  })
  made.server.paths[THREAD] = '/home/someone/.codex/sessions/rollout.jsonl'
  const out = said(await made.codex.call({ action: 'usage' }))
  assert.deepEqual(read, ['/home/someone/.codex/sessions/rollout.jsonl'])
  assert.match(out.text, /^context: 150,000 tokens\n {2}37 percent of the model's window \(400,000 tokens\)/)
  // A reading the server sends afterwards replaces it.
  made.server.usage(160000, 'turn-1')
  await tick()
  assert.match(said(await made.codex.call({ action: 'usage' })).text, /^context: 160,000 tokens/)
})

test('a record that cannot be read leaves the size unknown and stops nothing', async () => {
  const made = plugged({
    readTail: async () => {
      throw new Error('no such file')
    },
  })
  made.server.paths[THREAD] = '/gone.jsonl'
  assert.match(said(await made.codex.call({ action: 'usage' })).text, /^context: no reading yet/)
})

test('a size the server gave while the record was being read is not replaced by the older one in the record', async () => {
  const made: Plugin = plugged({
    readTail: async () => {
      // The model answers while the file is read: the server's news is the newer of the two.
      made.server.usage(160000, 'turn-1')
      await tick()
      return `${row(90000)}\n`
    },
  })
  made.server.paths[THREAD] = '/home/someone/.codex/sessions/rollout.jsonl'
  assert.match(said(await made.codex.call({ action: 'usage' }, 'turn-1')).text, /^context: 160,000 tokens/)
})

test('a request with "keep" is refused: the compaction of the app server takes no text', async () => {
  const made = plugged()
  const out = said(await made.codex.call({ action: 'request', keep: 'the plan' }))
  assert.deepEqual(out, { text: texts.noKeep, isError: true })
  assert.equal(stateOf(made)?.phase, 'idle')
})

test('one whole cycle in a session another client runs: ask, the turn ends, compact, wake with the note', async () => {
  const made = plugged()
  const { server, clock } = made
  assert.equal(await askedAndEnded(made), texts.queued(FILL, false, true, 2))
  assert.equal(server.sent('thread/compact/start').length, 0)
  await clock.pass(2000)
  assert.deepEqual(server.sent('thread/compact/start').map(message => message.params), [{ threadId: THREAD }])

  await compactionRuns(made)
  const wake = server.turnTexts()[0] ?? ''
  assert.equal(wake, texts.wake(texts.ran(160000, 21000), NOTE))
  assert.ok(wake.startsWith(`[${NAME}] The compaction you asked for has run.`))
  const mark = server.markOf(0)
  assert.match(mark ?? '', new RegExp(`^${NAME}:`))
  // The compaction's own turn never reached the core: its last turn is still the asking one.
  assert.equal(stateOf(made)?.turn, 'turn-1')
  assert.equal(stateOf(made)?.counts.ran, 1)
  assert.equal(stateOf(made)?.phase, 'idle')

  // The wake-up's turn as the server reports it to every client of the thread.
  server.status('active')
  server.turnStarted('turn-2')
  server.userMessage('turn-2', wake, mark)
  await tick()
  assert.equal(stateOf(made)?.turn, 'turn-2')
  server.turnDone('turn-2')
  await tick()
  assert.equal(stateOf(made)?.isTurnRunning, false)
  assert.equal(stateOf(made)?.counts.stoodDown, 0)
})

test("the tool's own wake-up is told from a person's message by the mark it was sent with", async () => {
  const made = plugged()
  const { server, clock } = made
  // The server takes the wake-up and does not confirm it yet, so the core is still waiting for its turn.
  server.answers['turn/start'] = () => ({ silent: true })
  await askedAndEnded(made)
  await clock.pass(2000)
  await compactionRuns(made)
  assert.equal(stateOf(made)?.phase, 'waking')
  server.status('active')
  server.turnStarted('turn-2')
  server.userMessage('turn-2', server.turnTexts()[0] ?? '', server.markOf(0))
  await tick()
  assert.match(lastNote(made), /the agent is awake$/)
})

test('a server that drops the mark still gives the text, and the wake-up is known by it', async () => {
  const made = plugged()
  const { server, clock } = made
  server.answers['turn/start'] = () => ({ silent: true })
  await askedAndEnded(made)
  await clock.pass(2000)
  await compactionRuns(made)
  server.status('active')
  server.turnStarted('turn-2')
  server.userMessage('turn-2', server.turnTexts()[0] ?? '', null)
  await tick()
  assert.match(lastNote(made), /the agent is awake$/)
})

test("a person's turn that begins before the wake-up is confirmed is read as the person's", async () => {
  const made = plugged()
  const { server, clock } = made
  server.answers['turn/start'] = () => ({ silent: true })
  await askedAndEnded(made)
  await clock.pass(2000)
  await compactionRuns(made)
  server.personTurn('turn-2', 'are you there?')
  await tick()
  assert.match(lastNote(made), /a turn began before the wake-up was confirmed$/)
})

test("a person's message inside the settle time drops the request, and nothing is compacted", async () => {
  const made = plugged()
  const { server, clock } = made
  await askedAndEnded(made)
  server.personTurn('turn-2', 'wait, one more thing')
  await tick()
  await clock.pass(10000)
  assert.equal(server.sent('thread/compact/start').length, 0)
  assert.deepEqual(server.injected(), [texts.stoodDown])
  assert.equal(stateOf(made)?.counts.stoodDown, 1)
  assert.equal(stateOf(made)?.turn, 'turn-2')
  // The person's message was never sent from here: a guest sends no turn of the person's.
  assert.deepEqual(server.turnTexts(), [])
})

test("a person's message into the asking turn drops the request", async () => {
  const made = plugged()
  const { server, codex, clock } = made
  await codex.call({ action: 'usage' }, 'turn-1')
  server.usage(160000, 'turn-1')
  await tick()
  await codex.call({ action: 'request', note: NOTE }, 'turn-1')
  server.userMessage('turn-1', 'actually, stop')
  await tick()
  assert.equal(stateOf(made)?.counts.stoodDown, 1)
  server.turnDone('turn-1')
  await tick()
  await clock.pass(10000)
  assert.equal(server.sent('thread/compact/start').length, 0)
})

test('an interrupted turn drops the request', async () => {
  const made = plugged()
  await askedAndEnded(made, 'interrupted')
  await made.clock.pass(10000)
  assert.equal(made.server.sent('thread/compact/start').length, 0)
  assert.deepEqual(made.server.injected(), [texts.dropped])
})

test('a turn that a hook began is not a person\'s: the request waits for it to end', async () => {
  const made = plugged()
  const { server, clock } = made
  await askedAndEnded(made)
  server.status('active')
  server.turnStarted('turn-hook')
  server.itemStarted('turn-hook', 'hookPrompt')
  await tick()
  assert.deepEqual(server.injected(), [texts.stillStands])
  assert.equal(stateOf(made)?.phase, 'waiting')
  server.turnDone('turn-hook')
  await tick()
  await clock.pass(2000)
  assert.equal(server.sent('thread/compact/start').length, 1)
})

test('a question the server puts to its clients is never answered from here', async () => {
  const made = plugged()
  await made.codex.call({ action: 'usage' })
  let answered = false
  for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'mcpServer/elicitation/request', 'item/tool/requestUserInput']) {
    void made.server.call(method, { threadId: THREAD, turnId: 'turn-1', itemId: 'x' }).then(() => {
      answered = true
    })
  }
  await tick()
  await made.clock.pass(600000)
  assert.equal(answered, false)
})

test("a line the tool adds goes in the developer's role, not the user's", async () => {
  const made = plugged({ settings: {} })
  await made.codex.call({ action: 'usage' })
  made.server.usage(150000, 'turn-1')
  await tick()
  assert.deepEqual(made.server.injected(), [])
  made.server.usage(170000, 'turn-1')
  await tick()
  assert.deepEqual(made.server.injected(), [texts.headsUp('low', { percent: 42, tokens: 170000, ceiling: 400000, hasAuto: false }, true)])
  assert.deepEqual(made.server.injectedRoles(), ['developer'])
})

test('a compaction somebody else ran in a turn of its own is told to the core, and its turn is not', async () => {
  const made = plugged()
  const { server, codex } = made
  await codex.call({ action: 'usage' }, 'turn-1')
  server.usage(160000, 'turn-1')
  server.turnDone('turn-1')
  await tick()
  server.status('active')
  server.turnStarted('turn-theirs')
  server.compactionItem('started', 'turn-theirs')
  server.compactionItem('completed', 'turn-theirs')
  server.turnDone('turn-theirs')
  await tick()
  assert.match(lastNote(made), /the session was compacted \(by the person\)$/)
  assert.equal(stateOf(made)?.lastCompactionAt, T0)
  assert.equal(stateOf(made)?.turn, 'turn-1')
  // The gap after a compaction of any kind holds for a request that follows.
  server.personTurn('turn-2', 'go on')
  server.usage(160000, 'turn-2')
  await tick()
  const out = said(await codex.call({ action: 'request', note: NOTE }, 'turn-2'))
  assert.equal(out.isError, true)
  assert.equal(out.text, texts.tooSoon(0, defaultSettings.minGapMinutes, defaultSettings.minGapMinutes * 60000))
})

test('a compaction inside a turn of the conversation is Codex\'s own, and a waiting request is not run a second time', async () => {
  const made = plugged()
  const { server, codex, clock } = made
  await codex.call({ action: 'usage' }, 'turn-1')
  server.usage(160000, 'turn-1')
  await tick()
  await codex.call({ action: 'request', note: NOTE }, 'turn-1')
  server.compactionItem('started', 'turn-1')
  server.compactionItem('completed', 'turn-1')
  await tick()
  assert.match(lastNote(made), /the session was compacted \(by the host itself\)$/)
  assert.equal(stateOf(made)?.request?.hostCompacted, true)
  server.turnDone('turn-1')
  await tick()
  await clock.pass(2000)
  assert.equal(server.sent('thread/compact/start').length, 0)
  assert.equal(server.turnTexts()[0], texts.wake(texts.already, NOTE))
})

test('a failed thread/compact/start leads to a wake-up that says it did NOT run', async () => {
  const made = plugged()
  made.server.answers['thread/compact/start'] = () => ({ error: { code: -32600, message: 'compaction is not available' } })
  await askedAndEnded(made)
  await made.clock.pass(2000)
  await tick()
  assert.equal(made.server.turnTexts()[0], texts.wake(texts.failed('compaction is not available'), NOTE))
  assert.equal(stateOf(made)?.counts.notRun, 1)
})

test('a compaction that reports no size afterwards says so in the wake-up', async () => {
  const made = plugged()
  await askedAndEnded(made)
  await made.clock.pass(2000)
  await compactionRuns(made, 'turn-compact', null)
  assert.equal(made.server.turnTexts()[0], texts.wake(texts.ran(160000, undefined), NOTE))
})

test('a turn that ends with no item at all still reaches the core as a start and an end', async () => {
  const made = plugged()
  await made.codex.call({ action: 'usage' }, 'turn-1')
  made.server.turnDone('turn-1')
  made.server.status('active')
  made.server.turnStarted('turn-empty')
  made.server.turnDone('turn-empty')
  await tick()
  assert.equal(stateOf(made)?.turn, 'turn-empty')
  assert.equal(stateOf(made)?.isTurnRunning, false)
})

test('a call that arrives before the news of its turn brings the core up to that turn first', async () => {
  const made = plugged()
  const { server, codex } = made
  await codex.call({ action: 'usage' }, 'turn-1')
  server.turnDone('turn-1')
  await tick()
  // The call travels on another channel than the thread's events, so it may overtake them.
  server.status('active')
  server.turnStarted('turn-2')
  await tick()
  assert.equal(stateOf(made)?.turn, 'turn-1')
  assert.equal(said(await codex.call({ action: 'usage' }, 'turn-2')).isError, false)
  assert.equal(stateOf(made)?.turn, 'turn-2')
  assert.equal(stateOf(made)?.isTurnRunning, true)
  server.userMessage('turn-2', 'the message of that turn, late')
  server.turnDone('turn-2')
  await tick()
  assert.equal(stateOf(made)?.isTurnRunning, false)
  // And a call from a turn whose start never arrived at all.
  assert.equal(said(await codex.call({ action: 'usage' }, 'turn-3')).isError, false)
  assert.equal(stateOf(made)?.turn, 'turn-3')
})

test("a helper agent's thread may not ask", async () => {
  const made = plugged()
  made.server.parents[THREAD] = 'the-main-thread'
  const out = said(await made.codex.call({ action: 'request', note: NOTE }))
  assert.deepEqual(out, { text: texts.notMain, isError: true })
})

test('two sessions on one process are followed apart, and a compaction names only its own', async () => {
  const made = plugged()
  const { server, codex, clock } = made
  const OTHER = 'thread-2'
  server.loaded = [THREAD, OTHER]
  await codex.call({ action: 'usage' }, 'turn-a', THREAD)
  await codex.call({ action: 'usage' }, 'turn-b', OTHER)
  server.usage(100000, 'turn-a', 400000, THREAD)
  server.usage(200000, 'turn-b', 400000, OTHER)
  await tick()
  assert.match(said(await codex.call({ action: 'usage' }, 'turn-a', THREAD)).text, /^context: 100,000 tokens/)
  assert.match(said(await codex.call({ action: 'usage' }, 'turn-b', OTHER)).text, /^context: 200,000 tokens/)
  assert.equal(said(await codex.call({ action: 'request', note: NOTE }, 'turn-b', OTHER)).isError, false)
  server.turnDone('turn-b', 'completed', OTHER)
  await tick()
  await clock.pass(2000)
  assert.deepEqual(server.sent('thread/compact/start').map(message => message.params), [{ threadId: OTHER }])
  assert.equal(stateOf(made, THREAD)?.phase, 'idle')
  assert.equal(stateOf(made, THREAD)?.counts.asked, 0)
})

test('when the server goes away the next call joins again, from the kept record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'adacompact-plugin-'))
  try {
    const first = new FakeServer()
    const second = new FakeServer()
    const made = plugged({ stateDir: dir }, [first, second])
    const settle = async (): Promise<void> => {
      await tick()
      await made.plugin.follower(THREAD)?.tool()?.settled()
      await tick()
    }
    await made.codex.call({ action: 'usage' }, 'turn-1')
    first.usage(160000, 'turn-1')
    await settle()
    await made.codex.call({ action: 'request', note: NOTE }, 'turn-1')
    await settle()
    assert.equal((JSON.parse(await readFile(join(dir, `${THREAD}.json`), 'utf8')) as { counts: { asked: number } }).counts.asked, 1)
    first.toClient.end()
    await tick()
    assert.equal(made.plugin.follower(THREAD), undefined)
    const out = said(await made.codex.call({ action: 'usage' }, 'turn-2'))
    assert.equal(out.isError, false)
    assert.equal(made.links.opened, 2)
    assert.equal(second.sent('thread/resume').length, 1)
    assert.equal(stateOf(made)?.counts.asked, 1)
    await settle()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

// ---- letting go of a quiet session ----

/** The agent's first call, which joins the session, and the end of that turn with an answer: the session is at rest. */
const joinedAndQuiet = async (made: Plugin): Promise<void> => {
  assert.equal(said(await made.codex.call({ action: 'usage' }, 'turn-1')).isError, false)
  made.server.turnDone('turn-1')
  await tick()
}

const letGoes = (made: Plugin): unknown[] => made.server.sent('thread/unsubscribe').map(message => message.params)

test('a session that has been quiet for two minutes is let go of, so that the server is free to unload it', async () => {
  const lines: string[] = []
  const made = plugged({ log: line => lines.push(line) })
  await joinedAndQuiet(made)
  await made.clock.pass(119000)
  assert.deepEqual(letGoes(made), [])
  assert.notEqual(made.plugin.follower(THREAD), undefined)
  await made.clock.pass(1000)
  assert.deepEqual(letGoes(made), [{ threadId: THREAD }])
  assert.equal(made.plugin.follower(THREAD), undefined)
  assert.match(lines.join('\n'), /quiet for 120 seconds, so the tool let go of it/)
  // Once let go, it is not let go of a second time.
  await made.clock.pass(600000)
  assert.equal(letGoes(made).length, 1)
})

test('anything that happens in a session starts the two minutes again', async () => {
  const made = plugged()
  await joinedAndQuiet(made)
  // News that changes nothing, 90 seconds into the rest: the two minutes count from here.
  await made.clock.pass(90000)
  made.server.status('idle')
  await tick()
  await made.clock.pass(119000)
  assert.deepEqual(letGoes(made), [])
  // A turn, and its end: they count from its end.
  made.server.personTurn('turn-2', 'go on')
  await tick()
  await made.clock.pass(300000)
  assert.deepEqual(letGoes(made), [])
  made.server.turnDone('turn-2')
  await tick()
  await made.clock.pass(119000)
  assert.deepEqual(letGoes(made), [])
  await made.clock.pass(1000)
  assert.equal(letGoes(made).length, 1)
})

test('a session that waits to be woken after a usage limit is kept until its line has been sent', async () => {
  const made = plugged({ settings: { headsUp: false, resumeAfterLimit: true } })
  const resetsAt = T0 + 30 * 60000
  made.server.answers['account/rateLimits/read'] = () => ({
    result: { rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: resetsAt / 1000 }, secondary: null } },
  })
  assert.equal(said(await made.codex.call({ action: 'usage' }, 'turn-1')).isError, false)
  // The turn ends on an error while the limit is full: the tool waits for the reset.
  made.server.turnDone('turn-1', 'failed')
  await tick()
  assert.notEqual(stateOf(made)?.limitWake, undefined)
  await made.clock.pass(20 * 60000)
  assert.deepEqual(letGoes(made), [])
  // The reset and the 90 seconds after it: the line goes into a session the tool still follows.
  await made.clock.pass(10 * 60000 + 90000)
  assert.equal(made.server.turnTexts().length, 1)
  assert.deepEqual(letGoes(made), [])
  assert.notEqual(made.plugin.follower(THREAD), undefined)
})

test('a session with a request in hand is not let go of, however long the compaction takes', async () => {
  const made = plugged()
  await askedAndEnded(made)
  await made.clock.pass(2000)
  assert.equal(made.server.sent('thread/compact/start').length, 1)
  // The compaction has started and says nothing more: the tool waits for it, joined.
  await made.clock.pass(10 * 60000)
  assert.deepEqual(letGoes(made), [])
  assert.notEqual(made.plugin.follower(THREAD), undefined)
})

test('when a session it let go of goes on, the tool joins it again by itself and reads its size', async () => {
  const lines: string[] = []
  const made = plugged({ log: line => lines.push(line) })
  await joinedAndQuiet(made)
  await made.clock.pass(120000)
  assert.equal(made.plugin.follower(THREAD), undefined)
  made.server.personTurn('turn-2', 'go on')
  await tick()
  assert.equal(made.server.sent('thread/resume').length, 2)
  assert.notEqual(made.plugin.follower(THREAD), undefined)
  assert.match(lines.join('\n'), /goes on, so the tool joined it again/)
  made.server.usage(170000, 'turn-2')
  await tick()
  assert.match(said(await made.codex.call({ action: 'usage' }, 'turn-2')).text, /^context: 170,000 tokens/)
  // The call found the session joined: it did not join it a third time.
  assert.equal(made.server.sent('thread/resume').length, 2)
})

test('a call from a session that was let go joins it again, with what the record kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'adacompact-plugin-'))
  try {
    const made = plugged({ stateDir: dir })
    const settle = async (): Promise<void> => {
      await tick()
      await made.plugin.follower(THREAD)?.tool()?.settled()
      await tick()
    }
    await made.codex.call({ action: 'usage' }, 'turn-1')
    made.server.usage(160000, 'turn-1')
    await settle()
    await made.codex.call({ action: 'request', note: NOTE }, 'turn-1')
    await settle()
    // A person's message drops the request; that turn ends, and the session is at rest.
    made.server.personTurn('turn-2', 'wait')
    await settle()
    made.server.turnDone('turn-2')
    await settle()
    await made.clock.pass(120000)
    await settle()
    assert.equal(letGoes(made).length, 1)
    const out = said(await made.codex.call({ action: 'usage' }, 'turn-3'))
    assert.equal(out.isError, false)
    assert.equal(made.server.sent('thread/resume').length, 2)
    assert.deepEqual([stateOf(made)?.counts.asked, stateOf(made)?.counts.stoodDown], [1, 1])
    await settle()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('a session the server has unloaded is forgotten, and one that never called the tool is never joined', async () => {
  const made = plugged()
  await joinedAndQuiet(made)
  await made.clock.pass(120000)
  assert.equal(letGoes(made).length, 1)
  made.server.notify('thread/status/changed', { threadId: THREAD, status: { type: 'notLoaded' } })
  made.server.notify('thread/closed', { threadId: THREAD })
  await tick()
  // Opened again later by the person: until a call comes from it, it is not this tool's to follow.
  made.server.status('active')
  // Another session on the same server, which never called the tool.
  made.server.status('active', 'somebody-elses-thread')
  await tick()
  assert.equal(made.server.sent('thread/resume').length, 1)
  assert.equal(made.server.sent('thread/loaded/list').length, 1)
})

test('with the time set to zero every session is kept', async () => {
  const made = plugged({ letGoAfterMs: 0 })
  await joinedAndQuiet(made)
  await made.clock.pass(60 * 60000)
  assert.deepEqual(letGoes(made), [])
})

test('the program reads its flags, then the environment, then its defaults in the home folder', () => {
  const home = join('home', 'someone')
  const plain = serverFlagsFrom([], {}, home)
  assert.equal(plain.codex, 'codex')
  assert.equal(plain.sock, undefined)
  assert.equal(plain.stateDir, join(home, '.adacompact', 'codex'))
  assert.equal(plain.settingsFile, join(home, '.adacompact', 'settings.json'))
  const env = serverFlagsFrom([], { ADACOMPACT_CODEX_BIN: 'codex-x', ADACOMPACT_CODEX_SOCK: 's.sock', ADACOMPACT_STATE_DIR: 'st', ADACOMPACT_SETTINGS: 'set.json' }, home)
  assert.deepEqual([env.codex, env.sock, env.stateDir, env.settingsFile], ['codex-x', 's.sock', 'st', 'set.json'])
  const flags = serverFlagsFrom(['--codex', 'c', '--sock', 'x.sock', '--state-dir', 'd', '--settings', 'f.json', '--set', 'minGapMinutes=15', '--set', 'net=true'], { ADACOMPACT_CODEX_SOCK: 's.sock' }, home)
  assert.deepEqual([flags.codex, flags.sock, flags.stateDir, flags.settingsFile], ['c', 'x.sock', 'd', 'f.json'])
  assert.deepEqual(flags.settings, { minGapMinutes: 15, net: true })
  assert.equal(serverFlagsFrom([], { ADACOMPACT_CODEX_SOCK: '' }, home).sock, undefined)
  assert.throws(() => serverFlagsFrom(['--nope'], {}, home), /unknown flag/)
})

test('the settings file is read under the flags, and a file that is not JSON leaves the defaults with a line saying so', () => {
  const flags = serverFlagsFrom(['--settings', 'f.json', '--set', 'minGapMinutes=15'], {}, 'home')
  const lines: string[] = []
  assert.deepEqual(settingsOf(flags, () => '{"minGapMinutes": 30, "headsUp": false}', line => lines.push(line)), { minGapMinutes: 15, headsUp: false })
  assert.equal(lines.length, 0)
  assert.deepEqual(settingsOf(flags, () => 'not json', line => lines.push(line)), { minGapMinutes: 15 })
  assert.deepEqual(settingsOf(flags, () => '[1, 2]', line => lines.push(line)), { minGapMinutes: 15 })
  assert.equal(lines.length, 2)
  assert.deepEqual(
    settingsOf(
      flags,
      () => {
        throw new Error('no such file')
      },
      line => lines.push(line),
    ),
    { minGapMinutes: 15 },
  )
  assert.equal(lines.length, 2)
})
