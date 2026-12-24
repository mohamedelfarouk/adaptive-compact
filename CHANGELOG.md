# Changelog

## 0.2.0 (24 December 2026, not published)
The first version built for other people. The rules moved out of the one file into a core that knows no agent
program, with a protocol in words beside it (`docs/PROTOCOL.md`) and one thin adapter per agent program.

- **The call changed.** One tool, `adacompact`, with `action` `usage`, `request` or `cancel`. The two texts are now
  optional: `keep` (what the summary must keep, at most 12,000 characters) and `note` (given back to the agent
  afterwards, at most 5,000). The old field names `instructions` and `resume` are refused.
- **A taken request ends the turn by itself** on Claude Code. In 0.1 the agent had to end it, and twice in four
  weeks it did not.
- **Limits by the hour, none for the life of a session:** 3 an hour, 10 minutes after any compaction, closed for an
  hour after 3 requests in a row that did not run. 0.1 stopped at 8 a session.
- **A person's message always comes first.** A request that has not started is dropped when a person types, and the
  agent is told. A turn that is not a person's (a background task reporting) and begins before the compaction has
  started is waited out, up to five times.
- **The heads-up:** up to three short lines between two compactions tell the agent how full the context is. They
  tell and do not act, and a line that invites a request waits while a request would be refused.
- **Every default has its ground written down** (`docs/DEFAULTS.md`): what a month of real use and the tests say for
  it, and what other values would have done on the same data. Three values of the first build changed on that
  evidence: the two caps (they were 1,500 and 1,000 characters) and the gap (it was 20 minutes).
- **Two options that are off unless turned on:** a net that compacts above a hard mark when the agent never asked,
  and one line that tells the agent to carry on after a usage limit has reset.
- **Headless sessions** (`claude -p` with stream-json input, the SDK) are supported through the `/compact` command,
  because Claude Code refuses the add-on's direct compaction call there.
- **Where the session compacts by itself is read where it is used:** before each answer of the tool, at every
  reading in a session's first two minutes, and once a minute after that. Claude Code settles that point some seconds into a session.
- **A temporary Codex conversation is named as one.** Codex keeps no record of such a conversation and hands it
  to no second client. The tool said that the server could not be reached and to ask again later; it now says
  that it cannot follow this conversation. Found on 24 December 2026, when Codex itself was asked to test the
  plugin.
- **Codex.** The same plugin folder installs in the Codex CLI (`codex plugin add adacompact@adacompact`). There the
  tool is a small program that Codex starts; at the agent's first call it joins that session on Codex's background
  server as a second client and runs the same core. It never answers a question put to the person, and it lets go
  of a session that has been quiet for two minutes. Codex's compaction takes no instructions, so a request with
  `keep` is refused there and the `note` carries what must survive. A driver around `codex app-server` serves
  scripts (`adapters/codex/`).
- **Two systems.** The tests and the planted faults run on Windows and on Linux. Three tests start a stand-in for
  Codex's proxy as a real program on the system they run on. On Linux they found that a Codex program that is not
  on the path ended the tool; it now says so in a sentence. On Windows a path with a space in it is put in quotes
  for the shell. Every live session with a model was on Windows. On Linux both programs install the plugin, and
  Codex starts its tool in a new session.
- **The live checks** ran on Claude Haiku 5.5 and on Claude Opus 5.6, and `npm run check:plugin` runs in a fresh clone.
- **The install lines are checked by a script.** `node scripts/check-install.mjs` runs Claude Code's install line in a
  throwaway settings folder, from this folder or from GitHub, and the Codex install scenario takes its source the
  same way. Both passed from GitHub after the first push.
- **The evidence is one short page** (`docs/EVIDENCE.md`): a table that answers six questions, a small table for
  each part, and what was not checked. The full figures are behind it in `docs/evidence/`, one page a part.
- The kept raw results carry no figure of the account the tests ran on, in the events' fields or in the words of
  the tool's own usage reading (`bench/lib/scrub.mjs`).
- The settings are the person's (`userConfig`), 15 of them, checked when loaded.
- `/adacompact` shows what the add-on is doing: the context, the settings, the journal.
- The project's own repository. The history before 24 December 2026 was rebuilt from the saved files: the first
  version is one commit dated at its last save (28 November 2026), the core and the pilot test another
  (6 December 2026), the rename to `adacompact` a third (19 December 2026).

## 0.1.1 (19 December 2026, not published)
- The first version under its new name: the same code, `selfcompact` renamed to `adacompact`.

## 0.1.0 (28 November 2026, not published)
- One file. A tool the agent calls to ask for a compaction of its own conversation when its turn ends; the
  compaction; the agent's own note sent back as the next prompt. Limits: 8 in a session, 20 minutes apart, none
  under 20 percent full unless forced.
