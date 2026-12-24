import { spawn, spawnSync } from 'node:child_process'
import { PassThrough, type Readable, type Writable } from 'node:stream'

import { NAME } from '../../../plugins/adacompact/core/texts'
import { createPeer, type Peer } from './rpc'
import { VERSION } from './words'
import { openSocket } from './ws'

/*
 * The way into an app server that is already running: the one a Codex session lives on. Codex keeps a
 * control socket for it and ships a proxy, `codex app-server proxy`, that carries bytes between its own
 * standard streams and that socket. The socket speaks WebSocket, so this link is: the proxy as a child
 * process, a WebSocket on its pipes, the JSON-RPC peer on that, and `initialize`.
 *
 * With no socket named, the proxy goes to the shared background server of the Codex home in use.
 */

/** The child process, as far as the link needs it. Tests pass a stand-in. */
export type Child = {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr?: Readable | null
  stop(): void
  onExit(run: () => void): void
}

export type LinkOptions = {
  /** The program to start. Default "codex". */
  readonly codex?: string
  /** A control socket other than the shared server's. */
  readonly sock?: string
  readonly start?: (command: string, args: readonly string[]) => Child
  readonly version?: string
  /** How long the handshake and `initialize` may each take. */
  readonly timeoutMs?: number
  readonly onLine?: (line: string) => void
}

export type Link = {
  readonly peer: Peer
  /** What the server said of itself at `initialize`. */
  readonly server: unknown
  close(): void
}

/** Stop a child and what it started. On Windows the child is the shell that started codex. */
export const stopTree = (pid: number | undefined, kill: () => void): void => {
  if (process.platform === 'win32' && pid !== undefined) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
  else kill()
}

/** A word as the Windows shell must be given it: in quotes when it holds a space or a sign the shell would act on. */
const forShell = (word: string): string => (/^[\w\-./:\\=@+,~]+$/.test(word) ? word : `"${word.replace(/"/g, '""')}"`)

/**
 * How a program is started with its arguments. On Windows codex is a .cmd shim, which only a shell can
 * start, and a shell splits its line on spaces: so the line is written here, word by word, with a path
 * that holds a space in quotes. Everywhere else the program is started directly and no shell reads anything.
 */
export const launch = (command: string, args: readonly string[], platform: string = process.platform): { readonly command: string; readonly args: string[]; readonly shell: boolean } =>
  platform === 'win32' ? { command: [command, ...args].map(forShell).join(' '), args: [], shell: true } : { command, args: [...args], shell: false }

const startChild = (command: string, args: readonly string[]): Child => {
  const how = launch(command, args)
  const child = spawn(how.command, how.args, { shell: how.shell, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  // What the program says, and what the system says when the program cannot be started at all.
  const said = new PassThrough()
  child.stderr.on('data', (chunk: Buffer) => void said.write(chunk))
  child.stderr.on('error', () => undefined)
  child.stdout.on('error', () => undefined)
  let onGone: () => void = () => undefined
  // Without a listener an "error" of the child would end this whole program; with one, the link fails in words.
  child.on('error', (error: NodeJS.ErrnoException) => {
    said.write(`the program "${command}" could not be started: ${error.code ?? error.message}\n`)
    // A child that never started closes no pipe on every system, so the pipe the link reads is closed here.
    child.stdout.destroy()
    onGone()
  })
  child.once('exit', () => onGone())
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: said,
    stop: () => stopTree(child.pid, () => child.kill()),
    onExit: run => {
      onGone = run
    },
  }
}

export const proxyArgs = (sock: string | undefined): string[] => ['app-server', 'proxy', ...(sock === undefined || sock === '' ? [] : ['--sock', sock])]

export const openLink = async (options: LinkOptions = {}): Promise<Link> => {
  const child = (options.start ?? startChild)(options.codex ?? 'codex', proxyArgs(options.sock))
  let said = ''
  child.stderr?.on('data', (chunk: Buffer | string) => {
    said = `${said}${String(chunk)}`.slice(-600)
  })
  // The child's pipes fail when it cannot start; the error is read off the handshake below.
  child.stdin.on('error', () => undefined)
  const why = (error: unknown): Error => {
    const detail = said.trim().split(/\r?\n/).pop()
    const base = error instanceof Error ? error.message : String(error)
    return new Error(detail === undefined || detail === '' ? base : `${base} (${detail})`)
  }
  try {
    const socket = await openSocket(child.stdout, child.stdin, { timeoutMs: options.timeoutMs ?? 15000 })
    const peer = createPeer(socket.lines, socket.send, options.onLine === undefined ? {} : { onLine: options.onLine })
    const server = await peer.request(
      'initialize',
      {
        clientInfo: { name: NAME, title: NAME, version: options.version ?? VERSION },
        // thread/inject_items and the thread's own event stream for a second client are part of the experimental API.
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
      options.timeoutMs ?? 15000,
    )
    peer.notify('initialized')
    child.onExit(() => socket.close())
    return {
      peer,
      server,
      close: () => {
        socket.close()
        child.stop()
      },
    }
  } catch (error) {
    child.stop()
    throw why(error)
  }
}
