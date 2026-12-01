# Findings

Measured behaviour that boardwalk's code relies on. Each entry says what was
measured, how, on which versions, and when, so a reader can repeat it. Plan
section 10 lists what still has to be measured; issue #10 tracks the five
unknowns from plan section 8.

## The cost of a board build (issue #10, item 1)

Measured 2026-12-01. roost 0.15.0, tmux 3.6, Node 24.22.1, macOS 26.3 on an
Apple M4 Max. Claude Code 2.1.332 and 2.1.333 and codex-cli 0.171.0 in the
live panes.

**The machine was heavily loaded.** The load average was between 220 and 450
during every run (about 70 agents were working). Wall times below are higher
than on an idle machine. CPU time is the better floor: one `roost status
--json` at 69 panes used 0.66 to 0.87 s of user CPU (`/usr/bin/time -p`, three
runs), so even an idle machine will not bring it under 300 ms.

### Method

1. **Live server, read-only.** `node scripts/measure/board-build.mjs 10`. Ten
   builds. Each build runs `roost status --json`, one tmux `list-panes -a` on
   the socket status names (for the pane options), and a tail read of every
   transcript status lists, once one by one and once all at once. The tail
   read goes backwards in 256 KiB steps until it holds the last prompt a
   person typed. Nothing is written.
2. **Throwaway server.** `scripts/measure/board-build-throwaway.sh
   <roost>/bin/roost`. It starts a server under `mktemp -d`, adds panes that
   run a plain shell, and gives each one an identity (`roost identify`) and a
   badge (`roost state`). At 10, 30 and 60 panes it times five `roost status
   --json` calls, one `roost read --json` and one full `roost events` read.
   Run twice.
3. **Review state.** `git --no-optional-locks` and `gh` calls timed by hand,
   twice each, on one repository.
4. **Sessions outside roost.** `claude agents --json`, timed once, field names
   listed. No content printed.

### Results

Live server, 69 panes, 44 with a transcript (435 MB in all; median 2.3 MB,
largest 125 MB). Median and largest of ten builds, in ms:

| part | median | max |
|---|---|---|
| `roost status --json` | 1200 | 2043 |
| pane options, one tmux call for all panes | 24 | 132 |
| transcript tails, one by one | 1148 | 1740 |
| transcript tails, all at once | 677 | 929 |
| **a full build** (status + options + tails at once) | **1952** | **2784** |

The tail read to the last prompt: median 506 KiB, 90th percentile 1.3 MiB,
largest 8.9 MiB. 41 of 44 transcripts held a prompt within the 16 MiB cap.

Throwaway server, ms. The first `status` after new panes also gives each pane
its stable ID, so it is listed apart.

| panes | first `status` | next four `status` | one `read --json` | full `events` |
|---|---|---|---|---|
| 10 | 1516, 2523 | 279 to 483 | 533, 497 | 111, 152 |
| 30 | 3660, 3269 | 295 to 582 | 375, 381 | 158, 169 |
| 60 | 5304, 5651 | 678 to 1068 | 402, 444 | 194, 149 |

Review state, one repository, ms (each includes about 20 ms of timer start-up):

| call | times |
|---|---|
| `git --no-optional-locks diff --shortstat HEAD` | 73, 68 |
| `git --no-optional-locks rev-list --left-right --count @{u}...HEAD` | 86, 90 |
| `git --no-optional-locks status --porcelain=v2 --branch --untracked-files=no` | 94, 137 |
| `gh pr list --state open --json number,headRefName,statusCheckRollup` | 583, 671 |
| `gh pr view N --json number,state,statusCheckRollup` | 873, 828 |
| `gh pr list --state open --json number,headRefName,isDraft,statusCheckRollup --limit 100` (the call the spec uses) | 820 |

The live panes had 29 different directories. GitHub's GraphQL limit for the
account was 5000 points an hour. Around the last `gh pr list` above, the
`rateLimit.used` counter (`gh api graphql`) went from 300 to 302, which
counts that call and one `rateLimit` query: so 1 to 2 points a call.

`claude agents --json` (Claude Code 2.1.333): 628 ms, 43 sessions. Each has
`id`, `sessionId`, `cwd`, `kind` (`interactive` or `background`),
`startedAt`, and mostly `pid`, `name` and `status` (`idle` or `busy`). 40 of
the 43 matched a roost pane's `session_id`.

### What follows

- **A full build costs about 2 s at 70 panes, not 300 ms.** `status --json`
  alone is 0.7 to 1.2 s, and it grows with the pane count (about 10 ms a
  pane on this machine). Transcript tails add about 0.7 s cold.
- So the board must not rebuild on every change. It keeps one model in the
  server, applies each `roost events` line to the one card it names, and
  re-reads a transcript only when its size or time changes. The spec
  (`docs/airig/specs/2026-12-01-phase1-card-contract.md`, section 9) sets
  the cadence and the new targets.
- `roost read --json` costs about 0.4 s a call. It is never called once per
  pane per build; only once per finished turn, and only for a harness whose
  transcript the board does not read.
- `gh` is about 0.6 to 0.9 s and 1 to 2 GraphQL points a call. One
  `gh pr list` per repository, not one call per pane.
- A cheaper `status --json` is roost's to give. Until it is, the cadence
  above holds.

## Facts seen while measuring

Each was seen on the live server on 2026-12-01, on the versions above.

- **Claude Code's pane command is its version.** tmux reports the command of
  a pane running Claude Code as `2.1.332` or `2.1.333`, not `claude`. A
  board that finds agents by command name must allow for it. `harness` in
  `status --json` is the field to use.
- **A `codex exec` started from a Claude Code pane takes over that pane's
  identity** (roost#315). Two Claude Code panes read `harness: "codex"`, with
  the transcript of the codex run (its `session_meta` says `source: "exec"`).
  The child's `Stop` stamped the Claude pane `done` in the middle of the
  Claude turn; Claude's next hook stamped it `working` a second later, and
  the pane's `session_id` stayed the codex run's.
- **After a restore, a resumed Claude Code pane has an identity and no
  state.** 15 panes read `harness: "claude"`, a transcript, `was` set, and
  `state: null` with `since: null`, until their first hook. Three restored
  Copilot CLI panes read `harness: "copilot"`, `state: null`, no transcript.
- **A codex typed by hand is not identified.** One pane ran `codex` with
  `harness: null` and `state: null` (roost#297).

## What the test harness relies on (issue #3)

Measured 2026-12-01 while building `test/lib/`. macOS 26.3 with tmux 3.6,
and Ubuntu 24.04 in a container with tmux 3.4 and dash as `/bin/sh`
(`scripts/test-in-ubuntu`). Node 24.22.1 and 24.23.0, vitest 5.1.2,
Playwright 1.65.2 (Chromium 159), litro 0.18.0, roost 0.15.0 and 0.15.1.
Each fact is held in place by a test, named after it.

- **tmux names a pane after the leader of the terminal's foreground process
  group.** A fake agent started by `sh -c '...; node agent.mjs; ...'` shows
  as `sh` (`bash` on macOS, whose `/bin/sh` is bash) for its whole life,
  because a shell without job control keeps its children in its own group.
  With `set -m` first, the pane reads `node` while the agent runs and the
  shell's name once it exits: the died-agent shape the truth table's row 2
  reads. Same on both systems. (`test/integration/fake-agent.test.ts`, "a
  died agent".)
- **`roost state STATE --json` answers `recorded: true` only once the badge
  is on the pane.** The fake agent fails a step on `recorded: false`, so a
  test never waits on a badge that went nowhere.
- **vitest 5.1.2 writes an API token under the user's home on every run**
  (`~/Library/Application Support/vitest/.vitest-secret-token` on macOS,
  `$XDG_DATA_HOME/vitest/` elsewhere; `resolveApiToken`, with no option to
  turn it off). `scripts/with-canary` lets that one file through.
- **Chromium on Linux writes a font cache to `$XDG_CACHE_HOME/fontconfig`.**
  The canary caught it on the first browser run in the container. The
  browser now gets homes of its own in the run's scratch folder
  (`playwright.config.ts`).
- **On load, litro's router replaces the server-rendered page instead of
  hydrating it.** For 1 to 6 ms (three loads) the outlet holds two
  `page-home` elements: the router adds its own, then removes the server's.
  A check that looks once can land in that gap and find the heading twice.
  (`test/browser/visible.ts` asks again until it finds it exactly once.)
  Filed as #27.
- **The router repeats a page's heading in a screen-reader status line.**
  `getByText` finds the home page's heading twice on a healthy page; find
  headings by role.
