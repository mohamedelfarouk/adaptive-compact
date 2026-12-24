// The kept event files must never carry the figures of the account a test ran on.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutAccount, withoutAccountLines, withoutUsageFigures } from './scrub.mjs'

const limit = JSON.stringify({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1798093800,
    rateLimitType: 'five_hour',
    overageStatus: 'rejected',
    unifiedWindows: { five_hour: { utilization: 0.32, resetsAt: 1798093800, status: 'allowed' } },
    usageScopes: { others: { abc123: { utilization: 0.49, resets_at: 1798189200, at_limit: false } } },
  },
  uuid: 'u-1',
  session_id: 's-1',
  at: 1798081483263,
})
const result = JSON.stringify({ duration_api_ms: 10, total_cost_usd: 0.14516775000000004, credential_expires_at: 1798100000000, type: 'result', subtype: 'success' })
const other = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'the word "rate_limit_event" and "credential_expires_at" in a sentence' }] } })

test('a usage-limit line keeps its verdict and its kind and nothing of the account', () => {
  const out = JSON.parse(withoutAccount(limit))
  assert.deepEqual(out.rate_limit_info, { status: 'allowed', rateLimitType: 'five_hour' })
  assert.deepEqual(Object.keys(out), ['type', 'rate_limit_info', 'uuid', 'session_id', 'at'])
  assert.doesNotMatch(withoutAccount(limit), /utilization|resetsAt|resets_at|usageScopes|overage/)
})

test('a result line loses the time at which the login runs out and nothing else', () => {
  const out = withoutAccount(result)
  assert.equal(out, result.replace('"credential_expires_at":1798100000000,', ''))
})

test('any other line comes back byte for byte, even when it names the same words', () => {
  assert.equal(withoutAccount(other), other)
  assert.equal(withoutAccount('not json at all "rate_limit_event"'), 'not json at all "rate_limit_event"')
  assert.equal(withoutAccount(''), '')
})

test('a whole file keeps its lines and its final line break', () => {
  const file = `${other}\n${limit}\n${result}\n`
  const out = withoutAccountLines(file)
  assert.equal(out.split('\n').length, file.split('\n').length)
  assert.equal(out.endsWith('\n'), true)
  // The words may stay inside a sentence somebody wrote; the fields themselves are gone.
  assert.doesNotMatch(out, /"utilization":|"credential_expires_at":/)
  assert.equal(withoutAccountLines(out), out)
})

test("the usage reading's own words lose their two figures, in an answer, in a reply and inside JSON", () => {
  const reading = 'context: 4,696 tokens\n  1 percent of the point where this session compacts by itself (967,000 tokens)\nfive_hour: 55 percent used, resets in 1 h 45 min\nseven_day: 36 percent used, resets in 16 h\nopus: 7.5 percent used\ncompactions by adacompact in the last hour: 0 of at most 3'
  const out = withoutUsageFigures(reading)
  assert.match(out, /five_hour: \(taken out\) percent used, resets in \(taken out\)\nseven_day: \(taken out\) percent used, resets in \(taken out\)\nopus: \(taken out\) percent used\n/)
  // The session's own sizes are not the account's: they stay.
  assert.match(out, /^context: 4,696 tokens\n {2}1 percent of the point/)
  assert.match(out, /0 of at most 3$/)
  const inJson = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: reading }] } })
  assert.doesNotMatch(withoutUsageFigures(inJson), /\d+ percent used|resets in \d/)
  assert.deepEqual(Object.keys(JSON.parse(withoutUsageFigures(inJson))), ['type', 'message'])
  assert.equal(withoutUsageFigures('the limit resets in 45 minutes; then in 1 minute'), 'the limit resets in (taken out); then in 1 minute')
})

test('a text with no such figure comes back byte for byte, and a second pass changes nothing', () => {
  const plain = 'the context is at 40 percent of the point where this session compacts by itself; 3 percent used up nothing'
  assert.equal(withoutUsageFigures('nothing here'), 'nothing here')
  assert.equal(withoutUsageFigures(withoutUsageFigures(plain)), withoutUsageFigures(plain))
})
