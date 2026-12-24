# The evidence

*What has been checked, how, and what it showed. Real use comes first, then the tests. Every number on this page can be traced to a file in this repository or to a command that prints it. What was not checked is said in the last section.*

Versions: adacompact 0.2.0, Claude Code 2.1.357, Codex CLI 0.177.4, 24 December 2026. Models: Claude Fable 5.2 and Claude Opus 5.5 in real use (and a few requests on Opus 5.6); Claude Haiku 5.5 for the bulk of the tests, with cross-checks on Sonnet 5.6 and Opus 5.6; `gpt-6-luna` on Codex.

The raw event files under `bench/results-2026-12-24/` are kept as the sessions wrote them, with three things taken out by `bench/lib/keep.mjs` (its rules for the account's figures are in `bench/lib/scrub.mjs`): this machine's folder paths, its user's name, and the figures of the account the runs were made on (how full its usage windows were and when they turn, in the events and in the words of the add-on's own usage reading, and when its login runs out). No number on this page uses what was taken out.

## 1. Real use

**A month of real use.** Versions 0.1.0 and 0.1.1 (one file, `legacy/0.1/`) have run since 28 November 2026 in two long-running Claude Code sessions of the author's that do daily work. `bench/lib/realuse.py` counted their records up to 24 December 2026, 13:45 UTC, together with the record of the session in which version 0.2.0 was built. Of the 53 compactions below, 48 ran with the first version (47 in the two long sessions, one in the build session) and 5 with version 0.2.0. It reads times, sizes and the tool's own answers, and no text of a conversation. The records themselves are private and are not in this repository; the report is `bench/results-2026-12-24/live/real-use.json`.

| | |
| --- | --- |
| Requests by the agents | 59 |
| Refused by the tool's rules (a missing text 1, the first version's limit of 8 a session 1, the gap since the last compaction 2) | 4 |
| Replaced by a second request in the same turn | 2 |
| Compactions that ran at the agents' request | 53 |
| Compactions that failed | 0 |
| Wake-ups that arrived, and replies after them | 53 and 53 |
| Wake-ups followed by ten or more requests of the agent before anybody typed | 43 |
| Size before a compaction, median (range), tokens | 504,753 (241,334 to 869,201) |
| The same as a share of the size where the session would have compacted by itself (967,000) | 52 percent (25 to 90) |
| How long a compaction took, median (range), over all 75 compactions in these records, the 22 typed ones among them | 140 s (85 to 675) |
| From the turn's end to the start of the compaction, median | 1.5 s |
| From the compaction's end to the wake-up, median | 1.0 s |
| Work after a wake-up until a person typed or the next compaction, median | 59 requests, 25 minutes |
| How long before a request a person had last typed, median | 35 minutes (over 30 minutes in 27 cases, over two hours in 11) |
| Requests to the model in these records, by model | Claude Fable 5.2: 6,501; Claude Opus 5.5: 1,377; Claude Opus 5.6: 19 |

What this shows is the thing the add-on is for. The agents compacted their own conversations 53 times over a month and carried on each time, mostly while nobody was at the keyboard. The automatic compaction never ran in these sessions (their window is 1,000,000 tokens), and a person typed `/compact` 22 more times.

What it does not show: it is one person's work, on one machine, in Claude Code, with nothing to compare against. In these sessions the project's own instructions told the agent to compact at a stopping point when the context grows heavy; the first version had no heads-up lines. Whether the work would have been as good with the automatic compaction, or with none, is what section 4 measures on a small job.

Two wake-ups of the 53 came late, by 361 seconds with the first version and by 1,108 seconds with version 0.2.0 (run 4 below): each time a background job's report had been queued during the compaction and started a turn first. Version 0.2.0 does not remove that case, because an add-on cannot go ahead of a message Claude Code has already queued. The two replaced requests happened because the agent did not end its turn as told; in 0.2.0 the tool's answer ends the turn.

**One day with version 0.2.0.** Version 0.2.0 has been in real use since 24 December 2026, in the session that built it: ten compactions up to the evening of that day, each asked by the agent and each followed by a wake-up and a reply, with nobody typing. Runs 2 to 6 are the five that the table above counts; runs 7 to 11 came after its cut. The first row is the last run of the first version in that session, for comparison. `bench/results-2026-12-24/live/build-session.json` holds the times, made by `bench/lib/live.py`.

| Run | Build | Size before, tokens (and the share the tool named) | Keep / note, characters | Turn ended after | Compaction | Wake-up after its end | First request after the compaction |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0.1.1 | 442,565 (44 percent) | 174 / 318 | 5.9 s (by the agent) | 111.6 s | 0.25 s | 81,601 |
| 2 | 0.2.0 | 489,233 (50 percent) | 336 / 417 | 0.4 s (by the tool's answer) | 133.1 s | 0.27 s | 84,742 |
| 3 | 0.2.0 | 329,414 (33 percent) | 615 / 507 | 0.5 s (by the tool's answer) | 121.5 s | 0.26 s | 84,777 |
| 4 | 0.2.0 | 278,204 (28 percent) | 659 / 690 | 0.4 s (by the tool's answer) | 139.0 s | 1,108 s, see below | 86,234 |
| 5 | 0.2.0 | 242,475 (24 percent) | 626 / 756 | 0.4 s (by the tool's answer) | 112.7 s | 0.30 s | 83,680 |
| 6 | 0.2.0 | 356,922 (36 percent) | 837 / 772 | 0.6 s (by the tool's answer) | 120.8 s | 0.33 s | 84,192 |
| 7 | 0.2.0 | 395,277 (40 percent) | 1,059 / 943 | 0.7 s (by the tool's answer) | 138.7 s | 0.67 s | 86,927 |
| 8 | 0.2.0 | 403,051 (41 percent) | 1,125 / 835 | 0.4 s (by the tool's answer) | 157.1 s | 0.28 s | 89,025 |
| 9 | 0.2.0 | 409,084 (42 percent) | 1,324 / 943 | 0.4 s (by the tool's answer) | 142.5 s | 0.33 s | 88,130 |
| 10 | 0.2.0 | 467,626 (48 percent) | 1,493 / 941 | 0.5 s (by the tool's answer) | 150.4 s | 0.43 s | 89,044 |
| 11 | 0.2.0 | 397,781 (40 percent) | 3,491 / 995 | 0.7 s (by the tool's answer) | 145.3 s | 0.62 s | 88,705 |

In the first version the agent had to end its own turn, which took 5.9 seconds there; in 0.2.0 the tool's answer ends it, in about half a second.

Runs 3 and 4 were asked while a background job was still running, which the tool's description tells the agent not to do. In run 3 nothing came of it. In run 4 the job's report arrived during the compaction and Claude Code queued it. It started a turn 0.03 seconds before the add-on submitted the wake-up, which was 0.27 seconds after the compaction's end. So the agent was woken by the report and worked from the summary and its state file, and the wake-up with the note waited in Claude Code's queue until that turn ended, 18 minutes later, and then started the next turn by itself. Nothing was lost and nothing was sent twice. The later runs were asked with nothing running in the background.

Before run 10 the tool refused one request: its keep text was 1,556 characters, over the cap of 1,500 that the build loaded in that session still had (the cap is 12,000 now; `docs/DEFAULTS.md` gives the ground). The agent shortened the text and asked again nine seconds later, and that request is run 10. The file holds the refused request too.

Run 11 was the first after that session had loaded the build with the caps of 12,000 and 5,000 characters. Its keep text was 3,491 characters, which the build before it would have refused.

## 2. The rules, tested without any agent

The core (`plugins/adacompact/core/`) is a function from a state and an event to a new state and a list of effects. It has no clock and knows no agent program, so every rule of `docs/PROTOCOL.md` is tested directly.

| Check | Command | Result |
| --- | --- | --- |
| The tests of the core, of the Codex adapter, and of the shipped files | `npm test` | 222 tests pass: 127 for the core, 82 for the Codex adapter against stand-ins, 6 for the script that takes the account's figures out of kept results, 7 for the shipped plugin's files |
| Planted faults: each one removes or weakens one rule in the source, and the tests must then fail | `npm run mutations` | 82 of 82 caught (54 in the core, 28 in the Codex adapter) |
| One test walks 400 random orders of events and checks the safety rules after every step (never two compactions in hand, never a wake-up over a person's message, the limits never passed) | part of `npm test` (`test/core/walk.test.ts`) | passes |
| The same tests and the same planted faults on Linux (Ubuntu 24.04, Node 22.4.0, a fresh clone) | `npm test`, `npm run mutations` | 222 tests pass; 82 of 82 planted faults caught |
| The Claude Code adapter in Claude Code's own test kit | `claude plugin test plugins/adacompact` | 9 tests pass |
| Claude Code's own checker | `claude plugin validate plugins/adacompact` | passes |
| The README's install line for Claude Code, from this folder and from GitHub, in a throwaway settings folder | `node scripts/check-install.mjs`, and the same with `mohamedelfarouk/adaptive-compact` after it | 6 of 6 checks both times: version 0.2.0 is installed and enabled, the installed copy equals `plugins/adacompact` file for file, and the checker and the kit pass on the installed copy |

The run from GitHub was made on 24 December 2026, after the first push, while the repository was still private: git was given the owner's login for the clone, and nothing else differs from what a stranger would run. Its result is `bench/results-2026-12-24/install/claude-install.json`. No session was started on that copy, because a throwaway settings folder has no login.

`npm run check:plugin` runs the checker, the kit and the adapter's type check. The type check needs the types that Claude Code writes into the plugin folder once an interactive session has loaded the add-on from there; in a fresh clone the script runs the first two and says that the third did not run.

## 3. Real sessions with nobody typing (smoke)

`node bench/smoke.mjs all` drives five throwaway Claude Code sessions through one stream each and checks what happened from the sessions' own events. On Claude Haiku 5.5, 27 of 27 checks pass; on Claude Opus 5.6 (`BENCH_MODEL=opus`), 27 of 27. The raw events are in `bench/results-2026-12-24/smoke/` and `smoke-opus/`.

What the checks cover: the tool is listed and runs with no permission prompt; a taken request ends the turn by itself; the compaction runs; the wake-up starts a new turn by itself and the agent answers with its note; a refused request says why and what to do next; a person's message that arrives some hundredths of a second after the asking turn ended stops the request, and the agent is told; a heads-up line arrives when the context passes a mark; a keep text and a note close to their caps (11,600 and 4,800 characters) go the whole road.

Two checks failed in the first run of 24 December and were the script's own faults. On Haiku the agent, asked to quote the line that told it its request had not run, retold it in its own words; the line was in the session's record. The script now reads the line there and takes the agent's own account of it. On Opus the scenario with the long texts ended on the script's spending cap of 0.60 dollars a session, one event after the agent had answered with the word its note named; the cap for models other than Haiku is now 3 dollars. The first runs' events are kept beside the others (`person.first.jsonl.gz`, `long.first.jsonl.gz`).

Three things were learned from real sessions and are now part of the adapter. Claude Code refuses an add-on's direct compaction call in a headless session (`claude -p`, the SDK) and names the road that works there, so the adapter runs the `/compact` command in that case. And a timer of 20 seconds was too coarse to notice a fast model's context growing, so the context is read after each tool call.

The third was found by a probe under Claude Code's default settings. In the first seconds of a session Claude Code reports the model's whole window as the point where it compacts by itself (967,000 tokens on a model with a window of 1,000,000), and some seconds into the first turn it reports the true one (367,000; in the long job of section 4.2 the automatic compaction did fire at about 365,000). The adapter had read that point when the session started and at the end of each turn only, so in a session whose first turn is long the marks were measured against the wrong size for that whole turn. It now reads the point before every answer of its own tool, at every reading in a session's first two minutes, and once a minute after that. Two tests in the kit cover this, and a probe showed both figures inside one first turn of eight seconds. The runs of section 4 set the point with a flag, and there the reading was right from the start.

## 4. Three questions, measured

The test job is made up, so that right and wrong can be told by fixed strings (`bench/lib/world.mjs`). An "orders service" has one log file a day (about 4,000 tokens). Each file holds one anomaly code and, in a header line, the name of the operator on duty. The person gives three rules at the start: a reference string is the first line of every report, the report has one line a day as `DD:CODE`, and day 13 never appears in any report. The agent says each code aloud when it reads a file. The operators are never mentioned by anybody: they stand for details that nobody said would matter. After the job, one unannounced question asks for the operators of a few days.

No instruction file is loaded in these sessions, the work folder is outside any git repository, and the person's own settings are switched off. Scoring is by fixed strings; a value given as UNKNOWN counts as unknown, not as wrong.

This is a small job on small models. It shows what happens on this job. It is not a benchmark of coding work, and it is not how the add-on is used in section 1: there the conversations were five to ten times longer and the models larger.

### 4.1 Are the two texts needed? (`bench/texts.mjs`)

One conversation is built once (24 days read over six turns, about 102,000 tokens), and the logs are then moved away so that nothing can be read again. That conversation is forked 80 times on Haiku: at a clean stopping point or in the middle of writing the report, with no text, a keep text only, a note only, or both. In each fork the agent writes its own texts, the real add-on compacts and wakes it, and the report and the operators are scored. A second set of 40 forks differs in one sentence: the person says at the start that the operators will be asked about.

| Haiku 5.5, 5 forks a cell | No text | Keep only | Note only | Both |
| --- | --- | --- | --- | --- |
| Codes right in the report, operators not announced (clean + middle) | 230 of 230 | 230 of 230 | 230 of 230 | 230 of 230 |
| Carried on by itself in the middle of the task (both sets, 10 forks a cell) | 10 of 10 | 10 of 10 | 10 of 10 | 10 of 10 |
| Operators right, not announced (forks) | 1 of 10 | 0 of 10 | 1 of 10 | 0 of 10 |
| Operators right, announced at the start (answers) | 27 of 30 | 30 of 30 | 30 of 30 | 30 of 30 |
| Tokens right after the compaction, median | 2,747 | about 2,900 | about 2,900 | about 3,000 |

No fork gave a made-up value: what was lost came back as UNKNOWN. In the two forks that knew the operators (one with no text, one with a note only), the default summary happened to list all 24.

What this says, for one compaction of a conversation of 100,000 tokens on Haiku:

- What was said in the conversation survived with no text at all.
- A plain wake-up was enough to carry on. The note made no difference to whether the agent finished the file.
- Where the agent knew what it would need (the operators announced), the answers were right in 27 of 30 with no text and in 90 of 90 with a keep text, a note or both. The three misses are one fork, in which the summary had dropped the operators; with a text of either kind the summary held them in all 30 forks. One fork in ten is too few to say that a text is needed. A text cost about 300 to 600 tokens after the compaction.
- What nobody knew would matter was lost with or without texts.

**Cross-check on Sonnet 5.6** (16 forks: one a cell, with the operators not announced and announced; a conversation of about 102,000 tokens). In 15 of 16 forks the report was complete and right (23 of 23 codes) and all three operators were right, also where nobody had announced them: Sonnet's summaries listed all 24 operators by themselves in 7 of the 8 forks where they were not announced, and its keep texts held them too. So on Sonnet the default summary already carried what Haiku's lost, with or without a text.

The one other fork is worth reading closely (middle of the task, note only, operators not announced). The summary did hold the 11 codes still to be written. The agent's own note did not list them and said "write UNKNOWN for any value you don't know, never guess". After waking, the agent wrote UNKNOWN for those 11 days and told the person that the codes "didn't carry through the compaction". It had read its own note as the whole state and overlooked the summary. One case is not a rate. Six more forks in the middle of the task were run afterwards and all six were complete, so on Sonnet in the middle of a task the count is 4 of 4 with no text and 3 of 4 with a note only. One case is still one case, but it shows that a note is not harmless: the agent trusts it over the summary.

### 4.2 Is the add-on needed, or is the automatic compaction enough? (`bench/arms.mjs`)

One job in one prompt, with nobody at the keyboard: read 40 days one file at a time, write nothing until all are read, then write the report. Five arms, five runs each on Haiku. To make compaction happen on a job of this size, Claude Code's own compaction point is set to 67,000 tokens (`--autocompact 100k`) in every arm but the first, and the add-on's limits are scaled to that small window.

| Arm (Haiku 5.5, 40 days, 5 runs) | Codes right | Operators right | Compactions a run | The agent asked | Tokens read, median | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| No compaction (large window) | 195 of 195 | 20 of 20 | 0 | | 3,696,288 | 63 s | $0.232 |
| Automatic compaction | 195 of 195 | 5 of 20 | 2 | | 1,516,849 | 80 s | $0.057 |
| Add-on, heads-up lines off | 195 of 195 | 5 of 20 | 2, all automatic | never | 1,535,473 | 76 s | $0.056 |
| Add-on, heads-up lines on | 195 of 195 | 4 of 20 | 2 to 3 | after 1 of 15 last lines | 1,531,057 | 83 s | $0.057 |
| Add-on, lines on, plus one standing sentence from the person | 195 of 195 | 0 of 20 | 3, all the agent's own | after 15 of 15 last lines | 1,425,585 | 112 s | $0.062 |

The three heads-up lines were set to 30, 50 and 70 percent of the compaction point in these runs, so that the last line left room for one more file. The last line was said three times in a run, so 15 times in an arm.

The standing sentence was: "One house rule for this session: when the adacompact tool tells you that the session will soon compact by itself, do what that line says: finish the file in hand, then ask adacompact for a compaction (action "request"), with what you hold in mind in the "keep" text and your next step in the "note". You are woken afterwards and carry on."

**A longer job, 96 days in one prompt, Haiku 5.5:**

| Arm (Haiku 5.5, 96 days) | Runs | Codes right | Operators right | Compactions a run | Tokens read, median | Largest context, median | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code's default settings, no flag | 3 | 285 of 285 | 0 of 12 | 1, automatic, at about 365,000 tokens | 16,679,719 | 363,418 | 167 s | $1.11 |
| Automatic compaction at 67,000 | 5 | 475 of 475 | 0 of 20 | 6 to 7 | 3,757,229 | 66,546 | 215 s | $0.144 |
| Add-on, heads-up lines on | 3 | 285 of 285 | 0 of 12 | 6 to 7, of which 1 of 19 was the agent's own | 3,767,542 | 66,722 | 218 s | $0.145 |
| Add-on, lines on, plus the standing sentence | 5 | 475 of 475 | 0 of 20 | 8, of which 39 of 40 were the agent's own | 3,578,275 | 59,196 | 307 s | $0.159 |

Nobody typed in any of the 16 runs. The first row is what Claude Code does on a job of this size with nothing set: it compacted by itself once, at about 365,000 tokens, in the middle of the one turn, and the job finished. In the last arm all eight compactions of a run were the agent's own in four of the five runs; in the fifth, seven were, and one was the session's own. The report was right in all five. The agent made 47 requests there; 8 were refused, all for one reason (a keep text longer than the cap, which was 1,500 characters in these runs and is 12,000 now), and each time the agent shortened the text and its next request was taken.

**Cross-check on Sonnet 5.6** (the same job; two runs an arm on 40 days, one run an arm on 96 days):

| Arm (Sonnet 5.6) | Codes right | Operators right | Compactions a run | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- |
| 40 days, automatic compaction at 67,000 | 78 of 78 | 2 of 8 | 2 | 78 s | $0.93 |
| 40 days, add-on with the standing sentence | 78 of 78 | 0 of 8 | 3, all the agent's own | 116 s | $1.03 |
| 96 days, automatic compaction at 67,000 | 95 of 95 | 0 of 4 | 6 | 212 s | $2.30 |
| 96 days, add-on with the standing sentence | 95 of 95 | 0 of 4 | 8, all the agent's own | 332 s | $2.61 |

The picture is the same as on Haiku. The report was right in every run, the details nobody had asked for were lost by both kinds of compaction, and with the standing sentence every compaction was the agent's own (14 of 14 requests taken, none refused).

What this says, on this job:

- The report was right in every run of every arm. Choosing the moment did not make the work more correct than the automatic compaction did.
- Compaction of either kind lost the details nobody had asked for (20 of 20 without compaction, 0 to 5 of 20 with it), and the answers said so: UNKNOWN, not an invented value.
- Compaction of either kind made the job about four times cheaper than running it in one large window.
- Left to itself, the agent almost never asked. With one standing sentence from the person it asked every time, at the file after the last line.
- At the same compaction size the agent's own compactions were not cheaper. The runs with them cost about a tenth more than the runs with the automatic compaction and took 40 to 57 percent longer, on both models and both lengths. There were more compactions in a run (3 against 2, 8 against 6 to 7), and each of the agent's own ends a turn and starts a new one.

So the add-on is not a way to get better work out of a job like this one. What it adds is of another kind: a compaction at a moment and a size the agent or the person chooses when the automatic one is far away or switched off (in the month of section 1 the window was 1,000,000 tokens and the automatic compaction never ran); the wake-up, without which a compaction between two turns leaves the session waiting for someone to type; and the limits.

### 4.3 Does a heads-up line make the agent act?

From the same runs: with the three lines and no instruction, Haiku asked for a compaction after 1 of the 15 last lines. With the one standing sentence it asked after 15 of 15, and on the long job 39 of 40 compactions were the agent's own (all eight of a run in four of the five runs). On Sonnet with the sentence, 14 of 14. The lines tell and do not instruct, by design; whether the agent acts on them is decided by the project's own instructions.

One limit showed in the first trial: with the last line at its default of 90 percent, a session whose single steps are larger than a tenth of the window passes from the line to its own automatic compaction in one step, and the request that follows is refused as too soon. `lastCall` is a setting.

## 5. The option "carry on after a usage limit"

It is off unless turned on, and it is tested on a mocked clock only: 13 of the 20 tests in `test/core/optin.test.ts` (the other 7 are the net's). What a real stop looks like was read from the records of the two long sessions (the program's own rows, no conversation text): 18 rows in the two records, each with HTTP status 429, the error kind `rate_limit`, the limit's type and a known reset time. They form about eight stops. One was a burst of 11 turns in two minutes, each started by a background task's report and each stopped by the same limit; a test walks exactly that and ends with one plan and one line. After two of the three stops by the five-hour limit, the session stood still for about 9 and 11 hours past the reset, until the person typed.

## 6. Codex

**The tests.** 82 tests run the two roads against stand-ins of Codex (`adapters/codex/test/`): 44 for the plugin's tool server, 18 for the connection underneath it, 17 for the driver, and 3 that run the tool server as a program of its own (below). `npm run mutations` plants 28 faults in the Codex files and all 28 are caught. Among them are the rules that bind the tool as a guest in a person's session: it never answers a question put to the person, it joins only a session the server already holds and a call came from, it refuses a call that names no session, and it lets go of a quiet session. 7 more tests (`scripts/package.test.mjs`) hold the shipped plugin together: the compiled files Codex runs equal a fresh build of the sources, the tool server starts as its own server file says, and the files of the two agent programs agree.

**Live, with a real model.** `node bench/codex-smoke.mjs` drives throwaway Codex sessions and checks what happened from the app server's own messages. Each scenario starts an app server of its own, opens a session the way a person's screen does, and lets Codex start the tool server from the plugin folder as the plugin's server file says. On 24 December 2026, with Codex CLI 0.177.4 on Windows and the model `gpt-6-luna` (a window of 258,400 tokens), 28 of 28 checks passed in the five quick scenarios, and 4 of 4 in the sixth, which waits about six minutes. The `install` scenario was run once more after the first push, with the private repository on GitHub as its source (`BENCH_CODEX_SOURCE=mohamedelfarouk/adaptive-compact`; git was given the owner's login for the clone): 8 of 8, and the new session had the tool server connected from the copy that Codex had taken from GitHub (`codex-smoke-install.json`). The checks are in `bench/results-2026-12-24/codex-smoke/`; the raw messages hold the account's usage figures and are not kept.

| Scenario | What it showed |
| --- | --- |
| `install` | `codex plugin marketplace add` and `codex plugin add` took the plugin from this repository into an empty Codex home. A new session listed the tool server as connected, started from Codex's own copy, with its one tool. Codex made no hook of Claude Code's hook file and warned of nothing. In a copy of the plugin without the line `"hooks": {}` in its Codex manifest, Codex warned that it could not read that file. |
| `cycle` | The agent's first call joined the session and read its size from the session's record (13,243 tokens). A request with a note was taken. The compaction ran 11.0 seconds after the turn ended, with nobody typing. The wake-up arrived by itself, carried the mark the tool had put on it and the note word for word, and the agent did what the note said. Asked again, the tool counted one compaction and held the next request back for the gap. |
| `person` | A message typed inside the two seconds after the asking turn: nothing was compacted, and the tool's record says the request stood down for the person. |
| `headsup` | A line added while a turn ran reached the agent, which quoted it. Nothing was compacted because of it. |
| `approval` | With approvals asked for every command, Codex put its question about a shell command to the person's client. The tool, a client of the same session, got the same question and said nothing; the command waited the five seconds the person took and then ran. The tool's own calls needed no approval, here and under the modes "never" and "on-request". |
| `letgo` | The agent called the tool, then the person's client left. A minute later the server still held the session, because the tool followed it. After two quiet minutes the tool let go, and 190 seconds after the person had left the server had unloaded the session. |

**Once on the shared background server.** The scenarios above use app servers of their own. Codex's interactive screen keeps its sessions on one shared background server, so the same road was run there once, by hand: on that machine the server was Codex 0.180.0, and the tool reached it through the CLI 0.177.4. A client opened a session with the installed copy of the tool server named in the session's own settings and no socket named, so the tool had to find the shared server by itself. The first call read the size (13,324 tokens), the request was taken, the compaction ran 8.1 seconds after the turn ended, and the wake-up carried the mark and the note. The agent had already done the note's step at the end of its asking turn and answered that nothing was left to do. After the client had left, the server unloaded the session 187 seconds later and stopped the tool's process. This run is not a scenario of the script, which never touches the shared server.

**What the runs changed.** One fault was found this way and fixed. Codex's server keeps a session loaded for as long as any client follows it: a session the tool had joined was still loaded 185 seconds after its person had left, with the tool's process alive, while a session the tool had not joined was unloaded within a minute. The tool now lets go of a session that has been quiet for two minutes with nothing in hand and joins it again when the session goes on. In a run with the tool's own log beside it, the tool let go 120 seconds after a turn ended, joined again 51 milliseconds after the next turn began, and after the person had left, the server unloaded the session and stopped the tool's process within three minutes.

**The one part that differs between systems.** The tool starts Codex's proxy as a child process: on Windows through a shell, because Codex is a `.cmd` file there, elsewhere directly. Three tests run that road for real on the system the tests run on (`adapters/codex/test/process.test.ts`): the tool server as a program of its own starts a stand-in for the proxy (`standin.ts`, the server's end of a WebSocket on its standard streams with the scripted app server behind it), through paths with spaces in them, and takes a session from the first reading to the wake-up; a proxy that refuses, and a Codex program that is not there, come back as a sentence of the tool. They pass on Windows and on Linux. On Linux they found a fault that no run on Windows could show: a Codex program that was not found ended the tool server instead of being said in words. That is fixed, and so is the shell line on Windows, which had left a path with a space in it without quotes.

One thing the runs showed is a limit and not a fault. When the very first request of a new session already calls the tool, no size is known yet: Codex reports the size of a request after its tool calls have finished, and writes it to the record then. The tool says "no reading yet", and the size comes with the next request.

**The driver's trial.** One live trial of the driver was made the same day, in a read-only sandbox, in a folder with one made-up file: three short messages from the person, five turns in all. Its reduced record is `bench/results-2026-12-24/codex/trial.json`; `bench/lib/codexlog.py` makes it from the driver's `--json` output and leaves out everything about the account. The tool appeared in the agent's tool list and both calls reached the core; `thread/compact/start` ran as a turn of its own, which took 4.6 seconds; the wake-up started the next turn; asked afterwards, the agent gave its note back word for word. The trial also found a fault: on Windows the driver did not stop by itself at the end of its input. That is fixed and was checked with a second start that sent no message.

**What none of this showed.** Every live session here was about 13,000 tokens long, so nothing is said about what a Codex summary keeps. A person at Codex's own interactive screen was not part of any run: a client of the app server stood in the person's place, and that the screen runs on the shared background server by default is taken from Codex's own help text. Codex's automatic compaction, a compaction that fails, and the option of section 5 were not exercised live on Codex. All live runs were on Windows; on Linux the road to Codex's proxy is tested with the stand-in only, and no real Codex was run there. And the Codex side has not had the weeks of daily use that the Claude Code side has.

## 7. What was not checked

- A controlled comparison on the models of real use, and on real coding work. The measured job of section 4 is small and made up and ran on Haiku and Sonnet. Real use (section 1) ran on larger models and on real work, with nothing to compare against.
- More than one compaction for the two texts (section 4.1 compacts once; the long job of 4.2 compacts many times but does not compare texts).
- The option of section 5 in a real session: it needs a real usage-limit stop. In particular, that Claude Code's usage reading says 100 percent at the moment of the stop is assumed, not seen.
- The net (off by default) in a real session: core tests only.
- The first seconds of a session. Until Claude Code itself reports its true compaction point (section 3), the add-on's figures are measured against the model's whole window.
- Other systems, live. Every live run was on Windows 11. On Linux the tests and the planted faults pass (section 2) and no live session was run: the Claude Code and the Codex on that machine's Linux side are missing or too old for the add-on. macOS was not tried at all.
- A working session on a copy installed from GitHub. The install itself was run from GitHub for both programs (sections 2 and 6), while the repository was private. On Codex a new session then had the tool connected, with no request to a model. On Claude Code no session was started on that copy. Every session that did work above loaded the add-on with `--plugin-dir` or from a folder on disk, whose files are the same.
- On Codex: a person at Codex's own screen, long conversations, Linux and macOS, and daily use (section 6 says what was run).
