# The evidence

*What was checked and what it showed. Each part links to its full figures. What was not checked is at the end.*

adacompact 0.2.0, 24 December 2026, with Claude Code 2.1.357 and Codex CLI 0.177.4 and 0.180.0.

## The short of it

| The question | The answer | What it rests on |
| --- | --- | --- |
| Does it work in real use? | Yes, for a month | 53 compactions ran at the agents' request. None failed, and every wake-up was answered. |
| Does version 0.2.0 work in real use? | Yes, on its first day | 13 compactions: in the session that built it, in one of the long sessions, and in a real Codex conversation |
| Do its rules hold? | Yes | 223 tests pass, and they caught 83 of 83 faults planted in the code |
| Does it run in both programs? | Yes | Scripted sessions with a real model: 27 of 27 checks in Claude Code, 32 of 32 in Codex |
| Does it make the work better? | No | On a measured job the result was right with it and without it |
| What is the biggest gap? | Daily use of this version | One day so far, by its author. Six more gaps are at the end. |

## Real use

Two long Claude Code sessions of the author's have done daily work with the first version since 28 November 2026. Counted to 24 December, together with the session that built version 0.2.0:

| What was counted | Result |
| --- | --- |
| Requests by the agents | 59 |
| Compactions that ran (4 requests were refused by the rules, 2 were replaced) | 53 |
| Compactions that failed | 0 |
| Wake-ups that arrived and were answered | 53 |
| Size before a compaction, median | 504,753 tokens |
| Time a compaction took, median | 140 seconds |
| Work after a wake-up, until a person typed or the next compaction, median | 25 minutes |

Two wake-ups came late, by 6 and 18 minutes, because a background job's report was queued ahead of them. All of it is one person's work on one machine, with nothing to compare it against.

Version 0.2.0 ran 13 compactions on 24 December, its first day. Five of them are among the 53.

| Where | Runs | Size of the last one | Compacted in | Woken after |
| --- | --- | --- | --- | --- |
| The Claude Code session that built it | 11 | 448,372 tokens | 154 s | 0.6 s |
| One of the two long sessions above | 1 | 669,710 tokens | 164 s | 2.7 s |
| A real Codex conversation | 1 | 121,591 tokens | 51 s | 3.1 s |

Full figures: [`evidence/real-use.md`](evidence/real-use.md)

## Tests

The add-on's rules (when it may compact, what it refuses, who comes first) are one piece of code that knows no clock and no agent program. So each rule is tested directly.

| Check | Result |
| --- | --- |
| `npm test` | 223 tests pass |
| `npm run mutations`, 83 planted faults | all 83 caught |
| 1,300 random sequences of up to 400 events, with the safety rules checked after every step | passes |
| Claude Code's own checker and test kit | passes, 9 of 9 |
| All four on Linux, from a fresh clone | the same results |

A planted fault removes or weakens one rule in the code. The tests must then fail, or that rule has no test.

Full figures: [`evidence/tests.md`](evidence/tests.md)

## Live sessions

Scripts drive throwaway sessions with a real model and read what happened from the sessions' own events.

| Program | Model | Checks passed |
| --- | --- | --- |
| Claude Code | Claude Haiku 5.5 | 27 of 27 |
| Claude Code | Claude Opus 5.6 | 27 of 27 |
| Codex CLI | `gpt-6-luna` | 32 of 32 |

The checks follow one request from end to end: it ends the turn, the compaction runs, and the wake-up starts the next turn with the agent's note. They also cover a request that is refused, a person's message that stops a waiting request, and a heads-up line, which is the add-on telling the agent how full the context is. On Codex, 8 of the 32 checks are the install, where no model is asked. The install lines of both programs were also run from GitHub, and from a folder on Linux, and passed each time.

Full figures: [`evidence/live-checks.md`](evidence/live-checks.md) for Claude Code, [`evidence/codex.md`](evidence/codex.md) for Codex

## Measurements

A made-up job whose answers can be checked by exact text, run on Claude Haiku 5.5 with cross-checks on Sonnet 5.6. It compares the automatic compaction with the agent's own.

| Question | What the runs showed |
| --- | --- |
| Is the automatic compaction enough? | For a right result, yes. The report was right in every run with both. The agent's own compactions cost about a tenth more. |
| Are the two texts of a request needed (`keep` and `note`)? | Not to carry on: the agent did in 10 of 10 runs with no text. They helped for details the agent had been told it would be asked about: 90 of 90 answers right with a text, 27 of 30 with none. |
| Does a heads-up line make the agent ask? | By itself, after 1 of 15 last calls. With one standing sentence in the project's instructions, after 15 of 15. |

Both ways of compacting lost details that nobody had said would matter. The agent then answered UNKNOWN and invented nothing. So the add-on does not make work like this better. It is for something else: a session that works with nobody at the keyboard can compact at a point where its state is written down, and go on afterwards. The job and the models are small, and this is not a benchmark of coding work.

Full figures: [`evidence/measurements.md`](evidence/measurements.md)

## What was not checked

- **Daily use of version 0.2.0.** It has one day. The month belongs to the first version.
- **Daily use on Codex.** One real conversation, and test sessions of about 13,000 tokens.
- **Real coding work, and the large models of real use, in a comparison.** The measured job is small and made up.
- **Two options that are off by default.** The net compacts when a turn ends above a mark and the agent never asked. The other tells the agent to carry on after a usage limit. Both are tested on a simulated clock. No live check of this repository runs either, and neither has been on in daily use.
- **Linux and macOS with a real model.** On Linux the tests pass, both programs install the add-on, and Codex starts its tool. No request has gone to a model there. macOS was not tried.
- **A working session on a copy installed from GitHub.** The install was run from GitHub. The sessions that did work loaded the same files with `--plugin-dir` or from a folder.
- **The first seconds of a Claude Code session.** Claude Code reports the true size at which it compacts only some seconds into a session. Until then the add-on's percentages are of the model's whole window.

## The raw results

They are in `bench/results-2026-12-24/`, with three things taken out by `bench/lib/keep.mjs`: this machine's folder paths, its user's name, and the figures of the account the runs were made on (how full its usage windows were, when they turn, and when its login runs out; the rules are in `bench/lib/scrub.mjs`). No figure on these pages uses what was taken out.

The session records behind the real-use counts are private and are not in this repository. The scripts read times, sizes and the tool's own answers from them, and no text of a conversation. A few figures come from runs made by hand and have no kept file; the detail pages say so where they stand.
