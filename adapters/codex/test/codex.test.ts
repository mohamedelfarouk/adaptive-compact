import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { defaultSettings } from '../../../plugins/adacompact/core/settings'
import { NAME, texts } from '../../../plugins/adacompact/core/texts'
import { limitsFrom, toolSpec } from '../src/adapter'
import { flagsFrom } from '../src/cli'
import { createPeer, RpcGone } from '../src/rpc'
import { started, THREAD, tick, T0, type FakeServer } from './fake'

/* The Codex adapter against a scripted app server. Every line the tool says is checked against the core's own texts. */

const NOTE = 'state in NOTES.md; next: run the tests'

type ToolAnswer = { contentItems: { type: string; text: string }[]; success: boolean }
const answerOf = async (call: Promise<unknown>): Promise<ToolAnswer> => {
  const out = (await call) as ToolAnswer
  await tick()
  return out
}

/** A person's turn in which the agent asks, and the turn's end with an answer. */
const askedAndEnded = async (server: FakeServer, say: (text: string) => Promise<void>, status = 'completed'): Promise<ToolAnswer> => {
  await say('please refactor the parser')
  server.turnStarted('turn-1')
  await tick()
  server.usage(160000, 'turn-1')
  await tick()
  const answer = await answerOf(server.toolCall('turn-1', { action: 'request', note: NOTE }))
  server.turnCompleted('turn-1', status)
  await tick()
  return answer
}

test('the tool spec has no keep field, and its description does not name one', () => {
  const spec = toolSpec(defaultSettings)
  assert.equal(spec.type, 'function')
  assert.equal(spec.name, NAME)
  assert.equal(spec.description, texts.description(false, true, false))
  assert.ok(!spec.description.includes('"keep"'))
  assert.deepEqual(Object.keys(spec.inputSchema.properties).sort(), ['action', 'force', 'note'])
  assert.equal((spec.inputSchema.properties as Record<string, { description?: string }>).note?.description, texts.noteField(defaultSettings.noteMaxChars))
})

test('initialize asks for the experimental API, and thread/start carries the tool and the safe defaults', async () => {
  const { server } = await started({ model: 'm1', cwd: 'work' })
  const init = server.sent('initialize')[0]
  assert.deepEqual((init?.params.capabilities as Record<string, unknown>).experimentalApi, true)
  assert.equal(server.sent('initialized').length, 1)
  const thread = server.sent('thread/start')[0]?.params
  assert.equal(thread?.model, 'm1')
  assert.equal(thread?.sandbox, 'read-only')
  assert.equal(thread?.approvalPolicy, 'never')
  const tools = thread?.dynamicTools as { name: string; inputSchema: { properties: Record<string, unknown> } }[]
  assert.equal(tools[0]?.name, NAME)
  assert.ok(!('keep' in (tools[0]?.inputSchema.properties ?? {})))
})

test('"usage" answers with the reading', async () => {
  const { server, driver } = await started()
  await driver.say('hello')
  server.turnStarted('turn-1')
  server.usage(160000, 'turn-1')
  await tick()
  const answer = await answerOf(server.toolCall('turn-1', { action: 'usage' }))
  assert.equal(answer.success, true)
  assert.equal(answer.contentItems[0]?.type, 'inputText')
  assert.match(answer.contentItems[0]?.text ?? '', /^context: 160,000 tokens\n {2}40 percent of the model's window \(400,000 tokens\)/)
})

test('a request with "keep" is refused with code no-keep', async () => {
  const { server, driver } = await started()
  await driver.say('hello')
  server.turnStarted('turn-1')
  server.usage(160000, 'turn-1')
  await tick()
  const answer = await answerOf(server.toolCall('turn-1', { action: 'request', keep: 'the plan' }))
  assert.equal(answer.success, false)
  assert.equal(answer.contentItems[0]?.text, texts.noKeep)
  const direct = await driver.tool()?.called({ action: 'request', keep: 'the plan' }, false)
  assert.equal(direct?.code, 'no-keep')
  assert.equal(driver.tool()?.state().phase, 'idle')
})

test('one whole cycle: ask, end the turn, settle, compact, wake with the note', async () => {
  const { server, clock, driver } = await started()
  const answer = await askedAndEnded(server, text => driver.say(text))
  assert.equal(answer.success, true)
  assert.equal(answer.contentItems[0]?.text, texts.queued({ percent: 40, tokens: 160000, ceiling: 400000, hasAuto: false }, false, true, 2))
  assert.equal(server.turnTexts()[0], 'please refactor the parser')
  assert.equal(server.sent('thread/compact/start').length, 0)

  await clock.pass(2000)
  assert.deepEqual(server.sent('thread/compact/start').map(message => message.params), [{ threadId: THREAD }])
  assert.equal(driver.isQuiet(), false)

  // The compaction runs as a turn of its own; the summary's own request is not the conversation's size.
  server.turnStarted('turn-compact')
  server.compactionItem('started', 'turn-compact')
  server.usage(170000, 'turn-compact')
  server.compactionItem('completed', 'turn-compact')
  server.usage(21000, 'turn-compact')
  server.turnCompleted('turn-compact')
  await tick()
  await clock.pass(0)

  const wake = server.turnTexts()[1] ?? ''
  assert.ok(wake.startsWith(`[${NAME}] The compaction you asked for has run.`))
  assert.equal(wake, texts.wake(texts.ran(160000, 21000), NOTE))
  // The compaction's own turn never reached the core: its last turn is still the asking one.
  assert.equal(driver.tool()?.state().turn, 'turn-1')
  // The server took the wake-up, so the core holds nothing more.
  assert.equal(driver.tool()?.state().phase, 'idle')
  assert.equal(driver.tool()?.state().counts.ran, 1)

  server.turnStarted('turn-2')
  await tick()
  assert.equal(driver.tool()?.state().turn, 'turn-2')
  server.turnCompleted('turn-2')
  await tick()
  assert.equal(driver.isQuiet(), true)
})

test("a person's message during the settle wait drops the request", async () => {
  const { server, clock, driver } = await started()
  await askedAndEnded(server, text => driver.say(text))
  await driver.say('wait, one more thing')
  await tick()
  await clock.pass(5000)
  assert.equal(server.sent('thread/compact/start').length, 0)
  assert.deepEqual(server.injected(), [texts.stoodDown])
  assert.equal(server.turnTexts()[1], 'wait, one more thing')
  assert.equal(driver.tool()?.state().counts.stoodDown, 1)
})

test('an interrupted turn drops the request', async () => {
  const { server, clock, driver } = await started()
  await askedAndEnded(server, text => driver.say(text), 'interrupted')
  await clock.pass(5000)
  assert.equal(server.sent('thread/compact/start').length, 0)
  assert.deepEqual(server.injected(), [texts.dropped])
  assert.equal(driver.tool()?.state().phase, 'idle')
})

test('a compaction by Codex itself is reported to the core, and the request is not run a second time', async () => {
  const { server, clock, driver } = await started()
  await driver.say('please refactor the parser')
  server.turnStarted('turn-1')
  server.usage(160000, 'turn-1')
  await tick()
  await answerOf(server.toolCall('turn-1', { action: 'request', note: NOTE }))
  server.compactionItem('started', 'turn-1')
  server.compactionItem('completed', 'turn-1')
  await tick()
  assert.equal(driver.tool()?.state().request?.hostCompacted, true)
  assert.equal(driver.tool()?.state().lastCompactionAt, T0)
  server.turnCompleted('turn-1')
  await tick()
  await clock.pass(2000)
  assert.equal(server.sent('thread/compact/start').length, 0)
  assert.equal(server.turnTexts()[1], texts.wake(texts.already, NOTE))
})

test('a failed thread/compact/start leads to a wake-up that says it did NOT run', async () => {
  const { server, clock, driver } = await started()
  server.answers['thread/compact/start'] = () => ({ error: { code: -32600, message: 'compaction is not available' } })
  await askedAndEnded(server, text => driver.say(text))
  await clock.pass(2000)
  await tick()
  assert.equal(server.sent('thread/compact/start').length, 1)
  assert.equal(server.turnTexts()[1], texts.wake(texts.failed('compaction is not available'), NOTE))
  assert.equal(driver.tool()?.state().counts.notRun, 1)
})

test('a compaction turn that fails is a failure, and no turn of it reaches the core', async () => {
  const { server, clock, driver } = await started()
  await askedAndEnded(server, text => driver.say(text))
  await clock.pass(2000)
  server.turnStarted('turn-compact')
  server.turnCompleted('turn-compact', 'failed', 'stream disconnected')
  await tick()
  await clock.pass(0)
  assert.equal(server.turnTexts()[1], texts.wake(texts.failed('stream disconnected'), NOTE))
  assert.equal(driver.tool()?.state().turn, 'turn-1')
  assert.equal(driver.tool()?.state().personSince, false)
})

test("a person's message during the compaction waits for its end, and the wake-up is added, not submitted", async () => {
  const { server, clock, driver } = await started()
  await askedAndEnded(server, text => driver.say(text))
  await clock.pass(2000)
  server.turnStarted('turn-compact')
  await tick()
  await driver.say('are you there?')
  assert.equal(server.turnTexts().length, 1)
  server.compactionItem('completed', 'turn-compact')
  server.turnCompleted('turn-compact')
  await tick()
  await clock.pass(3000)
  assert.deepEqual(server.injected(), [texts.wake(texts.ran(160000, undefined), NOTE)])
  assert.deepEqual(server.turnTexts(), ['please refactor the parser', 'are you there?'])
})

test('a heads-up line is injected when the reading passes a mark', async () => {
  const { server, driver } = await started({ settings: {} })
  await driver.say('hello')
  server.turnStarted('turn-1')
  server.usage(150000, 'turn-1')
  await tick()
  assert.deepEqual(server.injected(), [])
  server.usage(170000, 'turn-1')
  await tick()
  assert.deepEqual(server.injected(), [texts.headsUp('low', { percent: 42, tokens: 170000, ceiling: 400000, hasAuto: false }, true)])
})

test('the record of a thread is kept in its file and read back by the next driver', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'adacompact-codex-'))
  try {
    const first = await started({ stateDir: dir })
    // Each save is a real write, so the core's line is waited for after each step.
    const settle = async (): Promise<void> => {
      await tick()
      await first.driver.tool()?.settled()
      await tick()
    }
    await askedAndEnded(first.server, async text => {
      await first.driver.say(text)
      await settle()
    })
    await settle()
    await first.clock.pass(2000)
    await settle()
    first.server.turnStarted('turn-compact')
    first.server.compactionItem('completed', 'turn-compact')
    first.server.usage(21000, 'turn-compact')
    first.server.turnCompleted('turn-compact')
    await settle()
    await settle()
    first.server.turnStarted('turn-2')
    await settle()
    const saved = JSON.parse(await readFile(join(dir, `${THREAD}.json`), 'utf8')) as { counts: { ran: number }; phase: string }
    assert.equal(saved.counts.ran, 1)
    assert.equal(saved.phase, 'idle')

    const second = await started({ stateDir: dir })
    assert.equal(second.driver.tool()?.state().counts.ran, 1)
    assert.equal(second.driver.tool()?.state().lastCompactionAt, T0 + 2000)
    await second.driver.tool()?.settled()
    await tick()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('rate limits map to kinds, percents and reset times in milliseconds', () => {
  const window = (usedPercent: number, windowDurationMins: number | null, resetsAt: number | null) => ({ usedPercent, windowDurationMins, resetsAt })
  assert.deepEqual(
    limitsFrom({
      rateLimits: { limitId: 'ignored', primary: window(1, 1, 1), secondary: null },
      rateLimitsByLimitId: {
        codex: { limitId: 'codex', limitName: null, primary: window(42, 300, 1798084800), secondary: window(7, 10080, null) },
      },
    }),
    [
      { kind: 'codex 300-minute window', percentUsed: 42, resetsAt: 1798084800000 },
      { kind: 'codex 10080-minute window', percentUsed: 7 },
    ],
  )
  assert.deepEqual(limitsFrom({ rateLimits: { limitId: null, limitName: null, primary: window(100, null, 1798084800000), secondary: null } }), [
    { kind: 'codex primary', percentUsed: 100, resetsAt: 1798084800000 },
  ])
  assert.deepEqual(limitsFrom(null), [])
})

test('an approval request from the server is declined', async () => {
  const { server } = await started()
  const out = await server.call('item/commandExecution/requestApproval', { threadId: THREAD, turnId: 'turn-1', itemId: 'x' })
  assert.deepEqual(out, { decision: 'decline' })
})

test('the peer fails its pending requests when the stream closes', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const peer = createPeer(input, output, { timer: () => () => undefined })
  const waiting = peer.request('anything', {})
  input.end()
  await assert.rejects(waiting, RpcGone)
  await assert.rejects(peer.request('more', {}), RpcGone)
})

test('the command line reads its flags and settings', () => {
  const flags = flagsFrom(['--model', 'm1', '--json', '--set', 'settleSeconds=5', '--set', 'headsUp=false', '--set', 'net=maybe'])
  assert.equal(flags.model, 'm1')
  assert.equal(flags.json, true)
  assert.equal(flags.sandbox, 'read-only')
  assert.equal(flags.approval, 'never')
  assert.deepEqual(flags.settings, { settleSeconds: 5, headsUp: false, net: 'maybe' })
})
