"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPeer = exports.RpcGone = exports.RpcError = void 0;
/*
 * A JSON-RPC peer over a pair of streams, one JSON message per line. The Codex app server leaves the
 * "jsonrpc" field out; the Model Context Protocol wants it in, so an option adds it. The peer knows no
 * method of either. The streams are given, so the tests can pass streams in memory and the programs the
 * pipes of a child process or their own standard input and output.
 */
/** An error the other side stated in its answer, or one this side states in its own. */
class RpcError extends Error {
    code;
    data;
    constructor(code, message, data) {
        super(message);
        this.code = code;
        this.data = data;
        this.name = 'RpcError';
    }
}
exports.RpcError = RpcError;
/** The stream closed or a wait ran out: the other side never answered. */
class RpcGone extends Error {
    constructor(message) {
        super(message);
        this.name = 'RpcGone';
    }
}
exports.RpcGone = RpcGone;
const isObject = (value) => typeof value === 'object' && value !== null;
const defaultTimer = (ms, run) => {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
};
const createPeer = (input, output, options = {}) => {
    const timer = options.timer ?? defaultTimer;
    const pending = new Map();
    let nextId = 1;
    let isClosed = false;
    let buffer = '';
    let onNotification = () => undefined;
    let onRequest = async (method) => {
        throw new RpcError(-32601, `method not handled: ${method}`);
    };
    let markClosed = () => undefined;
    const closed = new Promise(resolve => {
        markClosed = resolve;
    });
    const write = (message) => {
        if (isClosed)
            return;
        try {
            output.write(`${JSON.stringify(options.stamped === true ? { jsonrpc: '2.0', ...message } : message)}\n`);
        }
        catch {
            // A broken pipe shows itself as the input closing; nothing more to do here.
        }
    };
    const close = (why) => {
        if (isClosed)
            return;
        isClosed = true;
        for (const [id, waiting] of pending) {
            pending.delete(id);
            waiting.stop();
            waiting.reject(new RpcGone(why));
        }
        markClosed();
    };
    const answer = (id, method, params) => {
        void (async () => {
            try {
                const result = await onRequest(method, params);
                write({ id, result: result ?? null });
            }
            catch (error) {
                const code = error instanceof RpcError ? error.code : -32603;
                write({ id, error: { code, message: error instanceof Error ? error.message : String(error) } });
            }
        })();
    };
    const take = (line) => {
        options.onLine?.(line);
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            // A line that is not JSON (a stray print of the server) carries nothing for this side.
            return;
        }
        if (!isObject(message))
            return;
        const { id, method } = message;
        if (typeof method === 'string') {
            if (id === undefined || id === null)
                onNotification(method, message.params);
            else
                answer(id, method, message.params);
            return;
        }
        if (typeof id !== 'number')
            return;
        const waiting = pending.get(id);
        if (waiting === undefined)
            return;
        pending.delete(id);
        waiting.stop();
        const { error } = message;
        if (isObject(error)) {
            const code = typeof error.code === 'number' ? error.code : -32000;
            waiting.reject(new RpcError(code, typeof error.message === 'string' ? error.message : 'error', error.data));
        }
        else
            waiting.resolve(message.result);
    };
    input.setEncoding('utf8');
    input.on('data', (chunk) => {
        buffer += chunk;
        let end = buffer.indexOf('\n');
        while (end >= 0) {
            const line = buffer.slice(0, end).replace(/\r$/, '');
            buffer = buffer.slice(end + 1);
            if (line.trim() !== '')
                take(line);
            end = buffer.indexOf('\n');
        }
    });
    input.on('end', () => close('the stream closed'));
    input.on('close', () => close('the stream closed'));
    input.on('error', error => close(`the stream failed: ${error.message}`));
    output.on('error', error => close(`the stream failed: ${error.message}`));
    return {
        request: (method, params, timeoutMs) => new Promise((resolve, reject) => {
            if (isClosed) {
                reject(new RpcGone('the stream closed'));
                return;
            }
            const id = nextId;
            nextId += 1;
            const stop = timeoutMs === undefined
                ? () => undefined
                : timer(timeoutMs, () => {
                    if (!pending.delete(id))
                        return;
                    reject(new RpcGone(`no answer to ${method} within ${timeoutMs} ms`));
                });
            pending.set(id, { resolve, reject, stop });
            write(params === undefined ? { id, method } : { id, method, params });
        }),
        notify: (method, params) => {
            write(params === undefined ? { method } : { method, params });
        },
        onNotification: handler => {
            onNotification = handler;
        },
        onRequest: handler => {
            onRequest = handler;
        },
        isClosed: () => isClosed,
        closed,
    };
};
exports.createPeer = createPeer;
