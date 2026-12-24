import type { Settings, Tuning } from './types'

/** The defaults. Each one is a rule of docs/PROTOCOL.md, and docs/DEFAULTS.md says what each rests on. */
export const defaultSettings: Settings = {
  requests: true,
  headsUp: true,
  rangeLow: 40,
  rangeHigh: 60,
  lastCall: 90,
  maxPerHour: 3,
  minGapMinutes: 10,
  maxFailuresInARow: 3,
  coolDownMinutes: 60,
  minPercent: 20,
  minSavingTokens: 40000,
  allowForce: true,
  keepMaxChars: 12000,
  noteMaxChars: 5000,
  settleSeconds: 2,
  net: false,
  netPercent: 80,
  resumeAfterLimit: false,
  resumeMaxPerDay: 5,
  resumeDelaySeconds: 90,
  resumeMaxWaitHours: 6,
}

export const defaultTuning: Tuning = {
  busyCheckSeconds: 3,
  maxBusyChecks: 5,
  wakeCheckSeconds: 30,
  maxDefers: 5,
  staleMinutes: 10,
  journalLines: 40,
}

type NumberName = {
  [K in keyof Settings]: Settings[K] extends number ? K : never
}[keyof Settings]
type SwitchName = Exclude<keyof Settings, NumberName>

/** For each number: the least and the most a person may set. */
const RANGES: Record<NumberName, readonly [number, number]> = {
  rangeLow: [1, 97],
  rangeHigh: [2, 98],
  lastCall: [3, 99],
  maxPerHour: [1, 12],
  minGapMinutes: [0, 600],
  maxFailuresInARow: [1, 20],
  coolDownMinutes: [1, 1440],
  minPercent: [0, 99],
  minSavingTokens: [0, 2000000],
  keepMaxChars: [0, 20000],
  noteMaxChars: [0, 20000],
  settleSeconds: [0, 60],
  netPercent: [1, 99],
  resumeMaxPerDay: [1, 24],
  resumeDelaySeconds: [0, 3600],
  resumeMaxWaitHours: [1, 168],
}

const SWITCHES: readonly SwitchName[] = ['requests', 'headsUp', 'allowForce', 'net', 'resumeAfterLimit']

export type Checked = {
  readonly settings: Settings
  /** One line for each value that could not be used. The default is in force for it. */
  readonly problems: readonly string[]
}

/**
 * The person's settings laid over the defaults. A value that cannot be used never removes a limit
 * quietly: the default stays in force for it, and the problem is named so that it can be shown.
 */
export const settingsFrom = (given: Readonly<Record<string, unknown>> = {}): Checked => {
  const values: Record<string, number | boolean> = { ...defaultSettings }
  const problems: string[] = []

  for (const name of SWITCHES) {
    const value = given[name]
    if (value === undefined) continue
    if (typeof value === 'boolean') values[name] = value
    else problems.push(`"${name}" must be true or false, not ${JSON.stringify(value)}; the default ${String(defaultSettings[name])} is in force`)
  }

  for (const name of Object.keys(RANGES) as NumberName[]) {
    const value = given[name]
    if (value === undefined) continue
    const [least, most] = RANGES[name]
    if (typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most) values[name] = value
    else {
      problems.push(
        `"${name}" must be a whole number from ${least} to ${most}, not ${JSON.stringify(value)}; the default ${defaultSettings[name]} is in force`,
      )
    }
  }

  let settings = values as unknown as Settings
  if (!(settings.rangeLow < settings.rangeHigh && settings.rangeHigh < settings.lastCall)) {
    problems.push(
      `"rangeLow", "rangeHigh" and "lastCall" must rise in that order; the defaults ${defaultSettings.rangeLow}, ${defaultSettings.rangeHigh} and ${defaultSettings.lastCall} are in force`,
    )
    settings = {
      ...settings,
      rangeLow: defaultSettings.rangeLow,
      rangeHigh: defaultSettings.rangeHigh,
      lastCall: defaultSettings.lastCall,
    }
  }
  return { settings, problems }
}
