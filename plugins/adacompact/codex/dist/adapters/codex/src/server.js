"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingsOf = exports.serverFlagsFrom = exports.createServer = exports.callerOf = exports.mcpTool = void 0;
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const settings_1 = require("../../../plugins/adacompact/core/settings");
const texts_1 = require("../../../plugins/adacompact/core/texts");
const input_1 = require("./input");
const link_1 = require("./link");
const record_1 = require("./record");
const rpc_1 = require("./rpc");
const thread_1 = require("./thread");
const words_1 = require("./words");
const isObject = (value) => typeof value === 'object' && value !== null;
const text = (value) => (typeof value === 'string' ? value : undefined);
const short = (error) => String(error instanceof Error ? error.message : error).slice(0, 200);
/** The protocol versions this program has been run against. A client that names another is answered with the newest. */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
/**
 * The tool as the Model Context Protocol lists it. The hints say what a call does: it changes the
 * conversation it is made in, destroys nothing and reaches nothing outside. With them Codex does not put
 * an approval question in front of a call, which nobody would be there to answer in an unattended session.
 */
const mcpTool = (settings) => ({
    name: texts_1.NAME,
    title: 'Adaptive Compaction',
    description: `${texts_1.texts.description(false, settings.requests, false)} ${words_1.words.firstCall}`,
    inputSchema: (0, input_1.inputSchema)(settings),
    annotations: { title: 'Adaptive Compaction', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
});
exports.mcpTool = mcpTool;
/** Where a call came from, as Codex writes it into the call. */
const callerOf = (params) => {
    const meta = isObject(params._meta) ? params._meta : {};
    const turn = isObject(meta['x-codex-turn-metadata']) ? meta['x-codex-turn-metadata'] : {};
    return { threadId: text(meta.threadId) ?? text(turn.thread_id), turnId: text(turn.turn_id) };
};
exports.callerOf = callerOf;
class NotHere extends Error {
}
/** A conversation Codex keeps no record of on disk (a temporary one): the server cannot hand it to a second client. */
class NotSaved extends Error {
}
/** What Codex 0.180 answers when a second client asks to join a conversation that has no record. */
const hasNoRecord = (error) => /no rollout found/i.test(short(error));
const createServer = (options) => {
    const log = options.log ?? (() => undefined);
    const after = options.after ?? ((ms, run) => void setTimeout(run, ms));
    const requestMs = options.requestTimeoutMs ?? 30000;
    const letGoMs = options.letGoAfterMs ?? 120000;
    const { settings, problems } = (0, settings_1.settingsFrom)(options.settings);
    const setup = { settings, tuning: options.tuning ?? settings_1.defaultTuning, endsTurn: false, takesKeep: false };
    const isOff = !settings.requests && !settings.headsUp && !settings.net && !settings.resumeAfterLimit;
    const mcp = (0, rpc_1.createPeer)(options.input, options.output, { stamped: true });
    let link;
    /** Threads being joined or joined, by id; and the ones whose follower is ready to take the thread's events. */
    const joining = new Map();
    const ready = new Map();
    /** Threads this program followed and let go of while they were quiet. Only these are joined again without a call. */
    const released = new Set();
    /** Nothing runs, nothing is asked for and nothing is waited for: the thread needs no follower now. */
    const isAtRest = (joined) => joined.follower.isQuiet() && joined.follower.tool()?.state().limitWake === undefined;
    /** Lets go of a thread. The server may then unload it once the person's own clients have gone; its record stays on disk. */
    const letGo = async (threadId, joined) => {
        if (ready.get(threadId) !== joined || link === undefined)
            return;
        ready.delete(threadId);
        joining.delete(threadId);
        released.add(threadId);
        try {
            const made = await link;
            await made.peer.request('thread/unsubscribe', { threadId }, requestMs);
            log(`${texts_1.NAME}: session ${threadId} has been quiet for ${Math.round(letGoMs / 1000)} seconds, so the tool let go of it; it joins again when the session goes on`);
        }
        catch (error) {
            log(`${texts_1.NAME}: ${short(error)}`);
        }
    };
    /** Looks at a thread after anything happened in it: when it is at rest, a timer starts that lets go of it if it stays so. */
    const look = (threadId, joined) => {
        joined.rest += 1;
        const mine = joined.rest;
        if (letGoMs <= 0 || ready.get(threadId) !== joined || !isAtRest(joined))
            return;
        after(letGoMs, () => {
            if (ready.get(threadId) !== joined || joined.rest !== mine)
                return;
            void joined.follower.inOrder(async () => {
                if (joined.rest === mine && isAtRest(joined))
                    await letGo(threadId, joined);
            });
        });
    };
    const wire = (made) => {
        made.peer.onNotification((method, params) => {
            if (!isObject(params))
                return;
            if (method === 'account/rateLimits/updated') {
                // A sparse update: the next look reads the whole snapshot again.
                for (const joined of ready.values())
                    joined.follower.limitsChanged();
                return;
            }
            const threadId = text(params.threadId) ?? '';
            const status = method === 'thread/status/changed' && isObject(params.status) ? text(params.status.type) : undefined;
            if (method === 'thread/closed' || status === 'notLoaded') {
                // The server has unloaded the session: there is nothing left to follow, and nothing to come back to.
                released.delete(threadId);
                ready.delete(threadId);
                joining.delete(threadId);
                return;
            }
            if (status === 'active' && released.has(threadId)) {
                // A session this program let go of goes on: it is joined again, as at its first call.
                void joinedTo(threadId).then(() => log(`${texts_1.NAME}: session ${threadId} goes on, so the tool joined it again`), (error) => {
                    if (!(error instanceof NotHere) && !(error instanceof NotSaved))
                        log(`${texts_1.NAME}: ${short(error)}`);
                });
                return;
            }
            const joined = ready.get(threadId);
            if (joined === undefined)
                return;
            void joined.follower
                .inOrder(() => joined.follower.take(method, params))
                .then(() => look(threadId, joined))
                .catch((error) => log(`${texts_1.NAME}: ${short(error)}`));
        });
        // An approval, or any other question to the person, is never answered from here: not with a yes, not with a no.
        made.peer.onRequest(() => new Promise(() => undefined));
    };
    const linked = () => {
        if (link !== undefined)
            return link;
        const opening = options.connect().then(made => {
            wire(made);
            // A server that goes away takes its threads with it; the next call starts again from the kept records.
            void made.peer.closed.then(() => {
                if (link !== opening)
                    return;
                link = undefined;
                joining.clear();
                ready.clear();
                released.clear();
                log(`${texts_1.NAME}: the connection to the Codex server closed`);
            });
            return made;
        });
        link = opening;
        opening.catch(() => {
            if (link === opening)
                link = undefined;
        });
        return opening;
    };
    const isLoaded = async (made, threadId) => {
        let cursor;
        for (let page = 0; page < 100; page += 1) {
            const out = await made.peer.request('thread/loaded/list', cursor === undefined ? {} : { cursor }, requestMs);
            if (!isObject(out))
                return false;
            if (Array.isArray(out.data) && out.data.includes(threadId))
                return true;
            cursor = text(out.nextCursor);
            if (cursor === undefined)
                return false;
        }
        return false;
    };
    const join = async (threadId) => {
        released.delete(threadId);
        const made = await linked();
        if (!(await isLoaded(made, threadId)))
            throw new NotHere();
        const follower = (0, thread_1.createFollower)({
            peer: made.peer,
            setup,
            isGuest: true,
            stateDir: options.stateDir,
            now: options.now,
            after: options.after,
            compactTimeoutMs: options.compactTimeoutMs,
            afterReadingMs: options.afterReadingMs,
            requestTimeoutMs: options.requestTimeoutMs,
            log,
            // The core changed by a timer of its own, with no news from the thread: the thread may be at rest now.
            status: () => {
                const known = ready.get(threadId);
                if (known !== undefined && known.follower === follower)
                    look(threadId, known);
            },
        });
        await follower.open(threadId);
        const joined = { follower, isSubagent: false, rest: 0 };
        // Ready before the join is asked for: the thread's events may arrive ahead of the answer.
        ready.set(threadId, joined);
        try {
            const out = await made.peer.request('thread/resume', { threadId, excludeTurns: true }, requestMs);
            const thread = isObject(out) && isObject(out.thread) ? out.thread : {};
            joined.isSubagent = typeof thread.parentThreadId === 'string';
            if (isObject(thread.status))
                await follower.inOrder(() => follower.take('thread/status/changed', { status: thread.status }));
            const path = text(thread.path);
            if (path !== undefined && path !== '') {
                try {
                    const seen = (0, record_1.readingFromRecord)(await (options.readTail ?? record_1.tailOf)(path));
                    if (seen !== undefined)
                        await follower.inOrder(() => follower.seed(seen));
                }
                catch {
                    // The record could not be read: the size is known after the model's next request.
                }
            }
        }
        catch (error) {
            ready.delete(threadId);
            throw hasNoRecord(error) ? new NotSaved() : error;
        }
        return joined;
    };
    const joinedTo = (threadId) => {
        const known = joining.get(threadId);
        if (known !== undefined)
            return known;
        const fresh = join(threadId);
        joining.set(threadId, fresh);
        fresh.catch(() => {
            if (joining.get(threadId) === fresh)
                joining.delete(threadId);
        });
        return fresh;
    };
    const onCall = async (params) => {
        const reply = (ok, line) => ({ content: [{ type: 'text', text: line }], isError: !ok });
        if (!isObject(params) || params.name !== texts_1.NAME)
            return reply(false, words_1.words.noTool(isObject(params) ? String(params.name) : ''));
        const { threadId, turnId } = (0, exports.callerOf)(params);
        if (threadId === undefined)
            return reply(false, words_1.words.noThread);
        let joined;
        try {
            joined = await joinedTo(threadId);
        }
        catch (error) {
            if (error instanceof NotHere)
                return reply(false, words_1.words.notHere);
            if (error instanceof NotSaved)
                return reply(false, words_1.words.notSaved);
            log(`${texts_1.NAME}: ${short(error)}`);
            return reply(false, words_1.words.noServer(short(error)));
        }
        let input = params.arguments;
        if (typeof input === 'string') {
            try {
                input = JSON.parse(input);
            }
            catch {
                // Left as it is: the core reads anything that is not an object as a "usage" call.
            }
        }
        try {
            const answer = await joined.follower.inOrder(async () => {
                await joined.follower.atTurn(turnId);
                const made = joined.follower.tool();
                if (made === undefined)
                    throw new Error('no tool');
                return made.called(input, joined.isSubagent);
            });
            look(threadId, joined);
            return reply(answer.ok, answer.text);
        }
        catch (error) {
            log(`${texts_1.NAME}: ${short(error)}`);
            return reply(false, words_1.words.failed);
        }
    };
    mcp.onRequest(async (method, params) => {
        switch (method) {
            case 'initialize': {
                const asked = isObject(params) ? text(params.protocolVersion) : undefined;
                return {
                    protocolVersion: asked !== undefined && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
                    capabilities: { tools: {} },
                    serverInfo: { name: texts_1.NAME, title: 'Adaptive Compaction', version: options.version ?? words_1.VERSION },
                    instructions: words_1.words.instructions,
                };
            }
            case 'ping':
                return {};
            case 'tools/list':
                return { tools: isOff ? [] : [(0, exports.mcpTool)(settings)] };
            case 'tools/call':
                return onCall(params);
            default:
                throw new rpc_1.RpcError(-32601, `method not found: ${method}`);
        }
    });
    if (problems.length > 0)
        log(texts_1.texts.logProblems(problems));
    return {
        problems,
        closed: mcp.closed,
        follower: threadId => ready.get(threadId)?.follower,
        stop: () => {
            void link?.then(made => made.close()).catch(() => undefined);
        },
    };
};
exports.createServer = createServer;
/**
 * The program's flags, with the environment behind them: a plugin's files are the same for everyone, so
 * what one person changes comes from the environment or from a settings file in their own home folder.
 */
const serverFlagsFrom = (args, env, home) => {
    const settings = {};
    const named = {};
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index] ?? '';
        if (arg === '--set') {
            const pair = args[(index += 1)] ?? '';
            const at = pair.indexOf('=');
            if (at <= 0)
                throw new Error(`--set takes name=value, not "${pair}"`);
            settings[pair.slice(0, at)] = (0, input_1.valueOf)(pair.slice(at + 1));
        }
        else if (['--codex', '--sock', '--state-dir', '--settings'].includes(arg)) {
            const value = args[(index += 1)];
            if (value === undefined)
                throw new Error(`${arg} needs a value`);
            named[arg.slice(2)] = value;
        }
        else
            throw new Error(`unknown flag "${arg}"`);
    }
    const pick = (flag, name) => {
        const value = named[flag] ?? env[name];
        return value === undefined || value === '' ? undefined : value;
    };
    const base = (0, node_path_1.join)(home, `.${texts_1.NAME}`);
    return {
        codex: pick('codex', 'ADACOMPACT_CODEX_BIN') ?? 'codex',
        sock: pick('sock', 'ADACOMPACT_CODEX_SOCK'),
        stateDir: pick('state-dir', 'ADACOMPACT_STATE_DIR') ?? (0, node_path_1.join)(base, 'codex'),
        settingsFile: pick('settings', 'ADACOMPACT_SETTINGS') ?? (0, node_path_1.join)(base, 'settings.json'),
        settings,
    };
};
exports.serverFlagsFrom = serverFlagsFrom;
/** The settings file's content with the flags' settings over it. A file that is missing gives none; one that cannot be read is named. */
const settingsOf = (flags, read, log) => {
    let fromFile = {};
    let raw;
    try {
        raw = read(flags.settingsFile);
    }
    catch {
        // No settings file: the defaults stand.
    }
    if (raw !== undefined) {
        try {
            const parsed = JSON.parse(raw);
            if (isObject(parsed) && !Array.isArray(parsed))
                fromFile = parsed;
            else
                log(`${texts_1.NAME}: ${flags.settingsFile} is not a JSON object; the defaults stand`);
        }
        catch {
            log(`${texts_1.NAME}: ${flags.settingsFile} is not valid JSON; the defaults stand`);
        }
    }
    return { ...fromFile, ...flags.settings };
};
exports.settingsOf = settingsOf;
const main = async () => {
    const log = (line) => void process.stderr.write(`${line}\n`);
    const flags = (0, exports.serverFlagsFrom)(process.argv.slice(2), process.env, (0, node_os_1.homedir)());
    const server = (0, exports.createServer)({
        input: process.stdin,
        output: process.stdout,
        connect: () => (0, link_1.openLink)({ codex: flags.codex, sock: flags.sock }),
        settings: (0, exports.settingsOf)(flags, file => (0, node_fs_1.readFileSync)(file, 'utf8'), log),
        stateDir: flags.stateDir,
        log,
    });
    await server.closed;
    server.stop();
    // Timers of a wait in force would keep the program alive after Codex has let it go.
    setTimeout(() => process.exit(0), 200);
};
if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`${texts_1.NAME}: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
    });
}
