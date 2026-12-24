# The live sessions in Claude Code, in full

*The figures behind the third part of [the evidence page](../EVIDENCE.md): what the script drives, what its checks cover, the two checks that failed at first, and what real sessions changed in the add-on. The live runs on Codex are in [`codex.md`](codex.md).*

## What was run

`node bench/smoke.mjs all` drives five throwaway Claude Code sessions through one stream each and checks what happened from the sessions' own events.

| Model | Checks passed | Raw events |
| --- | --- | --- |
| Claude Haiku 5.5 | 27 of 27 | `bench/results-2026-12-24/smoke/` |
| Claude Opus 5.6 (`BENCH_MODEL=opus`) | 27 of 27 | `bench/results-2026-12-24/smoke-opus/` |

All of it ran on Windows 11 with Claude Code 2.1.357, on 24 December 2026. No session with a model was run on Linux or macOS; what ran on Linux without one is in [`tests.md`](tests.md).

## What the checks cover

- The tool is listed and runs with no permission prompt.
- A taken request ends the turn by itself.
- The compaction runs.
- The wake-up starts a new turn by itself and the agent answers with its note.
- A refused request says why and what to do next.
- A person's message that arrives some hundredths of a second after the asking turn ended stops the request, and the agent is told.
- A heads-up line arrives when the context passes a mark.
- A keep text and a note close to their caps (11,600 and 4,800 characters) go the whole road.

## Two checks failed in the first run, and both were the script's faults

On Haiku the agent, asked to quote the line that told it its request had not run, retold it in its own words; the line was in the session's record. The script now reads the line there and takes the agent's own account of it.

On Opus the scenario with the long texts ended on the script's spending cap of 0.60 dollars a session, one event after the agent had answered with the word its note named. The cap for models other than Haiku is now 3 dollars.

The first runs' events are kept beside the others (`person.first.jsonl.gz`, `long.first.jsonl.gz`).

## What real sessions changed in the adapter

Three things were learned from real sessions and are now part of the adapter.

**Headless sessions.** Claude Code refuses an add-on's direct compaction call in a headless session (`claude -p`, the SDK) and names the road that works there, so the adapter runs the `/compact` command in that case.

**How often the context is read.** A timer of 20 seconds was too coarse to notice a fast model's context growing, so the context is read after each tool call.

**The first seconds of a session.** This was found by a probe under Claude Code's default settings; its output was not kept. In the first seconds of a session Claude Code reports the model's whole window as the point where it compacts by itself (967,000 tokens on a model with a window of 1,000,000). Some seconds into the first turn it reports the true one (367,000; in the long job of [the measurements](measurements.md) the automatic compaction did fire at about 365,000).

The adapter had read that point when the session started and at the end of each turn only. So in a session whose first turn is long, the marks were measured against the wrong size for that whole turn.

It now reads the point before every answer of its own tool, at every reading in a session's first two minutes, and once a minute after that. Two tests in the kit cover this, and the probe showed both figures inside one first turn of eight seconds. The measured runs set the point with a flag, and there the reading was right from the start.
