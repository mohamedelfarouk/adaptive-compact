# The defaults, and what each one rests on

*Every setting of Adaptive Compaction has a default. This page says, for each, what it is for, what it rests on, and what other values would have done on the same data. Where no measurement of ours can decide a value, the page says so and gives the range inside which our data cannot tell values apart.*

## What the numbers come from

**Real use.** Three Claude Code sessions of one person, on one machine, from 28 November to 24 December 2026: two long-running sessions on version 0.1, and the session in which version 0.2.0 was built. In them the agent asked for a compaction 59 times. 55 requests were taken and 53 compactions ran (two requests were replaced by a second one in the same turn); 4 were refused by version 0.1's own rules. All 53 were followed by a wake-up and by a reply. The figures are in `bench/results-2026-12-24/live/real-use.json`, made by `bench/lib/realuse.py`, which reads times, sizes and the tool's own answers and no text of a conversation. The session records themselves are private and are not in this repository.

**The tests.** 210 requests by Claude Haiku 5.5 and Claude Sonnet 5.6 in throwaway sessions (`docs/evidence/measurements.md`, counted by `bench/lib/asked.py`).

**What this evidence is not.** It is one person's work, on a model with a window of 1,000,000 tokens and a ceiling of 967,000 (the size at which the session compacts by itself), in Claude Code. Where the page says "at the default ceiling", it reads the same real sizes against Claude Code's default of 367,000; nothing was run at that ceiling for a month. It holds no use on Codex: the one real Codex conversation that was compacted came after the count (`docs/evidence/real-use.md`).

## The rule for a limit

A limit is set at **the tightest round value that would have refused nothing that worked in real use**. A tighter value is refuted by the data: it would have stopped a compaction that ran and was followed by work. A looser value has no evidence of need behind it. The rule itself is a choice; the values that follow from it are not.

Each default below carries one of three grounds:

- **measured**: real use or a test decides the value;
- **derived**: it follows from another default, or from a fact of the host, by arithmetic;
- **chosen**: our data cannot decide it. The page gives the bounds the data does set and what would change the choice.

## All of them at a glance

| Setting | Default | Ground | In one line |
| --- | --- | --- | --- |
| `maxPerHour` | 3 | measured | the smallest cap that refuses none of the 53 real compactions; 2 would have refused 2 |
| `minGapMinutes` | 10 | chosen inside measured bounds | longer than a request takes to come back (203 seconds or less, nine times in ten), shorter than the soonest real request (15 minutes) |
| `maxFailuresInARow`, `coolDownMinutes` | 3, 60 | derived | failures get the same budget as successes: three, and the same hour |
| `minPercent` | 20 | measured | the round value under the earliest real request, which came at 24 percent |
| `minSavingTokens` | 40,000 | chosen inside measured bounds | about what a compaction leaves behind; any value under 150,805 refuses nothing real |
| `allowForce` | on | measured | used in 2 of the 59 real requests; it never skips the three limits above |
| `keepMaxChars` | 12,000 | measured | the round value over the longest keep text of real use (11,919) |
| `noteMaxChars` | 5,000 | measured | the round value over the longest note of real use (4,694) |
| `headsUp` | on | measured | without lines the agent read the context itself 276 times for 53 compactions |
| `rangeLow`, `rangeHigh`, `lastCall` | 40, 60, 90 | chosen, then checked | a rule of thumb; real use put 16, 14 and 23 compactions into the three bands and none above 90 |
| `settleSeconds` | 2 | chosen inside measured bounds | queued reports arrive within 0.1 s of a turn's end; a person never typed sooner than 8.19 s after one |
| `net`, `netPercent` | off, 80 | decision; measured | nine real compactions in ten came before 79.1 percent |
| `resumeAfterLimit` | off | decision | a person turns it on |
| `resumeMaxPerDay` | 5 | derived | a day holds at most five windows of five hours |
| `resumeMaxWaitHours` | 6 | derived, with a chosen hour of margin | the five-hour limit resets at most five hours after a stop |
| `resumeDelaySeconds` | 90 | chosen | nothing to measure it with yet |
| `requests` | on | the product | off leaves the lines and the usage reading |

Five more values are fixed in the code and are not settings: looking again at a busy host every 3 seconds, 5 times; one more wake-up after 30 seconds; dropping a request after 5 turns that began before it could start; dropping a request older than 10 minutes after a restart; a journal of 40 lines. They are in the section "The timings".

## How many, and how often

**`maxPerHour` = 3 (measured).** The cap bounds what a loop can cost. Each compaction is one request of the size of the whole conversation plus the summary, and took a median of 140 seconds (85 to 675). In real use the agent's compactions inside any 60 minutes were a first one 39 times, a second 11 times, a third 3 times, and never a fourth. Replayed over the real sequence, a cap of 2 would have refused 2 of the 53 compactions and a cap of 3 none; 4 and 6 behave as 3 does. So 3 is the smallest cap that refuses nothing that happened.

At the default ceiling the same work would have filled the room faster: from a compaction to 367,000 tokens took a median of 31.2 working minutes, a quarter of the cycles under 21.6 and a tenth under 14.6. Two to three compactions an hour is what that needs too. In the fastest cycles the cap would leave a compaction to the host, which still compacts by itself. A person can raise the cap to 12.

**`minGapMinutes` = 10 (chosen inside measured bounds; it was 20).** A request made straight after a compaction of any kind is refused, with `force` or without: nothing can have piled up yet, and the summary would be a summary of a summary.

- From below: it must be longer than a request takes to come back. From a request to its wake-up took a median of 155 seconds, and 203 seconds or less in nine cases of ten.
- From above: the soonest real request came 15.0 minutes after the previous compaction. Replayed, a gap of 15 minutes or less refuses none of the 53; 20 refuses 1; 25 refuses 4; 30 refuses 7. Version 0.1 had a gap of 20 minutes that `force` could skip, and in that month it refused two more requests, made 18 and 20 minutes after a compaction.
- At the default ceiling: after a compaction the context would have been back at the last mark, 90 percent, within 20 working minutes in 22 of 63 cycles, within 15 in 12, and within 10 in 3. A gap of 20 minutes would have stood in the way of a third of them.

Between about 4 and 15 minutes real use cannot tell one value from another. 10 is the round value inside that range. What would change it: a real request refused at 10 minutes that the person wanted, or a loop that 10 minutes did not stop.

**`maxFailuresInARow` = 3 and `coolDownMinutes` = 60 (derived).** A compaction that fails may already have cost a request of the size of the whole conversation, so failures get the budget that successes have: three, and the same hour. None of the 53 real compactions failed, so this rule has never fired in real use. It is covered by the core's tests only.

**No count for the life of a session.** Version 0.1 allowed 8 compactions in a session. In real use that limit refused a request in a session that went on to 39 compactions. A session that runs for weeks needs a rate, not a count.

## When a request is worth it

Two checks call a request "not worth it yet". The agent may skip them with `force`; it can never skip the limits above.

**`minPercent` = 20 (measured).** The earliest real request came with the context at 24 percent of the ceiling (233,647 of 967,000 tokens), and the earliest compaction ran at 25.0 percent. 20 is the round value under that. Version 0.1 had the same check, and in a month it never refused a request. With a ceiling of 367,000 it stands at 73,400 tokens, which is less than the context holds right after a compaction in these sessions, so there it never refuses and the next check does the work.

**`minSavingTokens` = 40,000 (chosen inside measured bounds).** A request is refused while the context is less than this much larger than at the first reading after the last compaction. That first reading counts the system prompt and the tools, which the host's own "after" figure leaves out: in real use the first request after a compaction was at 78,800 to 107,097 tokens where the host's figure said 22,298 to 43,035.

- From above: the smallest gain at a real request was 150,805 tokens. Any value under that refuses none of them.
- The anchor: what a compaction leaves of the conversation, by the host's count, was 22,298 to 43,035 tokens (median 27,132). The check asks for about that much new material before the tool compacts again, so that it is not summarizing its own summary. 40,000 is the round figure for it.

Nothing in our data tests this value from below: the check never fired in real use.

**`allowForce` = on (measured).** 2 of the 59 real requests used `force`. One of them came 15.0 minutes after a compaction and ran well. A person who wants no exception switches it off.

## The two texts

**`keepMaxChars` = 12,000 and `noteMaxChars` = 5,000 (measured; they were 1,500 and 1,000).** A cap is a bound against a runaway text. It is not a length to aim for.

- Real use: the keep text had a median of 4,450 characters and the longest was 11,919. The note had a median of 1,969 and the longest was 4,694. The first caps would have refused 45 and 43 of the 55 requests that were taken.
- The tests, run with the first caps written in the tool's description: 27 of 149 keep texts and 5 of 146 notes still came out over a cap and were refused. 32 of 210 requests cost the agent an extra step for nothing.
- The new caps are the round values over the longest text that worked in real use. The host's own calls carried those lengths there, and one headless session carried 11,603 and 4,812 characters from the request to the wake-up (`node bench/smoke.mjs long`).
- At four characters a token, the longest texts allowed come to about 4,250 tokens together, against 78,800 or more in the context right after a compaction.

Both texts stay optional. In the first test of `docs/evidence/measurements.md` the agent carried on without either, and the codes that had been said in the conversation survived every time. Whether a long text does more than a short one, our data does not say: real use had long ones and worked, the tests had short ones or none and worked.

## The heads-up lines

**`headsUp` = on (measured).** Version 0.1 had no lines, and in real use the agent read the context itself 276 times for 53 compactions, about five readings for each. A line tells it the same thing at three moments and costs a sentence. In the tests the lines changed nothing by themselves: the agent asked after 1 of 15 last lines, and after all 15 once its instructions said to (`docs/evidence/measurements.md`, the third question).

**`rangeLow` = 40, `rangeHigh` = 60, `lastCall` = 90 (chosen, then checked against real use).** "Compact somewhere between 40 and 60 percent" is a rule of thumb of practitioners. We found no paper that measures it. A month of real use put the agents' own compactions here, in percent of the ceiling (48 of the 53 ran with version 0.1, which told the agent no line at all; the 5 with version 0.2.0, whose lines were on, fell between 24 and 50 percent): a quarter before 38.7, half before 52.2, three quarters before 67.9, the last at 89.9. Counted by the marks: 16 at or under 40 percent, 14 between 40 and 60, 23 between 60 and 90, none above 90.

For the last mark there is one more measurement. The tenth of the ceiling above it has to hold one more step of work. Of 7,768 real steps from one request to the next, 17 added more than a tenth of the default ceiling (36,700 tokens) and none more than a tenth of the ceiling in force (96,700).

What this does not show: that these marks are better than others. The tests found the work came out the same with the lines and without them, and real use ran at one ceiling.

**A line that invites a request waits while a request would be refused (a rule this study added).** At the default ceiling the context would have passed the first mark a median of 2.8 working minutes after a compaction. The tool as first built would have said "you may ask" there and then refused the request as too soon. Now the first two lines wait until a request would be taken. The last line is said all the same, in words that invite nothing, because the host's own compaction is near and the agent can still write its state down.

## The timings

**`settleSeconds` = 2 (chosen inside measured bounds).** After the asking turn ends, the tool waits before it starts the compaction, so that whatever was already on its way into the session gets in first. A person's message then drops the request; a background task's report makes it wait for that turn. In real use a waiting report arrived within 0.1 second of a turn's end (33 of 113 reports, and 38 within 2 seconds). The soonest message a person typed after a turn came 8.19 seconds later, over 697 turn ends, and none came in under 5 seconds. Any wait between 0.1 and 8 seconds separates the two; 2 seconds is inside that range.

**The fixed values (chosen).** None of these could be decided by our data, and the first two were never needed in real use.

| Value | What it does | What real use showed |
| --- | --- | --- |
| 3 seconds, 5 times | looking again while the host is busy, then giving up and saying so | all 53 compactions started at the first look |
| 30 seconds | one more wake-up if no turn began after the first | none of the 53 wake-ups was lost; the first reply came a median of 4.25 seconds after the wake-up, 75 at most |
| 5 turns | a request waits through turns that are not a person's, then is dropped | two wake-ups of 53 came late (361 and 1,108 seconds), each behind one queued report |
| 10 minutes | after a restart, an older request is dropped with no wake-up | from a request to its wake-up took 203 seconds or less nine times in ten; twice it took more than ten minutes (682 and 1,249 seconds) |
| 40 lines | the tool's own journal | not measured |

## What is off unless a person turns it on

**`net` = off, `netPercent` = 80.** Off by the owner's decision: the tool tells and does not act (`docs/decision-log.md`, DEC-006). The mark, for a person who turns it on, sits where nine real compactions in ten had already happened (79.1 percent). The net was never used in real use.

**`resumeAfterLimit` = off.** Off by decision (DEC-008). Its three numbers:

- `resumeMaxPerDay` = 5 (derived): a usage window of five hours can end at most five times in 24 hours, so more than five wake-ups in a day cannot be right.
- `resumeMaxWaitHours` = 6 (derived, with a chosen margin): the five-hour limit resets at most five hours after a stop; six covers a reset that is reported a little late. It leaves out the weekly limit on purpose: its reset can be days away.
- `resumeDelaySeconds` = 90 (chosen): how long after the reported reset the line is sent. We have nothing to measure it with: the option has not yet met a real stop.

What real use does show is the need: in the two long sessions, after two of the three stops by the five-hour limit the session stood still for about 9 and 11 hours past the reset, until the person typed (`docs/evidence/real-use.md`).

## The choices that are not numbers

| Choice | What it rests on |
| --- | --- |
| The agent decides the moment; the tool tells and never compacts because a size was reached | the owner's decision (DEC-006). In the tests a line alone made the agent ask once in 15 |
| The turn ends at the request, where the host can do that | version 0.1 told the agent to end its turn; in 2 of 55 taken requests it went on and asked a second time in the same turn |
| The agent is woken after the compaction | all 53 real compactions were followed by a wake-up and a reply. After it the agent made a median of 59 requests over a median of 25.1 minutes before a person typed or the next compaction; 43 of the 53 were followed by ten requests or more |
| A person's message always wins | a decision, not a measurement. When the agent asked, a person had last typed a median of 35.1 minutes before; 27 times of 53 more than 30 minutes, 11 times more than two hours. The tool mostly works while nobody is there; the rule is for when somebody is |
| A failed compaction is not tried again | it may already have cost a request of the size of the whole conversation. None failed in real use |
| The wake-up says it comes from the tool | so that the agent never takes it for the person's word. The first version did the same |

## What this study changed

Three things in version 0.2.0 as it was first built, on 24 December 2026:

1. The caps on the two texts went from 1,500 and 1,000 characters to 12,000 and 5,000.
2. The gap after a compaction went from 20 minutes to 10.
3. A line that invites a request now waits while a request would be refused.

Every other default was left as it was, with the ground written above.

## How to check a figure

```
python bench/lib/realuse.py --until 2026-12-24T13:45:00Z <the three session records>
python bench/lib/asked.py
```

The first needs the private records and so can be run by their owner only; its output is the file `bench/results-2026-12-24/live/real-use.json`. The second reads the kept test results in this repository.
