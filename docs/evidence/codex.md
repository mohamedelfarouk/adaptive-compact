# Codex, in full

*Everything that was run on Codex, behind [the evidence page](../EVIDENCE.md): the live scenarios, the run on the shared background server, the real conversation, what Codex found when it was asked to test the plugin itself, what the runs changed, and what none of it showed. The Codex adapter's tests are in [`tests.md`](tests.md).*

## Live, with a real model

`node bench/codex-smoke.mjs` drives throwaway Codex sessions and checks what happened from the app server's own messages. Each scenario starts an app server of its own, opens a session the way a person's screen does, and lets Codex start the tool server from the plugin folder as the plugin's server file says.

On 24 December 2026, with Codex CLI 0.177.4 on Windows and the model `gpt-6-luna` (a window of 258,400 tokens), 28 of 28 checks passed in the five quick scenarios, and 4 of 4 in the sixth, which waits about six minutes. The checks are in `bench/results-2026-12-24/codex-smoke/`; the raw messages hold the account's usage figures and are not kept.

What each scenario showed:

- **`install`.** `codex plugin marketplace add` and `codex plugin add` took the plugin from this repository into an empty Codex home. A new session listed the tool server as connected, started from Codex's own copy, with its one tool. Codex made no hook of Claude Code's hook file and warned of nothing. In a copy of the plugin without the line `"hooks": {}` in its Codex manifest, Codex warned that it could not read that file.
- **`cycle`.** The agent's first call joined the session and read its size from the session's record (13,243 tokens). A request with a note was taken. The compaction ran 11.0 seconds after the turn ended, with nobody typing. The wake-up arrived by itself, carried the mark the tool had put on it and the note word for word, and the agent did what the note said. Asked again, the tool counted one compaction and held the next request back for the gap.
- **`person`.** A message typed inside the two seconds after the asking turn: nothing was compacted, and the tool's record says the request stood down for the person.
- **`headsup`.** A line added while a turn ran reached the agent, which quoted it. Nothing was compacted because of it.
- **`approval`.** With approvals asked for every command, Codex put its question about a shell command to the person's client. The tool, a client of the same session, got the same question and said nothing; the command waited the five seconds the person took and then ran. The tool's own calls needed no approval, here and under the modes "never" and "on-request".
- **`letgo`.** The agent called the tool, then the person's client left. A minute later the server still held the session, because the tool followed it. After two quiet minutes the tool let go, and 190 seconds after the person had left the server had unloaded the session.

**The install, twice more.** The `install` scenario was run once more after the first push, with the private repository on GitHub as its source (`BENCH_CODEX_SOURCE=mohamedelfarouk/adaptive-compact`; git was given the owner's login for the clone): 8 of 8, and the new session had the tool server connected from the copy that Codex had taken from GitHub (`codex-smoke-install.json`). It was also run on Linux (Ubuntu 24.04) with Codex CLI 0.180.0 and no login: 8 of 8 (`bench/results-2026-12-24/linux/`). No model answered in either.

## Once on the shared background server

The scenarios above use app servers of their own. Codex's own help text says that its interactive screen keeps its sessions on one shared background server, so the same road was run there once, by hand. On that machine the server was Codex 0.180.0, and the tool reached it through the CLI 0.177.4. The run's messages were not kept.

A client opened a session with the installed copy of the tool server named in the session's own settings and no socket named. So the tool had to find the shared server by itself.

The first call read the size (13,324 tokens), the request was taken, the compaction ran 8.1 seconds after the turn ended, and the wake-up carried the mark and the note. The agent had already done the note's step at the end of its asking turn and answered that nothing was left to do. After the client had left, the server unloaded the session 187 seconds later and stopped the tool's process.

This run is not a scenario of the script, which never touches the shared server.

## A real conversation, from Codex's own screen

The same evening the plugin was installed in the author's own Codex (CLI 0.180.0) and tried in a conversation that was eleven days old. The agent asked at 46 percent of the window, the compaction started 3.0 seconds after the turn ended and took 51 seconds, and the wake-up started the next turn, in which the agent worked for 71 seconds. The figures are in [`real-use.md`](real-use.md).

The tool can only join a session that the shared background server holds. That it joined this one shows that the screen's session was there, as the help text says.

## What Codex found when it was asked to test the plugin

That evening Codex itself was asked to test the plugin in that same Codex. Its run is a second agent's report: its own scripts were not kept, so nothing of it is counted in the checks above. Two of its findings are now in the code and the pages.

- **A temporary conversation.** Codex keeps no record of one on disk, so no second client can join it. The tool had answered that it could not reach the background server, which misleads. It now says that the conversation is a temporary one and that it can neither follow nor compact it. A test and a planted fault cover the sentence.
- **A conversation that was open during the install** did not get the tool, whatever was reloaded. A new conversation had it at once, and the old one had it after it was exited, unloaded and resumed. The README's install lines say so.

It also reported two things that no live check of this repository runs: the net, set to a test mark of 1 percent in a test conversation, compacted once and sent no wake-up; and a request that was cancelled led to no compaction. Until a script here repeats them, both stay a report.

## What the runs changed

One fault was found by the live runs and fixed. Codex's server keeps a session loaded for as long as any client follows it: a session the tool had joined was still loaded 185 seconds after its person had left, with the tool's process alive, while a session the tool had not joined was unloaded within a minute.

The tool now lets go of a session that has been quiet for two minutes with nothing in hand, and joins it again when the session goes on. In a run with the tool's own log beside it, the tool let go 120 seconds after a turn ended and joined again 51 milliseconds after the next turn began. After the person had left, the server unloaded the session and stopped the tool's process within three minutes. These runs' logs were not kept.

## A limit that is not a fault

When the very first request of a new session already calls the tool, no size is known yet: Codex reports the size of a request after its tool calls have finished, and writes it to the record then. The tool says "no reading yet", and the size comes with the next request.

## The driver's trial

One live trial of the driver was made the same day, in a read-only sandbox, in a folder with one made-up file: three short messages from the person, five turns in all. Its reduced record is `bench/results-2026-12-24/codex/trial.json`; `bench/lib/codexlog.py` makes it from the driver's `--json` output and leaves out everything about the account.

The tool appeared in the agent's tool list and both calls reached the core. `thread/compact/start` ran as a turn of its own, which took 4.6 seconds. The wake-up started the next turn, and asked afterwards, the agent gave its note back word for word.

The trial also found a fault: on Windows the driver did not stop by itself at the end of its input. That is fixed and was checked with a second start that sent no message.

## What none of this showed

- **What a Codex summary keeps.** Every test session was about 13,000 tokens long. The one real conversation was 121,591 tokens, and what its summary kept was not looked at.
- **Daily use.** The Codex side has one real compaction, not the weeks that the Claude Code side has.
- **Three cases that no live check of this repository runs:** Codex's automatic compaction, a compaction that fails, and the two options that are off by default.
- **A model on Linux or macOS.** On Linux the tests pass, the road to Codex's proxy is tested with a stand-in, and a real Codex installed the plugin and started its tool. No request went to a model there. macOS was not tried.
