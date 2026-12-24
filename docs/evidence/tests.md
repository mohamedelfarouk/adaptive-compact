# The tests, in full

*The figures behind the second part of [the evidence page](../EVIDENCE.md): each check with the command that runs it, the planted faults, what ran on Linux, and the install line.*

The core (`plugins/adacompact/core/`) is a function from a state and an event to a new state and a list of effects. It has no clock and knows no agent program, so every rule of [`../PROTOCOL.md`](../PROTOCOL.md) is tested directly.

## Every check and its command

| Check | Command | Result |
| --- | --- | --- |
| The tests of the core, of the Codex adapter, and of the shipped files | `npm test` | 223 tests pass: 127 for the core, 83 for the Codex adapter against stand-ins, 6 for the script that takes the account's figures out of kept results, 7 for the shipped plugin's files |
| Planted faults: each one removes or weakens one rule in the source, and the tests must then fail | `npm run mutations` | 83 of 83 caught (54 in the core, 29 in the Codex adapter) |
| Four tests walk 1,300 random sequences of events, 400 events each (300 in one), and check the safety rules after every step (never two compactions in hand, never a wake-up over a person's message, the limits never passed) | part of `npm test` (`test/core/walk.test.ts`) | passes |
| The Claude Code adapter in Claude Code's own test kit | `claude plugin test plugins/adacompact` | 9 tests pass |
| Claude Code's own checker | `claude plugin validate plugins/adacompact` | passes |
| The README's install line for Claude Code, from this folder and from GitHub, in a throwaway settings folder | `node scripts/check-install.mjs`, and the same with `mohamedelfarouk/adaptive-compact` after it | 6 of 6 checks both times: version 0.2.0 is installed and enabled, the installed copy equals `plugins/adacompact` file for file, and the checker and the kit pass on the installed copy. The run from GitHub is the one whose result is kept |

All of this ran on Windows 11. `npm run check:plugin` runs the checker, the kit and the adapter's type check. The type check needs the types that Claude Code writes into the plugin folder once an interactive session has loaded the add-on from there. In a fresh clone the script runs the first two and says that the third did not run.

## On Linux

The same checks ran on Ubuntu 24.04 with Node 22.4.0, from a fresh clone, on 24 December 2026.

| Check | Result on Linux |
| --- | --- |
| `npm test` | 223 tests pass |
| `npm run mutations` | 83 of 83 planted faults caught |
| `claude plugin validate` and `claude plugin test`, with Claude Code 2.1.357 | passes; 9 tests pass |
| `node scripts/check-install.mjs`, from the clone's folder | 6 of 6 checks |

The install result is `bench/results-2026-12-24/linux/claude-install.json`. No session with a model was run on Linux; what was run there on Codex is in [`codex.md`](codex.md).

## The install line, run from GitHub

The run from GitHub was made on 24 December 2026, after the first push, while the repository was still private: git was given the owner's login for the clone, and nothing else differs from what a stranger would run. Its result is `bench/results-2026-12-24/install/claude-install.json`. No session was started on that copy, because a throwaway settings folder has no login.

## The Codex adapter's tests

83 tests run the two roads against stand-ins of Codex (`adapters/codex/test/`): 45 for the plugin's tool server, 18 for the connection underneath it, 17 for the driver, and 3 that run the tool server as a program of its own (below). `npm run mutations` plants 29 faults in the Codex files and all 29 are caught.

Among them are the rules that bind the tool as a guest in a person's session: it never answers a question put to the person, it joins only a session the server already holds and a call came from, it refuses a call that names no session, and it lets go of a quiet session.

7 more tests (`scripts/package.test.mjs`) hold the shipped plugin together: the compiled files Codex runs equal a fresh build of the sources, the tool server starts as its own server file says, and the files of the two agent programs agree.

## The one part that differs between systems

The Codex tool starts Codex's proxy as a child process: on Windows through a shell, because Codex is a `.cmd` file there, elsewhere directly. Three tests run that road for real on the system the tests run on (`adapters/codex/test/process.test.ts`).

In them the tool server runs as a program of its own and starts a stand-in for the proxy, through paths with spaces in them. The stand-in (`standin.ts`) is the server's end of a WebSocket on its standard streams, with the scripted app server behind it.

The first test takes a session from the first reading to the wake-up. The other two show that a proxy that refuses, and a Codex program that is not there, come back as a sentence of the tool. All three pass on Windows and on Linux.

On Linux they found a fault that no run on Windows could show: a Codex program that was not found ended the tool server instead of being said in words. That is fixed, and so is the shell line on Windows, which had left a path with a space in it without quotes.

## The two options that are off by default

The net compacts when a turn ends above a mark and the agent never asked. The other option is one line that tells the agent to carry on after a usage limit has reset. Both are tested on a mocked clock only: the 20 tests of `test/core/optin.test.ts`, 13 for the line and 7 for the net.

No live check of this repository runs either option, and neither has been on in daily use. The line needs a real stop by a usage limit, and that Claude Code's usage reading says 100 percent at the moment of such a stop is assumed, not seen. What a real stop looks like, read from the month's records, is in [`real-use.md`](real-use.md). On Codex one report says the net compacted once at a test setting; it is in [`codex.md`](codex.md) and is not counted here.
