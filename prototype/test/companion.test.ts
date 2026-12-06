import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCompanion } from '../src/core/companion.js'
import { defaultPolicy } from '../src/core/policy.js'
import type { State } from '../src/core/types.js'
import { fakeHost } from '../src/testing/fake-host.js'

/*
 * The runner against a host with no agent in it: the same paths as version 0.1.0 ran in a live
 * session, here in milliseconds and with a clock moved by hand.
 */

const KEEP = 'Keep the three rules, the port decision and the list of files read.'
const NOTE = 'State is in docs/state.md. Next: write the rollback checklist.'
const request = { action: 'request', instructions: KEEP, resume: NOTE }

test('the whole path: ask, end the turn, compact, wake up with the note', async () => {
  const host = fakeHost()
  const tool = createCompanion(host)
  await tool.turnStarted('t1')
  assert.equal((await tool.tool(request)).code, 'queued')
  await tool.turnEnded('t1', 'answer')
  assert.deepEqual(host.did, [], 'nothing yet: the short delay is running')
  host.advance(1500)
  await tool.settled()
  assert.deepEqual(host.did, [`compact: ${KEEP}`, 'submit'])
  assert.match(host.submitted[0] ?? '', /has run \(number 1 by this tool\)\. Before: 400000 tokens, 60% of the window\. After: 25000 tokens\./)
  assert.ok((host.submitted[0] ?? '').endsWith(NOTE))
  assert.deepEqual(host.journalLines, [
    'asked at 60% of the context',
    'compacted: 400000 -> 25000 tokens',
    'the resume note was submitted',
  ])
  assert.equal(tool.state().compactions, 1)
})

test('the person types before the compaction starts: it stands down and nothing is compacted', async () => {
  const host = fakeHost()
  const tool = createCompanion(host)
  await tool.turnStarted('t1')
  await tool.tool(request)
  await tool.turnEnded('t1', 'answer')
  await tool.turnStarted('t2')
  host.advance(1500)
  await tool.settled()
  assert.deepEqual(host.did, ['append'])
  assert.match(host.appended[0] ?? '', /did not run, because another turn began/)
  assert.equal(tool.state().compactions, 0)
})

test('the host is not ready twice, then compacts: three tries, one compaction', async () => {
  const host = fakeHost()
  host.compactions = [new Error('still busy'), new Error('still busy'), { before: 300_000, after: 20_000 }]
  const tool = createCompanion(host)
  await tool.turnStarted('t1')
  await tool.tool(request)
  await tool.turnEnded('t1', 'answer')
  for (const wait of [1500, 3000, 3000]) {
    host.advance(wait)
    await tool.settled()
  }
  assert.equal(host.did.filter(done => done.startsWith('compact')).length, 3)
  assert.equal(host.submitted.length, 1)
  assert.equal(tool.state().compactions, 1)
})

test('the note cannot be submitted: the journal says so and the person is told what to type', async () => {
  const host = fakeHost()
  host.canSubmit = false
  const told: string[] = []
  host.notify = text => {
    told.push(text)
  }
  const tool = createCompanion(host)
  await tool.turnStarted('t1')
  await tool.tool(request)
  await tool.turnEnded('t1', 'answer')
  host.advance(1500)
  await tool.settled()
  assert.equal(host.journalLines.at(-1), 'the resume note could NOT be submitted: the prompt box is closed')
  assert.match(told.at(-1) ?? '', /Type "continue" to go on/)
  assert.equal(tool.state().compactions, 1, 'the compaction itself still counts')
})

test('a host whose hooks are short-lived programs: the state is saved after each event and a new process picks it up', async () => {
  const host = fakeHost()
  const first = createCompanion(host)
  await first.turnStarted('t1')
  await first.tool(request)
  await first.turnEnded('t1', 'answer')
  const onDisk = JSON.parse(JSON.stringify(host.saved.at(-1))) as State
  assert.equal(onDisk.phase, 'settling')

  const second = createCompanion(host, defaultPolicy, onDisk)
  await second.wake()
  await second.settled()
  assert.deepEqual(host.did, [`compact: ${KEEP}`, 'submit'])
  assert.equal(second.state().compactions, 1)
})

test('fresh start: the new session gets the note, and nothing is submitted to the old one', async () => {
  const host = fakeHost('fresh-start')
  const tool = createCompanion(host)
  const longNote = NOTE.repeat(4)
  await tool.turnStarted('t1')
  assert.equal((await tool.tool({ action: 'request', resume: longNote })).code, 'queued')
  await tool.turnEnded('t1', 'answer')
  host.advance(1500)
  await tool.settled()
  assert.deepEqual(host.did, ['hand-over'])
  assert.ok((host.handedOver[0] ?? '').endsWith(longNote))
  assert.equal(tool.state().compactions, 1)
})

test('a host that cannot compact in place reports a failure instead of pretending', async () => {
  const host = fakeHost()
  delete host.compact
  const tool = createCompanion(host, { ...defaultPolicy, maxTries: 1 })
  await tool.turnStarted('t1')
  await tool.tool(request)
  await tool.turnEnded('t1', 'answer')
  host.advance(1500)
  await tool.settled()
  assert.match(host.submitted[0] ?? '', /did NOT run after 1 try: this host cannot compact in place/)
  assert.equal(tool.state().failuresInARow, 1)
})

test('a subagent\'s call is refused', async () => {
  const tool = createCompanion(fakeHost())
  await tool.turnStarted('t1')
  assert.equal((await tool.tool(request, { isSubagent: true })).code, 'not-main')
})
