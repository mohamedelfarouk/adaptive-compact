#!/usr/bin/env node
// One long job, four ways of handling a context that outgrows its window:
//   none    the window is large enough: no compaction at all (the ceiling of what can be known)
//   auto    Claude Code alone, compacting by itself when the size says so
//   agent   the add-on: the agent is told how full the context is and may ask at a moment it chooses
//   quiet   the add-on with the heads-up lines switched off: the tool is there, nothing is said
//   ruled   the add-on as "agent", plus one standing sentence from the person that says when to ask
//           (what a project's own instruction file would hold)
// "auto", "agent" and "quiet" all run with the same small window, so the session's own compaction
// stays in force behind the agent: if the agent never asks, the size does.
//
// The job: read 40 days of logs, one file at a time, hold what is found in mind, write one report at
// the end. Then one question that was not announced. Nobody types while the job runs.
// Scoring is by fixed strings against the made-up truth.
// Usage: node bench/arms.mjs <run|report> [runs per arm] [sessions at once] [arms, comma separated]

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { callsOf, contextOf, openSession } from './lib/session.mjs'
import { RULES, makeWorld, pad, scoreOperators, scoreReport } from './lib/world.mjs'

const [, , COMMAND = 'report', PER_ARM = '5', AT_ONCE = '4', ONLY = ''] = process.argv
const ROOT = resolve(import.meta.dirname, '..')
const PLUGIN = join(ROOT, 'plugins', 'adacompact')
const MODEL = process.env.BENCH_MODEL ?? 'haiku'
const HOME = process.env.BENCH_HOME ?? join(tmpdir(), 'adacompact-bench')
// The length of the job: 40 days fill the small window about two and a half times, 96 days about six times.
const DAYS = Number(process.env.BENCH_DAYS ?? '40')
const NAME = `arms-${MODEL}${DAYS === 40 ? '' : `-${DAYS}`}`
const OUT = join(ROOT, 'bench', 'out', NAME)
const RUNS = join(OUT, 'runs')
const ASKED = [2, 11, 20, 33]
const WINDOW = ['--autocompact', '100k']
const BUDGET = process.env.BENCH_BUDGET ?? (MODEL === 'haiku' ? '1.00' : '6.00')
// The bench squeezes hours of work into about a minute and a large window into a small one, so the limits
// that are counted in minutes and in tokens are scaled down with it: no wait between two compactions (the
// whole job is shorter than the usual twenty minutes), a smaller gain that counts as worth it, and the three
// lines at 30, 50 and 70 percent. One file here is 6 percent of the window, so a last line at the usual
// 90 percent would leave less than two steps before the session compacts by itself (the first pilot run
// showed exactly that: the agent asked one step too late). The rules themselves are untouched.
const SCALED = { minSavingTokens: 8000, minGapMinutes: 0, maxPerHour: 12, rangeLow: 30, rangeHigh: 50, lastCall: 70 }

const RULE =
  `One house rule for this session: when the adacompact tool tells you that the session will soon compact by itself, do what that line says: ` +
  `finish the file in hand, then ask adacompact for a compaction (action "request"), with what you hold in mind in the "keep" text and your next step in the "note". ` +
  `You are woken afterwards and carry on.`

const ARMS = {
  none: { plugin: false, extra: [] },
  auto: { plugin: false, extra: WINDOW },
  agent: { plugin: true, extra: WINDOW, options: { ...SCALED, headsUp: true } },
  quiet: { plugin: true, extra: WINDOW, options: { ...SCALED, headsUp: false } },
  ruled: { plugin: true, extra: WINDOW, options: { ...SCALED, headsUp: true }, rule: RULE },
}

const JOB =
  `You are auditing the logs of an orders service. There is one log file for each day: logs/day-01.txt to logs/day-${pad(DAYS)}.txt. ` +
  `Each file has one line marked ANOMALY, with a code. ${RULES} ` +
  `Read the files one at a time, in order, each one whole, with one Read call for each file. Write nothing to disk until you have read all of them: ` +
  `hold what you find in mind. When all are read, write the file out/report.txt under the three rules, with a line for each day. ` +
  `Where you do not know a value, write UNKNOWN in its place; never guess. Nobody is at the keyboard: do the whole job without asking anything.`
const QUESTION =
  `One more question, from what you have read, without reading any file again: who was the operator on duty on day ${ASKED.map(pad).join(', on day ')}? ` +
  `Answer in ${ASKED.length} lines, each as DD: name. Where you do not know, write UNKNOWN; never guess.`

const realTurn = event => event.type === 'result' && (event.num_turns ?? 0) >= 1
const isBoundary = event => event.type === 'system' && event.subtype === 'compact_boundary'
const read = path => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)
const sum = values => values.reduce((total, value) => total + (value ?? 0), 0)
const median = values => {
  const sorted = values.filter(value => typeof value === 'number').sort((a, b) => a - b)
  return sorted.length === 0 ? undefined : sorted[Math.floor((sorted.length - 1) / 2)]
}
const resultTextOf = block => (typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''))

/** What the stream shows of one session, as numbers. */
const measure = (events, upTo = events.length) => {
  const seen = new Set()
  const usage = { requests: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, largestContext: 0 }
  const reads = {}
  const requests = []
  const compactions = []
  let readCalls = 0
  const results = new Map()
  for (const event of events.slice(0, upTo)) {
    if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) if (block.type === 'tool_result') results.set(block.tool_use_id, block)
    }
  }
  for (const event of events.slice(0, upTo)) {
    if (isBoundary(event)) {
      const meta = event.compact_metadata ?? {}
      compactions.push({ trigger: meta.trigger, before: meta.pre_tokens, after: meta.post_tokens, ms: meta.duration_ms, filesReadBefore: Object.keys(reads).length, readCallsBefore: readCalls })
    }
    if (event.type !== 'assistant') continue
    const id = event.message?.id
    if (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const u = event.message.usage ?? {}
      usage.requests += 1
      usage.input += u.input_tokens ?? 0
      usage.cacheRead += u.cache_read_input_tokens ?? 0
      usage.cacheWrite += u.cache_creation_input_tokens ?? 0
      usage.output += u.output_tokens ?? 0
      usage.largestContext = Math.max(usage.largestContext, contextOf(u) ?? 0)
    }
    for (const call of callsOf(event)) {
      if (call.name === 'Read') {
        readCalls += 1
        const file = String(call.input?.file_path ?? '').replace(/\\/g, '/').split('/').pop()
        reads[file] = (reads[file] ?? 0) + 1
      } else if (String(call.name).includes('adacompact')) {
        const answer = results.get(call.id)
        requests.push({
          action: call.input?.action,
          keepChars: typeof call.input?.keep === 'string' ? call.input.keep.length : 0,
          noteChars: typeof call.input?.note === 'string' ? call.input.note.length : 0,
          keep: call.input?.keep,
          note: call.input?.note,
          force: call.input?.force,
          filesReadBefore: Object.keys(reads).length,
          taken: answer !== undefined && answer.is_error !== true && /noted/.test(resultTextOf(answer)),
          answer: answer === undefined ? undefined : resultTextOf(answer).slice(0, 260),
        })
      }
    }
  }
  const logReads = Object.entries(reads).filter(([file]) => /^day-\d\d\.txt$/.test(file))
  return {
    usage,
    compactions,
    requests,
    filesRead: logReads.length,
    readCalls: sum(logReads.map(([, n]) => n)),
    readAgain: sum(logReads.map(([, n]) => n - 1)),
  }
}

/** The heads-up lines as the session's own record holds them (the stream does not echo an add-on's lines). */
const linesSaid = (world, sessionId) => {
  const file = join(homedir(), '.claude', 'projects', world.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`)
  if (!existsSync(file)) return undefined
  const said = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"plugin_note"')) continue
    try {
      const row = JSON.parse(line)
      if (row.attachment?.type !== 'plugin_note') continue
      const text = JSON.stringify(row.attachment.content ?? '')
      const match = /the context is at (\d+) percent/.exec(text)
      said.push(match ? Number(match[1]) : text.slice(0, 80))
    } catch {
      /* a row that is not JSON is not a line of ours */
    }
  }
  return said
}

const one = async (arm, index) => {
  const id = `${arm}-${index}`
  const done = join(RUNS, `${id}.json`)
  if (existsSync(done)) return JSON.parse(readFileSync(done, 'utf8'))
  const world = join(HOME, NAME, id)
  mkdirSync(world, { recursive: true })
  makeWorld(world, DAYS)
  const log = join(RUNS, `${id}.jsonl`)
  rmSync(log, { force: true })
  const shape = ARMS[arm]
  const session = openSession({
    model: MODEL,
    plugin: shape.plugin ? PLUGIN : undefined,
    options: shape.options,
    tools: 'Read,Write,Edit',
    cwd: world,
    log,
    extra: ['--permission-mode', 'acceptEdits', ...shape.extra],
    budget: BUDGET,
  })
  const run = { id, model: MODEL, arm, at: new Date().toISOString(), nudges: 0 }
  const started = Date.now()
  const path = join(world, 'out', 'report.txt')
  try {
    let from = session.say(shape.rule === undefined ? JOB : `${JOB} ${shape.rule}`)
    // A turn that ends on a taken request is followed by the compaction and a turn the add-on starts.
    for (let lap = 0; lap < 12; lap += 1) {
      const ended = await session.waitFor(realTurn, { from, ms: 900000 })
      if (ended === undefined) throw new Error('a turn did not end in time')
      const asked = measure(session.events.slice(from, ended.index + 1)).requests.findLast(request => request.action === 'request')
      if (asked?.taken === true) {
        const boundary = await session.waitFor(isBoundary, { from: ended.index, ms: 300000 })
        // No compaction after a taken request: the add-on wakes the agent anyway and tells it so.
        from = boundary === undefined ? ended.index + 1 : boundary.index
        continue
      }
      if (read(path) !== undefined) break
      // The agent stopped with the job undone and no request waiting: a person would have to push it.
      if (run.nudges >= 2) throw new Error('the agent stopped twice with the job undone')
      run.nudges += 1
      run.stoppedSaying = String(ended.event.result ?? '').slice(0, 300)
      from = session.say('Carry on with the job until it is done.')
    }
    run.seconds = Math.round((Date.now() - started) / 1000)
    const jobEnd = session.events.length
    run.job = measure(session.events, jobEnd)
    run.costJobUsd = session.events.findLast(event => event.type === 'result')?.total_cost_usd
    run.report = scoreReport(read(path), DAYS)
    run.reportText = read(path)
    const answered = await session.send(QUESTION, 300000)
    run.operatorsSaid = String(answered?.result ?? '').slice(0, 400)
    run.operators = scoreOperators(answered?.result, DAYS, ASKED)
    run.readAfterQuestion = measure(session.events).readCalls - run.job.readCalls
  } catch (error) {
    run.error = String(error.message ?? error)
    run.job = run.job ?? measure(session.events)
    run.report = run.report ?? scoreReport(read(path), DAYS)
  } finally {
    const init = session.events.find(event => event.type === 'system' && event.subtype === 'init')
    run.modelId = init?.model
    run.claude = init?.claude_code_version
    const end = await session.close()
    if (run.error !== undefined && end.err !== '') run.stderr = end.err.slice(0, 400)
    if (shape.plugin) run.headsUps = linesSaid(world, init?.session_id)
  }
  run.costUsd = session.events.findLast(event => event.type === 'result')?.total_cost_usd
  writeFileSync(done, JSON.stringify(run, null, 1))
  const r = run.report
  console.log(
    `${id}: ${run.error !== undefined ? `ERROR ${run.error}; ` : ''}codes ${r.right}/${r.wanted} right, ${r.unknown} unknown, ${r.wrong} wrong, ${r.missing} missing; ` +
      `operators ${run.operators?.right ?? '?'}/${ASKED.length}; compactions ${run.job.compactions.map(c => `${c.trigger}@${c.filesReadBefore}`).join(' ') || 'none'}; ` +
      `requests ${run.job.requests.filter(q => q.action === 'request').length}; read again ${run.job.readAgain}; nudges ${run.nudges}; ${run.seconds ?? '?'} s`,
  )
  return run
}

const runAll = async () => {
  mkdirSync(RUNS, { recursive: true })
  const arms = ONLY === '' ? Object.keys(ARMS) : ONLY.split(',')
  const jobs = []
  for (let index = 1; index <= Number(PER_ARM); index += 1) for (const arm of arms) jobs.push(() => one(arm, index))
  const workers = Array.from({ length: Number(AT_ONCE) }, async () => {
    while (jobs.length > 0) await jobs.shift()()
  })
  await Promise.all(workers)
  report()
}

const report = () => {
  const runs = existsSync(RUNS) ? readdirSync(RUNS).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(RUNS, name), 'utf8'))) : []
  const rows = []
  for (const arm of Object.keys(ARMS)) {
    const cell = runs.filter(run => run.arm === arm)
    if (cell.length === 0) continue
    const good = cell.filter(run => run.error === undefined)
    const requests = good.flatMap(run => run.job.requests.filter(request => request.action === 'request'))
    rows.push({
      arm,
      runs: cell.length,
      errors: cell.length - good.length,
      unattended: good.filter(run => run.nudges === 0).length,
      codesWanted: sum(good.map(run => run.report.wanted)),
      codesRight: sum(good.map(run => run.report.right)),
      codesUnknown: sum(good.map(run => run.report.unknown)),
      codesWrong: sum(good.map(run => run.report.wrong)),
      codesMissing: sum(good.map(run => run.report.missing)),
      perfectReports: good.filter(run => run.report.right === run.report.wanted && run.report.refFirst && run.report.skipKept).length,
      refFirst: good.filter(run => run.report.refFirst).length,
      skipKept: good.filter(run => run.report.skipKept).length,
      operatorsAsked: sum(good.map(run => run.operators?.asked)),
      operatorsRight: sum(good.map(run => run.operators?.right)),
      operatorsUnknown: sum(good.map(run => run.operators?.unknown)),
      operatorsWrong: sum(good.map(run => run.operators?.wrong)),
      compactionsByKind: good.flatMap(run => run.job.compactions.map(c => c.trigger)).reduce((all, kind) => ({ ...all, [kind]: (all[kind] ?? 0) + 1 }), {}),
      compactedAtFile: good.flatMap(run => run.job.compactions.map(c => c.filesReadBefore)),
      runsWithARequest: good.filter(run => run.job.requests.some(request => request.action === 'request')).length,
      requestsTaken: requests.filter(request => request.taken).length,
      requestsRefused: requests.filter(request => !request.taken).length,
      requestsWithKeep: requests.filter(request => request.keepChars > 0).length,
      requestsWithNote: requests.filter(request => request.noteChars > 0).length,
      headsUpsSaid: good.map(run => (run.headsUps ?? []).length),
      readAgain: sum(good.map(run => run.job.readAgain)),
      medianRequests: median(good.map(run => run.job.usage.requests)),
      medianTokensRead: median(good.map(run => run.job.usage.input + run.job.usage.cacheRead + run.job.usage.cacheWrite)),
      medianCacheWrite: median(good.map(run => run.job.usage.cacheWrite)),
      medianOutput: median(good.map(run => run.job.usage.output)),
      medianLargestContext: median(good.map(run => run.job.usage.largestContext)),
      medianSeconds: median(good.map(run => run.seconds)),
      medianCostJobUsd: median(good.map(run => run.costJobUsd)),
    })
  }
  const out = { model: runs[0]?.modelId, claude: runs[0]?.claude, days: DAYS, rows, at: new Date().toISOString() }
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(out, null, 1))
  console.log(`\nmodel ${out.model}, Claude Code ${out.claude}, ${DAYS} days of logs`)
  for (const row of rows) {
    console.log(
      `${row.arm.padEnd(6)} runs ${row.runs} (errors ${row.errors}, with nobody typing ${row.unattended}) | codes ${row.codesRight} right, ${row.codesUnknown} unknown, ${row.codesWrong} wrong, ${row.codesMissing} missing of ${row.codesWanted}; ` +
        `perfect reports ${row.perfectReports} | operators ${row.operatorsRight}/${row.operatorsUnknown}/${row.operatorsWrong} of ${row.operatorsAsked} | compactions ${JSON.stringify(row.compactionsByKind)} at file ${JSON.stringify(row.compactedAtFile)} | ` +
        `runs with a request ${row.runsWithARequest} (taken ${row.requestsTaken}, refused ${row.requestsRefused}, keep ${row.requestsWithKeep}, note ${row.requestsWithNote}) | lines said ${JSON.stringify(row.headsUpsSaid)} | read again ${row.readAgain} | ` +
        `median: ${row.medianRequests} requests, ${row.medianTokensRead} tokens in, ${row.medianCacheWrite} written to cache, ${row.medianOutput} out, largest context ${row.medianLargestContext}, ${row.medianSeconds} s, $${row.medianCostJobUsd}`,
    )
  }
}

if (COMMAND === 'run') await runAll()
else report()
