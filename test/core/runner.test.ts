import assert from 'node:assert/strict'
import { test } from 'node:test'

import { initialState } from '../../plugins/adacompact/core/machine'
import { createTool, type Compacted, type Host, type Submitted, type Tool } from '../../plugins/adacompact/core/runner'
import type { Limit, Reading, State } from '../../plugins/adacompact/core/types'
import { reading, setupWith, T0 } from './helpers'

/* The runner carries the machine's decisions out through a host. Here the host is a fake one in memory. */

class World implements Host {
  clock = T0
  current: Reading = reading(160000)
  rateLimits: Limit[] = []
  busy = false
  timers: { due: number; run: () => void }[] = []
  compactions: (string | undefined)[] = []
  submitted: string[] = []
  appended: string[] = []
  statuses: (string | undefined)[] = []
  notices: string[] = []
  saved: State[] = []
  /** How the next compaction ends. A function is called when the compaction starts and decides then. */
  compaction: Compacted | Error | (() => Promise<Compacted>) = { before: 160000, after: 20000 }
  submission: Submitted | Error = {}

  now = (): number => this.clock
  after = (ms: number, run: () => void): void => {
    this.timers.push({ due: this.clock + ms, run })
  }
  reading = async (): Promise<Reading> => this.current
  limits = async (): Promise<readonly Limit[]> => this.rateLimits
  isBusy = (): boolean => this.busy
  compact = async (keep: string | undefined): Promise<Compacted> => {
    this.compactions.push(keep)
    if (this.compaction instanceof Error) throw this.compaction
    if (typeof this.compaction === 'function') return this.compaction()
    return this.compaction
  }
  submit = async (text: string): Promise<Submitted> => {
    this.submitted.push(text)
    if (this.submission instanceof Error) throw this.submission
    return this.submission
  }
  append = async (text: string): Promise<void> => {
    this.appended.push(text)
  }
  status = (text: string | undefined): void => {
    this.statuses.push(text)
  }
  notify = (text: string): void => {
    this.notices.push(text)
  }
  save = (state: State): void => {
    this.saved.push(state)
  }

  /** Let everything already under way run as far as it can. */
  async settle(tool: Tool): Promise<void> {
    for (let round = 0; round < 5; round += 1) {
      await tool.settled()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }

  /** Move the clock on and run every wait that is over. */
  async pass(ms: number, tool: Tool): Promise<void> {
    this.clock += ms
    const due = this.timers.filter(timer => timer.due <= this.clock).sort((a, b) => a.due - b.due)
    this.timers = this.timers.filter(timer => timer.due > this.clock)
    for (const timer of due) timer.run()
    await this.settle(tool)
  }
}

test('the whole road: ask, the turn ends, the host compacts with the keep text, the agent is woken with its note', async () => {
  const world = new World()
  const tool = createTool(world, setupWith())
  await tool.loaded()
  await tool.message('person', false)
  await tool.turnStarted('t1')
  const answer = await tool.called({ action: 'request', keep: 'the open bugs', note: 'next: step 4' }, false)
  assert.equal(answer.ok, true)
  await tool.turnEnded('t1', 'answer')
  assert.deepEqual(world.compactions, [], 'not before the settle time')
  await world.pass(2000, tool)
  assert.deepEqual(world.compactions, ['the open bugs'])
  assert.equal(world.submitted.length, 1)
  assert.match(world.submitted[0] ?? '', /^\[adacompact\] The compaction you asked for has run\. Before: 160,000 tokens\. After: 20,000 tokens\.\n/)
  assert.match(world.submitted[0] ?? '', /next: step 4$/)
  assert.equal(tool.state().phase, 'idle', 'the host took the wake-up')
  assert.deepEqual(world.statuses, ['compaction asked: it runs when this turn ends', 'compacting: asked by the agent itself', undefined])
  assert.equal(world.saved.length > 0, true, 'the record is handed to the host to keep')
  assert.equal(world.saved.at(-1), tool.state())
})

test('a compaction the host declines, and one that throws, both end in a truthful wake-up', async () => {
  for (const [compaction, pattern] of [
    [{ declined: 'a hook said no' }, /did NOT run: a hook said no\./],
    [new Error('overloaded'), /did NOT run: the host reported an error \(overloaded\)\./],
  ] as const) {
    const world = new World()
    world.compaction = compaction
    const tool = createTool(world, setupWith())
    await tool.turnStarted('t1')
    await tool.called({ action: 'request' }, false)
    await tool.turnEnded('t1', 'answer')
    await world.pass(2000, tool)
    assert.equal(world.compactions.length, 1)
    assert.match(world.submitted[0] ?? '', pattern)
  }
})

test("a person's message while the host compacts is seen at once, and nothing is submitted over it", async () => {
  const world = new World()
  let finish: (value: Compacted) => void = () => undefined
  world.compaction = () => new Promise<Compacted>(resolve => (finish = resolve))
  const tool = createTool(world, setupWith())
  await tool.turnStarted('t1')
  await tool.called({ action: 'request', note: 'next: step 4' }, false)
  await tool.turnEnded('t1', 'answer')
  await world.pass(2000, tool)
  assert.equal(tool.state().phase, 'compacting')
  await tool.message('person', false)
  finish({ before: 160000, after: 20000 })
  await world.settle(tool)
  assert.deepEqual(world.submitted, [])
  assert.equal(world.appended.length, 1)
  assert.match(world.appended[0] ?? '', /next: step 4$/)
})

test('a wake-up the host refuses is kept and handed over when the next turn begins', async () => {
  const world = new World()
  world.submission = { refused: 'a Stop stands' }
  const tool = createTool(world, setupWith())
  await tool.turnStarted('t1')
  await tool.called({ action: 'request', note: 'next: step 4' }, false)
  await tool.turnEnded('t1', 'answer')
  await world.pass(2000, tool)
  assert.equal(world.submitted.length, 1)
  assert.equal(world.notices.length, 1)
  await tool.message('person', false)
  await tool.turnStarted('t2')
  assert.match(world.appended.at(-1) ?? '', /could not be submitted, so it is given here\.\n\[adacompact\]/)
})

test('a failing host call never stops the tool: the journal, the status and a lost line are conveniences', async () => {
  const world = new World()
  world.status = () => {
    throw new Error('no status line here')
  }
  world.append = async () => {
    throw new Error('cannot append')
  }
  world.save = () => {
    throw new Error('cannot save')
  }
  const tool = createTool(world, setupWith())
  await tool.turnStarted('t1')
  await tool.called({ action: 'request' }, false)
  await tool.message('person', true)
  assert.equal(tool.state().phase, 'idle')
  await tool.called({ action: 'request' }, false)
  await tool.turnEnded('t1', 'answer')
  await world.pass(2000, tool)
  assert.equal(world.compactions.length, 1)
  assert.equal(world.submitted.length, 1)
})

test('the heads-up reaches the conversation through the host, and the usage reads the host', async () => {
  const world = new World()
  const tool = createTool(world, setupWith())
  await tool.turnStarted('t1')
  world.current = reading(150000)
  await tool.measure()
  assert.equal(world.appended.length, 1)
  assert.match(world.appended[0] ?? '', /^adacompact: the context is at 40 percent/)
  world.rateLimits = [{ kind: 'five_hour', percentUsed: 12 }]
  const usage = await tool.called({ action: 'usage' }, false)
  assert.match(usage.text, /context: 150,000 tokens\n/)
  assert.match(usage.text, /five_hour: 12 percent used/)
  assert.match(await tool.command(), /^adacompact: nothing is in hand/)
})

test('events are handled one at a time, in the order they came', async () => {
  const world = new World()
  const tool = createTool(world, setupWith())
  // All sent at once, none awaited: the answer must still be the one a strict order gives.
  const all = [
    tool.turnStarted('t1'),
    tool.called({ action: 'request', note: 'first' }, false),
    tool.called({ action: 'request', note: 'second' }, false),
    tool.called({ action: 'cancel' }, false),
    tool.called({ action: 'request', note: 'third' }, false),
    tool.turnEnded('t1', 'answer'),
  ]
  await Promise.all(all)
  assert.equal(tool.state().phase, 'settling')
  assert.equal(tool.state().request?.note, 'third')
})

test('the tool starts from a record the host kept', async () => {
  const world = new World()
  const kept: State = { ...initialState, lastCompactionAt: T0 - 60000, compactedAt: [T0 - 60000] }
  const tool = createTool(world, setupWith(), kept)
  await tool.loaded()
  await tool.turnStarted('t1')
  const answer = await tool.called({ action: 'request' }, false)
  assert.equal(answer.code, 'too-soon', 'a compaction of a minute ago still counts after a restart')
})
