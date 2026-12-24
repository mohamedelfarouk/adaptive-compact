# The three questions, in full

*The figures behind the fourth part of [the evidence page](../EVIDENCE.md): the test job, every arm and every table. The questions are whether the two texts are needed, whether the add-on is needed beside the automatic compaction, and whether a heads-up line makes the agent act.*

## The job

The test job is made up, so that right and wrong can be told by fixed strings (`bench/lib/world.mjs`). An "orders service" has one log file a day (about 4,000 tokens). Each file holds one anomaly code and, in a header line, the name of the operator on duty.

The person gives three rules at the start: a reference string is the first line of every report, the report has one line a day as `DD:CODE`, and day 13 never appears in any report. The agent says each code aloud when it reads a file. The operators are never mentioned by anybody: they stand for details that nobody said would matter. After the job, one unannounced question asks for the operators of a few days.

No instruction file is loaded in these sessions, the work folder is outside any git repository, and the person's own settings are switched off. Scoring is by fixed strings; a value given as UNKNOWN counts as unknown, not as wrong.

This is a small job on small models. It shows what happens on this job. It is not a benchmark of coding work, and it is not how the add-on is used in [real use](real-use.md): there the conversations were five to ten times longer and the models larger.

## 1. Are the two texts needed? (`bench/texts.mjs`)

A conversation is built once (24 days read over six turns, about 102,000 tokens), and the logs are then moved away so that nothing can be read again. A second conversation is built the same way (about 98,000 tokens) and differs in one sentence: the person says at the start that the operators will be asked about.

Each of the two is forked 40 times on Haiku, 80 forks in all: at a clean stopping point or in the middle of writing the report, with no text, a keep text only, a note only, or both, five forks a cell. In each fork the agent writes its own texts, the real add-on compacts and wakes it, and the report and the operators are scored.

| Haiku 5.5, 5 forks a cell | No text | Keep only | Note only | Both |
| --- | --- | --- | --- | --- |
| Codes right in the report, operators not announced (clean + middle) | 230 of 230 | 230 of 230 | 230 of 230 | 230 of 230 |
| Carried on by itself in the middle of the task (both sets, 10 forks a cell) | 10 of 10 | 10 of 10 | 10 of 10 | 10 of 10 |
| Operators right, not announced (forks) | 1 of 10 | 0 of 10 | 1 of 10 | 0 of 10 |
| Operators right, announced at the start (answers) | 27 of 30 | 30 of 30 | 30 of 30 | 30 of 30 |
| Tokens right after the compaction, median (operators not announced, clean stopping point) | 2,747 | 2,876 | 2,931 | 2,983 |

No fork gave a made-up value: what was lost came back as UNKNOWN. In the two forks that knew the operators (one with no text, one with a note only), the default summary happened to list all 24.

What this says, for one compaction of a conversation of 100,000 tokens on Haiku:

- What was said in the conversation survived with no text at all.
- A plain wake-up was enough to carry on. The note made no difference to whether the agent finished the file.
- Where the agent knew what it would need (the operators announced), the answers were right in 27 of 30 with no text and in 90 of 90 with a keep text, a note or both. The three misses are one fork, in which the summary had dropped the operators; with a text of either kind the summary held them in all 30 forks. One fork in ten is too few to say that a text is needed. A text added between 70 and 494 tokens to the size right after the compaction, depending on the cell.
- What nobody knew would matter was lost with or without texts.

### Cross-check on Sonnet 5.6

16 forks: one a cell, with the operators not announced and announced; a conversation of about 102,000 tokens. In 15 of 16 forks the report was complete and right (23 of 23 codes) and all three operators were right, also where nobody had announced them: Sonnet's summaries listed all 24 operators by themselves in 7 of the 8 forks where they were not announced, and its keep texts held them too. So on Sonnet the default summary already carried what Haiku's lost, with or without a text.

### The one fork where a note misled

The one other fork is worth reading closely (middle of the task, note only, operators not announced). The summary did hold the 11 codes still to be written. The agent's own note did not list them and said "write UNKNOWN for any value you don't know, never guess". After waking, the agent wrote UNKNOWN for those 11 days and told the person that the codes "didn't carry through the compaction". It had read its own note as the whole state and overlooked the summary.

One case is not a rate. Six more forks in the middle of the task were run afterwards and all six were complete, so on Sonnet in the middle of a task the count is 4 of 4 with no text and 3 of 4 with a note only. One case is still one case, but it shows that a note is not harmless: the agent trusts it over the summary.

## 2. Is the add-on needed, or is the automatic compaction enough? (`bench/arms.mjs`)

One job in one prompt, with nobody at the keyboard: read 40 days one file at a time, write nothing until all are read, then write the report. Five arms, five runs each on Haiku. To make compaction happen on a job of this size, Claude Code's own compaction point is set to 67,000 tokens (`--autocompact 100k`) in every arm but the first, and the add-on's limits are scaled to that small window.

| Arm (Haiku 5.5, 40 days, 5 runs) | Codes right | Operators right | Compactions a run | The agent asked | Tokens read, median | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| No compaction (large window) | 195 of 195 | 20 of 20 | 0 | | 3,696,288 | 63 s | $0.232 |
| Automatic compaction | 195 of 195 | 5 of 20 | 2 | | 1,516,849 | 80 s | $0.057 |
| Add-on, heads-up lines off | 195 of 195 | 5 of 20 | 2, all automatic | never | 1,535,473 | 76 s | $0.056 |
| Add-on, heads-up lines on | 195 of 195 | 4 of 20 | 2 to 3 | after 1 of 15 last lines | 1,531,057 | 83 s | $0.057 |
| Add-on, lines on, plus one standing sentence from the person | 195 of 195 | 0 of 20 | 3, all the agent's own | after 15 of 15 last lines | 1,425,585 | 112 s | $0.062 |

The three heads-up lines were set to 30, 50 and 70 percent of the compaction point in these runs, so that the last line left room for one more file. The last line was said three times in a run, so 15 times in an arm.

In the last arm the agent made 16 requests. One was refused, for a keep text of 1,587 characters against the cap of 1,500 in these runs, and the agent's next request was taken.

### The standing sentence that was measured

"One house rule for this session: when the adacompact tool tells you that the session will soon compact by itself, do what that line says: finish the file in hand, then ask adacompact for a compaction (action "request"), with what you hold in mind in the "keep" text and your next step in the "note". You are woken afterwards and carry on."

### A longer job: 96 days in one prompt, Haiku 5.5

| Arm (Haiku 5.5, 96 days) | Runs | Codes right | Operators right | Compactions a run | Tokens read, median | Largest context, median | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code's default settings, no flag | 3 | 285 of 285 | 0 of 12 | 1, automatic, at about 365,000 tokens | 16,679,719 | 363,418 | 167 s | $1.11 |
| Automatic compaction at 67,000 | 5 | 475 of 475 | 0 of 20 | 6 to 7 | 3,757,229 | 66,546 | 215 s | $0.144 |
| Add-on, heads-up lines on | 3 | 285 of 285 | 0 of 12 | 6 to 7, of which 1 of 19 was the agent's own | 3,767,542 | 66,722 | 218 s | $0.145 |
| Add-on, lines on, plus the standing sentence | 5 | 475 of 475 | 0 of 20 | 8, of which 39 of 40 were the agent's own | 3,578,275 | 59,196 | 307 s | $0.159 |

Nobody typed in any of the 16 runs. The first row is what Claude Code does on a job of this size with nothing set: it compacted by itself once, at about 365,000 tokens, in the middle of the one turn, and the job finished.

In the last arm all eight compactions of a run were the agent's own in four of the five runs; in the fifth, seven were, and one was the session's own. The report was right in all five. The agent made 47 requests there; 8 were refused, all for one reason (a keep text longer than the cap, which was 1,500 characters in these runs and is 12,000 now), and each time the agent shortened the text and its next request was taken.

### Cross-check on Sonnet 5.6

The same job; two runs an arm on 40 days, one run an arm on 96 days.

| Arm (Sonnet 5.6) | Codes right | Operators right | Compactions a run | Time, median | Cost a run |
| --- | --- | --- | --- | --- | --- |
| 40 days, automatic compaction at 67,000 | 78 of 78 | 2 of 8 | 2 | 78 s | $0.93 |
| 40 days, add-on with the standing sentence | 78 of 78 | 0 of 8 | 3, all the agent's own | 116 s | $1.03 |
| 96 days, automatic compaction at 67,000 | 95 of 95 | 0 of 4 | 6 | 212 s | $2.30 |
| 96 days, add-on with the standing sentence | 95 of 95 | 0 of 4 | 8, all the agent's own | 332 s | $2.61 |

The picture is the same as on Haiku. The report was right in every run, the details nobody had asked for were lost by both kinds of compaction, and with the standing sentence every compaction was the agent's own (14 of 14 requests taken, none refused).

### What this says, on this job

- The report was right in every run of every arm. Choosing the moment did not make the work more correct than the automatic compaction did.
- Compaction of either kind lost the details nobody had asked for (20 of 20 without compaction, 0 to 5 of 20 with it), and the answers said so: UNKNOWN, not an invented value.
- Compaction of either kind made the job about four times cheaper than running it in one large window.
- Left to itself, the agent almost never asked. With one standing sentence from the person it asked every time, at the file after the last line.
- At the same compaction size the agent's own compactions were not cheaper. The runs with them cost about a tenth more than the runs with the automatic compaction and took 40 to 57 percent longer, on both models and both lengths. There were more compactions in a run (3 against 2, 8 against 6 to 7), and each of the agent's own ends a turn and starts a new one.

So the add-on is not a way to get better work out of a job like this one. What it adds is of another kind: a compaction at a moment and a size the agent or the person chooses when the automatic one is far away or switched off (in the month of real use the window was 1,000,000 tokens and the automatic compaction never ran); the wake-up, without which a compaction between two turns leaves the session waiting for someone to type; and the limits.

## 3. Does a heads-up line make the agent act?

From the same runs: with the three lines and no instruction, Haiku asked for a compaction after 1 of the 15 last lines. With the one standing sentence it asked after 15 of 15, and on the long job 39 of 40 compactions were the agent's own (all eight of a run in four of the five runs). On Sonnet with the sentence, 14 of 14. The lines tell and do not instruct, by design; whether the agent acts on them is decided by the project's own instructions.

One limit showed in the first trial: with the last line at its default of 90 percent, a session whose single steps are larger than a tenth of the window passes from the line to its own automatic compaction in one step, and the request that follows is refused as too soon. `lastCall` is a setting.

## What these runs do not cover

- More than one compaction for the two texts. The first test compacts once; the long job compacts many times but does not compare texts.
- The models of real use, and real coding work. The job is small and made up and ran on Haiku and Sonnet. Real use ran on larger models and on real work, with nothing to compare against.
