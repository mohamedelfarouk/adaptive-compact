"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingsFrom = exports.defaultTuning = exports.defaultSettings = void 0;
/** The defaults. Each one is a rule of docs/PROTOCOL.md, and docs/DEFAULTS.md says what each rests on. */
exports.defaultSettings = {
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
};
exports.defaultTuning = {
    busyCheckSeconds: 3,
    maxBusyChecks: 5,
    wakeCheckSeconds: 30,
    maxDefers: 5,
    staleMinutes: 10,
    journalLines: 40,
};
/** For each number: the least and the most a person may set. */
const RANGES = {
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
};
const SWITCHES = ['requests', 'headsUp', 'allowForce', 'net', 'resumeAfterLimit'];
/**
 * The person's settings laid over the defaults. A value that cannot be used never removes a limit
 * quietly: the default stays in force for it, and the problem is named so that it can be shown.
 */
const settingsFrom = (given = {}) => {
    const values = { ...exports.defaultSettings };
    const problems = [];
    for (const name of SWITCHES) {
        const value = given[name];
        if (value === undefined)
            continue;
        if (typeof value === 'boolean')
            values[name] = value;
        else
            problems.push(`"${name}" must be true or false, not ${JSON.stringify(value)}; the default ${String(exports.defaultSettings[name])} is in force`);
    }
    for (const name of Object.keys(RANGES)) {
        const value = given[name];
        if (value === undefined)
            continue;
        const [least, most] = RANGES[name];
        if (typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most)
            values[name] = value;
        else {
            problems.push(`"${name}" must be a whole number from ${least} to ${most}, not ${JSON.stringify(value)}; the default ${exports.defaultSettings[name]} is in force`);
        }
    }
    let settings = values;
    if (!(settings.rangeLow < settings.rangeHigh && settings.rangeHigh < settings.lastCall)) {
        problems.push(`"rangeLow", "rangeHigh" and "lastCall" must rise in that order; the defaults ${exports.defaultSettings.rangeLow}, ${exports.defaultSettings.rangeHigh} and ${exports.defaultSettings.lastCall} are in force`);
        settings = {
            ...settings,
            rangeLow: exports.defaultSettings.rangeLow,
            rangeHigh: exports.defaultSettings.rangeHigh,
            lastCall: exports.defaultSettings.lastCall,
        };
    }
    return { settings, problems };
};
exports.settingsFrom = settingsFrom;
