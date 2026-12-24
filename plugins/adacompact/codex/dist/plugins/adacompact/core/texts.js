"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingLines = exports.contextLines = exports.limitLines = exports.texts = exports.span = exports.count = exports.NAME = void 0;
/*
 * Every sentence the tool says, to the agent and to the person, in one place.
 * The words are neutral on purpose: they state what is so and what can be done, and push nothing.
 * The tests pin them, so a change of wording is always a deliberate one.
 */
exports.NAME = 'adacompact';
/** A size for a sentence: "1,234,567 tokens", or that the host did not report one. */
const size = (value) => value === undefined || !Number.isFinite(value) ? 'not reported' : `${(0, exports.count)(value)} tokens`;
/** 1234567 -> "1,234,567" */
const count = (value) => {
    if (value === undefined || !Number.isFinite(value))
        return 'unknown';
    const digits = String(Math.round(Math.abs(value)));
    let out = '';
    for (let index = 0; index < digits.length; index += 1) {
        if (index > 0 && (digits.length - index) % 3 === 0)
            out += ',';
        out += digits[index];
    }
    return value < 0 ? `-${out}` : out;
};
exports.count = count;
/** A stretch of time in words: "1 minute", "14 minutes", "2 h 10 min". Always rounded up, so "ask again in" is never too early. */
const span = (ms) => {
    const minutes = Math.max(1, Math.ceil(ms / 60000));
    if (minutes < 60)
        return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
};
exports.span = span;
const FROM_THE_TOOL = `This message comes from the ${exports.NAME} tool, not from the user. Carry on from where you stopped. ` +
    'If nothing is left to do, say so in one line and stop.';
const whereItCompacts = (hasAuto) => hasAuto ? 'the point where this session compacts by itself' : "the model's window";
const fill = (percent, tokens, ceiling, hasAuto) => `${exports.NAME}: the context is at ${percent} percent of ${whereItCompacts(hasAuto)} (${(0, exports.count)(tokens)} of ${(0, exports.count)(ceiling)} tokens).`;
exports.texts = {
    /** The tool's description: always in the agent's context, so it is kept small. */
    description: (endsTurn, mayRequest, takesKeep = true) => mayRequest
        ? 'Compacts this conversation at a moment you choose and wakes you afterwards, so the work goes on with nobody ' +
            'at the keyboard. action "usage": how full the context is. action "request": ask for a compaction' +
            (endsTurn ? '; this turn ends at once and the compaction follows. ' : ' that runs when this turn ends. ') +
            (takesKeep
                ? 'Optional "keep": what the summary must keep. Optional "note": a short note given back to you afterwards. '
                : 'Optional "note": a short note given back to you afterwards, word for word. ') +
            'Ask only at a stopping point, with your state written down and nothing running in the background. ' +
            'action "cancel": drop a waiting request.'
        : 'Reads how full the context of this conversation is (action "usage"). Compaction requests are switched off ' +
            "in this session's settings.",
    keepField: (cap) => `For "request", optional: what the summary must keep, at most ${(0, exports.count)(cap)} characters.`,
    noteField: (cap) => `For "request", optional: a note given back to you after the compaction, at most ${(0, exports.count)(cap)} characters: ` +
        'where your state is written and the next step.',
    forceField: 'For "request": true skips the two "not worth it" checks. It never skips the rate limit.',
    // ---- answers to the agent's call ----
    queued: (fillNow, endsTurn, hasNote, settleSeconds) => {
        const at = fillNow === undefined ? 'the fill is not known yet' : `at ${fillNow.percent} percent (${(0, exports.count)(fillNow.tokens)} tokens)`;
        const woken = `and then you are woken${hasNote ? ' with your note' : ''}`;
        return endsTurn
            ? `${exports.NAME}: noted, ${at}. This turn ends now. The compaction follows, ${woken}.`
            : `${exports.NAME}: noted, ${at}. End this turn now, with no further tool call. The compaction starts about ` +
                `${Math.max(1, settleSeconds)} seconds after the turn ends, ${woken}. A message from the user before that drops the request.`;
    },
    cancelled: `${exports.NAME}: the waiting request is cancelled.`,
    nothingWaiting: `${exports.NAME}: nothing was waiting.`,
    tooLate: `${exports.NAME}: the compaction has already started and cannot be cancelled.`,
    unknownAction: (action) => `${exports.NAME}: unknown action "${action}". Use usage, request or cancel.`,
    notMain: `${exports.NAME}: only the main conversation may use this tool. Carry on without it.`,
    switchedOff: `${exports.NAME}: compaction requests are switched off in this session's settings. Carry on working; ` +
        'action "usage" still reads the context.',
    unknownField: (names, takesKeep = true) => `${exports.NAME}: unknown ${names.length === 1 ? 'field' : 'fields'} ${names.map(name => `"${name}"`).join(', ')}. ` +
        `A request takes ${takesKeep ? '"keep", ' : ''}"note" and "force" only. Nothing is queued; ask again with those.`,
    noKeep: `${exports.NAME}: the compaction of this program takes no "keep" text. Nothing is queued. Put what must survive in the ` +
        '"note", which is given back to you word for word, and ask again.',
    badText: (field) => `${exports.NAME}: "${field}" must be text. Nothing is queued; ask again.`,
    tooLong: (field, length, cap) => `${exports.NAME}: "${field}" is ${(0, exports.count)(length)} characters, over the cap of ${(0, exports.count)(cap)}. Nothing is queued. ` +
        'Shorten it and ask again; details belong in a file that the note points to.',
    busy: `${exports.NAME}: a compaction is already on its way. Nothing is queued; end this turn.`,
    closed: (failures, leftMs) => `${exports.NAME}: the last ${failures} requests did not run, so the tool is closed for ${(0, exports.span)(leftMs)} more. ` +
        'Nothing is queued. Carry on working without compacting.',
    tooMany: (most, leftMs) => `${exports.NAME}: ${most} ${most === 1 ? 'compaction has' : 'compactions have'} run in the last hour, the most this session's ` +
        `settings allow. Nothing is queued. Carry on working; ask again in ${(0, exports.span)(leftMs)}.`,
    tooSoon: (agoMs, gapMinutes, leftMs) => `${exports.NAME}: the last compaction was ${(0, exports.span)(agoMs)} ago, and the settings ask for ${gapMinutes} minutes between two. ` +
        `Nothing is queued. Carry on working; ask again in ${(0, exports.span)(leftMs)}.`,
    tooEarly: (percent, least, mayForce) => `${exports.NAME}: the context is at ${percent} percent, under the ${least} percent that makes a compaction worth it. ` +
        `Nothing is queued. Carry on working${mayForce ? ' (force: true skips this check)' : ''}.`,
    smallGain: (gain, least, mayForce) => `${exports.NAME}: a compaction now would free about ${(0, exports.count)(Math.max(0, gain))} tokens, under the ${(0, exports.count)(least)} that make it ` +
        `worth it. Nothing is queued. Carry on working${mayForce ? ' (force: true skips this check)' : ''}.`,
    noTurn: `${exports.NAME}: this turn began before the tool was loaded. Nothing is queued; ask again in your next turn.`,
    // ---- the wake-up ----
    ran: (before, after) => `The compaction you asked for has run. Before: ${size(before)}. After: ${size(after)}.`,
    declined: (why) => `The compaction you asked for did NOT run: ${why}. The conversation is as it was.`,
    failed: (why) => `The compaction you asked for did NOT run: the host reported an error (${why}). The conversation is as it was.`,
    stayedBusy: 'The compaction you asked for did NOT run: the session stayed busy (a turn or a background agent was running). ' +
        'The conversation is as it was.',
    already: `The compaction you asked for was not run by ${exports.NAME}, because the session compacted by itself after you asked.`,
    unknown: `${exports.NAME} was loaded again while your compaction was under way, so it cannot say whether it ran. ` +
        'Action "usage" reads the context.',
    /** The wake-up as it is submitted. The second line is the label: the message is the tool's, never the person's. */
    wake: (outcome, note) => `[${exports.NAME}] ${outcome}\n${FROM_THE_TOOL}` +
        (note === undefined ? '' : `\n\nYour note to yourself, written before the compaction:\n${note}`),
    limitReset: `[${exports.NAME}] The usage limit that stopped this session has reset.\n${FROM_THE_TOOL}`,
    // ---- lines added to the conversation, which the agent reads at its next request ----
    stoodDown: `${exports.NAME}: the compaction you asked for did not run, because a message from the user arrived first. Nothing was ` +
        'changed. Answer the user; ask again at a later stopping point if you still want it.',
    dropped: `${exports.NAME}: the compaction you asked for was dropped, because the turn you asked in did not end with an answer. ` +
        'Nothing was changed. Ask again at a later stopping point if you still want it.',
    stillStands: `${exports.NAME}: your compaction request still stands. It runs when this turn ends. Action "cancel" drops it.`,
    deferredTooOften: (turns) => `${exports.NAME}: your compaction request was dropped after ${turns} turns that began before it could start. Nothing was ` +
        'changed. Ask again when the background work is quiet.',
    pending: (wake) => `${exports.NAME}: the wake-up after your last compaction could not be submitted, so it is given here.\n${wake}`,
    /** The three heads-up lines. They state the numbers and what is possible; they ask for nothing. */
    headsUp: (mark, now, mayRequest, mayAskNow = true) => {
        const head = fill(now.percent, now.tokens, now.ceiling, now.hasAuto);
        if (!mayRequest)
            return `${head} This is for your information; compaction requests are switched off in this session.`;
        if (mark === 'low') {
            return `${head} Nothing needs doing now. At a stopping point of your own you may ask for a compaction with the ${exports.NAME} tool.`;
        }
        if (mark === 'high') {
            return `${head} If a stopping point is near, it is a reasonable moment to ask for a compaction with the ${exports.NAME} tool.`;
        }
        if (!mayAskNow) {
            // The last line while a request would be refused: it tells, and does not invite.
            const near = now.hasAuto
                ? 'The session will soon compact by itself, at a moment it does not choose.'
                : 'Past the window the session cannot go on without a compaction.';
            return `${head} ${near} The ${exports.NAME} tool would refuse a request now (action "usage" says why), so finish the step in hand and write your state down.`;
        }
        return now.hasAuto
            ? `${head} The session will soon compact by itself, at a moment it does not choose. To choose the moment, ` +
                `finish the step in hand, write your state down and ask with the ${exports.NAME} tool.`
            : `${head} Past the window the session cannot go on without a compaction. Finish the step in hand, write your ` +
                `state down and ask with the ${exports.NAME} tool.`;
    },
    // ---- lines for the person ----
    statusAsked: 'compaction asked: it runs when this turn ends',
    statusCompacting: 'compacting: asked by the agent itself',
    statusNet: 'compacting: the net you set has fired',
    logStoodDown: `${exports.NAME}: stood down, a message from you arrived before the compaction could start.`,
    logDropped: `${exports.NAME}: the compaction the agent asked for is dropped, because the turn did not end with an answer.`,
    logUndelivered: `${exports.NAME}: the wake-up could not be submitted. Type "continue" to go on; the agent gets its note then.`,
    logRefused: (why) => `${exports.NAME}: the wake-up was refused (${why}). Type "continue" to go on; the agent gets its note then.`,
    logLimitSet: (kind, inMs) => `${exports.NAME}: a usage limit (${kind}) stopped the session. It will be told to carry on in ${(0, exports.span)(inMs)}, after the ` +
        'limit resets. Any new turn before then cancels that.',
    logLimitTooFar: (kind, hours) => `${exports.NAME}: a usage limit (${kind}) stopped the session. Its reset is more than ${hours} hours away, so ${exports.NAME} does not wait for it.`,
    logLimitCap: (most) => `${exports.NAME}: a usage limit stopped the session. ${exports.NAME} has already woken it ${most} times in 24 hours, the most the settings allow.`,
    logProblems: (problems) => `${exports.NAME}: ${problems.length === 1 ? 'a setting' : 'some settings'} could not be used. ${problems.join('. ')}.`,
};
/** One line for each usage limit the host reports. */
const limitLines = (limits, now) => limits.map(limit => {
    const resets = limit.resetsAt === undefined || limit.resetsAt <= now ? '' : `, resets in ${(0, exports.span)(limit.resetsAt - now)}`;
    return `${limit.kind}: ${limit.percentUsed} percent used${resets}`;
});
exports.limitLines = limitLines;
/** The lines that describe a reading of the context. */
const contextLines = (tokens, window, autoAt) => {
    if (tokens === undefined) {
        return [`context: no reading yet${window === undefined ? '' : ` (the model's window is ${(0, exports.count)(window)} tokens)`}`];
    }
    const lines = [`context: ${(0, exports.count)(tokens)} tokens`];
    if (autoAt !== undefined && autoAt > 0) {
        lines.push(`  ${Math.floor((tokens * 100) / autoAt)} percent of the point where this session compacts by itself (${(0, exports.count)(autoAt)} tokens)`);
    }
    if (window !== undefined && window > 0) {
        lines.push(`  ${Math.floor((tokens * 100) / window)} percent of the model's window (${(0, exports.count)(window)} tokens)`);
    }
    return lines;
};
exports.contextLines = contextLines;
/** The settings in one line each, for the person's own command. */
const settingLines = (settings) => [
    `requests by the agent: ${settings.requests ? 'on' : 'off'}; heads-up lines: ${settings.headsUp ? `on, at ${settings.rangeLow}, ${settings.rangeHigh} and ${settings.lastCall} percent` : 'off'}`,
    `limits: at most ${settings.maxPerHour} an hour, ${settings.minGapMinutes} minutes apart, closed for ${settings.coolDownMinutes} minutes after ${settings.maxFailuresInARow} failures in a row`,
    `worth it: from ${settings.minPercent} percent and a gain of ${(0, exports.count)(settings.minSavingTokens)} tokens${settings.allowForce ? ' (the agent may force)' : ''}`,
    `texts: keep up to ${(0, exports.count)(settings.keepMaxChars)} characters, note up to ${(0, exports.count)(settings.noteMaxChars)}`,
    `the net: ${settings.net ? `on, at ${settings.netPercent} percent` : 'off'}; carry on after a usage limit: ${settings.resumeAfterLimit ? `on, at most ${settings.resumeMaxPerDay} in 24 hours` : 'off'}`,
];
exports.settingLines = settingLines;
