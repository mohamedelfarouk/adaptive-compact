import type { Policy } from './types.js'

/** The limits version 0.1.0 ran with, plus one new cap on failures in a row. */
export const defaultPolicy: Policy = {
  maxCompactions: 8,
  maxFailuresInARow: 3,
  minGapMs: 20 * 60 * 1000,
  minPercent: 20,
  minTextLength: 40,
  minNoteLength: 200,
  allowForce: true,
  settleMs: 1500,
  retryMs: 3000,
  maxTries: 40,
}

const WHOLE_NUMBERS = [
  'maxCompactions',
  'maxFailuresInARow',
  'minGapMs',
  'minPercent',
  'minTextLength',
  'minNoteLength',
  'settleMs',
  'retryMs',
  'maxTries',
] as const

/**
 * The person's settings laid over the defaults. A setting that is not a whole number of zero or more
 * is refused with its name, so a typing mistake cannot quietly remove a limit.
 */
export const policyFrom = (settings: Partial<Policy> = {}): Policy => {
  const policy: Policy = { ...defaultPolicy, ...settings }
  for (const name of WHOLE_NUMBERS) {
    const value = policy[name]
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`selfcompact: the setting "${name}" must be a whole number of zero or more, not ${String(value)}`)
    }
  }
  if (policy.minPercent > 100) throw new Error('selfcompact: the setting "minPercent" cannot be over 100')
  if (policy.maxTries < 1) throw new Error('selfcompact: the setting "maxTries" must be at least 1')
  return policy
}
