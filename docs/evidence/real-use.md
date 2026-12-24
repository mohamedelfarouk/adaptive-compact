# Real use, in full

*The figures behind the first part of [the evidence page](../EVIDENCE.md): the month with the first version, every run of version 0.2.0, the wake-ups that came late, and what a stop by a usage limit looked like in the same records.*

The session records are private and are not in this repository. The scripts named below read times, sizes and the tool's own answers from them, and no text of a conversation. What they print is kept in `bench/results-2026-12-24/live/`.

## The month

Versions 0.1.0 and 0.1.1 (one file, `legacy/0.1/`) have run since 28 November 2026 in two long-running Claude Code sessions of the author's that do daily work. `bench/lib/realuse.py` counted their records up to 24 December 2026, 13:45 UTC, together with the record of the session in which version 0.2.0 was built. Of the 53 compactions below, 48 ran with the first version (47 in the two long sessions, one in the build session) and 5 with version 0.2.0. The report is `real-use.json`.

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

**What it shows.** This is the thing the add-on is for. The agents compacted their own conversations 53 times over a month and carried on each time, mostly while nobody was at the keyboard. The automatic compaction never ran in these sessions (their window is 1,000,000 tokens), and a person typed `/compact` 22 more times.

**What it does not show.** It is one person's work, on one machine, in Claude Code, with nothing to compare against. In these sessions the project's own instructions told the agent to compact at a stopping point when the context grows heavy; the first version had no heads-up lines. Whether the work would have been as good with the automatic compaction, or with none, is what [the measurements](measurements.md) look at on a small job.

## The two late wake-ups and the two replaced requests

Two wake-ups of the 53 came late, by 361 seconds with the first version and by 1,108 seconds with version 0.2.0 (run 4 below). Each time a background job's report had been queued during the compaction and started a turn first. Version 0.2.0 does not remove that case, because an add-on cannot go ahead of a message Claude Code has already queued.

The two replaced requests happened because the agent did not end its turn as told. In 0.2.0 the tool's answer ends the turn.

## Version 0.2.0, run by run

Version 0.2.0 has been in real use since 24 December 2026. On that day it ran 14 compactions in three places. Each was asked by the agent and followed by a wake-up and a reply.

### In the session that built it

Twelve compactions with version 0.2.0, with nobody typing. Runs 2 to 6 are the five that the month's table counts; runs 7 to 13 came after its cut. Run 1 is the last run of the first version in that session, for comparison. `build-session.json` holds the times, made by `bench/lib/live.py`.

| Run | Build | Size before, tokens (and the share the tool named) | Keep / note, characters | Turn ended after | Compaction | Wake-up entered after its end | First request after the compaction |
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
| 12 | 0.2.0 | 448,372 (46 percent) | 5,413 / 837 | 0.5 s (by the tool's answer) | 153.8 s | 0.63 s | 89,130 |
| 13 | 0.2.0 | 432,605 (44 percent) | 4,962 / 699 | 0.8 s (by the tool's answer) | 136.1 s | 0.46 s | 88,942 |

**The turn's end.** In the first version the agent had to end its own turn, which took 5.9 seconds there. In 0.2.0 the tool's answer ends it, in under a second.

**Runs 3 and 4: asked while a background job ran.** The tool's description tells the agent not to do that. In run 3 nothing came of it.

In run 4 the job's report arrived during the compaction and Claude Code queued it. The add-on submitted the wake-up 0.27 seconds after the compaction's end, but the report had started a turn 0.03 seconds earlier. So the wake-up waited in Claude Code's queue and entered the conversation only when that turn ended, 1,108 seconds after the compaction.

Nothing was lost and nothing was sent twice. The agent was woken by the report and worked from the summary and its state file, and the wake-up with the note then started the next turn by itself. The later runs were asked with nothing running in the background.

**Before run 10: one refusal.** The tool refused one request: its keep text was 1,556 characters, over the cap of 1,500 that the build loaded in that session still had (the cap is 12,000 now; [`../DEFAULTS.md`](../DEFAULTS.md) gives the ground). The agent shortened the text and asked again nine seconds later, and that request is run 10. The file holds the refused request too.

**Runs 11 to 13: longer keep texts.** Run 11 was the first after that session had loaded the build with the caps of 12,000 and 5,000 characters. Its keep text was 3,491 characters, run 12's was 5,413 and run 13's was 4,962. The build before would have refused all three.

### In one of the two long sessions

On the evening of 24 December the final build was put into one of the two long sessions of the month, in place of the first version. Its first compaction there, from `long-session.json` (made by `bench/lib/live.py --since`):

| Size before, tokens (and the share the tool named) | Keep / note, characters | Turn ended after | Compaction | Wake-up entered after its end | First request after the compaction |
| --- | --- | --- | --- | --- | --- |
| 669,710 (68 percent) | 8,589 / 1,451 | 0.5 s (by the tool's answer) | 163.9 s | 2.7 s | 97,680 |

The agent replied to the wake-up and went on working. This is the largest conversation version 0.2.0 has compacted, and the longest keep text it has taken in real use.

### In a real Codex conversation

The same evening the plugin was installed in the author's own Codex (CLI 0.180.0) from a folder on disk, and tried at Codex's own screen in a conversation that was eleven days old and in its 13th context window. From `codex-session.json`, made by `bench/lib/codex_live.py` from that conversation's record:

| | |
| --- | --- |
| The tool's answer to the request | "noted, at 46 percent (120,852 tokens)", of a window of 258,400 tokens |
| From the turn's end to the start of the compaction | 3.0 s |
| The compaction | 51.2 s, from 121,591 tokens |
| From the compaction's end to the wake-up | 3.1 s |
| The turn the wake-up started | 71 s of work by the agent |
| First request after the compaction | 25,601 tokens |

It is one run. What the summary kept was not looked at.

## Stops by a usage limit in the same records

The option that tells the agent to carry on after a usage limit is off unless turned on, and it has not run in a real session. What a real stop looks like was read from the records of the two long sessions (the program's own rows, no conversation text; the records are private, so these figures have no kept file): 18 rows in the two records, each with HTTP status 429, the error kind `rate_limit`, the limit's type and a known reset time. They form about eight stops.

One was a burst of 11 turns in two minutes, each started by a background task's report and each stopped by the same limit. A test walks exactly that and ends with one plan and one line. After two of the three stops by the five-hour limit, the session stood still for about 9 and 11 hours past the reset, until the person typed. The option's tests are in [`tests.md`](tests.md).
