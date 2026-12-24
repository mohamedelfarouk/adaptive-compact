# Adaptive Compaction (`adacompact`)

An add-on for coding agents. The agent asks for a compaction of its own conversation at a stopping point it chooses, and is woken afterwards, so the work goes on with nobody at the keyboard.

It runs in Claude Code and in the Codex CLI.

## Where it stands

Version 0.2.0, December 2026. It is not in any plugin directory yet.

**In real use.** The first version, one file, has run since 28 November 2026 in two long Claude Code sessions of mine that do daily work. Up to 24 December, counting the session that built this version too, the agents compacted their own conversations 53 times. No compaction failed. Every wake-up arrived and was answered, and the agent then worked on for a median of 25 minutes before anybody typed or it compacted again. When the agent asked, a person had last typed a median of 35 minutes before, and in 11 cases more than two hours before. Two wake-ups came minutes late; the limits below say why.

**This version.** 0.2.0 is that idea rebuilt for other people: the limits are settings, your message always comes first, and it also runs in the Codex CLI. Its rules sit in a core that is tested without any agent program. Of the 53 compactions above, 48 ran with the first version and 5 with this one. This version has one day of real use: 14 compactions on 24 December, in the session that built it, in one of the two long sessions, and once in a Codex conversation.

What was checked, how, and what was not is in [`docs/EVIDENCE.md`](docs/EVIDENCE.md). What each default rests on is in [`docs/DEFAULTS.md`](docs/DEFAULTS.md).

## What it does

An agent program compacts a long conversation by itself when it reaches a certain size, wherever the work happens to be at that moment. A person can ask for a compaction at a better moment, but then nothing happens afterwards until somebody types again.

With this add-on the agent has one tool, `adacompact`:

| Action | What happens |
| --- | --- |
| `usage` | The agent reads how full the context is, and how much of your plan's usage limits is used. |
| `request` | The turn ends. The agent program's own compaction runs. Then the add-on sends one message that wakes the agent, and the agent carries on. |
| `cancel` | A request that has not started is dropped. |

A request can carry two short texts, both optional. `keep` is added to the instructions of the summary: what it must keep. `note` is given back to the agent, word for word, in the wake-up.

Up to three times between two compactions the add-on also tells the agent how full the context is: by default at 40, 60 and 90 percent of the size where the session would compact by itself. These lines tell and do not act. The third is the last call.

A wake-up looks like this, with the agent's own note at its end:

```
[adacompact] The compaction you asked for has run. Before: 409,084 tokens. After: 28,905 tokens.
This message comes from the adacompact tool, not from the user. Carry on from where you stopped. If nothing is left to do, say so in one line and stop.

Your note to yourself, written before the compaction:
State is in PLAN.md. Next: run the tests on Linux.
```

The compaction itself is the agent program's and takes its time: a median of 140 seconds in the sessions above.

## Do you need it?

If your sessions are short, or the automatic compaction at its default size suits them, you do not.

It is for long sessions that work with nobody at the keyboard. There the automatic compaction comes wherever the work happens to be, or not at all when the window is large. And a compaction that is started between two turns starts no new turn, so the session then waits for someone to type. With this add-on the agent compacts at a point where its state is written down, and is woken afterwards. That is how the sessions above ran for a month.

Tests on a small made-up job, with Claude Haiku and Sonnet, add four things worth knowing first ([`docs/evidence/measurements.md`](docs/evidence/measurements.md)):

- It did not make the work more correct. The result was right in every run, with the automatic compaction and with the agent's own.
- Compaction of either kind lost details that nobody had said would matter.
- The agent's own compactions cost a little more and took longer than automatic ones at the same size, because each one ends a turn and starts a new one.
- An agent rarely asked by itself. It asked every time once one standing sentence was in the project's instructions (under Install).

The two texts are optional because in those tests what had been said in the conversation survived a compaction with no text at all, and a plain wake-up was enough to carry on. In my own use the agents wrote both every time, so real use says nothing about doing without them.

## Install

**Claude Code** (2.1.354 or later), at the prompt of a session:

```
/plugin install adacompact --marketplace mohamedelfarouk/adaptive-compact
```

From a shell it is `claude plugin install adacompact --marketplace mohamedelfarouk/adaptive-compact`. A marketplace that has not been added yet is added first, in your user settings. `/adacompact` shows what the add-on is doing: the context, the settings in force and its journal.

**Codex CLI** (0.177 or later, with Node on your path):

```
codex plugin marketplace add mohamedelfarouk/adaptive-compact
codex plugin add adacompact@adacompact
```

A conversation that was open while you installed does not get the tool. Exit it, give Codex about a minute to unload it, and resume it (`codex resume <id>`). A new conversation has the tool at once.

**One sentence for your project's instructions** (`CLAUDE.md`, `AGENTS.md`). Without it agents seldom ask. In general words (the exact sentence that was measured is in `docs/evidence/measurements.md`):

> When the adacompact tool tells you that the session will soon compact by itself, finish the step in hand, write your state down, then ask adacompact for a compaction, with what you hold in mind in "keep" and your next step in "note". You are woken afterwards and carry on.

## Settings

All settings are yours. Nothing the agent sends changes one. In Claude Code they are the add-on's options (`pluginConfigs.adacompact.options` in your settings); in Codex they are a file, `~/.adacompact/settings.json`. Left unset, the defaults apply. To stop the agent from asking, turn `requests` off.

| Setting | Default | Meaning |
| --- | --- | --- |
| `requests` | on | The agent may ask for a compaction. Off: it can only read usage. |
| `headsUp` | on | The agent is told when the context passes the three marks. |
| `rangeLow`, `rangeHigh`, `lastCall` | 40, 60, 90 | The three marks, in percent of the size where the session compacts by itself. |
| `maxPerHour` | 3 | Compactions the agent may cause in any 60 minutes. |
| `minGapMinutes` | 10 | Least time since the last compaction of any kind. |
| `minPercent` | 20 | A request under this fill is refused as too early. |
| `minSavingTokens` | 40,000 | A request that would free less than this is refused. |
| `allowForce` | on | The agent may skip the two checks above with `force`. It can never skip the limits. |
| `keepMaxChars`, `noteMaxChars` | 12,000 and 5,000 | The caps on the two texts: bounds, not lengths to aim for. |
| `net` | off | A safety net: when a turn ends above `netPercent` and the agent never asked, compact with the default summary. |
| `netPercent` | 80 | The net's mark. |
| `resumeAfterLimit` | off | When a usage limit of your plan stops a turn: once the limit has reset, tell the agent to carry on. |

After three requests in a row that did not run, the tool closes for an hour. That and a few timings are in [`docs/DEFAULTS.md`](docs/DEFAULTS.md) with every default's ground; the Codex file takes them as settings too.

## What it does not do

- It does not compact because a size was reached, unless you turned the net on.
- It does not start a compaction over a person's message. A request that has not started is dropped when a person types, and the agent is told.
- The wake-up says that it comes from the tool. It is not written as the person's words.
- It writes no summary. The summary is the agent program's own.
- It does not hide a failure. After every request the agent is told what happened, also when the compaction did not run.

## Limits you should know

- **It needs a session that stays open.** `claude -p "..."` ends with its turn, so nothing can follow a request there, and a plain `codex exec` run is not on the server the tool can reach.
- **Background jobs.** A report that a background job sends while the conversation is being compacted is queued ahead of the wake-up. The agent is then woken by that report, and the wake-up with its note follows when that turn ends. Both late wake-ups in real use were this case, one with each version. The tool tells the agent to ask only when nothing runs in the background.
- **Large single steps.** The last call comes at 90 percent. A session whose single steps are larger than a tenth of the window can pass from it to the automatic compaction in one step. Lower `lastCall` for such work.
- **Only the main conversation** can ask. Helper agents are refused.
- **A note can mislead.** In one test run the agent trusted its own note over the summary and lost what the summary still held. Write a note that points to where the state is, not one that holds the state.
- **The first seconds of a Claude Code session.** Claude Code reports the true size at which it compacts only some seconds into a session's first turn. Until then the add-on's percentages are of the model's whole window.
- **Two options have not been seen live by a check of this repository.** `resumeAfterLimit` needs a real usage-limit stop, and the net has never been on in daily use. Both are tested on a simulated clock only.
- **Systems.** Every live session was on Windows 11. On Linux (Ubuntu 24.04) the tests pass, both programs install the add-on, and Codex starts its tool; no session with a model has been run there. macOS has not been tried.

## On Codex

The rules are the same. Three things differ. Codex's compaction takes no instructions, so there is no `keep` text and the `note` carries what must survive. The answer to a tool call cannot end a turn there, so the tool tells the agent to end it. And the tool is a small Node program that Codex starts: at the agent's first call it joins your session on Codex's own background server, as a second client beside your screen. It never answers a question Codex puts to you, and it lets go of a session that has been quiet for two minutes. It does not work in a temporary conversation: Codex keeps no record of one, so no second client can join it, and the tool says so.

It was run live on 24 December 2026, with Codex CLI 0.177.4 and 0.180.0. In throwaway sessions Codex installed the plugin from this repository and started its tool; the agent asked, the session was compacted a few seconds after the turn ended, and the agent was woken with its note; a message typed in between stopped the request; a question Codex put to the person was left to the person. The same evening it compacted a real conversation of mine, eleven days old, from Codex's own screen: asked at 46 percent of the window, compacted in 51 seconds, woken, and the agent went on with its note. What it has not had is daily use.

The details, and a small driver for scripts that run Codex with nobody at a screen, are in [`adapters/codex/README.md`](adapters/codex/README.md).

## What is in this repository

| Path | What it is |
| --- | --- |
| `docs/PROTOCOL.md` | The rules in words, with no agent program named in them. |
| `plugins/adacompact/core/` | The rules as code: a function from a state and an event to a new state and a list of effects. No clock, no agent program. |
| `plugins/adacompact/hooks/` | The Claude Code adapter: one file that wires the core to Claude Code's own calls. |
| `adapters/codex/` | The Codex adapter: the plugin's tool server and the driver, with their tests. |
| `plugins/adacompact/codex/dist/` | The Codex tool server as compiled files, which is what Codex runs. `npm run build:codex` makes them, and a test holds them to their sources. |
| `test/` | The core's tests, and a script that plants faults in the core and in the Codex adapter and checks that the tests catch each one. |
| `docs/EVIDENCE.md`, `docs/evidence/` | What was checked, on one page, and the full figures behind it. |
| `bench/` | The scripts behind the evidence, and the raw results. |
| `legacy/0.1/` | The first version, as it ran for a month, but for two sentences of its texts that were reworded (`docs/decision-log.md`, DEC-012). |
| `prototype/` | The first core and its pilot test of 6 December 2026. |

`npm install`, then `npm test`, runs the tests of the core, of the Codex adapter and of the shipped files. `npm run mutations` plants the faults. `npm run check:plugin` runs Claude Code's own checker and test kit on the add-on, and `node scripts/check-install.mjs` runs the install line above in a throwaway settings folder.

## Earlier and related work

Letting an agent choose when to compact is not my idea, and this is not the only add-on that does it.

The idea was published as SelfCompact (Li et al., June 2026, [arXiv 2606.23525](https://arxiv.org/abs/2606.23525)), "a scaffold that allows the model itself to decide when and how to compact". CTXAgent (Busch et al., October 2026, [arXiv 2610.34425](https://arxiv.org/abs/2610.34425)) measured it on frontier models; its abstract reports that with Claude Opus 5.5 a harness in which the model manages its own context "matches Claude Code on task success" at 34 to 49 percent lower cost. AutoCompact (Zhang et al., October 2026, [arXiv 2610.02163](https://arxiv.org/abs/2610.02163)) trains a model to make the decision and notes that its base model "rarely invoked compact() before the context limit, even when compaction rules were specified in the agent prompt", which matches what I measured. HarnessTax (Pan et al., December 2026, [arXiv 2612.05657](https://arxiv.org/abs/2612.05657)) reports that compacting Claude Code's context earlier made its benchmark runs take longer, and that aggressive compaction lowered the success rate.

Other Claude Code add-ons in which the model chooses the moment and the work goes on afterwards include [xuio/claude-self-compact](https://github.com/xuio/claude-self-compact), [lbzepoqo/compact-timing](https://github.com/lbzepoqo/compact-timing) and [w21180239/compact-wise](https://github.com/w21180239/compact-wise). In [rezzminator/handoff-compaction](https://github.com/rezzminator/handoff-compaction) the model writes a handoff that takes the place of the old conversation. [kunchenguid/compact-adviser](https://github.com/kunchenguid/compact-adviser) gives a hint that now is a good moment for `/compact` and, if you opt in, runs it for you. If one of them fits your work better, use it.

## Licence and credit

Apache License 2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE); a copy or a derived work must carry the notice. To cite it, see [`CITATION.cff`](CITATION.cff).

Written by Mohamed ElFarouk.
