"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.words = exports.VERSION = void 0;
const texts_1 = require("../../../plugins/adacompact/core/texts");
/*
 * The sentences only the Codex plugin says: about itself and about the server it follows a session on.
 * The sentences of the rules are the core's (plugins/adacompact/core/texts.ts) and are the same on every host.
 */
/** The version this program names itself with. A test holds it to the version in the plugin's two manifests. */
exports.VERSION = '0.2.0';
exports.words = {
    /** Added to the tool's description, which is always in the agent's context. */
    firstCall: 'This tool starts to follow a session at your first call: call it once with action "usage" when a session begins.',
    /** Given to the agent by the program that hosts the tool, where that program passes such a text on. */
    instructions: `The ${texts_1.NAME} tool lets you ask for a compaction of this conversation at a stopping point you choose, and wakes you afterwards. ` +
        'It starts to follow a session at your first call, so call it once with action "usage" when a session begins. ' +
        'From then on it tells you when the context passes the marks its settings name.',
    noTool: (name) => `${texts_1.NAME}: this server offers one tool, "${texts_1.NAME}", not "${name}".`,
    noThread: `${texts_1.NAME}: the program that made this call did not say which conversation it came from, so the tool can do nothing. ` +
        'It is built for Codex CLI 0.177 or later. Carry on working without it.',
    notHere: `${texts_1.NAME}: this session does not run on the Codex background server this tool can reach, so the tool can neither follow nor ` +
        'compact it. A one-shot "codex exec" run and a session started with --no-daemon are such sessions. Carry on working without it.',
    notSaved: `${texts_1.NAME}: Codex keeps no record of this conversation on disk (it is a temporary one), so the tool can neither follow nor ` +
        'compact it. Carry on working without it.',
    noServer: (why) => `${texts_1.NAME}: the tool could not reach the Codex background server (${why}). Nothing is queued; carry on working and ask again later.`,
    failed: `${texts_1.NAME}: the tool failed on its own error. Nothing is queued; carry on working.`,
};
