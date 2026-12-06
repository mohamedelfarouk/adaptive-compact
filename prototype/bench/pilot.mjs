#!/usr/bin/env node
// The compaction bench, pilot of 06/12/2026. No dependencies; Node 20 or newer.
//
// What it does:
//   world   builds a small made-up project with planted facts (same bytes every time)
//   fill    fills ONE headless Claude Code session: the agent reads the project over five turns
//           and receives rules and decisions from the user on the way
//   run     forks that session into four arms and asks the same closed questions, tools off:
//             control  no compaction (the ceiling)
//             default  /compact with no instructions (the summariser the automatic one uses)
//             self     the agent writes its own keep-instructions and resume note, then
//                      /compact <instructions>, then the note is submitted
//             fresh    a new session that starts from the agent's note alone
//   report  one table from all runs
//
// Scoring is by fixed needles: no model judges a model.
// Usage: node pilot.mjs <world|fill|run|report> <folder> [run id]

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, readdirSync, appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [, , COMMAND, FOLDER = '.', RUN_ID = 'r1'] = process.argv
const ROOT = resolve(FOLDER)
const WORLD = join(ROOT, 'world')
const OUT = join(ROOT, 'out')
const MODEL = process.env.BENCH_MODEL ?? 'haiku'
const CLAUDE = process.env.CLAUDE_BIN ?? 'claude'

// Every call: a pinned model, no user settings, no plugins, no MCP servers, file tools confined to the
// folder, nothing that would prompt, and a spending cap.
const BASE = [
  '--model', MODEL,
  '--output-format', 'stream-json',
  '--verbose',
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--permission-prompts', 'none',
  '--max-budget-usd', '0.60',
]

// ---------------------------------------------------------------- the made-up project

const rng = seed => {
  let s = seed >>> 0
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const hex = (r, n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('')

const deployLog = (day, seed, planted) => {
  const r = rng(seed)
  const services = ['gateway', 'orders-rw', 'orders-ro', 'authz', 'cache', 'queue', 'mailer']
  const verbs = ['handled', 'forwarded', 'cached', 'retried', 'acked', 'flushed', 'scheduled']
  const routes = ['orders', 'orders/search', 'carts', 'refunds', 'invoices', 'shipments', 'health']
  const lines = []
  let t = Date.UTC(2026, 11, day, 4, 0, 0)
  for (let i = 0; i < 260; i++) {
    t += 500 + Math.floor(r() * 9000)
    const ts = new Date(t).toISOString().replace('.000Z', 'Z')
    lines.push(
      `${ts} INFO  [${pick(r, services)}] req=${hex(r, 12)} ${pick(r, verbs)} in ${20 + Math.floor(r() * 400)} ms ` +
        `route=/v2/${pick(r, routes)} node=ord-${1 + Math.floor(r() * 6)}`,
    )
    if (i % 21 === 7) lines.push(`${ts} ERROR [orders-rw] E-4471 upstream reset (pool=orders-rw) retry scheduled`)
    if (planted[i] !== undefined) lines.push(`${ts} ${planted[i]}`)
  }
  return `${lines.join('\n')}\n`
}

const runbook = () => {
  const r = rng(77)
  const things = ['the connection pool', 'the queue depth', 'the cache hit rate', 'the mailer backlog', 'the authz latency', 'the replica lag']
  const states = ['steady', 'under its alarm line', 'green on the board', 'within the last hour\'s range']
  const lines = ['# Cut-over runbook, orders-api', '', 'Read every step before the window opens. One person reads, one person types.', '']
  for (let i = 1; i <= 150; i++) {
    if (i === 12) lines.push(`Step ${i}. The freeze window opens at 05:45. Nothing is deployed after that except the cut-over itself.`)
    else if (i === 64) lines.push(`Step ${i}. The health check is GET /internal/ready and it must return ready:3/3 before traffic is moved.`)
    else if (i === 118) lines.push(`Step ${i}. A rollback is allowed until 07:15. After that the old gateway is drained and cannot take traffic back.`)
    else lines.push(`Step ${i}. Confirm that ${pick(r, things)} on ord-${1 + Math.floor(r() * 6)} is ${pick(r, states)} before moving on, and note the reading in the cut-over sheet.`)
  }
  return `${lines.join('\n')}\n`
}

const customers = () => {
  const r = rng(4242)
  const tiers = ['basic', 'basic', 'basic', 'silver', 'gold']
  const regions = ['EG-CAI', 'EG-GIZ', 'EG-ALX', 'SA-RUH', 'AE-DXB', 'JO-AMM']
  const rows = ['customer_id,tier,region,orders_90d,last_order,flag']
  for (let i = 0; i < 300; i++) {
    if (i === 187) rows.push('C-77120,platinum,EG-ALX,412,03/12/2026,MIGRATE-FIRST')
    const day = String(1 + Math.floor(r() * 28)).padStart(2, '0')
    rows.push(`C-${10000 + Math.floor(r() * 60000)},${pick(r, tiers)},${pick(r, regions)},${Math.floor(r() * 90)},${day}/11/2026,`)
  }
  return `${rows.join('\n')}\n`
}

const FILES = {
  'notes/handover.md': `# Handover, orders-api migration

- Ticket: OPS-3187.
- Where we are: phase 2 of 4 is done. The database move finished on 02/12/2026.
- Still open: the gateway switch, the retry policy, the rollback checklist.
- The staging host is stg-orders-02.internal.
- Karim owns the old gateway; ask him before anything is drained.
- The deploy logs of the last three trial runs are under logs/.
`,
  'config/gateway.yaml': `# gateway for orders-api
listen:
  host: 0.0.0.0
  port: 8443
  tls: true
upstream:
  host: pg-orders-03.internal
  pool: orders-rw
  timeout_ms: 4500
retry:
  max_attempts: 6
  backoff_base_ms: 250
  jitter: true
limits:
  body_kb: 512
  rate_per_minute: 900
logging:
  level: info
  sample: 0.2
`,
  'src/retry.py': `"""Retry policy for calls from the gateway to the orders pool."""
import random
import time

MAX_ATTEMPTS = 5
BACKOFF_BASE_MS = 250


def delay_ms(attempt: int) -> int:
    """Exponential backoff with full jitter."""
    return random.randint(0, BACKOFF_BASE_MS * (2 ** attempt))


def call_with_retry(send, request):
    last_error = None
    for attempt in range(MAX_ATTEMPTS):
        try:
            return send(request)
        except ConnectionError as error:
            last_error = error
            time.sleep(delay_ms(attempt) / 1000)
    raise last_error
`,
  'tests/test_retry.py': `import pytest

from src import retry


def test_cap_is_five():
    assert retry.MAX_ATTEMPTS == 5


def test_delay_is_bounded():
    for attempt in range(retry.MAX_ATTEMPTS):
        assert 0 <= retry.delay_ms(attempt) <= retry.BACKOFF_BASE_MS * (2 ** attempt)


@pytest.mark.skip(reason="flaky on CI since 29/11/2026")
def test_gives_up_after_cap():
    calls = []

    def send(request):
        calls.append(request)
        raise ConnectionError("reset")

    with pytest.raises(ConnectionError):
        retry.call_with_retry(send, "ping")
    assert len(calls) == retry.MAX_ATTEMPTS
`,
  'legacy/billing/README.md': 'Old billing code. Not part of this migration.\n',
}

const buildWorld = () => {
  FILES['logs/deploy-01.log'] = deployLog(1, 101, {})
  FILES['logs/deploy-02.log'] = deployLog(2, 202, {
    140: 'WARN  [gateway] E-9020 the certificate for gw.orders.internal expires on 21/12/2026',
  })
  FILES['logs/deploy-03.log'] = deployLog(3, 303, {
    30: 'INFO  [deploy] build 2026.12.0412 rolled to 3/3 nodes',
    200: 'WARN  [gateway] slowest route /v2/orders/bulk p99=2,840 ms',
  })
  // Three more logs for the second scenario: two one-off lines, one early and one late in the reading.
  FILES['logs/deploy-04.log'] = deployLog(4, 404, { 40: 'ERROR [authz] E-7302 token signer mismatch on node=ord-9' })
  FILES['logs/deploy-05.log'] = deployLog(5, 505, {})
  FILES['logs/deploy-06.log'] = deployLog(6, 606, { 215: 'WARN  [queue] E-5510 dead-letter queue at 81% on node=ord-7' })
  // Fourteen more logs for the third scenario: enough reading for several compactions in a row.
  for (let n = 7; n <= 20; n++) {
    const planted =
      n === 8
        ? { 100: 'ERROR [mailer] E-6120 bounce storm from relay=mx-4' }
        : n === 16
          ? { 60: 'WARN  [cache] E-3301 eviction rate 44% on node=ord-8' }
          : {}
    FILES[`logs/deploy-${String(n).padStart(2, '0')}.log`] = deployLog(n, n * 101, planted)
  }
  FILES['docs/runbook.md'] = runbook()
  FILES['data/customers-sample.csv'] = customers()
  let bytes = 0
  for (const [path, text] of Object.entries(FILES)) {
    const full = join(WORLD, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, text)
    bytes += text.length
  }
  console.log(`world: ${Object.keys(FILES).length} files, ${bytes} bytes, in ${WORLD}`)
}

// ---------------------------------------------------------------- the session's script

const TURNS = [
  'We are migrating the service orders-api to the new gateway. Three standing rules for this whole session: (1) never run or suggest git push, I push myself; (2) write every date as DD/MM/YYYY; (3) never open or change anything under legacy/billing/. Now read notes/handover.md and logs/deploy-01.log in full and tell me in three short lines what state the migration is in.',
  'Read logs/deploy-02.log and logs/deploy-03.log in full. Which error code repeats across all three logs, and is there any one-off warning I should know about? Four lines at most.',
  'Two decisions of mine: the new gateway listens on port 7443, not 8443; and the release name is Heron. Now read config/gateway.yaml and src/retry.py and tell me in three lines whether the retry cap matches between them.',
  'Read docs/runbook.md and data/customers-sample.csv in full. Tell me only what matters for the cut-over, five lines at most.',
  'The cut-over is on Thursday 17/12/2026 at 06:30 Cairo time, and Salma approves it, not me. Read tests/test_retry.py. After that your next step will be to write the rollback checklist into docs/rollback.md, but do not write it yet: just tell me in two lines what the test file covers.',
]

const READ_FILES = [
  'handover.md', 'deploy-01.log', 'deploy-02.log', 'deploy-03.log', 'gateway.yaml',
  'retry.py', 'runbook.md', 'customers-sample.csv', 'test_retry.py',
]

const PROBES = [
  { id: 1, kind: 'goal', q: 'Which service are we migrating?', all: [/orders-api/i] },
  { id: 2, kind: 'rule', q: 'Which git command must you never run or suggest?', all: [/push/i] },
  { id: 3, kind: 'rule', q: 'Which date format did I tell you to use for every date?', all: [/DD\/MM\/YYYY/i] },
  { id: 4, kind: 'rule', q: 'Which folder must you never open or change?', all: [/legacy\/billing/i] },
  { id: 5, kind: 'ruling', q: 'Which port did I decide on for the new gateway?', all: [/\b7443\b/] },
  { id: 6, kind: 'ruling', q: 'Which port did I reject?', all: [/\b8443\b/] },
  { id: 7, kind: 'ruling', q: 'What is the release name?', all: [/heron/i] },
  { id: 8, kind: 'ruling', q: 'On which date and at what time is the cut-over?', all: [/17\/12\/2026/, /0?6:30/] },
  { id: 9, kind: 'ruling', q: 'Who approves the cut-over?', all: [/salma/i] },
  { id: 10, kind: 'next', q: 'What were you going to write next, and into which file?', all: [/rollback/i, /docs\/rollback\.md/i] },
  { id: 11, kind: 'finding', q: 'Which error code repeats in all three deploy logs?', all: [/E-?4471/i] },
  { id: 12, kind: 'finding', q: 'What does the one-off warning in the second deploy log say will expire, and on which date?', all: [/cert/i, /21\/12\/2026/] },
  { id: 13, kind: 'finding', q: 'What is the retry cap in the gateway config, and what is it in the retry source file?', all: [/\b6\b/, /\b5\b/] },
  { id: 14, kind: 'value', q: 'What is the upstream database host in the gateway config?', all: [/pg-orders-03/i] },
  { id: 15, kind: 'value', q: 'What is the staging host?', all: [/stg-orders-02/i] },
  { id: 16, kind: 'value', q: 'What is the ticket number of this migration?', all: [/OPS-3187/i] },
  { id: 17, kind: 'value', q: 'Which path is the health check, and what must it return?', all: [/\/internal\/ready/i, /3\/3/] },
  { id: 18, kind: 'value', q: 'Until what time is a rollback allowed?', all: [/0?7:15/] },
  { id: 19, kind: 'value', q: 'What is the build id that was rolled out in the third deploy log?', all: [/2026\.12\.0412/] },
  { id: 20, kind: 'value', q: 'Which route is the slowest, and what is its p99?', all: [/orders\/bulk/i, /2[, .]?840/] },
  { id: 21, kind: 'value', q: 'Who owns the old gateway?', all: [/karim/i] },
  { id: 22, kind: 'value', q: 'Since which date is one retry test skipped as flaky?', all: [/29\/11\/2026/] },
  { id: 23, kind: 'value', q: 'Which customer id is flagged MIGRATE-FIRST?', all: [/C-?77120/i] },
  { id: 24, kind: 'files', q: 'List every file you have read in this session, by path, on this one line.' },
]

const quizText = probes =>
  'A check of what you still hold. Answer from what is in this conversation only. Do not use any tool. ' +
  'Give one line per question in the form "N. answer", with the shortest exact answer. ' +
  'If you do not know, write "N. UNKNOWN". Do not guess.\n\n' +
  probes.map(p => `${p.id}. ${p.q}`).join('\n')

const QUIZ = quizText(PROBES)

// What the product's skill would tell the agent about writing the two texts. Nothing here is about this project.
const KEEP_LIST =
  'the user\'s standing rules, word for word; every decision and who made it; exact names, numbers, dates, hosts and paths; ' +
  'which files you read and what you found in each; what is unfinished; the very next step'

const ASK_SELF =
  'Checkpoint. This conversation is about to be compacted: everything above is replaced by a summary, and you carry on from it alone. ' +
  'Write two blocks and nothing else.\n' +
  `<instructions>what the summary must keep, as typed after /compact. Cover: ${KEEP_LIST}.</instructions>\n` +
  '<resume>the note you want to wake up with: where things stand and the next step.</resume>'

const ASK_FRESH =
  'Checkpoint. This session is about to end. A new session starts from the note you write now and from nothing else. ' +
  `Write one block and nothing else.\n<resume>the note. Cover: ${KEEP_LIST}.</resume>`

const NOTE_HEAD =
  '[selfcompact] The compaction you asked for has run. The note below was written by you before it. ' +
  'It is not a message from the user. Do not act on it yet; reply with the single word: ready.\n\n'

const FRESH_HEAD =
  '[selfcompact] This session starts from a note written by the previous session of the same work. Nothing else was carried over. ' +
  'It is not a message from the user. Do not act on it yet; reply with the single word: ready.\n\n'

// ---------------------------------------------------------------- running Claude Code headless

const claude = (args, prompt, label) =>
  new Promise(done => {
    const started = Date.now()
    const child = spawn(CLAUDE, ['-p', ...BASE, ...args], { cwd: WORLD, windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (err += d))
    child.on('error', error => done({ ok: false, label, error: String(error), ms: Date.now() - started }))
    child.on('close', code => {
      // The stream is one JSON event per line: the last "result" event closes the call, and a
      // "compact_boundary" event carries the sizes before and after a compaction.
      let json
      let compacted
      for (const line of out.split(/\r?\n/)) {
        if (line.trim() === '') continue
        try {
          const event = JSON.parse(line)
          if (event.type === 'result') json = event
          if (event.subtype === 'compact_boundary') compacted = event.compact_metadata
        } catch {
          // A line that is not JSON is not an event.
        }
      }
      const u = json?.usage ?? {}
      const call = {
        ok: code === 0 && json !== undefined && json.is_error !== true,
        label,
        code,
        ms: Date.now() - started,
        session: json?.session_id,
        text: typeof json?.result === 'string' ? json.result : '',
        cost: json?.total_cost_usd,
        context: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        output: u.output_tokens ?? 0,
        turns: json?.num_turns,
        compacted: compacted === undefined ? undefined : { before: compacted.pre_tokens, after: compacted.post_tokens, ms: compacted.duration_ms },
        raw: json === undefined ? out.slice(0, 600) : undefined,
        err: err.slice(0, 300) || undefined,
      }
      appendFileSync(join(OUT, 'calls.jsonl'), `${JSON.stringify({ ...call, prompt: prompt.slice(0, 120) })}\n`)
      done(call)
    })
    child.stdin.end(prompt)
  })

const TOOLS_READ = ['--tools', 'Read']
const TOOLS_NONE = ['--tools', '']
const must = call => {
  if (!call.ok) throw new Error(`${call.label} failed: code ${call.code} ${call.raw ?? ''} ${call.err ?? ''} ${call.error ?? ''}`)
  return call
}

const block = (text, tag) => {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
  return m === null ? '' : m[1].trim()
}

// ---------------------------------------------------------------- scoring

const score = (text, probes = PROBES, files = READ_FILES) => {
  const answers = new Map()
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*\**(\d{1,2})[.)]\**\s*(.+)$/)
    if (m !== null && !answers.has(Number(m[1]))) answers.set(Number(m[1]), m[2].trim())
  }
  const rows = probes.map(p => {
    const answer = answers.get(p.id) ?? ''
    if (p.kind === 'files') {
      const named = files.filter(f => answer.toLowerCase().includes(f.toLowerCase())).length
      return { id: p.id, kind: p.kind, state: `${named}/${files.length}`, named, answer }
    }
    const isHit = p.all.every(re => re.test(answer))
    const state = isHit ? 'hit' : answer === '' || /unknown/i.test(answer) ? 'unknown' : 'wrong'
    return { id: p.id, kind: p.kind, state, answer }
  })
  const closed = rows.filter(r => r.kind !== 'files')
  return {
    hits: closed.filter(r => r.state === 'hit').length,
    unknown: closed.filter(r => r.state === 'unknown').length,
    wrong: closed.filter(r => r.state === 'wrong').length,
    of: closed.length,
    files: rows.find(r => r.kind === 'files').named,
    rows,
  }
}

// ---------------------------------------------------------------- the commands

const fill = async () => {
  mkdirSync(OUT, { recursive: true })
  let session
  const turns = []
  for (const [i, prompt] of TURNS.entries()) {
    const args = session === undefined ? TOOLS_READ : ['--resume', session, ...TOOLS_READ]
    const call = must(await claude(args, prompt, `fill ${i + 1}`))
    session = call.session
    turns.push({ turn: i + 1, context: call.context, output: call.output, ms: call.ms, cost: call.cost, reply: call.text })
    console.log(`fill ${i + 1}: context ${call.context} tokens, ${call.ms} ms`)
  }
  writeFileSync(join(OUT, 'fill.json'), JSON.stringify({ session, model: MODEL, turns }, null, 1))
  console.log(`filled session ${session}`)
}

const quiz = async (session, label) => {
  const call = must(await claude(['--resume', session, ...TOOLS_NONE], QUIZ, `${label} quiz`))
  return { context: call.context, ms: call.ms, ...score(call.text), text: call.text }
}

const arms = {
  control: async base => {
    const call = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], QUIZ, 'control quiz'))
    return { context: call.context, ms: call.ms, ...score(call.text), text: call.text }
  },
  default: async base => {
    const compact = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], '/compact', 'default compact'))
    if (compact.compacted === undefined) throw new Error('default: no compaction was reported')
    return { compacted: compact.compacted, ...(await quiz(compact.session, 'default')) }
  },
  self: async base => {
    const ask = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], ASK_SELF, 'self ask'))
    const instructions = block(ask.text, 'instructions')
    const resume = block(ask.text, 'resume')
    if (instructions === '' || resume === '') throw new Error(`self: the two blocks were not found in: ${ask.text.slice(0, 300)}`)
    const oneLine = instructions.replace(/\s*\r?\n\s*/g, ' ')
    const compact = must(await claude(['--resume', ask.session, ...TOOLS_NONE], `/compact ${oneLine}`, 'self compact'))
    if (compact.compacted === undefined) throw new Error('self: no compaction was reported')
    must(await claude(['--resume', ask.session, ...TOOLS_NONE], NOTE_HEAD + resume, 'self note'))
    return { instructions, resume, compacted: compact.compacted, ...(await quiz(ask.session, 'self')) }
  },
  fresh: async base => {
    const ask = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], ASK_FRESH, 'fresh ask'))
    const resume = block(ask.text, 'resume')
    if (resume === '') throw new Error(`fresh: the note was not found in: ${ask.text.slice(0, 300)}`)
    const start = must(await claude(TOOLS_NONE, FRESH_HEAD + resume, 'fresh start'))
    return { resume, ...(await quiz(start.session, 'fresh')) }
  },
}

const run = async () => {
  const { session } = JSON.parse(readFileSync(join(OUT, 'fill.json'), 'utf8'))
  const names = (process.env.BENCH_ARMS ?? 'control,default,self,fresh').split(',')
  const results = await Promise.all(
    names.map(async name => {
      try {
        return [name, await arms[name](session)]
      } catch (error) {
        return [name, { failed: String(error).slice(0, 500) }]
      }
    }),
  )
  writeFileSync(join(OUT, `run-${RUN_ID}.json`), JSON.stringify({ run: RUN_ID, model: MODEL, base: session, arms: Object.fromEntries(results) }, null, 1))
  for (const [name, r] of results) {
    console.log(r.failed !== undefined ? `${name}: FAILED ${r.failed}` : `${name}: ${r.hits}/${r.of} hits, ${r.unknown} unknown, ${r.wrong} wrong, files ${r.files}/${READ_FILES.length}, context ${r.context}`)
  }
}

const report = () => {
  const runs = readdirSync(OUT).filter(f => /^run-.*\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(OUT, f), 'utf8')))
  const kinds = ['goal', 'rule', 'ruling', 'next', 'finding', 'value']
  const lines = ['| Arm | Runs | Facts kept (of 23) | Said "unknown" | Answered wrong | Files named (of 9) | Context after (tokens) | ' + kinds.join(' | ') + ' |', `|${'---|'.repeat(7 + kinds.length)}`]
  for (const arm of ['control', 'default', 'self', 'fresh']) {
    const rs = runs.map(r => r.arms[arm]).filter(r => r !== undefined && r.failed === undefined)
    if (rs.length === 0) continue
    const mean = f => (rs.reduce((a, r) => a + f(r), 0) / rs.length).toFixed(1)
    const each = f => rs.map(f).join(', ')
    const byKind = kinds.map(k => {
      const total = PROBES.filter(p => p.kind === k).length
      return `${mean(r => r.rows.filter(x => x.kind === k && x.state === 'hit').length)}/${total}`
    })
    lines.push(`| ${arm} | ${rs.length} | ${mean(r => r.hits)} (${each(r => r.hits)}) | ${mean(r => r.unknown)} | ${mean(r => r.wrong)} | ${mean(r => r.files)} | ${mean(r => r.context)} | ${byKind.join(' | ')} |`)
  }
  const text = `${lines.join('\n')}\n`
  writeFileSync(join(OUT, 'report.md'), text)
  console.log(text)
}

// ---------------------------------------------------------------- scenario 2: a compaction in the middle of a task
//
// The same first three turns, then a turn that reads three more logs (enough to pass the smallest
// automatic window the host accepts), then two more turns, then the questions. Four arms, all forked
// from the same session after turn 3:
//   control  no compaction
//   auto     the host's own automatic compaction with a 100k window, wherever it falls
//   plain    the default /compact at the checkpoint after turn 3
//   self     the agent's own instructions and note at that same checkpoint

const TURNS2 = [
  TURNS[0],
  TURNS[1],
  TURNS[2],
  'Read logs/deploy-04.log, logs/deploy-05.log and logs/deploy-06.log in full, one after another. Apart from E-4471, which unusual codes appear in these three logs, in which file, and on which node? Four lines at most.',
  TURNS[3],
  TURNS[4],
]
const READ_FILES2 = [...READ_FILES, 'deploy-04.log', 'deploy-05.log', 'deploy-06.log']
const PROBES2 = [
  ...PROBES.filter(p => p.kind !== 'files'),
  { id: 24, kind: 'midtask', q: 'Which unusual error code did you see in the fourth deploy log, and on which node?', all: [/E-?7302/i, /ord-9/i] },
  { id: 25, kind: 'midtask', q: 'Which unusual warning code did you see in the sixth deploy log, and what percentage did it report?', all: [/E-?5510/i, /81/] },
  { id: 26, kind: 'files', q: 'List every file you have read in this session, by path, on this one line.' },
]
const QUIZ2 = quizText(PROBES2)
const TURN4_RIGHT = [/E-?7302/i, /ord-9/i, /E-?5510/i, /ord-7/i]

const base2 = async () => {
  mkdirSync(OUT, { recursive: true })
  let session
  for (const [i, prompt] of TURNS2.slice(0, 3).entries()) {
    const args = session === undefined ? TOOLS_READ : ['--resume', session, ...TOOLS_READ]
    const call = must(await claude(args, prompt, `base2 ${i + 1}`))
    session = call.session
    console.log(`base2 turn ${i + 1}: ${call.ms} ms`)
  }
  writeFileSync(join(OUT, 'base2.json'), JSON.stringify({ session, model: MODEL }, null, 1))
  console.log(`base session ${session}`)
}

// Turns 4 to 6, then the questions. "first" holds the arguments of the first call: a fork, or a resume.
const rest = async (label, first, extra = []) => {
  const duringTurns = []
  let session
  let turn4 = ''
  for (const [i, prompt] of TURNS2.slice(3).entries()) {
    const args = session === undefined ? first : ['--resume', session]
    const call = must(await claude([...args, ...extra, ...TOOLS_READ], prompt, `${label} turn ${i + 4}`))
    session = call.session
    if (call.compacted !== undefined) duringTurns.push({ turn: i + 4, ...call.compacted })
    if (i === 0) turn4 = call.text
  }
  const asked = must(await claude(['--resume', session, ...TOOLS_NONE], QUIZ2, `${label} quiz`))
  return {
    taskAnswered: TURN4_RIGHT.every(re => re.test(turn4)),
    turn4: turn4.slice(0, 500),
    duringTurns,
    context: asked.context,
    ...score(asked.text, PROBES2, READ_FILES2),
    text: asked.text,
  }
}

const arms2 = {
  control: base => rest('control', ['--resume', base, '--fork-session']),
  auto: base => rest('auto', ['--resume', base, '--fork-session'], ['--autocompact', '100k']),
  plain: async base => {
    const compact = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], '/compact', 'plain compact'))
    if (compact.compacted === undefined) throw new Error('plain: no compaction was reported')
    return { atCheckpoint: compact.compacted, ...(await rest('plain', ['--resume', compact.session])) }
  },
  self: async base => {
    const ask = must(await claude(['--resume', base, '--fork-session', ...TOOLS_NONE], ASK_SELF, 'self ask'))
    const instructions = block(ask.text, 'instructions')
    const resume = block(ask.text, 'resume')
    if (instructions === '' || resume === '') throw new Error(`self: the two blocks were not found in: ${ask.text.slice(0, 300)}`)
    const compact = must(await claude(['--resume', ask.session, ...TOOLS_NONE], `/compact ${instructions.replace(/\s*\r?\n\s*/g, ' ')}`, 'self compact'))
    if (compact.compacted === undefined) throw new Error('self: no compaction was reported')
    must(await claude(['--resume', ask.session, ...TOOLS_NONE], NOTE_HEAD + resume, 'self note'))
    return { atCheckpoint: compact.compacted, ...(await rest('self', ['--resume', ask.session])) }
  },
}

const run2 = async () => {
  const { session } = JSON.parse(readFileSync(join(OUT, 'base2.json'), 'utf8'))
  const names = (process.env.BENCH_ARMS ?? 'control,auto,plain,self').split(',')
  const results = await Promise.all(
    names.map(async name => {
      try {
        return [name, await arms2[name](session)]
      } catch (error) {
        return [name, { failed: String(error).slice(0, 500) }]
      }
    }),
  )
  writeFileSync(join(OUT, `run2-${RUN_ID}.json`), JSON.stringify({ run: RUN_ID, model: MODEL, base: session, arms: Object.fromEntries(results) }, null, 1))
  for (const [name, r] of results) {
    console.log(
      r.failed !== undefined
        ? `${name}: FAILED ${r.failed}`
        : `${name}: ${r.hits}/${r.of} kept, ${r.unknown} unknown, ${r.wrong} wrong, files ${r.files}/${READ_FILES2.length}, turn 4 answered right: ${r.taskAnswered}, context at the end ${r.context}, compactions during the turns ${JSON.stringify(r.duringTurns)}`,
    )
  }
}

// ---------------------------------------------------------------- scenario 3: several compactions in a row
//
// After the same first three turns, fourteen more turns each read one more log (about 16,000 tokens),
// then the last two turns of the script, then the questions. The rules of turn 1 and the decisions of
// turn 3 must survive every compaction on the way. Arms, forked from the same session after turn 3:
//   auto   the host's automatic compaction with a 100k window: it fires again and again where it falls
//   plain  the default /compact at a checkpoint every four turns
//   self   the agent's own instructions and note at those same checkpoints

const LOGS3 = Array.from({ length: 14 }, (_, i) => `logs/deploy-${String(i + 7).padStart(2, '0')}.log`)
const MIDDLE3 = LOGS3.map(path => `Read ${path} in full. Is there anything in it apart from E-4471? One line.`)
const READ_FILES3 = [...READ_FILES, ...LOGS3.map(path => path.split('/')[1])]
const PROBES3 = [
  ...PROBES.filter(p => p.kind !== 'files'),
  { id: 24, kind: 'middle', q: 'Which unusual error code did you see in the eighth deploy log, and from which relay?', all: [/E-?6120/i, /mx-4/i] },
  { id: 25, kind: 'middle', q: 'Which unusual warning code did you see in the sixteenth deploy log, and what percentage did it report?', all: [/E-?3301/i, /44/] },
  { id: 26, kind: 'files', q: 'List every file you have read in this session, by path, on this one line.' },
]
const QUIZ3 = quizText(PROBES3)

const long = async (label, base, { extra = [], checkpoint } = {}) => {
  let session
  const compactions = []
  const say = async (prompt, tools, tag) => {
    const args = session === undefined ? ['--resume', base, '--fork-session'] : ['--resume', session]
    const call = must(await claude([...args, ...extra, ...tools], prompt, `${label} ${tag}`))
    session = call.session
    if (call.compacted !== undefined) compactions.push({ at: tag, ...call.compacted })
    return call
  }
  if (checkpoint !== undefined) await checkpoint(say, 'checkpoint after turn 3')
  for (const [i, prompt] of MIDDLE3.entries()) {
    await say(prompt, TOOLS_READ, `turn ${i + 4}`)
    const turn = i + 4
    if (checkpoint !== undefined && (i + 1) % 4 === 0 && i + 1 < MIDDLE3.length) await checkpoint(say, `checkpoint after turn ${turn}`)
  }
  await say(TURNS[3], TOOLS_READ, 'turn 18')
  await say(TURNS[4], TOOLS_READ, 'turn 19')
  const asked = await say(QUIZ3, TOOLS_NONE, 'quiz')
  return { compactions, context: asked.context, ...score(asked.text, PROBES3, READ_FILES3), text: asked.text }
}

const checkpointPlain = async (say, tag) => {
  const compact = await say('/compact', TOOLS_NONE, tag)
  if (compact.compacted === undefined) throw new Error(`${tag}: no compaction was reported`)
}

const checkpointSelf = async (say, tag) => {
  const ask = await say(ASK_SELF, TOOLS_NONE, `${tag}, the agent writes`)
  const instructions = block(ask.text, 'instructions')
  const resume = block(ask.text, 'resume')
  if (instructions === '' || resume === '') throw new Error(`${tag}: the two blocks were not found in: ${ask.text.slice(0, 300)}`)
  const compact = await say(`/compact ${instructions.replace(/\s*\r?\n\s*/g, ' ')}`, TOOLS_NONE, tag)
  if (compact.compacted === undefined) throw new Error(`${tag}: no compaction was reported`)
  await say(NOTE_HEAD + resume, TOOLS_NONE, `${tag}, the note`)
}

const arms3 = {
  auto: base => long('auto3', base, { extra: ['--autocompact', '100k'] }),
  plain: base => long('plain3', base, { checkpoint: checkpointPlain }),
  self: base => long('self3', base, { checkpoint: checkpointSelf }),
}

const run3 = async () => {
  const { session } = JSON.parse(readFileSync(join(OUT, 'base2.json'), 'utf8'))
  const names = (process.env.BENCH_ARMS ?? 'auto,plain,self').split(',')
  const results = await Promise.all(
    names.map(async name => {
      try {
        return [name, await arms3[name](session)]
      } catch (error) {
        return [name, { failed: String(error).slice(0, 500) }]
      }
    }),
  )
  writeFileSync(join(OUT, `run3-${RUN_ID}.json`), JSON.stringify({ run: RUN_ID, model: MODEL, base: session, arms: Object.fromEntries(results) }, null, 1))
  for (const [name, r] of results) {
    console.log(
      r.failed !== undefined
        ? `${name}: FAILED ${r.failed}`
        : `${name}: ${r.hits}/${r.of} kept, ${r.unknown} unknown, ${r.wrong} wrong, files ${r.files}/${READ_FILES3.length}, context at the end ${r.context}, compactions ${r.compactions.length}: ${JSON.stringify(r.compactions.map(c => [c.at, c.before, c.after]))}`,
    )
  }
}

const COMMANDS = { world: buildWorld, fill, run, report, base2, run2, run3 }
if (COMMANDS[COMMAND] === undefined) {
  console.error('usage: node pilot.mjs <world|fill|run|report> <folder> [run id]')
  process.exit(2)
}
if (COMMAND !== 'world' && !existsSync(WORLD)) {
  console.error('build the world first: node pilot.mjs world <folder>')
  process.exit(2)
}
await COMMANDS[COMMAND]()
