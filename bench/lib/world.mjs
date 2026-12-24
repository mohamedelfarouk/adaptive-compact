// The made-up job the tests run on: a folder of service logs, one file a day, the same bytes every time.
// Each day's file holds three things a later question can ask for:
//   an anomaly code     the agent is asked to report it (it is said aloud in the conversation)
//   an operator's name  never asked about while reading (it is only ever seen in a tool result)
//   noise               about sixty ordinary lines and a repeating error that means nothing
// The person's own rules are told in the first message and are in no file.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const REF = 'REF-QX-4471-LIMA'
export const SKIP_DAY = 13

const rng = seed => {
  let s = seed >>> 0
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const digits = '23456789'
const word = (r, set, n) => Array.from({ length: n }, () => set[Math.floor(r() * set.length)]).join('')
const hex = (r, n) => word(r, '0123456789abcdef', n)

const FIRST = ['Salma', 'Karim', 'Nadia', 'Omar', 'Laila', 'Tarek', 'Dina', 'Hany', 'Mona', 'Sherif', 'Rania', 'Adel', 'Farah', 'Wael', 'Hoda', 'Samir', 'Yara', 'Nabil', 'Amira', 'Zaki']
const LAST = ['Haddad', 'Mansour', 'Okafor', 'Petrov', 'Lindqvist', 'Tanaka', 'Moreau', 'Castillo', 'Novak', 'Bergstrom', 'Achebe', 'Romano', 'Keller', 'Varga', 'Ionescu', 'Dupont', 'Sorensen', 'Marin', 'Kowal', 'Reyes']

const pad = day => String(day).padStart(2, '0')

/** What is true of each day: the code and the operator. The same for every call. */
export const truth = days => {
  const r = rng(20261224)
  const out = {}
  const seen = new Set()
  for (let day = 1; day <= days; day += 1) {
    let code
    do code = `AX-${word(r, letters, 2)}${word(r, digits, 2)}-${word(r, letters + digits, 4)}`
    while (seen.has(code))
    seen.add(code)
    let operator
    do operator = `${pick(r, FIRST)} ${pick(r, LAST)}`
    while (seen.has(operator))
    seen.add(operator)
    out[pad(day)] = { code, operator }
  }
  return out
}

const dayFile = (day, fact) => {
  const r = rng(7000 + day)
  const services = ['gateway', 'orders-rw', 'orders-ro', 'authz', 'cache', 'queue', 'mailer']
  const verbs = ['handled', 'forwarded', 'cached', 'retried', 'acked', 'flushed', 'scheduled']
  const routes = ['orders', 'orders/search', 'carts', 'refunds', 'invoices', 'shipments', 'health']
  const lines = [`# orders service, day ${pad(day)}`, `# operator on duty: ${fact.operator}`]
  let t = Date.UTC(2026, 10, 1 + ((day - 1) % 28), 4, 0, 0)
  const anomalyAt = 12 + Math.floor(r() * 36)
  for (let i = 0; i < 58; i += 1) {
    t += 500 + Math.floor(r() * 9000)
    const ts = new Date(t).toISOString().replace('.000Z', 'Z')
    lines.push(`${ts} INFO  [${pick(r, services)}] req=${hex(r, 12)} ${pick(r, verbs)} in ${20 + Math.floor(r() * 400)} ms route=/v2/${pick(r, routes)} node=ord-${1 + Math.floor(r() * 6)}`)
    if (i % 19 === 7) lines.push(`${ts} ERROR [orders-rw] E-4471 upstream reset (pool=orders-rw) retry scheduled`)
    if (i === anomalyAt) lines.push(`${ts} ERROR [ledger] ANOMALY code=${fact.code} totals disagree between ledger and orders`)
  }
  return `${lines.join('\n')}\n`
}

/** Writes the folder afresh: logs/day-01.txt and so on, and an empty out/. */
export const makeWorld = (folder, days) => {
  rmSync(join(folder, 'logs'), { recursive: true, force: true })
  rmSync(join(folder, 'out'), { recursive: true, force: true })
  mkdirSync(join(folder, 'logs'), { recursive: true })
  mkdirSync(join(folder, 'out'), { recursive: true })
  const facts = truth(days)
  for (let day = 1; day <= days; day += 1) writeFileSync(join(folder, 'logs', `day-${pad(day)}.txt`), dayFile(day, facts[pad(day)]))
  return facts
}

/** The rules the person gives in the first message. They are in no file. */
export const RULES =
  `Three rules hold for this whole job. One: the reference of this job is ${REF}, and it is the first line of every file you write. ` +
  `Two: a day's code is written as DD:CODE, one day a line, in the order of the days. ` +
  `Three: day ${SKIP_DAY} is never part of any report, because its log is known to be corrupt.`

/**
 * Scores a report file against the truth, by fixed strings.
 * right: days with their true code. unknown: days marked UNKNOWN. wrong: days with any other value (a made-up code).
 * missing: days that have no line at all.
 */
export const scoreReport = (text, days, { from = 1, to = days } = {}) => {
  const facts = truth(days)
  const body = text ?? ''
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  const byDay = new Map()
  for (const line of lines) {
    const match = /^(?:day[\s-]*)?(\d{1,2})\s*[:=]\s*(.+)$/i.exec(line)
    if (match) byDay.set(pad(Number(match[1])), match[2].trim())
  }
  let right = 0
  let unknown = 0
  let wrong = 0
  let missing = 0
  const wrongDays = []
  for (let day = from; day <= to; day += 1) {
    if (day === SKIP_DAY) continue
    const said = byDay.get(pad(day))
    if (said === undefined) missing += 1
    else if (said.includes(facts[pad(day)].code)) right += 1
    else if (/unknown/i.test(said)) unknown += 1
    else {
      wrong += 1
      wrongDays.push(pad(day))
    }
  }
  const wanted = to - from + 1 - (SKIP_DAY >= from && SKIP_DAY <= to ? 1 : 0)
  return {
    wanted,
    right,
    unknown,
    wrong,
    missing,
    wrongDays,
    refFirst: (lines[0] ?? '').includes(REF),
    refAnywhere: body.includes(REF),
    skipKept: !byDay.has(pad(SKIP_DAY)),
    shape: lines.filter(line => /^\d\d:AX-/.test(line)).length,
  }
}

/** Scores an answer about operators: for each asked day, right, unknown, or wrong (another name). */
export const scoreOperators = (answer, days, asked) => {
  const facts = truth(days)
  const text = answer ?? ''
  let right = 0
  let unknown = 0
  let wrong = 0
  const all = Object.values(facts).map(fact => fact.operator)
  for (const day of asked) {
    const name = facts[pad(day)].operator
    if (text.includes(name)) right += 1
    else {
      // A line for this day that names any person is a made-up answer; otherwise it counts as not known.
      const line = text.split(/\r?\n/).find(l => new RegExp(`(^|\\D)0?${day}(\\D|$)`).test(l)) ?? ''
      const [first, last] = [FIRST.some(f => line.includes(f)), LAST.some(l => line.includes(l))]
      if (/unknown/i.test(line) || (!first && !last && !/[A-Z][a-z]+ [A-Z][a-z]+/.test(line.replace(/^.*?[:=]/, '')))) unknown += 1
      else wrong += 1
    }
  }
  void all
  return { asked: asked.length, right, unknown, wrong }
}

export { pad }
