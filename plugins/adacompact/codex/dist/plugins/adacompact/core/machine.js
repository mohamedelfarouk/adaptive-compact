"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.step = exports.verdict = exports.fillOf = exports.ceilingOf = exports.stateFrom = exports.initialState = void 0;
const texts_1 = require("./texts");
/*
 * Every decision the tool makes, as one pure function: the state and an event go in; the next state
 * and what should be done come out. It reads no clock, calls no agent program and writes no file, so
 * each rule of docs/PROTOCOL.md can be tested alone, and a host can run it from a long-lived add-on or
 * from short-lived hooks.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;
const noCounts = { asked: 0, ran: 0, notRun: 0, stoodDown: 0, headsUps: 0, netRuns: 0, limitWakes: 0 };
exports.initialState = {
    v: 1,
    phase: 'idle',
    isTurnRunning: false,
    personSince: false,
    busyChecks: 0,
    defers: 0,
    timer: 0,
    limitTimer: 0,
    compactedAt: [],
    failuresInARow: 0,
    awaitsFloor: false,
    said: [],
    limitWakes: [],
    counts: noCounts,
    journal: [],
};
/** A record read back from the host is used only if it has this version's shape. */
const stateFrom = (saved) => {
    if (typeof saved !== 'object' || saved === null)
        return exports.initialState;
    const record = saved;
    if (record.v !== 1 || typeof record.phase !== 'string' || !Array.isArray(record.journal))
        return exports.initialState;
    return { ...exports.initialState, ...record, counts: { ...noCounts, ...record.counts } };
};
exports.stateFrom = stateFrom;
// ---- small helpers ----
const stamp = (ms) => {
    try {
        return new Date(ms).toISOString().slice(0, 19) + 'Z';
    }
    catch {
        return String(ms);
    }
};
const noted = (state, now, line, lines) => ({
    ...state,
    journal: [...state.journal, `${stamp(now)} ${line}`].slice(-lines),
});
const counted = (state, name) => ({
    ...state,
    counts: { ...state.counts, [name]: state.counts[name] + 1 },
});
/** Back to idle. The timer's number moves on, so a wait still running comes back stale. */
const cleared = (state) => ({
    ...state,
    phase: 'idle',
    request: undefined,
    personSince: false,
    busyChecks: 0,
    defers: 0,
    wake: undefined,
    timer: state.timer + 1,
});
const ceilingOf = (reading) => {
    const ceiling = reading.autoAt ?? reading.window;
    return ceiling !== undefined && ceiling > 0 ? ceiling : undefined;
};
exports.ceilingOf = ceilingOf;
const fillOf = (reading) => {
    const ceiling = (0, exports.ceilingOf)(reading);
    if (reading.tokens === undefined || ceiling === undefined)
        return undefined;
    return {
        percent: Math.floor((reading.tokens * 100) / ceiling),
        tokens: reading.tokens,
        ceiling,
        hasAuto: reading.autoAt !== undefined && reading.autoAt > 0,
    };
};
exports.fillOf = fillOf;
const withinHour = (times, now) => times.filter(at => now - at < HOUR).slice(-24);
const reply = (ok, code, text, endsTurn = false) => ({ type: 'reply', ok, code, text, endsTurn });
/**
 * The limits (L1 to L3) and the two "worth it" checks (W1, W2). The answer is the refusal, or nothing
 * when a compaction may run now. The net goes through the same door as the agent.
 */
const verdict = (state, reading, now, isForced, { settings }) => {
    if (state.closedUntil !== undefined && state.closedUntil > now) {
        return { code: 'closed', text: texts_1.texts.closed(state.failuresInARow, state.closedUntil - now) };
    }
    const recent = withinHour(state.compactedAt, now);
    if (recent.length >= settings.maxPerHour) {
        const oldest = recent[recent.length - settings.maxPerHour] ?? now;
        return { code: 'too-many', text: texts_1.texts.tooMany(settings.maxPerHour, oldest + HOUR - now) };
    }
    const gap = settings.minGapMinutes * MINUTE;
    if (state.lastCompactionAt !== undefined && now - state.lastCompactionAt < gap) {
        const ago = now - state.lastCompactionAt;
        return { code: 'too-soon', text: texts_1.texts.tooSoon(ago, settings.minGapMinutes, gap - ago) };
    }
    if (isForced)
        return undefined;
    const fill = (0, exports.fillOf)(reading);
    if (fill !== undefined && fill.percent < settings.minPercent) {
        return { code: 'too-early', text: texts_1.texts.tooEarly(fill.percent, settings.minPercent, settings.allowForce) };
    }
    if (reading.tokens !== undefined && state.floorTokens !== undefined) {
        const gain = reading.tokens - state.floorTokens;
        if (gain < settings.minSavingTokens) {
            return { code: 'small-gain', text: texts_1.texts.smallGain(gain, settings.minSavingTokens, settings.allowForce) };
        }
    }
    return undefined;
};
exports.verdict = verdict;
// ---- the context: the floor and the heads-up ----
const MARKS = ['low', 'high', 'last'];
const measured = (state, reading, now, setup) => {
    if (reading.tokens === undefined)
        return { state, effects: [] };
    const { settings, tuning } = setup;
    let next = state;
    if (next.awaitsFloor)
        next = { ...next, awaitsFloor: false, floorTokens: reading.tokens };
    const fill = (0, exports.fillOf)(reading);
    if (fill === undefined)
        return { state: next, effects: [] };
    // The fill fell well under the low mark with no compaction heard: a new cycle began all the same.
    if (next.said.length > 0 && fill.percent < settings.rangeLow - 10)
        next = { ...next, said: [] };
    if (!settings.headsUp || next.phase !== 'idle')
        return { state: next, effects: [] };
    const at = { low: settings.rangeLow, high: settings.rangeHigh, last: settings.lastCall };
    let due;
    for (const mark of MARKS)
        if (fill.percent >= at[mark] && !next.said.includes(mark))
            due = mark;
    if (due === undefined)
        return { state: next, effects: [] };
    // A line that says "you may ask" is held while a request would be refused: the tool never invites what it
    // would turn down. The last line is said all the same, in other words, because the host's own compaction is near.
    const isWorthIt = fill.tokens - (next.floorTokens ?? 0) >= settings.minSavingTokens;
    const isOpen = !settings.requests || (0, exports.verdict)(next, reading, now, false, setup) === undefined;
    const mayAskNow = isWorthIt && isOpen;
    if (!mayAskNow && (due !== 'last' || !settings.requests))
        return { state: next, effects: [] };
    // Only the highest mark passed is said; the lower ones are spent with it.
    const spent = MARKS.slice(0, MARKS.indexOf(due) + 1);
    next = counted({ ...next, said: MARKS.filter(mark => next.said.includes(mark) || spent.includes(mark)) }, 'headsUps');
    next = noted(next, now, `told the agent: ${fill.percent} percent (${due})`, tuning.journalLines);
    return { state: next, effects: [{ type: 'append', text: texts_1.texts.headsUp(due, fill, settings.requests, mayAskNow) }] };
};
// ---- a request ends without a compaction ----
/** A person is back before the compaction could start: drop the request and say so. */
const standDown = (state, now, { tuning }) => {
    const isAgent = state.request?.kind === 'agent';
    const next = noted(counted(cleared(state), 'stoodDown'), now, 'stood down: a message from the person came first', tuning.journalLines);
    const effects = [{ type: 'status' }];
    if (isAgent)
        effects.push({ type: 'notify', text: texts_1.texts.logStoodDown }, { type: 'append', text: texts_1.texts.stoodDown });
    return { state: next, effects };
};
const dropped = (state, now, why, { tuning }) => {
    const isAgent = state.request?.kind === 'agent';
    const next = noted(cleared(state), now, `dropped: ${why}`, tuning.journalLines);
    const effects = [{ type: 'status' }];
    if (isAgent)
        effects.push({ type: 'notify', text: texts_1.texts.logDropped }, { type: 'append', text: texts_1.texts.dropped });
    return { state: next, effects };
};
// ---- the wake-up ----
/**
 * The request is over, whichever way it went. The agent gets the truth and its own note back, so the
 * work goes on. If a person's message arrived meanwhile, the text is added to the conversation and
 * nothing is submitted: their message comes first.
 */
const deliver = (state, request, outcome, now, { tuning }) => {
    const text = texts_1.texts.wake(outcome, request.note);
    if (state.personSince) {
        const next = noted(cleared(state), now, "the wake-up was added to the conversation, not submitted: a person's message came first", tuning.journalLines);
        return { state: next, effects: [{ type: 'status' }, { type: 'append', text }] };
    }
    const timer = state.timer + 1;
    return {
        state: { ...state, phase: 'waking', wake: { text, tries: 1 }, timer },
        effects: [
            { type: 'status' },
            { type: 'submit', tag: 'wake', text },
            { type: 'wait', id: 'flow', token: timer, ms: tuning.wakeCheckSeconds * 1000 },
        ],
    };
};
/** A request that did not run counts as a failure; enough of them in a row close the tool for a while (L3). */
const failed = (state, now, { settings }) => {
    const failures = state.failuresInARow + 1;
    return {
        ...counted(state, 'notRun'),
        failuresInARow: failures,
        closedUntil: failures >= settings.maxFailuresInARow ? now + settings.coolDownMinutes * MINUTE : state.closedUntil,
    };
};
/** Any compaction that succeeded starts a new cycle. */
const afterCompaction = (state, now) => ({
    ...state,
    lastCompactionAt: now,
    failuresInARow: 0,
    closedUntil: undefined,
    said: [],
    awaitsFloor: true,
});
const giveUpWaking = (state, now, line, notice, { tuning }) => {
    const text = state.wake?.text;
    const next = noted({ ...cleared(state), pendingNote: text }, now, line, tuning.journalLines);
    return { state: next, effects: [{ type: 'notify', text: notice }] };
};
// ---- the events ----
const loaded = (state, event, setup) => {
    const { settings, tuning } = setup;
    const { now } = event;
    const effects = [];
    let next = { ...state, isTurnRunning: event.isBusy && state.isTurnRunning };
    if (next.limitWake !== undefined) {
        if (!settings.resumeAfterLimit || now - next.limitWake.at > settings.resumeMaxWaitHours * HOUR) {
            next = noted({ ...next, limitWake: undefined, limitTimer: next.limitTimer + 1 }, now, 'the wake-up after a usage limit was dropped at a reload', tuning.journalLines);
        }
        else {
            const limitTimer = next.limitTimer + 1;
            const { at } = next.limitWake;
            next = { ...next, limitTimer };
            effects.push({ type: 'wait', id: 'limit', token: limitTimer, ms: Math.max(0, at - now) });
        }
    }
    if (next.phase === 'idle' || next.request === undefined) {
        return { state: next.phase === 'idle' ? next : cleared(next), effects };
    }
    const { request } = next;
    const isStale = now - request.askedAt > tuning.staleMinutes * MINUTE;
    if (isStale) {
        next = noted(cleared(next), now, `dropped at a reload: the request was ${(0, texts_1.span)(now - request.askedAt)} old`, tuning.journalLines);
        return { state: next, effects: [...effects, { type: 'status' }] };
    }
    switch (next.phase) {
        case 'waiting': {
            if (next.isTurnRunning)
                return { state: next, effects };
            const step = dropped(next, now, 'the tool was loaded again and the asking turn is gone', setup);
            return { state: step.state, effects: [...effects, ...step.effects] };
        }
        case 'settling': {
            const timer = next.timer + 1;
            return {
                state: { ...next, timer },
                effects: [...effects, { type: 'wait', id: 'flow', token: timer, ms: settings.settleSeconds * 1000 }],
            };
        }
        case 'compacting': {
            next = noted(next, now, 'loaded again while the host was compacting: the outcome is not known', tuning.journalLines);
            if (request.kind === 'net')
                return { state: cleared(next), effects: [...effects, { type: 'status' }] };
            const step = deliver(next, request, texts_1.texts.unknown, now, setup);
            return { state: step.state, effects: [...effects, ...step.effects] };
        }
        case 'waking': {
            const timer = next.timer + 1;
            return {
                state: { ...next, timer },
                effects: [...effects, { type: 'wait', id: 'flow', token: timer, ms: tuning.wakeCheckSeconds * 1000 }],
            };
        }
    }
};
const message = (state, event, setup) => {
    const { tuning } = setup;
    const { now } = event;
    // person wins over other, other over own, until a turn starts
    const rank = { person: 3, other: 2, own: 1 };
    let next = state;
    if (!event.intoTurn && (next.nextTurnBy === undefined || rank[event.from] > rank[next.nextTurnBy])) {
        next = { ...next, nextTurnBy: event.from };
    }
    if (event.from !== 'person')
        return { state: next, effects: [] };
    if (next.limitWake !== undefined) {
        next = noted({ ...next, limitWake: undefined, limitTimer: next.limitTimer + 1 }, now, 'the wake-up after a usage limit is cancelled: a person typed', tuning.journalLines);
    }
    if (next.phase === 'waiting' || next.phase === 'settling')
        return standDown(next, now, setup);
    if (next.phase === 'compacting' || next.phase === 'waking')
        return { state: { ...next, personSince: true }, effects: [] };
    return { state: next, effects: [] };
};
const turnStarted = (state, event, setup) => {
    const { tuning } = setup;
    const { now, turn } = event;
    const by = state.nextTurnBy ?? 'unknown';
    const effects = [];
    let next = { ...state, turn, isTurnRunning: true, nextTurnBy: undefined };
    if (next.limitWake !== undefined) {
        next = noted({ ...next, limitWake: undefined, limitTimer: next.limitTimer + 1 }, now, 'the wake-up after a usage limit is cancelled: a turn began', tuning.journalLines);
    }
    if (next.pendingNote !== undefined && next.phase === 'idle') {
        effects.push({ type: 'append', text: texts_1.texts.pending(next.pendingNote) });
        next = noted({ ...next, pendingNote: undefined }, now, 'the kept wake-up was given to the agent', tuning.journalLines);
    }
    switch (next.phase) {
        case 'idle':
            return { state: next, effects };
        case 'waiting': {
            // The asking turn never reported its end, so its request cannot belong to a finished answer.
            const step = dropped(next, now, 'a new turn began before the asking turn ended', setup);
            return { state: step.state, effects: [...effects, ...step.effects] };
        }
        case 'settling': {
            const request = next.request;
            if (request !== undefined && request.kind === 'agent' && by === 'other') {
                if (next.defers >= tuning.maxDefers) {
                    const gone = noted(cleared(next), now, `dropped: ${next.defers} turns began before it could start`, tuning.journalLines);
                    return { state: gone, effects: [...effects, { type: 'status' }, { type: 'append', text: texts_1.texts.deferredTooOften(next.defers) }] };
                }
                const waiting = {
                    ...next,
                    phase: 'waiting',
                    request: { ...request, turn },
                    defers: next.defers + 1,
                    busyChecks: 0,
                    timer: next.timer + 1,
                };
                return {
                    state: noted(waiting, now, 'waits for a turn that is not a person\'s to end', tuning.journalLines),
                    effects: [...effects, { type: 'append', text: texts_1.texts.stillStands }],
                };
            }
            const step = standDown(next, now, setup);
            return { state: step.state, effects: [...effects, ...step.effects] };
        }
        case 'compacting':
            return { state: by === 'other' || by === 'own' ? next : { ...next, personSince: true }, effects };
        case 'waking': {
            const line = by === 'own' ? 'the agent is awake' : 'a turn began before the wake-up was confirmed';
            return { state: noted(cleared(next), now, line, tuning.journalLines), effects };
        }
    }
};
/** The fullest limit that stopped the session, if its reset is known and still ahead. */
const fullLimit = (limits, now) => {
    let found;
    for (const limit of limits) {
        if (limit.percentUsed < 100 || limit.resetsAt === undefined || limit.resetsAt <= now)
            continue;
        if (found === undefined || limit.resetsAt > found.resetsAt)
            found = { ...limit, resetsAt: limit.resetsAt };
    }
    return found;
};
const turnEnded = (state, event, setup) => {
    const { settings, tuning } = setup;
    const { now, turn, reason, reading } = event;
    const effects = [];
    let next = { ...state, isTurnRunning: false };
    if (next.phase === 'waiting' && next.request !== undefined) {
        if (reason !== 'answer' || next.request.turn !== turn) {
            const step = dropped(next, now, `the turn ended as "${reason}"`, setup);
            next = step.state;
            effects.push(...step.effects);
        }
        else {
            const timer = next.timer + 1;
            next = { ...next, phase: 'settling', timer };
            effects.push({ type: 'wait', id: 'flow', token: timer, ms: settings.settleSeconds * 1000 });
        }
    }
    else if (next.phase === 'idle') {
        const seen = measured(next, reading, now, setup);
        next = seen.state;
        effects.push(...seen.effects);
        // The net: the agent never asked, and the context is above the person's hard mark.
        const fill = (0, exports.fillOf)(reading);
        if (settings.net && reason === 'answer' && fill !== undefined && fill.percent >= settings.netPercent) {
            if ((0, exports.verdict)(next, reading, now, true, setup) === undefined) {
                const timer = next.timer + 1;
                next = {
                    ...next,
                    phase: 'settling',
                    request: { kind: 'net', turn, askedAt: now, tokens: fill.tokens, percent: fill.percent },
                    timer,
                };
                next = noted(next, now, `the net fired at ${fill.percent} percent`, tuning.journalLines);
                effects.push({ type: 'wait', id: 'flow', token: timer, ms: settings.settleSeconds * 1000 });
            }
        }
    }
    // After a usage limit: plan one line for when it has reset.
    if (settings.resumeAfterLimit && reason === 'error' && next.limitWake === undefined) {
        const full = fullLimit(event.limits, now);
        if (full !== undefined) {
            const recent = next.limitWakes.filter(at => now - at < DAY);
            const at = full.resetsAt + settings.resumeDelaySeconds * 1000;
            if (recent.length >= settings.resumeMaxPerDay) {
                effects.push({ type: 'notify', text: texts_1.texts.logLimitCap(settings.resumeMaxPerDay) });
            }
            else if (full.resetsAt - now > settings.resumeMaxWaitHours * HOUR) {
                effects.push({ type: 'notify', text: texts_1.texts.logLimitTooFar(full.kind, settings.resumeMaxWaitHours) });
            }
            else {
                const limitTimer = next.limitTimer + 1;
                next = { ...next, limitWake: { at, kind: full.kind, rearms: 0 }, limitTimer, limitWakes: recent };
                next = noted(next, now, `a usage limit (${full.kind}) stopped the turn: a wake-up is planned in ${(0, texts_1.span)(at - now)}`, tuning.journalLines);
                effects.push({ type: 'notify', text: texts_1.texts.logLimitSet(full.kind, at - now) }, { type: 'wait', id: 'limit', token: limitTimer, ms: at - now });
            }
        }
    }
    return { state: next, effects };
};
const ALLOWED_FIELDS = ['action', 'keep', 'note', 'force'];
const tool = (state, event, setup) => {
    const { settings, tuning, endsTurn, takesKeep } = setup;
    const { now, reading } = event;
    const refuse = (code, text) => ({ state, effects: [reply(false, code, text)] });
    if (event.isSubagent)
        return refuse('not-main', texts_1.texts.notMain);
    const input = typeof event.input === 'object' && event.input !== null ? event.input : {};
    const action = typeof input.action === 'string' ? input.action : 'usage';
    if (action === 'usage') {
        const lines = [...(0, texts_1.contextLines)(reading.tokens, reading.window, reading.autoAt), ...(0, texts_1.limitLines)(event.limits, now)];
        const recent = withinHour(state.compactedAt, now).length;
        lines.push(`compactions by ${texts_1.NAME} in the last hour: ${recent} of at most ${settings.maxPerHour}` +
            (state.lastCompactionAt === undefined ? '' : `; the last compaction of any kind was ${(0, texts_1.span)(now - state.lastCompactionAt)} ago`));
        if (!settings.requests)
            lines.push('requests are switched off in the settings');
        else if (state.phase !== 'idle')
            lines.push(state.phase === 'waiting' ? 'a request is waiting for this turn to end' : 'a compaction is on its way');
        else {
            const no = (0, exports.verdict)(state, reading, now, false, setup);
            lines.push(no === undefined ? 'a request would be taken now' : `a request would be refused now (${no.code})`);
        }
        return { state, effects: [reply(true, 'usage', lines.join('\n'))] };
    }
    if (action === 'cancel') {
        if (state.phase === 'idle')
            return { state, effects: [reply(true, 'nothing-waiting', texts_1.texts.nothingWaiting)] };
        if (state.phase !== 'waiting')
            return refuse('too-late', texts_1.texts.tooLate);
        return {
            state: noted(cleared(state), now, 'cancelled by the agent', tuning.journalLines),
            effects: [{ type: 'status' }, reply(true, 'cancelled', texts_1.texts.cancelled)],
        };
    }
    if (action !== 'request')
        return refuse('unknown-action', texts_1.texts.unknownAction(action));
    if (!settings.requests)
        return refuse('switched-off', texts_1.texts.switchedOff);
    const unknown = Object.keys(input).filter(name => !ALLOWED_FIELDS.includes(name));
    if (unknown.length > 0)
        return refuse('unknown-field', texts_1.texts.unknownField(unknown, takesKeep));
    for (const field of ['keep', 'note']) {
        if (input[field] !== undefined && input[field] !== null && typeof input[field] !== 'string') {
            return refuse('bad-text', texts_1.texts.badText(field));
        }
    }
    const keep = typeof input.keep === 'string' ? input.keep.trim() : '';
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (keep !== '' && !takesKeep)
        return refuse('no-keep', texts_1.texts.noKeep);
    if (keep.length > settings.keepMaxChars)
        return refuse('too-long', texts_1.texts.tooLong('keep', keep.length, settings.keepMaxChars));
    if (note.length > settings.noteMaxChars)
        return refuse('too-long', texts_1.texts.tooLong('note', note.length, settings.noteMaxChars));
    if (state.phase === 'settling' || state.phase === 'compacting' || state.phase === 'waking')
        return refuse('busy', texts_1.texts.busy);
    const isForced = settings.allowForce && input.force === true;
    const no = (0, exports.verdict)(state, reading, now, isForced, setup);
    if (no !== undefined)
        return refuse(no.code, no.text);
    if (state.turn === undefined || !state.isTurnRunning)
        return refuse('no-turn', texts_1.texts.noTurn);
    const fill = (0, exports.fillOf)(reading);
    const request = {
        kind: 'agent',
        ...(keep === '' ? {} : { keep }),
        ...(note === '' ? {} : { note }),
        turn: state.turn,
        askedAt: now,
        ...(fill === undefined ? {} : { tokens: fill.tokens, percent: fill.percent }),
    };
    // A second request in the same turn replaces the first: the agent's last word stands.
    let next = { ...state, phase: 'waiting', request, defers: 0, busyChecks: 0, personSince: false };
    next = noted(counted(next, 'asked'), now, `asked at ${fill === undefined ? 'an unknown fill' : `${fill.percent} percent`}${isForced ? ' (forced)' : ''}`, tuning.journalLines);
    return {
        state: next,
        effects: [
            { type: 'status', text: texts_1.texts.statusAsked },
            reply(true, 'queued', texts_1.texts.queued(fill, endsTurn, note !== '', settings.settleSeconds), endsTurn),
        ],
    };
};
const flowTimer = (state, event, setup) => {
    const { tuning } = setup;
    const { now } = event;
    if (event.token !== state.timer)
        return { state, effects: [] };
    if (state.phase === 'settling' && state.request !== undefined) {
        const { request } = state;
        if (state.isTurnRunning)
            return standDown(state, now, setup);
        if (request.hostCompacted === true) {
            const next = noted(state, now, 'not run: the session compacted by itself after the request', tuning.journalLines);
            if (request.kind === 'net')
                return { state: cleared(next), effects: [{ type: 'status' }] };
            return deliver(next, request, texts_1.texts.already, now, setup);
        }
        if (event.isBusy) {
            const looks = state.busyChecks + 1;
            if (looks >= tuning.maxBusyChecks) {
                const next = noted(counted(state, 'notRun'), now, `not run: the session stayed busy through ${looks} looks`, tuning.journalLines);
                if (request.kind === 'net')
                    return { state: cleared(next), effects: [{ type: 'status' }] };
                return deliver(next, request, texts_1.texts.stayedBusy, now, setup);
            }
            const timer = state.timer + 1;
            return {
                state: { ...state, busyChecks: looks, timer },
                effects: [{ type: 'wait', id: 'flow', token: timer, ms: tuning.busyCheckSeconds * 1000 }],
            };
        }
        return {
            state: { ...state, phase: 'compacting', personSince: false, timer: state.timer + 1 },
            effects: [
                { type: 'status', text: request.kind === 'net' ? texts_1.texts.statusNet : texts_1.texts.statusCompacting },
                { type: 'compact', ...(request.keep === undefined ? {} : { keep: request.keep }) },
            ],
        };
    }
    if (state.phase === 'waking' && state.wake !== undefined) {
        // The wake-up was submitted and no turn has begun since.
        if (state.isTurnRunning || event.isBusy) {
            return { state: noted(cleared(state), now, 'the session is at work again', tuning.journalLines), effects: [] };
        }
        if (state.personSince) {
            return giveUpWaking(state, now, "the wake-up is kept for the next turn: a person's message came first", texts_1.texts.logUndelivered, setup);
        }
        if (state.wake.tries < 2) {
            const timer = state.timer + 1;
            const next = { ...state, wake: { text: state.wake.text, tries: state.wake.tries + 1 }, timer };
            return {
                state: noted(next, now, 'no turn began after the wake-up: submitted once more', tuning.journalLines),
                effects: [
                    { type: 'submit', tag: 'wake', text: state.wake.text },
                    { type: 'wait', id: 'flow', token: timer, ms: tuning.wakeCheckSeconds * 1000 },
                ],
            };
        }
        return giveUpWaking(state, now, 'the wake-up started no turn after two tries: kept for the next turn', texts_1.texts.logUndelivered, setup);
    }
    return { state, effects: [] };
};
const limitTimer = (state, event, setup) => {
    const { settings, tuning } = setup;
    const { now } = event;
    if (event.token !== state.limitTimer || state.limitWake === undefined)
        return { state, effects: [] };
    const plan = state.limitWake;
    const off = { ...state, limitWake: undefined, limitTimer: state.limitTimer + 1 };
    if (!settings.resumeAfterLimit)
        return { state: off, effects: [] };
    if (state.isTurnRunning || event.isBusy || state.phase !== 'idle') {
        return { state: noted(off, now, 'the wake-up after a usage limit is dropped: the session is at work', tuning.journalLines), effects: [] };
    }
    const full = fullLimit(event.limits, now);
    if (full !== undefined && plan.rearms < 3) {
        const at = full.resetsAt + settings.resumeDelaySeconds * 1000;
        const token = state.limitTimer + 1;
        const next = { ...state, limitWake: { at, kind: full.kind, rearms: plan.rearms + 1 }, limitTimer: token };
        return {
            state: noted(next, now, `the limit (${full.kind}) is still full: waiting ${(0, texts_1.span)(at - now)} more`, tuning.journalLines),
            effects: [{ type: 'wait', id: 'limit', token, ms: at - now }],
        };
    }
    const next = counted({ ...off, limitWakes: [...state.limitWakes.filter(at => now - at < DAY), now].slice(-48) }, 'limitWakes');
    return {
        state: noted(next, now, `the usage limit (${plan.kind}) has reset: the agent is told to carry on`, tuning.journalLines),
        effects: [{ type: 'submit', tag: 'limit', text: texts_1.texts.limitReset }],
    };
};
const outcome = (state, event, setup) => {
    const { tuning } = setup;
    const { now } = event;
    // These three report how the compaction this tool started went. They mean nothing unless one is running.
    if (state.phase !== 'compacting' || state.request === undefined)
        return { state, effects: [] };
    const { request } = state;
    if (event.type === 'compacted') {
        let next = afterCompaction({ ...state, compactedAt: [...withinHour(state.compactedAt, now), now] }, now);
        next = counted(next, request.kind === 'net' ? 'netRuns' : 'ran');
        next = noted(next, now, `compacted: ${event.before ?? '?'} -> ${event.after ?? '?'} tokens${request.kind === 'net' ? ' (the net)' : ''}`, tuning.journalLines);
        // The net wakes nobody: no one asked the agent to go on.
        if (request.kind === 'net')
            return { state: cleared(next), effects: [{ type: 'status' }] };
        return deliver(next, request, texts_1.texts.ran(event.before, event.after), now, setup);
    }
    const line = event.type === 'declined' ? texts_1.texts.declined(event.why) : texts_1.texts.failed(event.why);
    const next = noted(failed(state, now, setup), now, `not run: ${event.type === 'declined' ? 'declined' : 'error'}: ${event.why}`, tuning.journalLines);
    if (request.kind === 'net')
        return { state: cleared(next), effects: [{ type: 'status' }] };
    return deliver(next, request, line, now, setup);
};
const hostCompacted = (state, event, { tuning }) => {
    // While this tool's own compaction runs, the host's report of it is the same compaction heard twice.
    if (state.phase === 'compacting')
        return { state, effects: [] };
    let next = afterCompaction(state, event.now);
    next = noted(next, event.now, `the session was compacted (${event.by === 'person' ? 'by the person' : event.by === 'host' ? 'by the host itself' : 'by another tool'})`, tuning.journalLines);
    if ((next.phase === 'waiting' || next.phase === 'settling') && next.request !== undefined) {
        next = { ...next, request: { ...next.request, hostCompacted: true } };
    }
    return { state: next, effects: [] };
};
const submitted = (state, event, setup) => {
    const { tuning } = setup;
    const { now } = event;
    if (event.tag === 'limit') {
        if (event.type === 'submitted')
            return { state, effects: [] };
        return {
            state: noted(state, now, `the line after a usage limit could not be submitted: ${event.why}`, tuning.journalLines),
            effects: [{ type: 'notify', text: event.isRefusal ? texts_1.texts.logRefused(event.why) : texts_1.texts.logUndelivered }],
        };
    }
    if (state.phase !== 'waking' || state.wake === undefined)
        return { state, effects: [] };
    if (event.type === 'submitted') {
        return { state: noted(cleared(state), now, 'the wake-up was submitted', tuning.journalLines), effects: [] };
    }
    if (event.isRefusal) {
        return giveUpWaking(state, now, `the wake-up was refused (${event.why}): kept for the next turn`, texts_1.texts.logRefused(event.why), setup);
    }
    if (state.wake.tries < 2 && !state.personSince) {
        const timer = state.timer + 1;
        const next = { ...state, wake: { text: state.wake.text, tries: state.wake.tries + 1 }, timer };
        return {
            state: noted(next, now, `the wake-up could not be submitted (${event.why}): submitted once more`, tuning.journalLines),
            effects: [
                { type: 'submit', tag: 'wake', text: state.wake.text },
                { type: 'wait', id: 'flow', token: timer, ms: tuning.wakeCheckSeconds * 1000 },
            ],
        };
    }
    return giveUpWaking(state, now, `the wake-up could not be submitted (${event.why}): kept for the next turn`, texts_1.texts.logUndelivered, setup);
};
const PHASES = {
    idle: 'nothing is in hand',
    waiting: 'a request waits for the turn to end',
    settling: 'a request is about to start',
    compacting: 'the host is compacting',
    waking: 'the wake-up is submitted and not yet confirmed',
};
const command = (state, event, { settings }) => {
    const { now, reading } = event;
    const { counts } = state;
    const lines = [
        `${texts_1.NAME}: ${PHASES[state.phase]}`,
        ...(0, texts_1.contextLines)(reading.tokens, reading.window, reading.autoAt),
        ...(0, texts_1.limitLines)(event.limits, now),
        '',
        ...(0, texts_1.settingLines)(settings),
        '',
        `so far: asked ${counts.asked}, ran ${counts.ran}, did not run ${counts.notRun}, stood down ${counts.stoodDown}, ` +
            `heads-up lines ${counts.headsUps}, net ${counts.netRuns}, after a limit ${counts.limitWakes}`,
    ];
    if (state.lastCompactionAt !== undefined)
        lines.push(`the last compaction of any kind: ${(0, texts_1.span)(now - state.lastCompactionAt)} ago`);
    if (state.floorTokens !== undefined)
        lines.push(`the size right after it: ${state.floorTokens} tokens`);
    if (state.closedUntil !== undefined && state.closedUntil > now)
        lines.push(`closed after failures for ${(0, texts_1.span)(state.closedUntil - now)} more`);
    if (state.limitWake !== undefined)
        lines.push(`a wake-up after a usage limit (${state.limitWake.kind}) is planned in ${(0, texts_1.span)(Math.max(0, state.limitWake.at - now))}`);
    if (state.pendingNote !== undefined)
        lines.push('a wake-up is kept for the agent: it is given when the next turn begins');
    lines.push('', state.journal.length === 0 ? 'journal: empty' : 'journal (times in UTC):', ...state.journal.slice(-15));
    return { state, effects: [{ type: 'report', text: lines.join('\n') }] };
};
const step = (state, event, setup) => {
    switch (event.type) {
        case 'loaded':
            return loaded(state, event, setup);
        case 'message':
            return message(state, event, setup);
        case 'turn-started':
            return turnStarted(state, event, setup);
        case 'turn-ended':
            return turnEnded(state, event, setup);
        case 'tool':
            return tool(state, event, setup);
        case 'measured':
            return measured(state, event.reading, event.now, setup);
        case 'timer':
            return event.id === 'flow' ? flowTimer(state, event, setup) : limitTimer(state, event, setup);
        case 'compacted':
        case 'declined':
        case 'failed':
            return outcome(state, event, setup);
        case 'host-compacted':
            return hostCompacted(state, event, setup);
        case 'submitted':
        case 'not-submitted':
            return submitted(state, event, setup);
        case 'command':
            return command(state, event, setup);
    }
};
exports.step = step;
