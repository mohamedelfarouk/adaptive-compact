"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.openSocket = exports.acceptFor = exports.frame = void 0;
const node_crypto_1 = require("node:crypto");
const node_stream_1 = require("node:stream");
/*
 * A WebSocket client over a pair of byte streams, as far as the control socket of the Codex app server
 * needs one: the opening handshake, text messages out (masked, as a client must), messages in (whole or
 * in parts), pings answered, a close noticed. No extension is offered, so none is in use.
 *
 * It gives back two line streams, one JSON message per line, which is what the JSON-RPC peer of rpc.ts
 * reads and writes. The byte streams are given, so the tests pass streams in memory and the plugin the
 * pipes of `codex app-server proxy`.
 */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** A message larger than this is not one the app server sends; the connection is closed instead of filling the memory. */
const MAX_MESSAGE_BYTES = 256 * 1024 * 1024;
const TEXT = 0x1;
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;
/** One frame from a client: the last (or only) part of a message, masked. */
const frame = (opcode, payload, mask) => {
    const { length } = payload;
    const head = Buffer.alloc(length < 126 ? 2 : length < 65536 ? 4 : 10);
    head[0] = 0x80 | opcode;
    if (length < 126)
        head[1] = 0x80 | length;
    else if (length < 65536) {
        head[1] = 0x80 | 126;
        head.writeUInt16BE(length, 2);
    }
    else {
        head[1] = 0x80 | 127;
        head.writeBigUInt64BE(BigInt(length), 2);
    }
    const body = Buffer.alloc(length);
    for (let index = 0; index < length; index += 1)
        body[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
    return Buffer.concat([head, mask, body]);
};
exports.frame = frame;
/** What the server must answer to a handshake key. */
const acceptFor = (key) => (0, node_crypto_1.createHash)('sha1').update(key + GUID).digest('base64');
exports.acceptFor = acceptFor;
const defaultTimer = (ms, run) => {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
};
const openSocket = (input, output, options = {}) => new Promise((resolve, reject) => {
    const random = options.random ?? node_crypto_1.randomBytes;
    const timer = options.timer ?? defaultTimer;
    const key = random(16).toString('base64');
    const accept = (0, exports.acceptFor)(key);
    const lines = new node_stream_1.PassThrough();
    let buffer = Buffer.alloc(0);
    let parts = [];
    let partsBytes = 0;
    let isOpen = false;
    let isClosed = false;
    const write = (bytes) => {
        if (isClosed)
            return;
        try {
            output.write(bytes);
        }
        catch {
            // A broken pipe shows itself as the input closing.
        }
    };
    const shut = (why) => {
        if (isClosed)
            return;
        isClosed = true;
        stopTimer();
        lines.end();
        if (!isOpen)
            reject(new Error(why));
    };
    const stopTimer = timer(options.timeoutMs ?? 15000, () => shut('the server did not answer the handshake'));
    let pending = '';
    const send = new node_stream_1.Writable({
        decodeStrings: false,
        write(chunk, _encoding, done) {
            pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
            let end = pending.indexOf('\n');
            while (end >= 0) {
                const line = pending.slice(0, end);
                pending = pending.slice(end + 1);
                if (line !== '')
                    write((0, exports.frame)(TEXT, Buffer.from(line, 'utf8'), random(4)));
                end = pending.indexOf('\n');
            }
            done();
        },
    });
    const socket = {
        lines,
        send,
        close: () => {
            write((0, exports.frame)(CLOSE, Buffer.alloc(0), random(4)));
            shut('closed by this side');
        },
    };
    /** Reads the handshake's answer once, then every whole frame in the buffer. */
    const read = () => {
        if (!isOpen) {
            const end = buffer.indexOf('\r\n\r\n');
            if (end < 0)
                return;
            const head = buffer.subarray(0, end).toString('latin1');
            buffer = buffer.subarray(end + 4);
            const first = head.split('\r\n')[0] ?? '';
            const isAccepted = head
                .split('\r\n')
                .some(line => /^sec-websocket-accept:/i.test(line) && line.slice(line.indexOf(':') + 1).trim() === accept);
            if (!/^HTTP\/1\.1 101\b/.test(first) || !isAccepted) {
                shut(`the server refused the handshake: ${first}`);
                return;
            }
            isOpen = true;
            stopTimer();
            resolve(socket);
        }
        while (!isClosed && buffer.length >= 2) {
            const first = buffer[0] ?? 0;
            const second = buffer[1] ?? 0;
            const isLast = (first & 0x80) !== 0;
            const opcode = first & 0x0f;
            const isMasked = (second & 0x80) !== 0;
            let length = second & 0x7f;
            let at = 2;
            if (length === 126) {
                if (buffer.length < 4)
                    return;
                length = buffer.readUInt16BE(2);
                at = 4;
            }
            else if (length === 127) {
                if (buffer.length < 10)
                    return;
                const long = buffer.readBigUInt64BE(2);
                if (long > BigInt(MAX_MESSAGE_BYTES)) {
                    shut('a message larger than this side accepts');
                    return;
                }
                length = Number(long);
                at = 10;
            }
            const maskAt = at;
            if (isMasked)
                at += 4;
            if (buffer.length < at + length)
                return;
            let payload = buffer.subarray(at, at + length);
            if (isMasked) {
                const mask = buffer.subarray(maskAt, maskAt + 4);
                const clear = Buffer.alloc(length);
                for (let index = 0; index < length; index += 1)
                    clear[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
                payload = clear;
            }
            buffer = buffer.subarray(at + length);
            if (opcode === PING) {
                write((0, exports.frame)(PONG, Buffer.from(payload), random(4)));
                continue;
            }
            if (opcode === PONG)
                continue;
            if (opcode === CLOSE) {
                shut('the server closed the connection');
                return;
            }
            partsBytes += payload.length;
            if (partsBytes > MAX_MESSAGE_BYTES) {
                shut('a message larger than this side accepts');
                return;
            }
            parts.push(Buffer.from(payload));
            if (!isLast)
                continue;
            const whole = Buffer.concat(parts).toString('utf8');
            parts = [];
            partsBytes = 0;
            // A line break inside a JSON message can only stand between two of its tokens: a space says the same.
            lines.write(`${whole.replace(/\r?\n/g, ' ')}\n`);
        }
    };
    input.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk]);
        read();
    });
    input.on('end', () => shut('the stream closed'));
    input.on('close', () => shut('the stream closed'));
    input.on('error', error => shut(`the stream failed: ${error.message}`));
    output.on('error', error => shut(`the stream failed: ${error.message}`));
    write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
});
exports.openSocket = openSocket;
