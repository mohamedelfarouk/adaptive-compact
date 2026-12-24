# adacompact for Codex

*The adapter for the OpenAI Codex CLI. It has two roads: a plugin for a session a person opened, and a
driver for a script. Both were run live on 24 December 2026 with Codex CLI 0.177.4 on Windows, and both
have their tests against stand-ins (83 tests).*

## The two roads

| | The plugin | The driver |
| --- | --- | --- |
| For | a session you opened in Codex and work in | a script that runs Codex with nobody at a screen |
| Who starts it | Codex, when a session needs the tool | you: `node build/adapters/codex/src/cli.js` |
| Who owns the session | Codex and you; the tool is a guest in it | the driver: it opens the thread and sends your lines |
| Code | `src/server.ts` | `src/adapter.ts`, `src/cli.ts` |

The rules are the shared core in `plugins/adacompact/core/`, the same files that run under Claude Code.
Both roads follow their session with the same code (`src/thread.ts`), which turns the messages of Codex's
app server into calls on the core.

## The plugin

### Install

```
codex plugin marketplace add mohamedelfarouk/adaptive-compact
codex plugin add adacompact@adacompact
```

The first line also takes a folder on your disk in place of the repository's name. Codex copies the plugin
folder into its own cache and starts the tool from there. The tool is a Node program (run here on Node 22);
nothing else is installed and nothing is built on your machine. The compiled files Codex runs are in
`plugins/adacompact/codex/dist/`, and a test compares them with a fresh build of the sources.

### What happens in a session

1. Codex starts the tool server for the session and lists its one tool, `adacompact`.
2. At the agent's first call the tool joins the session. Codex keeps sessions on a background server of its
   own; the tool connects to that server through `codex app-server proxy`, as a second client beside your
   screen, and asks to follow the one session the call came from. The call itself says which session that is.
3. From then on the tool sees each turn begin and end, reads the size of the context after each request of
   the model, and adds its heads-up lines when a mark is passed.
4. When the agent asks for a compaction, the tool answers at once and tells the agent to end its turn. A few
   seconds after the turn has ended with an answer it starts Codex's own compaction, waits for it, and
   submits the wake-up with the agent's note. A message you type before the compaction starts drops the
   request, as on every host.

5. When a session has been quiet for two minutes, with no request in hand and no wake-up waited for, the
   tool lets go of it. Codex's server keeps a session loaded for as long as any client follows it, so a tool
   that stayed would hold your session there after you had closed it. When the session goes on, the tool
   joins it again by itself.

Until the agent's first call the tool follows nothing: Codex gives a tool server no word of a session before
a call. The tool's description therefore asks the agent to call it once with `usage` when a session begins.

### What the tool never does in your session

- It never answers a question Codex puts to you. An approval reaches every client that follows a session;
  the tool leaves each one unanswered, and your own answer is the one that counts.
- It never joins a session that the server it reached does not hold. Asking a server to load somebody
  else's session would open a second copy of it. And it joins only a session a call of the tool came from:
  other sessions on the same server are none of its business.
- It refuses a call that does not say which session it came from.
- A helper agent's call is refused: only the main agent of a session may ask.

Each of these has a test, and a planted fault for each is caught by the tests (`npm run mutations`).

### Settings

A plugin's files are the same for everyone, so your own settings come from outside them:

| What | Where |
| --- | --- |
| the settings of `docs/DEFAULTS.md` | a JSON file, `~/.adacompact/settings.json`, for example `{ "minGapMinutes": 15, "headsUp": false }` |
| another place for that file | the variable `ADACOMPACT_SETTINGS` |
| where the tool's record is kept (one small file a session) | `~/.adacompact/codex/`, or the variable `ADACOMPACT_STATE_DIR` |
| a Codex program that is not on the PATH | `ADACOMPACT_CODEX_BIN` |
| a background server on another socket | `ADACOMPACT_CODEX_SOCK` |

A settings file that is not valid JSON is named in the tool's log and the defaults stand.

### Limits, said plainly

- **Only sessions on Codex's shared background server.** Codex's own help says that the interactive screen
  runs there unless it is started with `--no-daemon`. A one-shot `codex exec` run does not, unless it is
  given `--remote`. In a session the tool cannot reach, a call is answered with one sentence that says so,
  and nothing else happens.
- **No keep text.** Codex's compaction takes no instructions, so the tool has no `keep` field here. What
  must survive goes in the `note`, which is given back word for word.
- **The agent ends its own turn.** The answer to a tool call cannot end a turn in Codex.
- **"After: not reported".** Codex gives no size right after a compaction; the next request of the model
  brings one.
- **The first size comes from the session's record on disk.** Codex has no request for it, so at joining
  the tool reads the last size from the end of the session's own record, once. If that file cannot be read,
  the size is known after the model's next request.
- **No ceiling.** Codex does not say where it compacts by itself, so the percentages are of the model's window.
- **Not in a temporary conversation.** Codex keeps no record of one on disk, so no second client can join
  it. The tool says so in one sentence.
- **Windows is where it ran with a model.** On Linux the tool's tests pass, among them three that start a
  stand-in for Codex's proxy as a real program and take a session the whole road through it. A real Codex
  (0.180.0) installed the plugin there and started the tool in a new session; no request went to a model.
  macOS was not tried.
- **The protocol is young.** Joining a session, adding a line and the list of held sessions belong to the
  app server's experimental side and may change between releases of Codex.

## What was seen live

All of it on 24 December 2026, on Windows, with the model `gpt-6-luna`: the scripted runs with Codex CLI
0.177.4 in sessions of about 13,000 tokens, the real conversation with 0.180.0. `node bench/codex-smoke.mjs`
runs the scripted ones again; its first lines say what a run costs and what it leaves behind. The figures
are in `docs/evidence/codex.md`.

- **Install.** Codex took the plugin from this repository, kept its own copy, started the tool server from
  that copy and listed its one tool. It made no hook of Claude Code's hook file.
- **The whole road.** The first call joined the session and read its size. A request with a note was taken;
  the compaction ran 8 to 11 seconds after the turn ended, with nobody typing; the wake-up arrived by itself
  with the note word for word, and the agent carried on from it.
- **A person's message** typed in the two seconds after the asking turn stopped the request. Nothing was compacted.
- **A heads-up line** added while a turn ran reached the agent, which quoted it.
- **Approvals.** A question about a shell command went to the person's client and to the tool alike. The
  tool said nothing, and the command waited for the person. The tool's own calls needed no approval under
  the approval modes `never`, `on-request` and `untrusted`.
- **Idle and gone.** After four idle minutes the same tool process answered the next call. After two quiet
  minutes the tool let go of a session and joined it again 51 milliseconds after its next turn began. Once
  the person's client had left, the server unloaded the session and stopped the tool's process about three
  minutes later.
- **The shared background server.** The same road ran once on the machine's real shared server (Codex
  0.180.0 there), with the tool finding that server by itself.
- **A real conversation.** Installed in the author's own Codex and used at Codex's own screen, in a
  conversation eleven days old: the request was taken at 46 percent of the window, the compaction started
  3 seconds after the turn ended and took 51 seconds, and the wake-up started the next turn.

Not seen live: daily use, what a Codex summary keeps, Codex's automatic compaction, a compaction that
fails, and a model on any system but Windows.

## The driver

A small program around `codex app-server` for runs with nobody at a screen. It starts the app server
itself, opens one thread, offers the tool in that thread's tool list and sends your lines on your behalf.

From the repository root, after `npm install` and `npm run build`:

```
node build/adapters/codex/src/cli.js --model <model> --json
```

Each line you type or pipe in is one message to the agent. At the end of the input the driver waits until
nothing runs, then stops the server.

| Flag | Meaning |
| --- | --- |
| `--model`, `--cwd` | passed to `thread/start` |
| `--sandbox` | default `read-only` |
| `--approval` | default `never`; the driver owns its session, so it declines any approval request and names it on stderr |
| `--state-dir` | where the tool's record is kept, one JSON file per thread |
| `--json` | print every message of the server as one JSON line on stdout; the agent's words go to stderr |
| `--steer` | send each line at once, into a running turn; without it a line waits until all is quiet |
| `--set name=value` | one of the settings in `plugins/adacompact/core/settings.ts` |
| `--codex` | the program to start, default `codex` |

The driver's own live trial, three short messages on the night of 24 December 2026, is in
`bench/results-2026-12-24/codex/trial.json`.

## Files

- `src/server.ts`: the plugin's tool server, and the program Codex starts.
- `src/thread.ts`: follows one thread of the app server and is the core's host on it. Both roads use it.
- `src/link.ts`, `src/ws.ts`: the connection to the background server through `codex app-server proxy`.
- `src/record.ts`: reads one number from the end of a session's record.
- `src/rpc.ts`: JSON-RPC over two streams, one message per line.
- `src/input.ts`, `src/words.ts`: the tool's fields, and the sentences only this adapter says.
- `src/adapter.ts`, `src/cli.ts`: the driver.
- `test/`: the scripted app server, the scripted Codex, a stand-in program for Codex's proxy, and the tests (`npm test`).
