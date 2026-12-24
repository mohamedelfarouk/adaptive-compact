"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createFollower = exports.limitsFrom = void 0;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const machine_1 = require("../../../plugins/adacompact/core/machine");
const runner_1 = require("../../../plugins/adacompact/core/runner");
const texts_1 = require("../../../plugins/adacompact/core/texts");
const rpc_1 = require("./rpc");
const isObject = (value) => typeof value === 'object' && value !== null;
const text = (value) => (typeof value === 'string' ? value : undefined);
const endOf = (status) => status === 'completed' ? 'answer' : status === 'interrupted' ? 'interrupted' : status === 'failed' ? 'error' : 'other';
/** A reset time in milliseconds. The app server's times are Unix seconds; a value already in milliseconds is kept. */
const toMs = (value) => typeof value === 'number' && Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : undefined;
/** account/rateLimits/read's answer as the core's limits: one for each window of each bucket. */
const limitsFrom = (response) => {
    if (!isObject(response))
        return [];
    const byId = isObject(response.rateLimitsByLimitId) ? Object.values(response.rateLimitsByLimitId) : [];
    const snapshots = byId.length > 0 ? byId : [response.rateLimits];
    const out = [];
    for (const snapshot of snapshots) {
        if (!isObject(snapshot))
            continue;
        const name = text(snapshot.limitName) ?? text(snapshot.limitId) ?? 'codex';
        for (const which of ['primary', 'secondary']) {
            const window = snapshot[which];
            if (!isObject(window) || typeof window.usedPercent !== 'number')
                continue;
            const minutes = typeof window.windowDurationMins === 'number' ? window.windowDurationMins : undefined;
            const resetsAt = toMs(window.resetsAt);
            out.push({
                kind: `${name} ${minutes === undefined ? which : `${minutes}-minute window`}`,
                percentUsed: window.usedPercent,
                ...(resetsAt === undefined ? {} : { resetsAt }),
            });
        }
    }
    return out;
};
exports.limitsFrom = limitsFrom;
const userText = (value) => ({ type: 'text', text: value, text_elements: [] });
const createFollower = (options) => {
    const { peer, setup, isGuest } = options;
    const now = options.now ?? Date.now;
    const after = options.after ?? ((ms, run) => void setTimeout(run, ms));
    const requestMs = options.requestTimeoutMs ?? 30000;
    const log = options.log ?? (() => undefined);
    let marks = 0;
    const mark = options.mark ?? (() => `${texts_1.NAME}:${Date.now().toString(36)}:${(marks += 1)}`);
    let threadId;
    let tool;
    /** The main conversation's turn now running, as the core was told. */
    let running;
    let isThreadActive = false;
    /** turn/start requests sent and not yet answered. */
    let starting = 0;
    let reading = {};
    /** A contextCompaction item is open: a reading then is the summary's own request, not the conversation. */
    let isCompactionOpen = false;
    let ours;
    /** The owner's own messages and the tool's lines that arrived while the compaction ran. */
    const heldMessages = [];
    const heldLines = [];
    let limitsSeen;
    // ---- what only a guest keeps ----
    /** A turn has started and its first item has not yet said whose it is. */
    let unnamed;
    /** A compaction's own turn that this tool did not start: kept away from the core, like its own. */
    let foreign;
    /** The marks and the texts of the messages this tool submitted and has not yet seen as items. */
    const ownMarks = new Set();
    const ownTexts = new Set();
    /** No turn of this thread has been told to the core yet. */
    let isFirstTurn = true;
    let chain = Promise.resolve();
    const inOrder = (run) => {
        const done = chain.then(run);
        chain = done.catch(() => undefined);
        return done;
    };
    const fileOf = (id) => options.stateDir === undefined ? undefined : (0, node_path_1.join)(options.stateDir, `${id.replace(/[^\w.-]/g, '_')}.json`);
    /**
     * A line of the tool's own, added to what the model reads without starting a turn. It goes in the
     * developer's role, not the user's: the person did not type it.
     */
    const inject = async (line) => {
        await peer.request('thread/inject_items', { threadId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: line }] }] }, requestMs);
    };
    const startTurn = async (message) => {
        starting += 1;
        const own = isGuest ? mark() : undefined;
        if (own !== undefined) {
            ownMarks.add(own);
            ownTexts.add(message);
        }
        try {
            await peer.request('turn/start', { threadId, input: [userText(message)], ...(own === undefined ? {} : { clientUserMessageId: own }) }, requestMs);
            return {};
        }
        catch (error) {
            if (own !== undefined) {
                ownMarks.delete(own);
                ownTexts.delete(message);
            }
            // An error the server states is its refusal; a closed stream or a lost answer is not, and throws.
            if (error instanceof rpc_1.RpcError)
                return { refused: error.message };
            throw error;
        }
        finally {
            starting -= 1;
        }
    };
    /** After the compaction: first the core's own lines, then the owner's held messages, each as it came. */
    const release = async () => {
        await new Promise(resolve => setImmediate(resolve));
        await tool?.settled();
        await inOrder(async () => {
            for (const line of heldLines.splice(0))
                await inject(line).catch(() => undefined);
            for (const message of heldMessages.splice(0)) {
                const out = await startTurn(message).catch((error) => ({ refused: String(error) }));
                if (out.refused !== undefined)
                    log(`${texts_1.NAME}: your message could not be sent: ${out.refused}`);
            }
        });
    };
    const finishOurs = (out) => {
        const mine = ours;
        if (mine === undefined)
            return;
        ours = undefined;
        isCompactionOpen = false;
        // A compaction that ran leaves the size unknown until the next reading, unless the reading after it came.
        if (!(out instanceof Error)) {
            reading = out.after === undefined ? { window: reading.window } : { tokens: out.after, window: reading.window };
        }
        mine.finish(out);
        void release();
    };
    /** The compaction's own turn has ended. The size after may still come in a reading; it is waited for a moment. */
    const ourTurnEnded = (mine, status, why) => {
        if (status !== 'completed') {
            finishOurs(new Error(why ?? `the compaction ended as "${String(status)}"`));
            return;
        }
        if (mine.after !== undefined) {
            finishOurs({ before: mine.before, after: mine.after });
            return;
        }
        after(options.afterReadingMs ?? 3000, () => {
            if (ours === mine)
                finishOurs({ before: mine.before, after: mine.after });
        });
    };
    const isBusy = () => running !== undefined || unnamed !== undefined || ours !== undefined || starting > 0 || isThreadActive;
    const host = {
        now: () => now(),
        after: (ms, run) => after(ms, run),
        reading: async () => ({ tokens: reading.tokens, window: reading.window }),
        limits: async () => {
            const at = now();
            if (limitsSeen !== undefined && at - limitsSeen.at < 60000)
                return limitsSeen.limits;
            try {
                const out = await peer.request('account/rateLimits/read', { threadId }, requestMs);
                limitsSeen = { at, limits: (0, exports.limitsFrom)(out) };
                return limitsSeen.limits;
            }
            catch {
                return limitsSeen?.limits ?? [];
            }
        },
        isBusy,
        // The keep text never comes: with takesKeep false the core refuses a request that carries one.
        compact: async () => {
            if (ours !== undefined)
                throw new Error('a compaction is already running');
            let finish = () => undefined;
            const done = new Promise((resolve, reject) => {
                finish = out => (out instanceof Error ? reject(out) : resolve(out));
            });
            const mine = { itemDone: false, before: reading.tokens, finish };
            ours = mine;
            isCompactionOpen = true;
            const limitMs = options.compactTimeoutMs ?? 15 * 60000;
            after(limitMs, () => {
                if (ours === mine)
                    finishOurs(new Error(`the compaction did not finish within ${Math.round(limitMs / 1000)} seconds`));
            });
            try {
                await peer.request('thread/compact/start', { threadId }, requestMs);
            }
            catch (error) {
                if (ours === mine)
                    finishOurs(error instanceof Error ? error : new Error(String(error)));
            }
            return done;
        },
        submit: async (message) => {
            // The wake-up is the tool's own message; the core is told so before the turn it starts.
            await tool?.message('own', false);
            return startTurn(message);
        },
        append: async (line) => {
            // During the compaction a line would land in what is being summarised; it waits for the end.
            if (ours !== undefined)
                heldLines.push(line);
            else
                await inject(line);
        },
        status: value => options.status?.(value),
        notify: value => options.notify?.(value),
        save: async (state) => {
            const file = threadId === undefined ? undefined : fileOf(threadId);
            if (file === undefined || options.stateDir === undefined)
                return;
            await (0, promises_1.mkdir)(options.stateDir, { recursive: true });
            await (0, promises_1.writeFile)(`${file}.tmp`, JSON.stringify(state));
            await (0, promises_1.rename)(`${file}.tmp`, file);
        },
    };
    /** A guest's turn is now known to be a turn of the conversation: the core is told, with its sender when one is known. */
    const begin = async (made, id, from) => {
        if (unnamed === id)
            unnamed = undefined;
        isFirstTurn = false;
        // The tool's own message was told to the core before it was submitted.
        if (from !== undefined && from !== 'own')
            await made.message(from, false);
        running = id;
        await made.turnStarted(id);
    };
    const take = async (method, params) => {
        const made = tool;
        if (made === undefined)
            return;
        const turn = isObject(params.turn) ? params.turn : undefined;
        const item = isObject(params.item) ? params.item : undefined;
        const ofTurn = text(params.turnId);
        switch (method) {
            case 'turn/started': {
                const id = text(turn?.id);
                if (id === undefined || id === running)
                    return;
                if (isGuest) {
                    // Whose turn it is, or whether it is a compaction's own, is read from its first item.
                    unnamed = id;
                    return;
                }
                // While our compaction runs, no turn/start of ours is in flight: a turn that starts now is the compaction's.
                if (ours !== undefined && (ours.turn === undefined || ours.turn === id) && starting === 0) {
                    ours.turn = id;
                    return;
                }
                running = id;
                await made.turnStarted(id);
                return;
            }
            case 'turn/completed': {
                const id = text(turn?.id);
                if (id === undefined)
                    return;
                const error = isObject(turn?.error) ? text(turn.error.message) : undefined;
                if (ours !== undefined && ours.turn === id) {
                    ourTurnEnded(ours, turn?.status, error);
                    return;
                }
                if (foreign === id) {
                    foreign = undefined;
                    return;
                }
                if (unnamed === id) {
                    unnamed = undefined;
                    // It ended before any item named it. With our compaction asked for and no turn of its own yet, it was that.
                    if (ours !== undefined && ours.turn === undefined) {
                        ours.turn = id;
                        ourTurnEnded(ours, turn?.status, error);
                        return;
                    }
                    await begin(made, id, undefined);
                }
                if (id !== running)
                    return;
                running = undefined;
                await made.turnEnded(id, endOf(turn?.status));
                return;
            }
            case 'thread/status/changed':
                isThreadActive = isObject(params.status) && params.status.type === 'active';
                return;
            case 'thread/tokenUsage/updated': {
                const usage = isObject(params.tokenUsage) ? params.tokenUsage : undefined;
                const last = isObject(usage?.last) ? usage.last : undefined;
                if (last === undefined || typeof last.totalTokens !== 'number' || isCompactionOpen)
                    return;
                const window = typeof usage?.modelContextWindow === 'number' ? usage.modelContextWindow : reading.window;
                reading = { tokens: last.totalTokens, window };
                if (ours !== undefined) {
                    if (ours.itemDone)
                        ours.after = last.totalTokens;
                    return;
                }
                await made.measure();
                return;
            }
            case 'item/started': {
                if (item?.type === 'contextCompaction') {
                    isCompactionOpen = true;
                    if (unnamed !== undefined && unnamed === ofTurn) {
                        // A turn whose first item is the compaction is the compaction's own turn.
                        unnamed = undefined;
                        if (ours !== undefined && ours.turn === undefined)
                            ours.turn = ofTurn;
                        else
                            foreign = ofTurn;
                    }
                    return;
                }
                if (!isGuest || ofTurn === undefined)
                    return;
                if (item?.type === 'userMessage') {
                    // The tool's own message carries the mark it was sent with; a server that drops the mark still gives the text.
                    const own = text(item.clientId);
                    const first = Array.isArray(item.content) && isObject(item.content[0]) ? text(item.content[0].text) : undefined;
                    const isMarked = own !== undefined && ownMarks.delete(own);
                    const isSame = first !== undefined && ownTexts.delete(first);
                    const from = isMarked || isSame ? 'own' : 'person';
                    if (unnamed === ofTurn)
                        await begin(made, ofTurn, from);
                    else if (from === 'person' && running === ofTurn)
                        await made.message('person', true);
                    return;
                }
                if (unnamed === ofTurn)
                    await begin(made, ofTurn, item?.type === 'hookPrompt' ? 'other' : undefined);
                return;
            }
            case 'item/completed':
                if (item?.type === 'agentMessage' && typeof item.text === 'string')
                    options.agentText?.(item.text);
                if (item?.type !== 'contextCompaction')
                    return;
                isCompactionOpen = false;
                reading = { window: reading.window };
                if (ours !== undefined) {
                    ours.itemDone = true;
                    return;
                }
                // A compaction this tool did not start. In a turn of its own, somebody asked for it; inside a turn
                // of the conversation, Codex compacted by itself.
                if (made.state().phase !== 'compacting')
                    await made.hostCompacted(foreign !== undefined && foreign === ofTurn ? 'person' : 'host');
                return;
            case 'thread/compacted':
                // The older form of the same news. Only used for our own compaction, where the item may be missing.
                if (ours !== undefined)
                    ours.itemDone = true;
                return;
        }
    };
    return {
        open: async (id) => {
            threadId = id;
            let saved;
            const file = fileOf(id);
            if (file !== undefined) {
                try {
                    saved = JSON.parse(await (0, promises_1.readFile)(file, 'utf8'));
                }
                catch {
                    // No record, or one that cannot be read: the tool starts clean.
                }
            }
            const made = (0, runner_1.createTool)(host, setup, (0, machine_1.stateFrom)(saved));
            tool = made;
            await made.loaded();
            return made;
        },
        take,
        limitsChanged: () => {
            limitsSeen = undefined;
        },
        atTurn: async (turnId) => {
            const made = tool;
            if (made === undefined || turnId === undefined || turnId === running)
                return;
            if (unnamed === turnId) {
                await begin(made, turnId, undefined);
                return;
            }
            if (running !== undefined) {
                // The turn before ended without its news reaching this side.
                const old = running;
                running = undefined;
                await made.turnEnded(old, 'other');
            }
            // The first turn a guest sees is the one in which the agent first called the tool: a person started it.
            await begin(made, turnId, isFirstTurn ? 'person' : undefined);
        },
        seed: async (seen) => {
            if (reading.tokens !== undefined || ours !== undefined)
                return;
            reading = { tokens: seen.tokens, window: seen.window ?? reading.window };
            await tool?.measure();
        },
        say: message => inOrder(async () => {
            const made = tool;
            if (made === undefined || threadId === undefined)
                throw new Error('the thread has not started');
            // A person's message always goes to the core first: it may drop a waiting request.
            if (ours !== undefined) {
                // The compaction's turn takes no input; the message is sent as soon as it is over.
                await made.message('person', false);
                heldMessages.push(message);
                return;
            }
            if (running !== undefined) {
                await made.message('person', true);
                try {
                    await peer.request('turn/steer', { threadId, input: [userText(message)], expectedTurnId: running }, requestMs);
                    return;
                }
                catch (error) {
                    log(`${texts_1.NAME} driver: the message could not join the running turn (${String(error)}); it starts one`);
                }
            }
            else
                await made.message('person', false);
            const out = await startTurn(message);
            if (out.refused !== undefined)
                log(`${texts_1.NAME} driver: the server refused the message: ${out.refused}`);
        }),
        isQuiet: () => tool !== undefined && tool.state().phase === 'idle' && !isBusy() && heldMessages.length === 0 && heldLines.length === 0,
        tool: () => tool,
        threadId: () => threadId,
        inOrder,
    };
};
exports.createFollower = createFollower;
