"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tailOf = exports.readingFromRecord = void 0;
const promises_1 = require("node:fs/promises");
const isObject = (value) => typeof value === 'object' && value !== null;
/** The last size line in the end of a record. Lines that are cut off or are not JSON are passed over. */
const readingFromRecord = (tail) => {
    const lines = tail.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]?.trim() ?? '';
        if (line === '' || !line.includes('"token_count"'))
            continue;
        let row;
        try {
            row = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (!isObject(row) || row.type !== 'event_msg' || !isObject(row.payload) || row.payload.type !== 'token_count')
            continue;
        const info = isObject(row.payload.info) ? row.payload.info : undefined;
        const last = isObject(info?.last_token_usage) ? info.last_token_usage : undefined;
        if (last === undefined || typeof last.total_tokens !== 'number' || !Number.isFinite(last.total_tokens))
            continue;
        const window = typeof info?.model_context_window === 'number' ? info.model_context_window : undefined;
        return { tokens: last.total_tokens, ...(window === undefined ? {} : { window }) };
    }
    return undefined;
};
exports.readingFromRecord = readingFromRecord;
/** The end of a file, at most so many bytes. */
const tailOf = async (path, bytes = 262144) => {
    const file = await (0, promises_1.open)(path, 'r');
    try {
        const { size } = await file.stat();
        const length = Math.min(size, bytes);
        const buffer = Buffer.alloc(length);
        await file.read(buffer, 0, length, size - length);
        return buffer.toString('utf8');
    }
    finally {
        await file.close();
    }
};
exports.tailOf = tailOf;
