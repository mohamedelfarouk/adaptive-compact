import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

/*
 * The adapter against Claude Code's own test kit: the plugin is loaded by the engine's host, and the
 * hooks registered here stand for the engine beneath it. The rules themselves are tested in
 * test/core, with no agent program; these tests show that the adapter wires them to the right calls.
 */

const TOOL = 'mcp__adacompact__adacompact'
const START = Date.UTC(2026, 11, 24, 1, 0, 0)

/** A call of the add-on's own tool. The name is not among the tools known when the types were written, hence the cast. */
const call = (input: Record<string, unknown>) => ({ tool: TOOL, ...input }) as never

type World = {
  tokens: number | undefined
  /** Where the session compacts by itself, as Claude Code says it at this moment. */
  autoAt: number
  compactions: (string | undefined)[]
  prompts: string[]
  logs: string[]
  statuses: (string | undefined)[]
}

/** Everything of Claude Code the adapter calls, answered from memory. */
const world = (on: On, tokens: number | undefined = 160000): World => {
  const w: World = { tokens, autoAt: 367000, compactions: [], prompts: [], logs: [], statuses: [] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { state: { status: 'idle' } } }) as never)
  on('session.usage', (_, e) => ({
    value: {
      startedAt: START,
      context: {
        ...(w.tokens === undefined ? {} : { tokens: w.tokens, percent: Math.floor(w.tokens / 10000) }),
        window: 1000000,
        ...(e?.breakdown === undefined ? {} : { breakdown: { isAutoCompactEnabled: true, autoCompactThreshold: w.autoAt, rawMaxTokens: 400000 } }),
      },
      rateLimits: [{ kind: 'five_hour', percentUsed: 12, resetsAt: new Date(START + 3600000).toISOString() }],
    },
  }) as never)
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('command.register', () => ({ value: { command: 'adacompact' } }))
  on('session.compact', (_, e) => {
    w.compactions.push(e.instructions)
    w.tokens = undefined
    return { messages: [{ role: 'user', text: 'The summary of the conversation so far.', toolUses: [] }], tokensBefore: 160000, tokensAfter: 20000 } as never
  })
  on('prompt.submit', (_, e) => {
    w.prompts.push(e.text)
    return { text: e.text }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.status', (_, e) => {
    w.statuses.push((e as { text?: string }).text)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    w.logs.push((e as { text: string }).text)
    return { value: undefined }
  })
  return w
}

const ended = (turnId: string, reason: 'answer' | 'aborted' | 'error' = 'answer') =>
  ({ answer: 'done', durationMs: 1000, isAborted: reason === 'aborted', turnId, reason }) as const

test('ask, the turn ends, the conversation is compacted with the keep text, the agent is woken with its note', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  mock.session(on)
  const w = world(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  const answer = await $.tool.call(call({ action: 'request', keep: 'the open bugs', note: 'State is in PLAN.md. Next: step 4.' }))
  expect(String(answer.result)).toBe(
    'adacompact: noted, at 43 percent (160,000 tokens). This turn ends now. The compaction follows, and then you are woken with your note.',
  )
  await $.turn.complete(ended('t1'))
  expect(w.compactions).toEqual([])

  await clock.advance(2000)
  expect(w.compactions).toEqual(['the open bugs'])
  expect(w.prompts).toEqual([
    '[adacompact] The compaction you asked for has run. Before: 160,000 tokens. After: 20,000 tokens.\n' +
      'This message comes from the adacompact tool, not from the user. Carry on from where you stopped. ' +
      'If nothing is left to do, say so in one line and stop.\n\n' +
      'Your note to yourself, written before the compaction:\nState is in PLAN.md. Next: step 4.',
  ])
  expect(w.statuses).toEqual(['compaction asked: it runs when this turn ends', 'compacting: asked by the agent itself', undefined])
})

test('a turn that was interrupted drops the request: nothing is compacted and nothing is submitted', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const session = mock.session(on)
  const w = world(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.tool.call(call({ action: 'request' }))
  await $.turn.complete(ended('t1', 'aborted'))
  await clock.advance(60000)

  expect(w.compactions).toEqual([])
  expect(w.prompts).toEqual([])
  const told = session.appended().map(row => JSON.stringify(row.message.content))
  expect(told.some(text => text.includes('was dropped, because the turn you asked in did not end with an answer'))).toBe(true)
})

test('the agent is told when the context passes a mark, in a line added to the conversation', async ($, on) => {
  mock.clock(on, { now: START })
  const session = mock.session(on)
  const w = world(on, 100000)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  w.tokens = 150000
  await $.turn.complete(ended('t1'))

  const told = session.appended().map(row => JSON.stringify(row.message.content))
  expect(told.length).toBe(1)
  expect(told[0]).toContain(
    'adacompact: the context is at 40 percent of the point where this session compacts by itself (150,000 of 367,000 tokens).',
  )
  expect(w.compactions).toEqual([])
})

test('in the middle of a turn the context is read after each tool call, and a mark passed there is said at once', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const session = mock.session(on)
  const w = world(on, 100000)
  on('tool.call', { tool: 'Read' }, () => ({ result: { type: 'text', file: { filePath: '/a', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } }) as never)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  expect(session.appended().length).toBe(0)

  w.tokens = 225000
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  const told = session.appended().map(row => JSON.stringify(row.message.content))
  expect(told.length).toBe(1)
  expect(told[0]).toContain('adacompact: the context is at 61 percent of the point where this session compacts by itself (225,000 of 367,000 tokens).')
  expect(w.compactions).toEqual([])
})

test('usage reads Claude Code: the context against the point where it compacts by itself, and the limits', async ($, on) => {
  mock.clock(on, { now: START })
  mock.session(on)
  world(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  const answer = await $.tool.call(call({ action: 'usage' }))
  expect(String(answer.result)).toBe(
    [
      'context: 160,000 tokens',
      '  43 percent of the point where this session compacts by itself (367,000 tokens)',
      "  16 percent of the model's window (1,000,000 tokens)",
      'five_hour: 12 percent used, resets in 1 h',
      'compactions by adacompact in the last hour: 0 of at most 3',
      'a request would be taken now',
    ].join('\n'),
  )
})

test('the point where the session compacts by itself is read again for the tool: what was read as the session started is not trusted', async ($, on) => {
  mock.clock(on, { now: START })
  mock.session(on)
  const w = world(on)
  w.autoAt = 967000

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  w.autoAt = 367000
  await $.turn.start({ text: 'go on', turnId: 't1' })
  const answer = await $.tool.call(call({ action: 'usage' }))
  expect(String(answer.result)).toContain('43 percent of the point where this session compacts by itself (367,000 tokens)')
})

test('in the first two minutes of a session that point is read at every reading, so a mark is said as soon as Claude Code knows it', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const session = mock.session(on)
  const w = world(on, 225000)
  w.autoAt = 967000
  on('tool.call', { tool: 'Read' }, () => ({ result: { type: 'text', file: { filePath: '/a', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } }) as never)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  expect(session.appended().length).toBe(0)

  w.autoAt = 367000
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  const told = session.appended().map(row => JSON.stringify(row.message.content))
  expect(told.length).toBe(1)
  expect(told[0]).toContain('(225,000 of 367,000 tokens)')
})

test('in an older session that point is read again once the last reading is a minute old', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const session = mock.session(on)
  const w = world(on, 225000)
  w.autoAt = 967000
  on('tool.call', { tool: 'Read' }, () => ({ result: { type: 'text', file: { filePath: '/a', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } }) as never)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(121000)
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  w.autoAt = 367000
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  expect(session.appended().length).toBe(0)

  await clock.advance(61000)
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  await clock.settle()
  const told = session.appended().map(row => JSON.stringify(row.message.content))
  expect(told.length).toBe(1)
  expect(told[0]).toContain('(225,000 of 367,000 tokens)')
})

test('with requests switched off in the settings, a request is refused', { options: { requests: false } }, async ($, on) => {
  mock.clock(on, { now: START })
  mock.session(on)
  const w = world(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  const answer = await $.tool.call(call({ action: 'request' }))
  expect(JSON.stringify(answer)).toContain("compaction requests are switched off in this session's settings")
  await $.turn.complete(ended('t1'))
  expect(w.compactions).toEqual([])
})
