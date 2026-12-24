@AGENTS.md

## Claude Code Specific
- The add-on is a Claude Code mod (a plugin with a hooks module). Load the `plugin-authoring` skill before changing `plugins/adacompact/hooks/`: it names this build's type file and reference.
- Files are the source of truth: a rule that matters goes into `AGENTS.md`, the decision log or the gotcha log. Claude Code's auto-memory is a convenience cache, never the place a rule lives.
