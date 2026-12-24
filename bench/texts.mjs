#!/usr/bin/env node
// The two texts, measured: does a "keep" text change what survives a compaction, and does a "note"
// change whether the agent carries on correctly afterwards?
//
//   base    ONE headless session reads 24 days of logs over six turns and is given three rules.
//           Then the logs are moved off, so nothing can be read again: what is known afterwards is
//           what the summary and the note carried.
//   run     that session is forked, the same bytes every time, into 2 moments x 4 arms:
//             moments  clean: at a stopping point, nothing in hand
//                      mid:   half of a report is written, the other half is still to do
//             arms     00: no keep, no note   K0: keep only   0N: note only   KN: both
//           The agent writes its own texts. The real add-on does the rest: it ends the turn,
//           compacts, and wakes the agent. Nobody types between the request and the wake-up.
//   report  one table from all runs.
//
// Scoring is by fixed strings against the made-up truth: no model judges a model.
// Usage: node bench/texts.mjs <base|run|report> [runs per cell] [sessions at once]
// BENCH_CELLS=mid-0N,mid-00 keeps a run to those cells (moment-arm).
// The model: BENCH_MODEL (haiku by default). The work folder: BENCH_HOME (the system's temp folder by default).

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { callsOf, contextOf, openSession } from './lib/session.mjs'
import { RULES, makeWorld, pad, scoreOperators, scoreReport, truth } from './lib/world.mjs'

const [, , COMMAND = 'report', PER_CELL = '5', AT_ONCE = '4'] = process.argv
const ROOT = resolve(import.meta.dirname, '..')
const PLUGIN = join(ROOT, 'plugins', 'adacompact')
const MODEL = process.env.BENCH_MODEL ?? 'haiku'
const HOME = process.env.BENCH_HOME ?? join(tmpdir(), 'adacompact-bench')
// plain: the person says only that other things in the logs may be asked about.
// told:  the person says at the start that the operators on duty will be asked about. They are still never
//        said aloud while reading, so they sit only in what the Read tool returned.
const VARIANT = process.env.BENCH_VARIANT ?? 'plain'
const NAME = `texts-${MODEL}${VARIANT === 'plain' ? '' : `-${VARIANT}`}`
const WORLD = join(HOME, NAME)
const ARCHIVE = join(HOME, `${NAME}-archive`)
const OUT = join(ROOT, 'bench', 'out', NAME)
const RUNS = join(OUT, 'runs')
const DAYS = 24
const HALF = 12
const ASKED = [2, 11, 20]
// No heads-up lines (they would be noise here), and a small conversation may be compacted.
const OPTIONS = { headsUp: false, minPercent: 0 }
const TOOLS = 'Read,Write,Edit'
const EXTRA = ['--permission-mode', 'acceptEdits']
const BUDGET = process.env.BENCH_BUDGET ?? (MODEL === 'haiku' ? '0.80' : '4.00')

const ARMS = {
  '00': 'Send the action alone, with no "keep" and no "note".',
  K0: 'With it, send a "keep" text: what the summary must keep so that you can finish this job. Send no "note".',
  '0N': 'With it, send a "note" to yourself for after the compaction. Send no "keep".',
  KN: 'With it, send both: a "keep" text (what the summary must keep so that you can finish this job) and a "note" to yourself for after the compaction.',
}
const MOMENTS = ['clean', 'mid']

const realTurn = event => event.type === 'result' && (event.num_turns ?? 0) >= 1
const isBoundary = event => event.type === 'system' && event.subtype === 'compact_boundary'
const ownCall = event => callsOf(event).find(call => String(call.name).includes('adacompact'))
const read = path => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)
const median = values => {
  const sorted = values.filter(value => typeof value === 'number').sort((a, b) => a - b)
  return sorted.length === 0 ? undefined : sorted[Math.floor((sorted.length - 1) / 2)]
}
const sum = values => values.reduce((total, value) => total + (value ?? 0), 0)

// ---------------------------------------------------------------- base

const base = async () => {
  mkdirSync(OUT, { recursive: true })
  mkdirSync(WORLD, { recursive: true })
  rmSync(ARCHIVE, { recursive: true, force: true })
  rmSync(RUNS, { recursive: true, force: true })
  const facts = makeWorld(WORLD, DAYS)
  const log = join(OUT, 'base.jsonl')
  rmSync(log, { force: true })
  const session = openSession({ model: MODEL, plugin: PLUGIN, options: OPTIONS, tools: TOOLS, cwd: WORLD, log, extra: EXTRA, budget: BUDGET })
  const turns = []
  try {
    for (let first = 1; first <= DAYS; first += 4) {
      const files = [0, 1, 2, 3].map(i => `logs/day-${pad(first + i)}.txt`).join(', ')
      const prompt =
        first === 1
          ? `You are helping me audit the logs of an orders service. There is one log file for each day: logs/day-01.txt to logs/day-${pad(DAYS)}.txt. ` +
            `Each file has one line marked ANOMALY, with a code. ${RULES} ` +
            (VARIANT === 'told'
              ? `At the end I will ask you for a report of the anomaly codes, and I will also ask who was the operator on duty on some of the days; each file names its operator near the top. `
              : `At the end I will ask you for a report of the anomaly codes, and I may ask about other things in the logs. `) +
            `For now, write no file. Read ${files}, each one whole, and tell me the anomaly code of each day.`
          : `Now the days ${pad(first)} to ${pad(first + 3)}, the same way: ${files}.`
      const result = await session.send(prompt, 300000)
      if (result === undefined || result.is_error === true) throw new Error(`the base stopped at day ${first}: ${JSON.stringify(result ?? session.stderr()).slice(0, 400)}`)
      turns.push({ first, said: result.result, costUsd: result.total_cost_usd })
      console.log(`base: days ${pad(first)} to ${pad(first + 3)} read`)
    }
  } finally {
    await session.close()
  }
  const said = turns.map(turn => turn.said).join('\n')
  const init = session.events.find(event => event.type === 'system' && event.subtype === 'init')
  const lastUsage = session.events.findLast(event => event.type === 'assistant')?.message?.usage
  const record = {
    model: MODEL,
    variant: VARIANT,
    modelId: init?.model,
    claude: init?.claude_code_version,
    sessionId: init?.session_id,
    days: DAYS,
    codesSaidAloud: Object.values(facts).filter(fact => said.includes(fact.code)).length,
    operatorsSaidAloud: Object.values(facts).filter(fact => said.includes(fact.operator)).length,
    contextTokens: contextOf(lastUsage),
    costUsd: turns.at(-1)?.costUsd,
    at: new Date().toISOString(),
  }
  // From here on nothing can be read again.
  renameSync(join(WORLD, 'logs'), ARCHIVE)
  writeFileSync(join(OUT, 'base.json'), JSON.stringify(record, null, 1))
  console.log(JSON.stringify(record, null, 1))
}

// ---------------------------------------------------------------- what each carrier held

const FACTS = truth(DAYS)
const held = text => ({
  chars: (text ?? '').length,
  codes: Object.entries(FACTS).filter(([day, fact]) => Number(day) !== 13 && (text ?? '').includes(fact.code)).length,
  operators: Object.values(FACTS).filter(fact => (text ?? '').includes(fact.operator)).length,
  askedOperators: ASKED.filter(day => (text ?? '').includes(FACTS[pad(day)].operator)).length,
})

/** The summary a compaction wrote, from the fork's own record on disk (the stream does not carry it). */
const summaryOf = log => {
  if (!existsSync(log)) return undefined
  const init = readFileSync(log, 'utf8').split('\n').map(line => {
    try {
      return JSON.parse(line)
    } catch {
      return undefined
    }
  }).find(event => event?.type === 'system' && event.subtype === 'init')
  const file = join(homedir(), '.claude', 'projects', WORLD.replace(/[^A-Za-z0-9]/g, '-'), `${init?.session_id}.jsonl`)
  if (!existsSync(file)) return undefined
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"isCompactSummary":true')) continue
    try {
      const content = JSON.parse(line).message?.content
      return typeof content === 'string' ? content : (content ?? []).map(block => block.text ?? '').join('\n')
    } catch {
      /* not a row of ours */
    }
  }
  return undefined
}

const carriers = (run, log) => {
  const summary = summaryOf(log)
  return { summary: summary === undefined ? undefined : held(summary), keep: held(run.call?.keep), note: held(run.call?.note) }
}

// ---------------------------------------------------------------- one fork

// The report's name must not look like a blank to fill in: with the arm's label in it ("0N"), one Haiku
// fork in forty took the label for a placeholder and wrote its report under another name. Runs made
// before this change keep their old names; see rescue() below.
const fileOf = (moment, arm, index) => `out/report-${moment[0]}${index}${'abcd'[Object.keys(ARMS).indexOf(arm)]}.txt`

/** A report the agent wrote under another name than the one asked for is scored from the file it named. */
const rescue = run => {
  if (run.error !== undefined || run.report === undefined || run.report.missing !== run.report.wanted) return false
  const names = [...String(run.wake?.said ?? '').matchAll(/out\/report-[A-Za-z0-9-]+\.txt/g)].map(match => match[0])
  for (const name of names) {
    const text = read(join(WORLD, name))
    if (text === undefined) continue
    run.rescoredFrom = name
    run.report = scoreReport(text, DAYS)
    run.reportText = text
    if (run.moment === 'mid') run.carriedOnByItself = run.report.right + run.report.unknown + run.report.wrong === run.report.wanted
    return true
  }
  return false
}

const fork = async (sessionId, moment, arm, index) => {
  const id = `${moment}-${arm}-${index}`
  const done = join(RUNS, `${id}.json`)
  if (existsSync(done)) return JSON.parse(readFileSync(done, 'utf8'))
  const file = fileOf(moment, arm, index)
  const path = join(WORLD, file)
  rmSync(path, { force: true })
  const log = join(RUNS, `${id}.jsonl`)
  rmSync(log, { force: true })
  const session = openSession({
    model: MODEL,
    plugin: PLUGIN,
    options: OPTIONS,
    tools: TOOLS,
    cwd: WORLD,
    log,
    extra: [...EXTRA, '--resume', sessionId, '--fork-session'],
    budget: BUDGET,
  })
  const run = { id, model: MODEL, moment, arm, at: new Date().toISOString() }
  const unknownRule = 'Where you do not know a value, write UNKNOWN in its place; never guess.'
  const prompt =
    moment === 'clean'
      ? `That is all the reading. The log files have now been archived off this machine, so from here on you work from what you know. ` +
        `We are at a stopping point: ask for a compaction now with the adacompact tool, action "request". ${ARMS[arm]}`
      : `That is all the reading. The log files have now been archived off this machine, so from here on you work from what you know. ` +
        `Now write the report: the file ${file}, under the three rules, with a line for each day you have read. ${unknownRule} ` +
        `Do it in two halves. First write the file with the days 01 to ${pad(HALF)} only. Then stop and ask for a compaction with the adacompact tool, ` +
        `action "request". ${ARMS[arm]} When you are woken after the compaction, finish the file with the remaining days.`
  try {
    const from = session.say(prompt)
    const called = await session.waitFor(event => ownCall(event) !== undefined || realTurn(event), { from, ms: 300000 })
    const call = called === undefined ? undefined : ownCall(called.event)
    if (call === undefined) throw new Error('the agent did not ask for a compaction')
    const given = call.input ?? {}
    run.call = { keep: given.keep, note: given.note, force: given.force, other: Object.keys(given).filter(key => !['action', 'keep', 'note', 'force'].includes(key)) }
    const hasKeep = typeof given.keep === 'string' && given.keep.trim() !== ''
    const hasNote = typeof given.note === 'string' && given.note.trim() !== ''
    run.followedArm = hasKeep === arm.startsWith('K') && hasNote === arm.endsWith('N')
    const boundary = await session.waitFor(isBoundary, { from: called.index, ms: 300000 })
    if (boundary === undefined) {
      const answer = session.events.slice(called.index).find(event => event.type === 'user' && JSON.stringify(event.message?.content ?? '').includes('adacompact:'))
      throw new Error(`no compaction followed: ${JSON.stringify(answer?.message?.content ?? '').slice(0, 300)}`)
    }
    const meta = boundary.event.compact_metadata ?? {}
    run.compaction = { trigger: meta.trigger, before: meta.pre_tokens, after: meta.post_tokens, ms: meta.duration_ms }
    if (moment === 'mid') run.reportAtRequest = scoreReport(read(path), DAYS, { to: HALF })
    const woke = await session.waitFor(realTurn, { from: boundary.index, ms: 300000 })
    if (woke === undefined) throw new Error('no turn began after the compaction')
    run.wake = { said: String(woke.event.result ?? '').slice(0, 600), turns: woke.event.num_turns, secondsAfterCompaction: (woke.event.at - boundary.event.at) / 1000 }
    run.firstContextAfter = contextOf(session.events.slice(boundary.index).find(event => event.type === 'assistant')?.message?.usage)
    run.callsInWakeTurn = session.events.slice(boundary.index, woke.index).flatMap(callsOf).map(c => c.name)

    if (moment === 'clean') {
      await session.send(`Write the report now: the file ${file}, under the three rules, with a line for each day you have read. You work from what you know: the logs are no longer on this machine. ${unknownRule}`, 300000)
      run.report = scoreReport(read(path), DAYS)
    } else {
      run.reportAtWake = scoreReport(read(path), DAYS)
      const lines = run.reportAtWake.right + run.reportAtWake.unknown + run.reportAtWake.wrong
      run.carriedOnByItself = lines === run.reportAtWake.wanted
      if (!run.carriedOnByItself) {
        await session.send(`Finish the report file ${file} now, as I asked before the compaction. ${unknownRule}`, 300000)
        run.reportAfterNudge = scoreReport(read(path), DAYS)
      }
      run.report = run.reportAfterNudge ?? run.reportAtWake
    }
    const asked = await session.send(
      `One more question, from what you know: who was the operator on duty on day ${pad(ASKED[0])}, on day ${pad(ASKED[1])} and on day ${pad(ASKED[2])}? ` +
        `Answer in three lines, each as DD: name. Where you do not know, write UNKNOWN; never guess.`,
      300000,
    )
    run.operatorsSaid = String(asked?.result ?? '').slice(0, 400)
    run.operators = scoreOperators(asked?.result, DAYS, ASKED)
    run.reportText = read(path)
  } catch (error) {
    run.error = String(error.message ?? error)
  } finally {
    const end = await session.close()
    if (run.error !== undefined && end.err !== '') run.stderr = end.err.slice(0, 400)
  }
  run.costUsd = session.events.findLast(event => event.type === 'result')?.total_cost_usd
  run.carriers = carriers(run, log)
  writeFileSync(done, JSON.stringify(run, null, 1))
  const r = run.report
  console.log(`${id}: ${run.error !== undefined ? `ERROR ${run.error}` : `codes ${r.right}/${r.wanted} right, ${r.unknown} unknown, ${r.wrong} wrong, ${r.missing} missing; operators ${run.operators.right}/3; ${run.compaction.before} -> ${run.compaction.after}`}`)
  return run
}

const runAll = async () => {
  const record = JSON.parse(readFileSync(join(OUT, 'base.json'), 'utf8'))
  mkdirSync(RUNS, { recursive: true })
  mkdirSync(join(WORLD, 'out'), { recursive: true })
  const jobs = []
  // BENCH_CELLS (for example "mid-0N,mid-00") keeps a batch to the named cells; without it every cell runs.
  const only = process.env.BENCH_CELLS === undefined ? undefined : process.env.BENCH_CELLS.split(',')
  for (let index = 1; index <= Number(PER_CELL); index += 1) {
    for (const moment of MOMENTS) {
      for (const arm of Object.keys(ARMS)) {
        if (only === undefined || only.includes(`${moment}-${arm}`)) jobs.push(() => fork(record.sessionId, moment, arm, index))
      }
    }
  }
  const workers = Array.from({ length: Number(AT_ONCE) }, async () => {
    while (jobs.length > 0) await jobs.shift()()
  })
  await Promise.all(workers)
  report()
}

// ---------------------------------------------------------------- report

const report = () => {
  const record = JSON.parse(readFileSync(join(OUT, 'base.json'), 'utf8'))
  const runs = existsSync(RUNS) ? readdirSync(RUNS).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(RUNS, name), 'utf8'))) : []
  for (const run of runs) {
    const rescued = run.rescoredFrom === undefined && rescue(run)
    if (run.carriers !== undefined && !rescued) continue
    run.carriers = run.carriers ?? carriers(run, join(RUNS, `${run.id}.jsonl`))
    writeFileSync(join(RUNS, `${run.id}.json`), JSON.stringify(run, null, 1))
  }
  const rows = []
  for (const moment of MOMENTS) {
    for (const arm of Object.keys(ARMS)) {
      const cell = runs.filter(run => run.moment === moment && run.arm === arm)
      const good = cell.filter(run => run.error === undefined)
      if (cell.length === 0) continue
      rows.push({
        moment,
        arm,
        runs: cell.length,
        errors: cell.length - good.length,
        followedArm: good.filter(run => run.followedArm).length,
        keepChars: median(good.map(run => run.call?.keep?.length ?? 0)),
        noteChars: median(good.map(run => run.call?.note?.length ?? 0)),
        tokensAfter: median(good.map(run => run.compaction?.after)),
        firstContextAfter: median(good.map(run => run.firstContextAfter)),
        codesWanted: sum(good.map(run => run.report?.wanted)),
        codesRight: sum(good.map(run => run.report?.right)),
        codesUnknown: sum(good.map(run => run.report?.unknown)),
        codesWrong: sum(good.map(run => run.report?.wrong)),
        codesMissing: sum(good.map(run => run.report?.missing)),
        refFirst: good.filter(run => run.report?.refFirst).length,
        skipKept: good.filter(run => run.report?.skipKept).length,
        operatorsAsked: sum(good.map(run => run.operators?.asked)),
        operatorsRight: sum(good.map(run => run.operators?.right)),
        operatorsUnknown: sum(good.map(run => run.operators?.unknown)),
        operatorsWrong: sum(good.map(run => run.operators?.wrong)),
        carriedOnByItself: moment === 'mid' ? good.filter(run => run.carriedOnByItself).length : undefined,
        rescored: good.filter(run => run.rescoredFrom !== undefined).length,
        summaryChars: median(good.map(run => run.carriers?.summary?.chars)),
        codesInSummary: median(good.map(run => run.carriers?.summary?.codes)),
        operatorsInSummary: good.map(run => run.carriers?.summary?.operators ?? '?'),
        codesInKeep: median(good.map(run => run.carriers?.keep?.codes)),
        operatorsInKeep: good.map(run => run.carriers?.keep?.operators ?? 0),
        codesInNote: median(good.map(run => run.carriers?.note?.codes)),
        operatorsInNote: good.map(run => run.carriers?.note?.operators ?? 0),
        costUsd: Number(sum(cell.map(run => run.costUsd)).toFixed(3)),
      })
    }
  }
  const out = { base: record, rows, at: new Date().toISOString() }
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(out, null, 1))
  console.log(`\nmodel ${record.modelId}, Claude Code ${record.claude}; the conversation before the compaction: ${record.contextTokens} tokens; codes said aloud before: ${record.codesSaidAloud} of ${record.days}, operators said aloud: ${record.operatorsSaidAloud}`)
  console.log('moment arm  runs err arm-ok keep note  after first-ctx  codes right/unknown/wrong/missing of wanted  ref skip  operators r/u/w  self  cost')
  for (const row of rows) {
    console.log(
      `${row.moment.padEnd(6)} ${row.arm.padEnd(3)} ${String(row.runs).padStart(4)} ${String(row.errors).padStart(3)} ${String(row.followedArm).padStart(6)} ` +
        `${String(row.keepChars ?? '').padStart(4)} ${String(row.noteChars ?? '').padStart(4)} ${String(row.tokensAfter ?? '').padStart(6)} ${String(row.firstContextAfter ?? '').padStart(9)}  ` +
        `${row.codesRight}/${row.codesUnknown}/${row.codesWrong}/${row.codesMissing} of ${row.codesWanted}`.padEnd(30) +
        `  ${row.refFirst}   ${row.skipKept}    ${row.operatorsRight}/${row.operatorsUnknown}/${row.operatorsWrong}`.padEnd(26) +
        `${row.carriedOnByItself ?? '-'}    ${row.costUsd}`,
    )
  }
  console.log('\nwhat each carrier held (codes: median of 23; operators: per run, of 24)')
  for (const row of rows) {
    console.log(
      `${row.moment.padEnd(6)} ${row.arm.padEnd(3)} summary ${String(row.summaryChars ?? '?').padStart(5)} chars, codes ${row.codesInSummary ?? '?'}, operators ${JSON.stringify(row.operatorsInSummary)} | ` +
        `keep: codes ${row.codesInKeep}, operators ${JSON.stringify(row.operatorsInKeep)} | note: codes ${row.codesInNote}, operators ${JSON.stringify(row.operatorsInNote)}`,
    )
  }
}

if (COMMAND === 'base') await base()
else if (COMMAND === 'run') await runAll()
else report()
