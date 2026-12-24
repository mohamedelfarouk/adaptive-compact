"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.openLink = exports.proxyArgs = exports.stopTree = void 0;
const node_child_process_1 = require("node:child_process");
const texts_1 = require("../../../plugins/adacompact/core/texts");
const rpc_1 = require("./rpc");
const words_1 = require("./words");
const ws_1 = require("./ws");
/** Stop a child and what it started. On Windows the child is the shell that started codex. */
const stopTree = (pid, kill) => {
    if (process.platform === 'win32' && pid !== undefined)
        (0, node_child_process_1.spawnSync)('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else
        kill();
};
exports.stopTree = stopTree;
const startChild = (command, args) => {
    // On Windows codex is a .cmd shim, which only a shell can start.
    const child = (0, node_child_process_1.spawn)(command, [...args], { shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        stop: () => (0, exports.stopTree)(child.pid, () => child.kill()),
        onExit: run => {
            child.once('exit', run);
            child.once('error', run);
        },
    };
};
const proxyArgs = (sock) => ['app-server', 'proxy', ...(sock === undefined || sock === '' ? [] : ['--sock', sock])];
exports.proxyArgs = proxyArgs;
const openLink = async (options = {}) => {
    const child = (options.start ?? startChild)(options.codex ?? 'codex', (0, exports.proxyArgs)(options.sock));
    let said = '';
    child.stderr?.on('data', (chunk) => {
        said = `${said}${String(chunk)}`.slice(-600);
    });
    // The child's pipes fail when it cannot start; the error is read off the handshake below.
    child.stdin.on('error', () => undefined);
    const why = (error) => {
        const detail = said.trim().split(/\r?\n/).pop();
        const base = error instanceof Error ? error.message : String(error);
        return new Error(detail === undefined || detail === '' ? base : `${base} (${detail})`);
    };
    try {
        const socket = await (0, ws_1.openSocket)(child.stdout, child.stdin, { timeoutMs: options.timeoutMs ?? 15000 });
        const peer = (0, rpc_1.createPeer)(socket.lines, socket.send, options.onLine === undefined ? {} : { onLine: options.onLine });
        const server = await peer.request('initialize', {
            clientInfo: { name: texts_1.NAME, title: texts_1.NAME, version: options.version ?? words_1.VERSION },
            // thread/inject_items and the thread's own event stream for a second client are part of the experimental API.
            capabilities: { experimentalApi: true, requestAttestation: false },
        }, options.timeoutMs ?? 15000);
        peer.notify('initialized');
        child.onExit(() => socket.close());
        return {
            peer,
            server,
            close: () => {
                socket.close();
                child.stop();
            },
        };
    }
    catch (error) {
        child.stop();
        throw why(error);
    }
};
exports.openLink = openLink;
