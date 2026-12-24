#!/usr/bin/env node
// Live checks of the Codex plugin in real, throwaway Codex sessions. They answer what only a real Codex can:
// does Codex install the plugin and start its tool, does the tool join the session a call came from, does the
// compaction run after the turn with nobody typing, does the wake-up start a turn by itself, does a person's
// message stop it, does a heads-up line reach the agent, is an approval question left to the person, and is a
// quiet session let go of.
//
// Every scenario starts an app server of its own on a socket of its own, in a folder only you can open. It
// never touches Codex's shared background server, where your own sessions live. The server runs under your
// own Codex home, so that a model answers and your login is used: each scenario costs a few small requests
// and leaves one or two short sessions in your Codex history (they are listed at the end; "codex delete <id>"
// removes one). The install scenario uses an empty Codex home of its own and needs no login.
//
// Usage: npm run build, then
//        node bench/codex-smoke.mjs [install|cycle|person|headsup|approval|letgo|all]
//        "all" leaves out letgo, which waits for about six minutes.
// Environment: BENCH_CODEX (the program, default "codex"), BENCH_CODEX_MODEL (default: Codex's own choice),
//        BENCH_CODEX_SOURCE (where the install scenario takes the marketplace from; default: this folder;
//        "owner/repo" checks the install from GitHub).
//
// What is written: bench/out/codex-smoke/codex-smoke.json (the checks; codex-smoke-<scenario>.json when one
// scenario is run alone), and one <scenario>.log with every message of the server. The logs hold your account's usage figures and are not meant to be shared.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PLUGIN = join(ROOT, 'plugins', 'adacompact')
const WHICH = process.argv[2] ?? 'all'
const OUT = join(ROOT, 'bench', 'out', 'codex-smoke')
const CODEX = process.env.BENCH_CODEX ?? 'codex'
const MODEL = process.env.BENCH_CODEX_MODEL
const SOURCE = process.env.BENCH_CODEX_SOURCE ?? ROOT
const isWin = process.platform === 'win32'
const WORD = 'papaya'

const require = createRequire(import.meta.url)
const { launch, openLink, stopTree } = require(join(ROOT, 'build', 'adapters', 'codex', 'src', 'link.js'))
const shipped = JSON.parse(readFileSync(join(PLUGIN, 'codex.mcp.json'), 'utf8')).mcpServers.adacompact

mkdirSync(OUT, { recursive: true })
const pause = ms => new Promise(done => setTimeout(done, ms))
const short = (value, most = 230) => String(typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/g, ' ').slice(0, most)
/** The tool's answer without the lines about the account's usage limits. */
const withoutLimits = text => String(text ?? '').split('\n').filter(line => !/^codex /.test(line)).join('\n')

/** A folder only this user can open: Codex refuses a control socket anywhere else. The path stays short for the same reason. */
const privateFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), 'adc-'))
  if (isWin) execFileSync('icacls', [folder, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:(OI)(CI)F`], { stdio: 'ignore' })
  return folder
}

/** Removes a scratch folder of this script. A socket file on Windows is not a file Node can remove, so the shell does it. */
const removeFolder = folder => {
  if (basename(folder).startsWith('adc-') === false || dirname(folder) !== tmpdir()) return
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    if (isWin) spawnSync('cmd', ['/c', 'rd', '/s', '/q', folder], { stdio: 'ignore' })
  }
  if (existsSync(folder)) console.log(`      (a scratch folder could not be removed: ${folder})`)
}

/** Codex itself, for the commands that are not the app server. */
const codex = (args, env) => {
  const how = launch(CODEX, args)
  return spawnSync(how.command, how.args, { shell: how.shell, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true })
}

/** An app server of our own on a socket of our own. */
const startServer = async (folder, env) => {
  const sock = join(folder, 's.sock')
  const how = launch(CODEX, ['app-server', '--listen', `unix://${sock}`])
  const child = spawn(how.command, how.args, { shell: how.shell, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env }, windowsHide: true })
  let said = ''
  child.stderr.on('data', chunk => (said = `${said}${chunk}`.slice(-600)))
  for (let tries = 0; tries < 120; tries += 1) {
    // A socket is not a file Node can see on Windows; a listing of its folder shows it.
    if (readdirSync(folder).includes('s.sock')) {
      await pause(500)
      return { sock, stop: () => stopTree(child.pid, () => child.kill()) }
    }
    await pause(250)
  }
  stopTree(child.pid, () => child.kill())
  throw new Error(`the app server made no socket within 30 seconds: ${short(said, 300)}`)
}

/** One client of the server: the person's screen, or a bystander. Every message it gets is written to the log. */
const client = async (sock, log, name) => {
  const link = await openLink({ codex: CODEX, sock })
  const seen = []
  const waiters = []
  let answer = () => new Promise(() => undefined)
  link.peer.onNotification((method, params) => {
    const message = { method, params }
    seen.push(message)
    appendFileSync(log, `${JSON.stringify({ to: name, at: Date.now(), method, params })}\n`)
    for (const waiter of [...waiters]) {
      if (!waiter.test(message)) continue
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.found(message)
    }
  })
  link.peer.onRequest((method, params) => {
    appendFileSync(log, `${JSON.stringify({ to: name, at: Date.now(), asked: method, params })}\n`)
    return answer(method, params)
  })
  return {
    seen,
    request: (method, params, ms = 60000) => link.peer.request(method, params, ms),
    /** The first notification from now on that passes the test, or undefined after ms. */
    next: (test, ms) =>
      new Promise(found => {
        const waiter = { test, found }
        waiters.push(waiter)
        setTimeout(() => {
          if (waiters.includes(waiter)) waiters.splice(waiters.indexOf(waiter), 1)
          found(undefined)
        }, ms)
      }),
    /** How this client answers a question the server puts to it. Unset, it never answers. */
    whenAsked: handler => (answer = handler),
    close: () => link.close(),
  }
}

const userText = text => ({ type: 'text', text, text_elements: [] })
const results = []
const sessions = []

/**
 * One scenario: a private app server, the person's screen as its first client, and a session in which Codex
 * starts the tool server from the plugin folder as the plugin's own server file says.
 */
const scenario = async (name, { settings = {}, thread = {} }, body) => {
  if (WHICH !== name && !(WHICH === 'all' && name !== 'letgo')) return
  const folder = privateFolder()
  const log = join(OUT, `${name}.log`)
  rmSync(log, { force: true })
  const checks = []
  const check = (what, ok, detail = '') => {
    checks.push({ what, ok: ok === true, detail: short(detail) })
    console.log(`${ok === true ? 'ok  ' : 'FAIL'}  ${name}: ${what}${detail === '' ? '' : `  [${short(detail)}]`}`)
  }
  const stateDir = join(folder, 'state')
  writeFileSync(join(folder, 'settings.json'), JSON.stringify(settings))
  let server
  let screen
  try {
    server = await startServer(folder, { ADACOMPACT_CODEX_SOCK: join(folder, 's.sock'), ADACOMPACT_STATE_DIR: stateDir, ADACOMPACT_SETTINGS: join(folder, 'settings.json') })
    screen = await client(server.sock, log, 'screen')
    const world = join(folder, 'world')
    mkdirSync(world)
    writeFileSync(join(world, 'note.txt'), 'The colour of the door is teal.\n')
    const started = await screen.request('thread/start', {
      ...(MODEL === undefined ? {} : { model: MODEL }),
      cwd: world,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ...thread,
      // The plugin's own server file, said to this one session; "cwd" is the plugin folder, as after an install.
      config: {
        'mcp_servers.adacompact.command': shipped.command,
        'mcp_servers.adacompact.args': shipped.args,
        'mcp_servers.adacompact.cwd': PLUGIN,
        'mcp_servers.adacompact.env_vars': shipped.env_vars,
      },
    })
    const id = started.thread.id
    sessions.push(id)
    const about = seen => seen.filter(message => message.params?.threadId === id)
    const helpers = {
      id,
      folder,
      sock: server.sock,
      log,
      screen,
      model: started.model,
      /** Send a message as the person and wait for the turn to end. */
      say: async (text, ms = 240000) => {
        const ended = screen.next(message => message.method === 'turn/completed' && message.params.threadId === id, ms)
        await screen.request('turn/start', { threadId: id, input: [userText(text)] })
        return (await ended)?.params.turn.status
      },
      calls: () =>
        about(screen.seen)
          .filter(message => message.method === 'item/completed' && message.params.item?.type === 'mcpToolCall')
          .map(message => ({ status: message.params.item.status, text: withoutLimits(message.params.item.result?.content?.[0]?.text ?? message.params.item.error?.message) })),
      words: () =>
        about(screen.seen)
          .filter(message => message.method === 'item/completed' && message.params.item?.type === 'agentMessage')
          .map(message => message.params.item.text),
      record: () => {
        const file = join(stateDir, `${id}.json`)
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
      },
    }
    await body(helpers, check)
  } catch (error) {
    check('the scenario ran to its end', false, String(error?.message ?? error))
  } finally {
    screen?.close()
    await pause(500)
    server?.stop()
    await pause(1500)
    removeFolder(folder)
  }
  results.push({ name, at: new Date().toISOString(), settings, checks })
}

// ---- 0. Codex installs the plugin from this repository and starts its tool (an empty Codex home; no login)
if (WHICH === 'install' || WHICH === 'all') {
  const name = 'install'
  const folder = privateFolder()
  const home = join(folder, 'home')
  mkdirSync(home)
  const checks = []
  const check = (what, ok, detail = '') => {
    checks.push({ what, ok: ok === true, detail: short(detail) })
    console.log(`${ok === true ? 'ok  ' : 'FAIL'}  ${name}: ${what}${detail === '' ? '' : `  [${short(detail)}]`}`)
  }
  let server
  let screen
  try {
    const version = codex(['--version'], {})
    check('Codex is here', version.status === 0, version.stdout)
    const added = codex(['plugin', 'marketplace', 'add', SOURCE], { CODEX_HOME: home })
    check('the repository is taken as a marketplace', added.status === 0 && /adacompact/.test(added.stdout + added.stderr), added.stdout || added.stderr)
    const installed = codex(['plugin', 'add', 'adacompact@adacompact'], { CODEX_HOME: home })
    check('the plugin installs from it', installed.status === 0 && /Added plugin/.test(installed.stdout), installed.stdout || installed.stderr)
    const copy = readdirSync(join(home, 'plugins', 'cache', 'adacompact', 'adacompact'))
    const root = join(home, 'plugins', 'cache', 'adacompact', 'adacompact', copy[0] ?? '')
    check("Codex keeps its own copy, with the tool server's files in it", existsSync(join(root, shipped.args[0])), `version ${copy.join(', ')}`)
    server = await startServer(folder, { CODEX_HOME: home })
    screen = await client(server.sock, join(OUT, `${name}.log`), 'screen')
    mkdirSync(join(folder, 'world'))
    const started = await screen.request('thread/start', { cwd: join(folder, 'world'), approvalPolicy: 'never', sandbox: 'read-only' })
    await pause(3000)
    const status = await screen.request('mcpServerStatus/list', { threadId: started.thread.id }, 90000)
    const mine = (status.data ?? []).find(one => one.name === 'adacompact')
    check('a new session has the tool server, started from the installed copy', mine?.runtimeStatus === 'connected' && mine?.pluginId === 'adacompact@adacompact', `${mine?.runtimeStatus}, ${mine?.pluginId}, version ${mine?.serverInfo?.version}`)
    const tool = mine?.tools?.adacompact
    check('its one tool is listed, with the hints that say what a call does', tool?.annotations?.destructiveHint === false && tool?.annotations?.openWorldHint === false, Object.keys(mine?.tools ?? {}).join(', '))
    const hooks = await screen.request('hooks/list', { threadId: started.thread.id })
    const warnings = (hooks.data ?? []).flatMap(one => [...(one.warnings ?? []), ...(one.errors ?? [])])
    check("Codex makes no hook of Claude Code's hook file, and warns of nothing", (hooks.data ?? []).every(one => (one.hooks ?? []).length === 0) && warnings.length === 0, warnings.join(' | '))
    screen.close()
    screen = undefined
    await pause(500)
    server.stop()
    server = undefined
    await pause(1500)
    const removed = codex(['plugin', 'remove', 'adacompact@adacompact'], { CODEX_HOME: home })
    check('the plugin is removed again', removed.status === 0 && /Removed plugin/.test(removed.stdout), removed.stdout || removed.stderr)
  } catch (error) {
    check('the scenario ran to its end', false, String(error?.message ?? error))
  } finally {
    screen?.close()
    server?.stop()
    await pause(1500)
    removeFolder(folder)
  }
  results.push({ name, at: new Date().toISOString(), settings: {}, checks })
}

// ---- 1. the whole road: the first call joins, a request, the turn ends, the compaction runs, the wake-up starts a turn
await scenario('cycle', { settings: { minPercent: 0, minSavingTokens: 0 } }, async (session, check) => {
  // One plain turn first, so that the session has a size on record before the tool is called: Codex reports the
  // size of a request after its tool calls have finished, and a brand-new session has none before that.
  await session.say('Answer with the one word: ready.')
  const first = await session.say(
    `Do these three things in order. 1: call the adacompact tool with action "usage". 2: read note.txt in this folder. ` +
      `3: call the adacompact tool with action "request" and the note "The door is teal. Next step: say the word ${WORD}." Then end your turn with one short line.`,
  )
  const calls = session.calls()
  check('the session started and the turn ended', first === 'completed', `model ${session.model}`)
  check("the first call joined the session and read its size from the session's record, with no question to the person", /^context: [\d,]+ tokens/.test(calls[0]?.text ?? ''), calls[0]?.text)
  check('the request was taken', /noted, at \d+ percent/.test(calls[1]?.text ?? '') && calls[1]?.status === 'completed', calls[1]?.text)
  const ended = Date.now()
  const compacted = await session.screen.next(message => message.method === 'item/completed' && message.params.item?.type === 'contextCompaction', 120000)
  check('the conversation was compacted after the turn, with nobody typing', compacted !== undefined, `${((Date.now() - ended) / 1000).toFixed(1)} s after the turn's end`)
  const woke = await session.screen.next(message => message.method === 'item/started' && message.params.item?.type === 'userMessage', 120000)
  const text = woke?.params.item.content?.[0]?.text ?? ''
  check("the wake-up arrived by itself, marked as the tool's own", /^adacompact:/.test(woke?.params.item.clientId ?? ''), woke?.params.item.clientId)
  check('it names the tool, says it is not the user, and carries the note word for word', text.includes('[adacompact] The compaction you asked for has run.') && text.includes('not from the user') && text.includes(`Next step: say the word ${WORD}.`), text)
  const done = await session.screen.next(message => message.method === 'turn/completed' && message.params.threadId === session.id, 240000)
  check('the agent carried on from its note', done?.params.turn.status === 'completed' && new RegExp(WORD, 'i').test(session.words().at(-1) ?? ''), session.words().at(-1))
  await pause(1500)
  await session.say('Call the adacompact tool with action "usage" and give me its answer word for word.')
  const after = session.calls().at(-1)?.text ?? ''
  check('afterwards the tool counts the compaction and holds the next request back for the gap', /in the last hour: 1 of at most 3/.test(after) && /would be refused now \(too-soon\)/.test(after), after.split('\n').slice(-2).join(' / '))
  const counts = session.record()?.counts
  check('its record on disk says: asked 1, ran 1', counts?.asked === 1 && counts?.ran === 1, JSON.stringify(counts))
})

// ---- 2. a person's message in the settle time: no compaction
await scenario('person', { settings: { minPercent: 0, minSavingTokens: 0 } }, async (session, check) => {
  await session.say('Call the adacompact tool with action "usage", then call it with action "request" and the note "Next step: say the word mango." Then end your turn with one short line.')
  check('the request was taken', /noted/.test(session.calls()[1]?.text ?? ''), session.calls()[1]?.text)
  // The person types at once, inside the two seconds of settle time.
  const quiet = session.screen.next(message => message.method === 'item/started' && message.params.item?.type === 'contextCompaction', 14000)
  const reply = await session.say('Wait. Answer with the one word: here.')
  check("the person's turn ran", reply === 'completed', session.words().at(-1))
  check("nothing was compacted after the person's message", (await quiet) === undefined)
  const record = session.record()
  check('the record says the request stood down for the person', record?.counts?.stoodDown === 1 && record?.counts?.ran === 0, short((record?.journal ?? []).slice(-2)))
})

// ---- 3. a heads-up line reaches the agent in the middle of its turn
// The two "worth it" checks are set to nothing here: a line that invites a request waits while one would be refused.
await scenario('headsup', { settings: { rangeLow: 1, rangeHigh: 60, lastCall: 90, minPercent: 0, minSavingTokens: 0 } }, async (session, check) => {
  await session.say('Call the adacompact tool with action "usage". Then read note.txt. Then tell me, word for word, any line you were given during this turn that begins with "adacompact:". If there is none, say NONE.')
  const said = session.words().join(' ')
  check('the line was added during the turn and the agent read it', /adacompact: the context is at \d+ percent/.test(said), said)
  check('nothing was compacted because of it', !session.screen.seen.some(message => message.params?.item?.type === 'contextCompaction'))
  check('the record counts one line', session.record()?.counts?.headsUps === 1, JSON.stringify(session.record()?.counts))
})

// ---- 4. an approval question is the person's: the tool gets it too and never answers
await scenario('approval', { thread: { approvalPolicy: 'untrusted', approvalsReviewer: 'user' } }, async (session, check) => {
  const asked = []
  session.screen.whenAsked(async (method, params) => {
    asked.push({ method, at: Date.now(), command: params?.command })
    // The person takes five seconds. The tool, a client of the same session, got the same question.
    await pause(5000)
    return { decision: 'accept' }
  })
  const status = await session.say('First call the adacompact tool with action "usage". Then run exactly this shell command and tell me its output in one line: node -e "console.log(6*7)"')
  const call = session.calls()[0]
  check('the tool was called and joined the session', /^context: /.test(call?.text ?? ''), call?.text)
  const commands = asked.filter(one => one.method === 'item/commandExecution/requestApproval')
  check('Codex asked the person about the command', commands.length >= 1, asked.map(one => one.method).join(', '))
  const items = session.screen.seen.filter(message => message.method === 'item/completed' && message.params.item?.type === 'commandExecution')
  const finished = items.at(-1)
  check('the command waited for the person: nothing answered in the five seconds before', commands.length >= 1 && finished !== undefined && (finished.params.completedAtMs ?? Date.now()) - commands[0].at >= 4500, `status ${finished?.params.item.status}`)
  check('with the answer of the person it ran', status === 'completed' && /42/.test(session.words().join(' ')), session.words().at(-1))
})

// ---- 5. a quiet session is let go of, so the server can unload it once the person has gone (about six minutes)
await scenario('letgo', {}, async (session, check) => {
  await session.say('Call the adacompact tool with action "usage", then answer with the one word: done.')
  check('the tool was called and joined the session', /^context: /.test(session.calls()[0]?.text ?? ''), session.calls()[0]?.text)
  const bystander = await client(session.sock, session.log, 'bystander')
  const held = async () => ((await bystander.request('thread/loaded/list', {})).data ?? []).includes(session.id)
  check('the server holds the session', (await held()) === true)
  // The person closes the screen. Without the tool, Codex unloads a session about a minute after its last client left.
  await session.screen.request('thread/unsubscribe', { threadId: session.id })
  session.screen.close()
  const gone = Date.now()
  await pause(60000)
  check('a minute later the tool still follows it: two quiet minutes have not passed', (await held()) === true)
  let unloaded
  while (Date.now() - gone < 330000) {
    await pause(10000)
    if (!(await held())) {
      unloaded = Date.now()
      break
    }
  }
  check('after two quiet minutes the tool let go, and the server unloaded the session', unloaded !== undefined, unloaded === undefined ? 'still held after 330 s' : `${Math.round((unloaded - gone) / 1000)} s after the person left`)
  bystander.close()
})

// One file for the whole set, and one of its own for a scenario that was run alone.
writeFileSync(join(OUT, WHICH === 'all' ? 'codex-smoke.json' : `codex-smoke-${WHICH}.json`), `${JSON.stringify({ codex: short(codex(['--version'], {}).stdout, 60), platform: process.platform, model: MODEL ?? 'the default', results }, null, 2)}\n`)
const all = results.flatMap(one => one.checks)
console.log(`\n${all.filter(one => one.ok).length} of ${all.length} checks passed in ${results.length} scenario(s).`)
if (sessions.length > 0) console.log(`Sessions left in your Codex history: ${sessions.join(' ')}`)
process.exit(all.every(one => one.ok) ? 0 : 1)
