"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTool = void 0;
const machine_1 = require("./machine");
const short = (error) => String(error instanceof Error ? error.message : error).slice(0, 200);
const createTool = (host, setup, saved = machine_1.initialState) => {
    let state = saved;
    let line = Promise.resolve();
    const quiet = async (run, otherwise) => {
        try {
            return await run();
        }
        catch {
            return otherwise;
        }
    };
    const perform = async (effect) => {
        switch (effect.type) {
            case 'reply':
            case 'report':
                return;
            case 'status':
                await quiet(() => host.status?.(effect.text), undefined);
                return;
            case 'notify':
                await quiet(() => host.notify?.(effect.text), undefined);
                return;
            case 'append':
                // A line for the agent: nothing else depends on it.
                await quiet(() => host.append(effect.text), undefined);
                return;
            case 'wait':
                host.after(effect.ms, () => {
                    void (async () => {
                        const isBusy = await quiet(() => host.isBusy(), false);
                        const limits = await quiet(() => host.limits(), []);
                        await take({ type: 'timer', id: effect.id, token: effect.token, isBusy, limits, now: await host.now() });
                    })();
                });
                return;
            case 'compact':
                // Not awaited: messages may arrive while the host compacts, and the machine must see them.
                void (async () => {
                    try {
                        const done = await host.compact(effect.keep);
                        if (done.declined !== undefined)
                            await take({ type: 'declined', why: done.declined, now: await host.now() });
                        else
                            await take({ type: 'compacted', before: done.before, after: done.after, now: await host.now() });
                    }
                    catch (error) {
                        await take({ type: 'failed', why: short(error), now: await host.now() });
                    }
                })();
                return;
            case 'submit':
                void (async () => {
                    try {
                        const done = await host.submit(effect.text);
                        if (done.refused !== undefined) {
                            await take({ type: 'not-submitted', tag: effect.tag, why: done.refused, isRefusal: true, now: await host.now() });
                        }
                        else
                            await take({ type: 'submitted', tag: effect.tag, now: await host.now() });
                    }
                    catch (error) {
                        await take({ type: 'not-submitted', tag: effect.tag, why: short(error), isRefusal: false, now: await host.now() });
                    }
                })();
                return;
        }
    };
    /** Events are handled strictly one after another, in the order they arrive. */
    const take = (event) => {
        const handled = line.then(async () => {
            const next = (0, machine_1.step)(state, event, setup);
            if (next.state !== state) {
                state = next.state;
                await quiet(() => host.save?.(state), undefined);
            }
            for (const effect of next.effects)
                await perform(effect);
            return next.effects;
        });
        line = handled.catch(() => undefined);
        return handled;
    };
    return {
        loaded: async () => {
            const isBusy = await quiet(() => host.isBusy(), false);
            await take({ type: 'loaded', isBusy, now: await host.now() });
        },
        message: async (from, intoTurn) => {
            await take({ type: 'message', from, intoTurn, now: await host.now() });
        },
        turnStarted: async (turn) => {
            await take({ type: 'turn-started', turn, now: await host.now() });
        },
        turnEnded: async (turn, reason) => {
            const reading = await quiet(() => host.reading(), {});
            const limits = await quiet(() => host.limits(), []);
            await take({ type: 'turn-ended', turn, reason, reading, limits, now: await host.now() });
        },
        called: async (input, isSubagent) => {
            const reading = await quiet(() => host.reading(), {});
            const limits = await quiet(() => host.limits(), []);
            const effects = await take({ type: 'tool', input, isSubagent, reading, limits, now: await host.now() });
            const answer = effects.find((effect) => effect.type === 'reply');
            if (answer === undefined)
                throw new Error('adacompact: the tool gave no answer');
            return answer;
        },
        measure: async () => {
            const reading = await quiet(() => host.reading(), {});
            if (reading.tokens === undefined)
                return;
            await take({ type: 'measured', reading, now: await host.now() });
        },
        hostCompacted: async (by) => {
            await take({ type: 'host-compacted', by, now: await host.now() });
        },
        command: async () => {
            const reading = await quiet(() => host.reading(), {});
            const limits = await quiet(() => host.limits(), []);
            const effects = await take({ type: 'command', reading, limits, now: await host.now() });
            const report = effects.find((effect) => effect.type === 'report');
            return report?.text ?? '';
        },
        state: () => state,
        settled: async () => {
            // An effect may queue a further event; wait until the line stops growing.
            let seen;
            while (seen !== line) {
                seen = line;
                await seen;
                await Promise.resolve();
                await Promise.resolve();
            }
        },
    };
};
exports.createTool = createTool;
