# Adaptive Compaction (`adacompact`)

An add-on for coding agents. The agent asks for a compaction of its own conversation at a stopping point it chooses, and is woken afterwards, so the work goes on with nobody at the keyboard.

It runs in Claude Code. A first driver for the Codex CLI is in `adapters/codex/`.

## Where it stands

Version 0.2.0, December 2026. It is not in any plugin directory yet.

The first version, one file, has been in daily use since the end of November 2026 in two long-running Claude Code sessions of mine. In four weeks the agents made 53 requests. 47 compactions ran, at a median of about 580,000 tokens; the other requests were refused by the tool's own rules or replaced by a later request in the same turn. All 47 wake-ups arrived, and the work went on each time. One wake-up came six minutes late, behind the report of a background helper that Claude Code had queued first; that can still happen (see the limits below).

Version 0.2.0 is that idea rebuilt for other people: the rules sit in a core that is tested without any agent, the limits are settings, and a person's message always comes first. What was tested, and what was not, is in [`docs/EVIDENCE.md`](docs/EVIDENCE.md).

## What it does

Claude Code compacts a conversation by itself when it reaches a certain size, wherever the work happens to be at that moment. A person can also type `/compact` at a better moment, but then nothing happens afterwards until somebody types again.

With this add-on the agent has one tool, `adacompact`:

| Action | What happens |
| --- | --- |
| `usage` | The agent reads how full the context is, and how much of the plan's usage limits is used. |
| `request` | The turn ends. Claude Code's own compaction runs. Then the add-on submits one message that wakes the agent, and the agent carries on. |
| `cancel` | A request that has not started is dropped. |

A request can carry two short texts, both optional. `keep` is added to the instructions of the summary: what it must keep. `note` is given back to the agent, word for word, in the wake-up message.

Up to three times between two compactions the add-on also tells the agent how full the context is (at 40, 60 and 90 percent of the size where Claude Code would compact by itself). These lines tell and do not act.

## Do you need it?

I measured that before writing this page, on a made-up job that can be scored by fixed strings (reading 40 or 96 daily log files and writing a report under three rules), on Claude Haiku 5.5 with a cross-check on Sonnet 5.6. The tables are in [`docs/EVIDENCE.md`](docs/EVIDENCE.md). In short:

- **It does not make the work more correct.** The report was right in every run, with Claude Code's automatic compaction and with the agent's own. If the automatic compaction at its default size suits your sessions, you do not need this add-on.
- **Compaction of either kind loses what nobody said would matter**, and saves money. Details that were only ever seen in tool results came back in 20 of 20 answers without compaction and in 0 to 5 of 20 with it. The same job cost about four times less with compaction.
- **An agent rarely asks by itself.** With the three lines and no instruction, Haiku asked in 1 of 15 cycles. With one standing sentence in the project's instructions (below) it asked in 15 of 15, and on a longer job 39 of 40 compactions were the agent's own, eight in a row in each run. Sonnet with the sentence: 14 of 14.
- **The agent's own compactions are not cheaper than the automatic ones at the same size.** Those runs cost about a tenth more and took 40 to 57 percent longer, because there were more compactions and each one ends a turn and starts a new one.
- **The two texts are optional for a reason.** What had been said in the conversation survived the compaction with no text at all, and a plain wake-up was enough for the agent to carry on in the middle of a task (30 of 30 on Haiku). A `keep` text helped for exact values the agent knew it would need: 27 of 30 right without it, 90 of 90 with it.

What the add-on is for, then:

- long sessions where the automatic compaction is far away or switched off (mine run with a window of 1,000,000 tokens), and you want the conversation compacted at a point where the state is written down, not at whatever point a size is reached;
- sessions that work with nobody at the keyboard: a compaction between two turns starts no new turn, so without the wake-up the session waits for someone to type;
- limits on all of this that are yours and that the agent cannot change.

## Install

At the prompt of a Claude Code session (2.1.354 or later):

```
/plugin install adacompact --marketplace mohamedelfarouk/adacompact
```

Or from a shell:

```
claude plugin install adacompact --marketplace mohamedelfarouk/adacompact
```

Answer `y` to add the marketplace and choose a scope. The settings can be left as they are.

For the agent to act on the last line, add one sentence to your project's instructions (`CLAUDE.md`). The sentence that was measured is quoted in `docs/EVIDENCE.md`; in general words it reads:

> When the adacompact tool tells you that the session will soon compact by itself, finish the step in hand, write your state down, then ask adacompact for a compaction, with what you hold in mind in "keep" and your next step in "note". You are woken afterwards and carry on.

`/adacompact` shows what the add-on is doing: the context, the settings in force and its journal.

## Settings

All settings are yours. Nothing the agent sends changes one.

| Setting | Default | Meaning |
| --- | --- | --- |
| `requests` | on | The agent may ask for a compaction. Off: it can only read usage. |
| `headsUp` | on | The agent is told when the context passes the three marks. |
| `rangeLow`, `rangeHigh`, `lastCall` | 40, 60, 90 | The three marks, in percent of the size where the session compacts by itself. |
| `maxPerHour` | 3 | Compactions the agent may cause in any 60 minutes. |
| `minGapMinutes` | 20 | Least time since the last compaction of any kind. |
| `minPercent` | 20 | A request under this fill is refused as too early. |
| `minSavingTokens` | 40,000 | A request that would free less than this is refused. |
| `allowForce` | on | The agent may skip the two checks above with `force`. It can never skip the limits. |
| `keepMaxChars`, `noteMaxChars` | 1,500 and 1,000 | The caps on the two texts. |
| `net` | off | A safety net: when a turn ends above `netPercent` and the agent never asked, compact with the default summary. |
| `netPercent` | 80 | The net's mark. |
| `resumeAfterLimit` | off | When a usage limit of your plan stops a turn: once the limit has reset, tell the agent to carry on. |

After three requests in a row that did not run, the tool closes for an hour.

## What it never does

- It never compacts because a size was reached, unless you turned the net on.
- It never starts a compaction over a person's message. A request that has not started is dropped when a person types, and the agent is told.
- It never speaks as the person. The wake-up says that it comes from the tool.
- It never writes the summary. The compaction is Claude Code's own.
- It never hides a failure. After every request the agent is told what happened.

## Limits you should know

- **One-shot headless runs.** `claude -p "..."` exits when its turn ends, so nothing can follow a request there. Sessions that stay open (the terminal, the desktop app, `claude -p` with stream-json input, the SDK) work. In headless sessions the compaction runs through the `/compact` command, because Claude Code refuses the add-on's direct call there.
- **Large single steps.** The last line comes at 90 percent. A session whose single steps are larger than a tenth of the window can pass from that line to the automatic compaction in one step. Lower `lastCall` for such work.
- **Background jobs.** A report that a background job sends while Claude Code is compacting is queued ahead of the wake-up. The agent is then woken by that report, and the wake-up with its note follows when that turn ends. The tool's description tells the agent to ask only when nothing runs in the background.
- **Only the main conversation** can ask. Subagents are refused.
- **The first seconds of a session.** Claude Code itself reports the model's whole window as its compaction point for the first seconds of a session, and the true point some seconds into the first turn. The add-on reads the point again before each answer of its tool and at every reading in the first two minutes, so its figures are right from then on.
- **A note can mislead.** In one of 16 Sonnet forks the agent took its own note for the whole state and overlooked what the summary still held. Write a note as a pointer to where the state is, not as the state.
- **`resumeAfterLimit`** is tested on a simulated clock only. It needs a real usage-limit stop to be seen live, and the session must still be open when the limit resets.
- **The tests** ran on Windows, on Haiku and Sonnet, on a small made-up job.

## Codex

`adapters/codex/` is a first driver for the Codex CLI on the same core. It is not an add-on inside the Codex screen. It is a small program that starts `codex app-server`, opens one thread, offers the `adacompact` tool in it and passes your messages on.

Codex's compaction takes no instructions, so there is no `keep` text there; the `note` carries what must survive. The driver has 17 tests against a scripted server and one live trial (Codex CLI 0.177.4, three short messages: the agent asked, the thread was compacted, the agent was woken and gave its note back word for word). Treat it as a starting point. See [`adapters/codex/README.md`](adapters/codex/README.md).

## What is in this repository

| Path | What it is |
| --- | --- |
| `docs/PROTOCOL.md` | The rules in words, with no agent program named in them. |
| `plugins/adacompact/core/` | The rules as code: a function from a state and an event to a new state and a list of effects. No clock, no agent program. |
| `plugins/adacompact/hooks/` | The Claude Code adapter, about 250 lines. |
| `adapters/codex/` | The Codex driver. |
| `test/` | The core's tests, and a script that plants faults in the core and checks that the tests catch each one. |
| `bench/` | The harness behind `docs/EVIDENCE.md`, and the raw results. |
| `legacy/0.1/` | The first version, as it ran for four weeks. |
| `prototype/` | The first core and its pilot test of 6 December 2026. |

`npm install` and `npm test` run the core's tests. `npm run check:plugin` runs Claude Code's own checker and test kit on the add-on.

## Earlier and related work

Letting an agent choose when to compact is not my idea, and this is not the only add-on that does it.

The idea was published as SelfCompact (Li et al., June 2026, [arXiv 2606.23525](https://arxiv.org/abs/2606.23525)) and measured on frontier models by CTXAgent (Busch et al., October 2026, [arXiv 2610.34425](https://arxiv.org/abs/2610.34425)), which found the gain to be cost at equal success. AutoCompact ([arXiv 2610.02163](https://arxiv.org/abs/2610.02163)) reports that an untrained model rarely calls such a tool by itself, which matches what I measured. HarnessTax ([arXiv 2612.05657](https://arxiv.org/abs/2612.05657)) found that compacting earlier by a fixed size hurt inside Claude Code.

Other Claude Code add-ons that let the model compact itself and carry on include [xuio/claude-self-compact](https://github.com/xuio/claude-self-compact), [lbzepoqo/compact-timing](https://github.com/lbzepoqo/compact-timing), [w21180239/compact-wise](https://github.com/w21180239/compact-wise) and [rezzminator/handoff-compaction](https://github.com/rezzminator/handoff-compaction). [kunchenguid/compact-adviser](https://github.com/kunchenguid/compact-adviser) advises on the moment and leaves the choice to the person. If one of them fits your work better, use it.

What this one brings is its defaults (a rate limit that is on, a person's message first, the truth after every request), a core that can be read and tested without any agent, and the measurements.

## Licence and credit

Apache License 2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE); a copy or a derived work must carry the notice. To cite it, see [`CITATION.cff`](CITATION.cff).

Written by Mohamed ElFarouk.
