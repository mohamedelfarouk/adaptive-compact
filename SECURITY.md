# Security

## What this add-on can do

`adacompact` runs inside the agent program, with that program's rights. It uses a small part of them:

- it reads how full the conversation is and how much of the account's usage limits is used;
- it calls the agent program's own compaction, and nothing else that changes the conversation's history;
- it submits one message after a compaction it ran (and, where the person turned that option on, one after a usage limit has reset), under its own name, never as the person's words;
- it adds a short line to the end of the conversation at most three times between two compactions;
- it keeps one small record with the conversation (the request in hand, times, counts, a journal of 40 lines).

It opens no network connection, reads and writes no file of the project, and starts no program. In a headless
session it submits Claude Code's own `/compact` command to the session, because the direct call is refused there. The Codex driver
(`adapters/codex/`) starts one program, `codex app-server`, and keeps its record in a folder you name.

The texts the agent passes (`keep`, `note`) are the agent's own words. The note is given back to the same agent
after the compaction, framed as coming from the tool. Whatever the agent could be talked into writing there, it
could also have written to a file: the add-on gives it no new right.

Its own tool is allowed without a permission prompt, because it changes nothing outside the conversation and its
limits are the person's settings. To switch requests off, set `requests` to off; the tool then only reads usage.

## Reporting a problem

Please use the repository's private vulnerability reporting (the "Security" tab on GitHub, "Report a
vulnerability"). You will get an answer there. Please do not open a public issue for something that could harm
other users before it is fixed.
