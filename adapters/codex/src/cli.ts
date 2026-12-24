import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'

import { createDriver } from './adapter'
import { createPeer } from './rpc'

/*
 * A minimal line driver around `codex app-server`. Each line of its own input is the person's message.
 * It prints the agent's words; with --json it prints every message of the server instead, one JSON line
 * each, as evidence of what happened. At the end of its input it waits until all is quiet, then stops.
 */

export type Flags = {
  readonly model?: string
  readonly cwd?: string
  readonly sandbox: string
  readonly approval: string
  readonly stateDir?: string
  readonly json: boolean
  /** Send each line at once, into a running turn if there is one. Without it, a line waits until all is quiet. */
  readonly steer: boolean
  readonly codex: string
  readonly settings: Readonly<Record<string, unknown>>
}

/** "true" and "false" are switches, whole numbers are numbers, the rest stays text for settingsFrom to name. */
export const valueOf = (raw: string): unknown =>
  raw === 'true' ? true : raw === 'false' ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw

export const flagsFrom = (args: readonly string[]): Flags => {
  const settings: Record<string, unknown> = {}
  const named: Record<string, string> = {}
  let json = false
  let steer = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '--json') json = true
    else if (arg === '--steer') steer = true
    else if (arg === '--set') {
      const pair = args[(index += 1)] ?? ''
      const at = pair.indexOf('=')
      if (at <= 0) throw new Error(`--set takes name=value, not "${pair}"`)
      settings[pair.slice(0, at)] = valueOf(pair.slice(at + 1))
    } else if (['--model', '--cwd', '--sandbox', '--approval', '--state-dir', '--codex'].includes(arg)) {
      const value = args[(index += 1)]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      named[arg.slice(2)] = value
    } else throw new Error(`unknown flag "${arg}"`)
  }
  return {
    model: named.model,
    cwd: named.cwd,
    sandbox: named.sandbox ?? 'read-only',
    approval: named.approval ?? 'never',
    stateDir: named['state-dir'],
    json,
    steer,
    codex: named.codex ?? 'codex',
    settings,
  }
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const main = async (): Promise<void> => {
  const flags = flagsFrom(process.argv.slice(2))
  // On Windows codex is a .cmd shim, which only a shell can start.
  const child = spawn(flags.codex, ['app-server'], { shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'inherit'] })
  const say = (line: string): void => {
    // With --json the standard output carries only the server's messages.
    if (flags.json) process.stderr.write(`${line}\n`)
    else process.stdout.write(`${line}\n`)
  }
  const peer = createPeer(child.stdout, child.stdin, flags.json ? { onLine: line => process.stdout.write(`${line}\n`) } : {})
  const driver = createDriver({
    peer,
    settings: flags.settings,
    model: flags.model,
    cwd: flags.cwd ?? process.cwd(),
    sandbox: flags.sandbox,
    approval: flags.approval,
    stateDir: flags.stateDir,
    agentText: line => say(line),
    notify: line => process.stderr.write(`${line}\n`),
    status: line => {
      if (line !== undefined) process.stderr.write(`[status] ${line}\n`)
    },
    log: line => process.stderr.write(`${line}\n`),
  })

  let isEnding = false
  void peer.closed.then(() => {
    if (isEnding) return
    process.stderr.write('adacompact driver: the app server closed its output\n')
    process.exit(1)
  })

  /** Quiet twice, a second apart: a status change of the server may lag behind a turn's end. */
  const quiet = async (): Promise<void> => {
    while (true) {
      if (driver.isQuiet()) {
        await pause(1000)
        if (driver.isQuiet()) return
      }
      await pause(250)
    }
  }

  await driver.start()
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim() === '') continue
    if (!flags.steer) await quiet()
    await driver.say(line)
  }
  await quiet()
  isEnding = true
  child.stdin.end()
  // On Windows the child is the shell that started codex: stopping it alone would leave the server running
  // and this program waiting on its output.
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else child.kill()
  process.exit(0)
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`adacompact driver: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
