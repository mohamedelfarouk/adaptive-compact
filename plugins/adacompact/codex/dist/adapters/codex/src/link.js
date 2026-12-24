"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.openLink = exports.proxyArgs = exports.launch = exports.stopTree = void 0;
const node_child_process_1 = require("node:child_process");
const node_stream_1 = require("node:stream");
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
/** A word as the Windows shell must be given it: in quotes when it holds a space or a sign the shell would act on. */
const forShell = (word) => (/^[\w\-./:\\=@+,~]+$/.test(word) ? word : `"${word.replace(/"/g, '""')}"`);
/**
 * How a program is started with its arguments. On Windows codex is a .cmd shim, which only a shell can
 * start, and a shell splits its line on spaces: so the line is written here, word by word, with a path
 * that holds a space in quotes. Everywhere else the program is started directly and no shell reads anything.
 */
const launch = (command, args, platform = process.platform) => platform === 'win32' ? { command: [command, ...args].map(forShell).join(' '), args: [], shell: true } : { command, args: [...args], shell: false };
exports.launch = launch;
const startChild = (command, args) => {
    const how = (0, exports.launch)(command, args);
    const child = (0, node_child_process_1.spawn)(how.command, how.args, { shell: how.shell, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    // What the program says, and what the system says when the program cannot be started at all.
    const said = new node_stream_1.PassThrough();
    child.stderr.on('data', (chunk) => void said.write(chunk));
    child.stderr.on('error', () => undefined);
    child.stdout.on('error', () => undefined);
    let onGone = () => undefined;
    // Without a listener an "error" of the child would end this whole program; with one, the link fails in words.
    child.on('error', (error) => {
        said.write(`the program "${command}" could not be started: ${error.code ?? error.message}\n`);
        // A child that never started closes no pipe on every system, so the pipe the link reads is closed here.
        child.stdout.destroy();
        onGone();
    });
    child.once('exit', () => onGone());
    return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: said,
        stop: () => (0, exports.stopTree)(child.pid, () => child.kill()),
        onExit: run => {
            onGone = run;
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
