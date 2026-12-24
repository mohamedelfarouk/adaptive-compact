# The protocol

*The rules of Adaptive Compaction, with no agent program named in them. The core (`plugins/adacompact/core/`) is these rules as code, and every rule below has a test. An adapter for one agent program may add nothing to them and take nothing away.*

## The words

| Word | Meaning |
| --- | --- |
| host | the agent program: Claude Code, Codex |
| agent | the model at work in the main conversation |
| person | whoever types to the agent, or the program that drives a session with nobody at the keyboard |
| compaction | the host's own operation that replaces the conversation by a summary |
| ceiling | the size at which the host compacts by itself; where that is switched off, the model's window |
| request | the agent asking for a compaction at a stopping point of its own |
| keep | an optional short text: what the summary must keep |
| note | an optional short text that is given back to the agent after the compaction |
| wake-up | the message the tool submits after the compaction so that the agent goes on |
| heads-up | a line that tells the agent how full the context is |

## Who decides what

- **The agent decides the moment.** The tool never compacts because a size was reached. (One exception exists, the net, and it is off unless the person turns it on.)
- **The person decides the limits.** They are settings. Nothing the agent sends can change one.
- **A person's message always wins.** A request that has not started is dropped the moment a person's message arrives, and the agent is told. A wake-up is never submitted on top of a person's message.
- **The host does the compaction.** The tool calls the host's own compaction and adds the agent's `keep` text to it. It writes no summary itself.
- **The truth is told.** After every request the agent is told what happened: it ran, it did not run and why, or the tool cannot know.

## The request

The agent calls one tool with one of three actions.

| Action | What it does |
| --- | --- |
| `usage` | reads the context (tokens, percent of the ceiling, percent of the window), the usage limits where the host has them, and what the tool has done so far |
| `request` | asks for a compaction. Optional `keep` (at most 12,000 characters), optional `note` (at most 5,000), optional `force` |
| `cancel` | drops a request that has not started |

A request is refused, with the reason and what to do next, when:

1. the caller is not the main conversation;
2. requests are switched off in the person's settings;
3. `keep` or `note` is over its cap (the cap and the length given are named), or a field is not known;
4. `keep` is given on a host whose compaction takes no text: the agent is told to put what must survive in the `note`, which is given back word for word;
5. a compaction is already on its way;
6. the tool is closed after too many failures (rule L3);
7. the rate limit says no (rules L1 and L2);
8. it is not worth it (rules W1 and W2), unless `force` is given and the person allows it;
9. the tool does not know the running turn (it was loaded in the middle of it).

A second request in the same turn replaces the first.

## The limits (the person's settings, with their defaults)

| Rule | Setting | Default | Meaning |
| --- | --- | --- | --- |
| L1 | `maxPerHour` | 3 | compactions by this tool in any 60 minutes |
| L2 | `minGapMinutes` | 10 | least time since the last compaction of any kind |
| L3 | `maxFailuresInARow` | 3 | after that many requests in a row that did not run, the tool is closed for `coolDownMinutes` (60), or until any compaction of the session succeeds |
| W1 | `minPercent` | 20 | least fill, in percent of the ceiling |
| W2 | `minSavingTokens` | 40,000 | least gain: the size now, less the size at the first reading after the last compaction (a reading counts the system prompt and the tools, which a host's own "after" figure may leave out) |
| | `allowForce` | on | whether `force` may skip W1 and W2. It never skips L1 to L3 |
| | `keepMaxChars`, `noteMaxChars` | 12,000 and 5,000 | the caps of the two texts: bounds against a runaway text, not lengths to aim for |

There is no count for the life of a session. A refusal by L1 or L2 says in how many minutes to ask again. What each default rests on is in `docs/DEFAULTS.md`.

## When a request runs

1. The agent asks during a turn. Where the host can end a turn from a tool's answer, the turn ends there; elsewhere the agent is told to end it.
2. The request starts only if that turn **ended with an answer**. A turn that was interrupted or that failed drops it.
3. The tool then waits `settleSeconds` (2).
   - A person's message in that time: the request is dropped and the agent is told in the conversation.
   - A turn that is not a person's (a background task reporting): the request stays and runs when that turn ends with an answer. After 5 such turns it is dropped and the agent is told.
4. If the host is busy, the tool checks again every 3 seconds, 5 times at most, then reports that the request did not run. It starts no compaction while the host is busy.
5. If the host compacted the conversation by itself after the agent asked, the tool does not compact a second time. The agent is woken and told so.
6. The tool calls the host's compaction once, with `keep` when given. A compaction that fails is not tried again: a failed compaction may already have cost a request of the size of the whole conversation.

## The wake-up

After the compaction the tool submits one message so the agent goes on:

- a first line with the outcome and the sizes before and after ("has run", or "did NOT run" with the reason);
- a fixed second line: the message comes from the tool, not from the user; carry on from where you stopped; if nothing is left to do, say so and stop;
- the agent's `note`, when one was given.

It is never submitted as the person's words. If a person's message arrived while the host was compacting, nothing is submitted: the same text is added to the conversation instead, so the agent reads it with the person's message. If the host refuses the message, it is kept and given to the agent at the start of its next turn, and one line on the screen says so. If the message is lost with the host idle, it is submitted once more, after `wakeCheckSeconds` (30).

## The heads-up

The tool tells; it does not act. In each cycle (from one compaction to the next) the agent gets at most three lines, each once:

| Mark | Setting | Default | The line |
| --- | --- | --- | --- |
| low | `rangeLow` | 40 percent of the ceiling | the fill; nothing needs doing; a compaction may be asked for at a stopping point |
| high | `rangeHigh` | 60 | the fill; if a stopping point is near, it is a reasonable moment |
| last | `lastCall` | 90 | the fill; the host will soon compact by itself, at a moment it does not choose |

The words are fixed (`core/texts.ts`) and state the numbers. They tell and do not instruct: whether the agent acts on a line is left to the agent and to the standing instructions of its project (the measurements in `docs/evidence/measurements.md` show how much that matters). A line is not said while a compaction would gain less than `minSavingTokens`. The first two lines invite a request, so they also wait while a request would be refused (too soon after a compaction, the hour full, the tool closed): the tool never invites what it would turn down. The last line is said all the same, in words that invite nothing, because the host's own compaction is near and the agent can still write its state down. When several marks are passed at once, only the highest is said. The line is added to the end of the conversation, so nothing already sent to the model changes. `headsUp` (on) switches the lines off.

## The net (off)

With `net` on and the context above `netPercent` (80) when a turn ends with an answer and no request waits, the tool compacts with the host's default summary. It does not wake the agent: nobody asked it to go on. The limits L1 to L3 apply. A person's message in the settle time drops it.

## After a usage limit (off)

With `resumeAfterLimit` on: when a turn ends on an error while a usage limit of the account is full and its reset time is known and at most `resumeMaxWaitHours` (6) away, the tool waits until the reset plus `resumeDelaySeconds` (90) and submits one line: the limit has reset, carry on from where you stopped. Any turn that begins before then, a person's or not, cancels it. At most `resumeMaxPerDay` (5) in 24 hours.

## What the tool remembers

One plain record (`State` in `core/types.ts`), kept by the host with the conversation, so that a reload or a restart loses nothing: the request in hand, the times of the last compactions, the failures in a row, the marks already said, the size right after the last compaction, and a journal of the last 40 events. After a restart, a request older than 10 minutes is dropped without a wake-up. If the tool was reloaded while the host was compacting, the agent is woken and told that the outcome is not known to the tool.

## What an adapter must give

| The core needs | Claude Code (`plugins/adacompact/hooks/`) | Codex (`adapters/codex/`: the plugin, and the driver for scripts) |
| --- | --- | --- |
| the context's size and the ceiling | `$.session.usage`; the ceiling is read again before each answer of the tool and at least once a minute, because Claude Code settles it some seconds into a session | `thread/tokenUsage/updated`; the ceiling is the model's window, the server does not say where it compacts by itself. The plugin joins a session that is already running, so it takes the first size from the end of the session's own record on disk |
| the start and the end of each main turn, with how it ended | `turn.start`, `turn.complete` | `turn/started`, `turn/completed`; a compaction runs there as a turn of its own, which is kept away from the core |
| who sent a message (a person, or not) | `prompt.submit` with its origin | the plugin puts a mark on the message it submits and finds it again on the message as every client of the session sees it: a message without the mark is a person's. The driver sends the person's messages itself, so it knows |
| a way to compact, with instructions | `$.session.compact`; in a headless session Claude Code refuses that call and the adapter runs the `/compact` command | `thread/compact/start`, which takes no instructions: `takesKeep` is false and a request with `keep` is refused |
| a way to submit a message that starts a turn | `$.prompt.submit` | `turn/start` |
| a way to add a line the agent reads | `$.session.append` | `thread/inject_items`, in the developer's role |
| a way to end the turn with the tool's answer | the answer carries `isEnd` | none: `endsTurn` is false and the answer tells the agent to end its turn |
| a timer and a clock | `$.clock` | its own |
| a place for the record | `$.state`, kept with the transcript | one file a session: in `~/.adacompact/codex/` for the plugin, in the folder the person names for the driver |

A host that lacks one of these says so in its adapter's page, and the rule that needs it is switched off there, never worked around.

Two things an adapter cannot change are said here once. A session that ends when its turn ends (a one-shot `claude -p "..."`) has nothing after a request: the tool needs a session that stays open. And a message the host has already queued goes before the wake-up: if the report of a background job arrives while the host is compacting, it starts the next turn and the wake-up follows that turn. This is why the tool's description tells the agent to ask only when nothing is running in the background.
