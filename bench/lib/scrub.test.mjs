// The kept event files must never carry the figures of the account a test ran on.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutAccount, withoutAccountLines } from './scrub.mjs'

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
