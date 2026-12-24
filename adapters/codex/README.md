# adacompact for Codex

*The adapter for the OpenAI Codex CLI, first version. Tested offline against a scripted server only.*

## What this is

A small driver program around `codex app-server`, the JSON-RPC server that ships with the Codex CLI. It is
not an add-on inside the Codex screen: it starts the app server itself, opens one thread, offers the
`adacompact` tool to the agent in that thread's tool list, and sends your messages on your behalf. The
rules are the shared core in `plugins/adacompact/core/`; this folder only turns the app server's messages
into calls on it.

## How to run it

From the repository root, after `npm run build`:

```
node build/adapters/codex/src/cli.js --model <model> --json
```

Each line you type (or pipe in) is one message to the agent. At the end of the input the driver waits
until nothing runs, then stops the server.

| Flag | Meaning |
| --- | --- |
| `--model`, `--cwd` | passed to `thread/start` |
| `--sandbox` | default `read-only` |
| `--approval` | default `never`; any approval request is declined and named on stderr |
| `--state-dir` | where the tool's record is kept, one JSON file per thread |
| `--json` | print every message of the server as one JSON line on stdout; the agent's words go to stderr |
| `--steer` | send each line at once, into a running turn; without it a line waits until all is quiet |
| `--set name=value` | one of the settings in `plugins/adacompact/core/settings.ts` |
| `--codex` | the program to start, default `codex` |

## What differs from Claude Code

- **No keep text.** `thread/compact/start` takes only the thread's id, so the tool has no `keep` field and a
  request that carries one is refused. What must survive goes in the `note`, given back word for word.
- **The agent ends its own turn.** The answer to a tool call cannot end a turn here, so the answer tells the
  agent to end it; the compaction starts a few seconds after the turn ends with an answer.
- **The tool list is experimental.** `dynamicTools` on `thread/start` and `item/tool/call` belong to the
  app server's experimental API, which the driver asks for at `initialize`. They may change between releases.
- **No ceiling.** The app server reports the model's window but not where Codex compacts by itself, so the
  percentages are of the window.
- The compaction runs as a turn of its own on the server; the driver keeps it away from the core, which
  sees only the turns of the conversation.

## Files

- `src/rpc.ts`: JSON-RPC over two streams, one message per line.
- `src/adapter.ts`: the core's host on the app server, and the wiring of its messages.
- `src/cli.ts`: the line driver.
- `test/`: the scripted server and the tests (`npm test`).
