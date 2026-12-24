"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.valueOf = exports.inputSchema = void 0;
const texts_1 = require("../../../plugins/adacompact/core/texts");
/*
 * What comes in on both roads to Codex: the fields of the tool's call, and a setting typed on a command line.
 * It sits in a file of its own so that the plugin's tool server carries none of the driver's code.
 */
/** The fields the agent may send. There is no "keep" field: the compaction takes no text. */
const inputSchema = (settings) => ({
    type: 'object',
    properties: settings.requests
        ? {
            action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
            note: { type: 'string', description: texts_1.texts.noteField(settings.noteMaxChars) },
            ...(settings.allowForce ? { force: { type: 'boolean', description: texts_1.texts.forceField } } : {}),
        }
        : { action: { type: 'string', enum: ['usage'] } },
    required: ['action'],
});
exports.inputSchema = inputSchema;
/** "true" and "false" are switches, whole numbers are numbers, the rest stays text for settingsFrom to name. */
const valueOf = (raw) => raw === 'true' ? true : raw === 'false' ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw;
exports.valueOf = valueOf;
