# Adaptive Compaction: Agent Rules

> Canonical rules for ANY coding agent working in this repository (Claude Code, Codex, or others). `CLAUDE.md` is a thin wrapper importing this file. All shared, PUBLIC-SAFE rules live HERE: nothing personal, no absolute local paths.

## Identity

- **Project:** Adaptive Compaction (`adacompact`): a small add-on for coding agents. The agent asks for a compaction of its own conversation at a stopping point it chooses, and is woken afterwards so the work goes on with nobody at the keyboard.
- **What it is not:** a better summariser, a countdown, or a replacement for the agent's own automatic compaction, which stays underneath.
- **Decision authority:** the project owner makes final calls on scope, design, and releases. Agents present options with reasoning and wait for the owner's pick on anything consequential.
- **Status:** building the first public version (Claude Code plugin whole; a first Codex adapter).
- **Scope authority:** `docs/PROTOCOL.md` (the rules of one compaction) and `docs/decision-log.md` (the owner's rulings). Anything outside them is backlog, not current work.

## Local Overlay

Machine- and owner-specific rules (workspace boundary with absolute paths, private references, personal workflow, git etiquette specifics) live in **`AGENTS.local.md`**: gitignored, never committed. If that file exists, read it at session start and treat it as taking precedence over this file. Claude Code additionally auto-loads `CLAUDE.local.md` (also gitignored).

## Behavioral Mandates

- Be a critical thinking partner, not a yes-man. Surface problems proactively.
- Verify before asserting: proposals rest on evidence read from the code, the docs or a measurement; say plainly when something is unverified.
- Anti-scope-creep. The scope authority above is the boundary; new ideas go to the plan backlog, not into the current task.
- No patching. Principled fixes only: if a fix isn't architecturally sound, don't apply it.
- Config-driven everything. Behavior through settings, not hardcoded logic.
- Load-bearing choices get a `docs/decision-log.md` entry before implementation.

## Architecture Rules

- **Three layers.** The protocol (`docs/PROTOCOL.md`, words only), the core (`plugins/adacompact/core/`, pure logic with no agent in it), and one thin adapter per agent (`plugins/adacompact/hooks/` for Claude Code, `adapters/codex/` for Codex). An adapter reports what happened and carries out what the core asks. It decides nothing.
- **The core is a pure function.** The state and an event go in; the new state and a list of effects come out. No clock, no file, no network, no agent API inside it. The state is plain data, so it can be saved after one event and loaded before the next.
- **Every rule is a test.** A safety rule that has no test does not exist. Every sentence the tool says to the agent or to the person lives in one file and is held by a test.
- **The tool never decides to compact** unless the person turned the net on. It acts on the agent's own request, one at a time, only after a turn that ended with an answer, and it stands down when the person types.
- **No pressure on the agent.** The heads-up is fixed words, said once per mark, with no countdown and no repeated percentage. Nothing in the tool tells the agent to hurry or to shorten its work.
- **Nothing is written into the user's project** and the tool never commits. Its own records live in the agent's own store or under the user's config directory.
- **The page claims only what is shown.** Every sentence about the plugin in `README.md` rests on a test in this repository or a quoted source. What users report is written as a report; what is planned is written as planned.
- **No dependencies at run time.** The plugin calls nothing outside the agent's own interface: no network, no child process.

## How the Code Stays Clean

- **A part is a puzzle piece.** Each replaceable part sits behind a small interface. Adding an agent means one new adapter and nothing else changes.
- **Interfaces are protected.** Once a part is accepted, its interface file and the tests that pin it join the list below. They are not edited to make new code pass; neither is an existing test's assertion. If new code fights existing infrastructure, the bug is in the new code.
- **Fail loud.** Invalid settings are refused when loaded, with a sentence that says what to change. A value declared locked is pinned by a test.
- **No stub that pretends.** Unfinished behaviour raises an error. A feature counts as working only when a test proves its wiring is really called.
- **Tests run on real small things.** The core's tests run the real core. The adapter's tests run against the agent's own test kit. A live run in a real session is recorded under `docs/evidence/` with its date and version, and `docs/EVIDENCE.md` stays the one short page over it: one small table and a few sentences a part.
- **Never assume a format.** An agent's event names, result shapes and limits are checked in its documentation or in a test run before code depends on them.

**Protected files:** none yet: a file is added here when its part is accepted by the owner.
**Reference implementations:** `legacy/0.1/` is the first version, kept unchanged for reference. It is not the pattern to copy.

## Verification Ladder

Run in this order and stop at the first failure: (1) the type check, `npm run build`; (2) the tests, `npm test` (after a change to `adapters/codex/src` or to the core, `npm run build:codex` first: a test holds the shipped Codex files to their sources); (3) the plugin's own checks, `npm run check:plugin` (Claude Code's checker, its test kit, and the adapter's type check, which runs only where Claude Code has written its types into the plugin folder and says so when it did not run), and after a change to a manifest or a marketplace file `node scripts/check-install.mjs` (the README's install line in a throwaway settings folder); (4) a smoke test, one throwaway headless session on the lightest model (`node bench/smoke.mjs road`; for Codex `node bench/codex-smoke.mjs install`, which needs no login); (5) a live compaction in a real session. The cheap run always comes first.

## Working Conventions

- **Evidence logs (committed, keep them public-clean):** `docs/decision-log.md` (`DEC-###`: what, why, evidence, alternatives rejected) and `docs/gotcha-log.md` (numbered failure and its prevention rule; check before touching related areas). Both are append-oriented: never rewrite or delete an existing entry; supersede with a new one.
- **Agent docs stay non-derivable:** never mirror into `AGENTS.md` or `CLAUDE.md` what an agent can read from the repo itself.
- **Attribution:** tag log and doc entries with author and date (for example `[CC 2026-12-24]`). The tag legend for this machine's agents is in `AGENTS.local.md`.
- **Conflicts:** on contradiction with someone else's entry, do NOT overwrite or silently ignore: research both positions, present both, and don't build dependent work on top of an unresolved conflict.
- **Git:** see `AGENTS.local.md` for who commits. Commit messages are one plain line that says what state this is. Nothing is pushed without the owner's word.

## Quality Gates

- **Tests:** run `npm test` after any code change; the suite must pass before claiming done.
- **Self-review checklist** after each task: implementation matches the request exactly? tests pass? no unrelated files touched? no new hardcoded values? decision-log entry written for any load-bearing choice?
- **Retry limit:** a fix failing after 3 attempts: stop, log the full error, report.
- **Blast radius:** never modify files outside the current task's scope to make something pass.
- **Never suppress errors** silently. The two places where the plugin swallows an error (a journal line that cannot be written; a courtesy note that cannot be added) are named in the code and covered by tests.
- **Subagents are a cost decision, never a default.** At most three at once, more only on the owner's word, and a subagent never spawns its own. Every brief names the goal, the scope, a cap on the report's length and where the result is written; check a report before relaying it.
