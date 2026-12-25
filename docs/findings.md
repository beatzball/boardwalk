# Findings

Measured behaviour that boardwalk's code relies on. Each entry says what was
measured, how, on which versions, and when, so a reader can repeat it. Plan
section 10 lists what still has to be measured; issue #10 tracks the five
unknowns from plan section 8.

## Reading review state (issue #58)

On 2026-12-25, with Git 2.50.1 and Node 24.22.1 on macOS, a first
`GitReader.checkout` took 87 ms. The next ten reads had a median of 75 ms
and a range of 69 to 123 ms. To repeat, initialise a temporary repository
with one empty commit, set `refs/remotes/origin/main` to that commit, and
time eleven consecutive reads of the clean directory with one reader.
The first read discovers the default branch. The next ten reuse its name
and read the current commit counts each time. This measures the local
commands, with no remote or network call.

## Close reasons (issue #69)

Measured 2026-12-02 with roost 0.18.0 and tmux 3.6 on a throwaway server
with fake agents. The `closed` line gives the last logged badge and a
close reason. Plain `roost close` refuses a live `working` badge. Clearing
that badge without a new state event let the test record `roost close`
with `from: "working"`. With `--force`, the working badge stayed in place
until the close.

Pane, window and session kills each have their own reason.
A program exiting reports `exited` without an exit status. Reconciling a
removed window without a hook's removal hint reported `unknown`.
Reconciling the old boot after stopping the server reported `server-gone`.
The recordings are in `test/fixtures/roost/events-closed.ndjson`.

### Native exit details (issue #109)

Measured 2026-12-02 on a throwaway roost 0.20.0 server with tmux 3.6.
Start each harness with `roost spawn` from an empty temporary directory
with an isolated config and a loopback API address. Set the pane's badge
to `working` before `exec` so roost logs the close. Wait for the empty
prompt and use the quit gesture without submitting a prompt to a model.
All six `closed` lines reported `from: "working"` and `reason: "exited"`.

| Harness | Quit gesture | `exit_status` | `exit_signal` |
|---|---|---:|---|
| Claude Code 2.1.334 | `/exit` | 0 | `null` |
| Claude Code 2.1.334 | Ctrl-C twice, following the on-screen hint | 0 | `null` |
| Claude Code 2.1.334 | Ctrl-D twice, following the on-screen hint | 0 | `null` |
| Codex 0.171.0 | `/quit` | 0 | `null` |
| Codex 0.171.0 | Ctrl-C, which quit on the first press at the empty prompt | 0 | `null` |
| Codex 0.171.0 | Ctrl-D | 0 | `null` |

Fake agents started through `roost spawn` also reported exit status 1
for a failed exit and `exit_signal: "KILL"` for a signal. See
`test/fixtures/roost/events-exit-status.ndjson`.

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

## Transcripts (issue #5)

Measured 2026-12-01 on an Apple M4 Max, macOS 26.3, Node 24.22.1. Claude
Code 2.1.332 to 2.1.334 (2.1.334 installed). Codex 0.171.0 (installed), and
one Codex subagent rollout from 0.172.0. The rules are in
`server/transcript/`; each has a test in `test/transcript*.test.ts` over a
fixture written by hand.

### Method

1. **Transcripts, read-only.** `node scripts/measure/transcripts.mjs`. It
   reads the last 16 MiB of the 250 newest Claude Code transcripts and the
   250 newest Codex rollouts, and prints counts, record types, key names and
   enum values only. It never prints text from a conversation. The counts
   below are from one run.
2. **The Claude Code 2.1.334 binary**, for records no transcript on this
   machine holds: its strings name the record, the fields it writes, and how
   a reader should merge repeats. Marked *binary only* below.
3. **Earlier scans** over all history, before the script, are marked
   *one-off*. They used the same rules and printed counts only.

### Claude Code

- **One reply is several records.** Each content block (thinking, text, a
  tool call) is its own `assistant` record, and they share `message.id`.
  `usage` is the same on every record of one message: 17822 messages, 0
  records differ. Context use is `input_tokens + cache_creation_input_tokens
  + cache_read_input_tokens + output_tokens` of the newest one.
- **A prompt a person typed** is a `user` record with `origin.kind: "human"`.
  `promptSource` is `typed` (1336), `suggestion_accepted` (36) or `queued`
  (9). A `claude -p` prompt has `promptSource: "sdk"` and no `origin` (225
  records, *one-off*; none in the 250 newest). A prompt with a pasted image
  has array content (7).
- **Not a prompt:** a task notification (`origin.kind: "task-notification"`,
  681), an `isMeta` record (51), an `isCompactSummary` record (30), a tool
  result (`toolUseResult`, 17871), a local slash command (`<command-name>`
  with no `origin`, 6) and its `<local-command-stdout>` (5). A slash command
  that runs a skill has `origin.kind: "human"`, so it counts, shown as
  `/name args`.
- **A prompt taken mid-turn** is an `attachment` of type `queued_command`
  with `commandMode: "prompt"` and `origin.kind: "human"` (229). Its `prompt`
  is an object, not a string, when an image was pasted (2). One with
  `commandMode: "task-notification"` is the harness's own (200).
- **An interrupt** is a `user` record with no `origin`, an
  `interruptedMessageId` key, and one text block, `[Request interrupted by
  user]` or `[Request interrupted by user for tool use]` (5). A synthetic
  reply (`model: "<synthetic>"`, "No response requested.") may follow it.
- **An API error** is an `assistant` record with `isApiErrorMessage: true`
  and `model: "<synthetic>"` (3). `error` was `server_error` and `apiError`
  absent or `stream_idle_timeout`. *One-off*, over all history: `error` also
  `authentication_failed`; `apiError` also `connection_failed`,
  `computer_slept` and `consent_unanswered`. One error record with
  `stop_reason: "tool_use"` was followed by a tool result: the turn went on,
  so the reader counts it as running.
- **A turn is over** when the newest deciding record is a reply with
  `stop_reason: "end_turn"`. In 2066 of 2069 finished turns the order is a
  reply with `end_turn`, then `system:stop_hook_summary`, then
  `turn_duration`, with metadata records between (`pr-link`, `api-request`,
  `data-flow-records` and others; the reader skips any type it does not
  know). Of the other 3, two end on a synthetic reply with `stop_sequence`
  and one has no hook summary. `stop_sequence` was seen only on synthetic
  replies, so it decides nothing. A running turn ends on a tool call or a
  tool result.
- **The input queue.** `queue-operation` records: `enqueue` 1123, `dequeue`
  692, `remove` with `reason: "absorbed_mid_turn"` 431. Replayed as a
  first-in, first-out queue: 0 dequeues of an empty queue, 0 left at the
  end. `popAll` was seen on 2.1.332 and 2.1.308 (*one-off*). The binary
  dequeues by priority, so the order is right for prompts of one priority,
  which is every prompt a person types. Task notifications are dropped from
  the list. A prompt queued before the current turn and far back is missed
  (#29).
- **How far back each record lies**, in the 120 newest transcripts over
  1 MiB:

  | record | p50 | p90 | max |
  |---|---|---|---|
  | `ai-title` | 11K | 30K | 34K |
  | `last-prompt` | 2K | 18K | 32K |
  | a typed prompt | 1088K | 1962K | 7085K |
  | `cwd` | 3K | 5K | 32K |
  | `usage` | 6K | 9K | 162K |

  So the reader always reads the last 256 KiB, for the session records, and
  then reads on only until it has the prompt, the reply, the context and the
  turn state, up to 16 MiB. Every typed prompt measured lies within the cap.
- **`last-prompt` is not the prompt.** It matched the newest typed prompt in
  113 of 120 transcripts and differed in 7 (*one-off*). The reader takes the
  prompt from the `user` records.
- **The name** is the newest `custom-title` record's `customTitle`, written
  by `/rename` (*binary only*: no transcript here holds one; #30). The binary
  appends it again later in the file and marks it last-wins. `agent-name` is
  not used: the binary also writes it on its own (source `auto`). Nor is the
  generated `ai-title` (card spec).
- **Context window.** No transcript records it. `total_tokens_reminder`'s "N
  tokens left" is a 15M budget, not the window. The table in
  `server/transcript/models.ts` is from the model table of the claude-api
  skill bundled with 2.1.334: 1M for every current model, 200K for
  `claude-haiku-4-5`. A `[1m]` suffix on `requestedModel` means 1M. Real use
  above 200K confirms it (*one-off* maxima): `claude-opus-5-5` 963,756,
  `claude-opus-5` 965,692, `claude-fable-5-1` 552K, `claude-sonnet-5-5`
  440K, `claude-fable-5-2` 281K. A model not in the table has no window.
- **The question test** (card spec, section 7) over the final reply of each
  finished turn. The first rule, which read only the last line: 2069 turns,
  16 end on a question. 47 more have a `?` in their last three lines but
  fail the test: mostly a question followed by its options or a bracketed
  note (#28). The rule changed on 2026-12-02 by the user's decision on #28:
  it now skips a trailing list and a trailing note in round brackets first.
  Run again on 2026-12-02 (250 newest transcripts, 2.1.332 to 2.1.334):
  2087 turns, 27 end on a question, where the first rule finds 18. 42 more
  have a `?` in their last three lines and still fail. By line type only:
  in 14 the `?` ends a list item (#39), in 17 it is inside a sentence that
  ends with `.`, and 11 end on a list or a closing sentence with the `?`
  elsewhere. The script prints both rules' counts.
- **The peck rule** (card spec, section 7; #73). Measured 2026-12-02 with
  the same script, which prints its counts on a line of its own. The closing
  line is the one the peck skill gives (airig 0.13.0,
  `skills/peck/SKILL.md`): "Reply `defaults` to take every recommendation,
  or answer only the ones you want to change." In the 250 newest
  transcripts (Claude Code 2.1.316 to 2.1.334, 224 of them on 2.1.334):
  1954 finished turns, 27 end on a question by the question mark rule, and
  14 more end on the closing line. The question mark rule missed all 14: the
  line has no `?`, so it never can. 13 of the 14 have a `**Q1` line above
  the closing line, which the card shows; in the other the questions were
  in an earlier message. Over every transcript on the machine (2531, from
  2.1.273): 7129 finished turns, 21 end on the closing line, 2 of them
  written as a quote (`> Reply …`, as the skill shows it), and the rule
  takes both. The skill wraps the line over two lines of a quote; no reply
  measured copied the wrap. 21 more of the 250 newest (28 over all) end on
  another line that names `` `defaults` ``: an agent's own wording, mostly a
  coordinator passing on another agent's peck in a sentence of its own. The
  rule does not take those; it matches the skill's fixed line only.
- **The question tool.** `AskUserQuestion` input is `{questions: [{question,
  header, multiSelect, options: [{label, description, preview?}]}]}`.
- **Subagents** write to `<project>/<sessionId>/subagents/agent-<id>.jsonl`,
  with `agent-<id>.meta.json` beside it (`agentType`, `description`,
  `model`, `toolUseId`, `spawnDepth`, `finished`). The newest on this machine
  are from 2.1.310 (2026-10-25); the 2.1.334 binary still writes this layout,
  and a folder can nest. The card takes its subagent count from roost (card
  spec); `claudeSubagents()` is for the detail view.
- **`!` commands** write `<bash-input>` (7) and, on the next record,
  `<bash-stdout>` and `<bash-stderr>` (7), both with no `origin`.

### Codex

- **`session_meta` is the first line** (250 of 250), with `id`, `cwd`,
  `cli_version`, `originator`, `git` and `source`: `cli` 215, `exec` 20, an
  object `{subagent: ...}` 15. The id in the file name is `session_meta.id`.
- **The name** is `thread_name` in `~/.codex/session_index.jsonl`, lines of
  `{id, thread_name, updated_at}` appended in time order. 915 ids, 2 written
  more than once, so the last line wins. `codex exec` runs are not in it.
- **A turn** is `task_started` (`turn_id`, `model_context_window`,
  `turn_attribution.turn_trigger`: `user` 275, `guardian_review` 274, `exec`
  20), then `turn_context` (`cwd`, `model`), the context Codex adds, an
  `item_completed` `UserMessage`, the work, `AgentMessage` items (`phase`
  `commentary` or `final_answer`), `token_count`, and `task_complete`.
  Guardian reviews run in their own rollouts, with a subagent `source`.
- **A prompt typed mid-turn** is a second `UserMessage` in one turn: 5 turns
  (30 over all history, *one-off*). The reader counts it as the last prompt.
- **An interrupt** is `turn_aborted` with `reason: "interrupted"`: none in
  the 250 newest, 5 over all history, one on 0.171.0 (*one-off*).
- **Context use** is `token_count.info.last_token_usage.total_tokens`
  (`input_tokens + output_tokens`); the window is
  `info.model_context_window`, 258400 (330 turns) or 475000 (239).
- **Tools:** `custom_tool_call` `exec` 4663; `function_call` `sleep` 138,
  `wait` 69, `send_message_to_user_async` 2, `request_user_input_async` 1,
  whose arguments are `{questions: [{title, options: [string]}]}`. A call
  and its output share `call_id`.
- **Not recorded:** API errors and `!` shell commands (none in any rollout),
  the input queue, and the branch after the session starts (`git.branch` in
  `session_meta` is the start's). Those fields are unknown for Codex; the
  card spec takes the branch from the transcript for Claude Code only.
- **0.172.0** (one rollout) has the same records, plus `token_usage_record`,
  `world_state` and `last_token_usage.cache_write_input_tokens`. The reader
  needs no change.

### Speed

`test/transcript-speed.test.ts` builds the files at test time from made-up
records: tool traffic, then one turn whose prompt lies 1 MB from the end.
Median of five runs after one to warm the file cache, load average about 6:

| file | time |
|---|---|
| Claude Code, 200 MB | 2.0 ms |
| Codex, 200 MB | 1.6 ms |
| Claude Code, prompt 7 MB back | 11.3 ms |
| Claude Code, prompt 20 MB back (past the cap: prompt unknown) | 24.8 ms |

The test fails above 50 ms for the two 200 MB files.

## The fleet reader (issue #4)

Measured 2026-12-01 on roost 0.15.1, tmux 3.6 and Claude Code 2.1.334, on
macOS 26.3. Read-only: `claude agents --help`, `claude agents --json`
(field names and counts only, no content printed), and `roost status
--json` on a throwaway server.

- **`claude agents --json --all` exists**, and is not what the board wants.
  The help says `--all` "also include[s] completed background sessions":
  sessions that have ended. The reader runs `claude agents --json`, as the
  card spec says (sections 2, 3 and 9). On the dev machine both printed the
  same 55 sessions, since no background session had completed.
- **A background session has no `status`.** Of the 55, the one with `kind:
  "background"` had `id`, `sessionId`, `cwd`, `kind`, `startedAt` and
  `state` (`blocked`), and no `pid`, `name` or `status`. The 54 interactive
  ones had `status` (`idle` or `busy`), `pid` and `name`, and no `state`.
- **`startedAt` is epoch milliseconds** (13 digits). The reader turns it
  into seconds, the unit of every other time on a card.
- **`claude agents --json` took 0.15 s** of wall time once, against the
  0.6 s measured above on 2.1.333 with the machine heavily loaded.
- **A roost pane carries `ROOST_HOME` and `ROOST_SOCKET`, but not
  `ROOST_SOCKET_FLAG`.** roost exports the flag only to an extension that
  declares `needs: ["fleet"]`. So a board started by hand inside a pane does
  not find roost from what the pane carries; the reader says so in a
  `roost-unset` warning rather than derive the flag (README, "Reading your
  fleet from a checkout").
- **`roost status --json` with no server** exits 0 and prints `"running":
  false` with both lists empty, and writes nothing. The reader shows it as
  `roost-down` (`test/fixtures/roost/status-not-running.json`).

## The board page (issue #7)

Measured 2026-12-02 on roost 0.15.1, tmux 3.6, Node 24.22.1 and an Apple
M4 Max, macOS 26.3, against throwaway roost servers with fake agents
(test/lib). The live fleet was read once, read-only, for the names below
(counts only).

- **First paint at 60 cards: median 46 ms, slowest 60 ms** over 25 requests
  to the built board, timed from just before each request to its last byte
  over loopback (`test/browser/paint.spec.ts`). The 60 panes each report as
  Claude Code (`roost identify`, `roost state`) and carry a fixture
  transcript; the page is 480 KiB (#55). The first request after start took
  613 ms: it waits for the first build (section 9, "Targets").
- **A state change on screen: 242 to 376 ms** over four runs, from `roost
  state working` returning in the agent's pane to the card being drawn in
  WORKING, looked for at every frame in the page
  (`test/browser/live.spec.ts`). Most of it is roost's own wait: it checks
  its log twice a second, so a run can take up to half a second more than
  another.
- **The turn on the line that ends a turn is N or N+1.** When one call
  records the reply and sets the badge (roost's own Stop hook), the `done`
  line names the turn it recorded, N. When the reply is recorded by one call
  (`roost reply`) and the badge set by another, the `done` line names N+1:
  roost numbers a line by the turn not yet recorded (`roost_events__turn`).
  So the card reads `roost read --json --turn N` first and, when that turn
  is not recorded, `roost read --json`.
- **`roost read --json --turn N` answers `source: "record"`**, and a plain
  read answers `"reply"`; both are the recorded reply. The card takes either
  when `stale` is false (card spec, section 5).
- **roost names a pane nobody named after its harness.** On the live fleet,
  17 of the 54 panes with a harness had `name` equal to `harness`
  (`claude`), and each of their windows had another name. A card called
  "claude" says nothing, so a name that is only a harness's counts as none,
  and the window's name is next (card spec, section 5).

## Fleet graph sender records (issue #82)

Checked 2026-12-02 on roost 0.16.0 and tmux 3.4 with two throwaway agents.
A numbered `roost send --from` writes the `.sent_by` field before the receiver
finishes. At that point `roost read --json --turn N` cannot return the turn
because there is no reply file yet. The graph reads the sender field from
the boot-scoped record in that gap. The live browser test holds the
receiver in WORKING until the link appears, then finishes the turn and
checks the return pulse.

## Row 2 on the live fleet (issue #93)

Measured 2026-12-02 on roost 0.17.0, tmux 3.6, Claude Code 2.1.332 to
2.1.334, codex-cli 0.171.0 and Node 24.22.1, on macOS 26.3. Read-only:
`roost status --json`, one `tmux -L roost list-panes -a -F '#{pane_id}
#{pane_pid}'` and one `ps -A -o pid=,ppid=,comm=` about every 7 s, for 18
minutes (158 reads), on a fleet of 75 to 85 panes. Only counts and pane
numbers were kept; no command line was read.

- **The old row 2 fired on 3 panes, and every one was alive.** A pane
  counted when its `command` was a shell and its `state` was `working` or
  `blocked` at two reads in a row, which is row 2 before #93. All 3 were
  Codex panes whose `command` was `bash`, with a `codex` process alive
  below the pane's shell at every read where the old row 2 fired (46 reads
  in all; one pane for 30 reads in a row, about 3.5 minutes). None had no
  harness under it. So every pane the old row 2 called died in that window
  was a working agent, and the new check keeps each in WORKING. 18 minutes
  is a short window; the share, not the count, is the finding.
- **A Claude Code pane's own process is Claude Code.** Of the 56 Claude
  Code panes in one read, 53 had Claude Code as the pane's process
  (`#{pane_pid}`) itself, not below a shell: roost starts it as the pane's
  command. So the check counts the pane's own process, not only those
  below it. The other 3, and 1 Codex pane, ran under `zsh`.
- **`ps` and tmux name Claude Code differently on macOS.** `ps -o comm`
  shows the program as it was started (`claude`), while tmux shows the
  binary's own name, the version (`2.1.334`). The check takes either.
- **The cost of the `ps` read.** About 1,600 processes and 155 KiB of
  output. Median 83 ms, slowest 583 ms over the sampled reads on a loaded
  machine. It runs beside `status --json`, which takes 0.7 to 1.2 s, so a
  read takes no longer.

On Ubuntu 24.04 (the test image, procps `ps`, Node 24), measured the same
day:

- **Node's `process.title` sets the name `ps` shows.** A Node process that
  sets `process.title = 'claude'` shows as `claude` in `ps -o comm` and in
  `/proc/<pid>/comm` on Linux, and as `claude` in `ps -o comm` on macOS. The
  fake agent uses this to stand in for a harness (`processName` in
  `test/lib/roost-server.ts`).
- **procps cuts `ps` lines to `COLUMNS`.** With `COLUMNS=8`, `sleep` showed
  as `slee`; with `-ww` it showed whole. macOS `ps` did not cut a piped
  line at `COLUMNS=8`, and takes `-ww` too. The board runs
  `ps -ww -A -o pid=,ppid=,comm=`.

## roost's kept reply for a turn typed into the pane (issue #84)

Measured 2026-12-02 on roost 0.17.0 and tmux 3.6, macOS 26.3, on a
throwaway roost server (`test/integration/roost-typed-turn.test.ts`). A
fake agent in the pane ran roost's own hook script as Claude Code runs it:
`roost-agent-state working --prompt-hook` for the prompt, and
`roost-agent-state done --stop-hook` with `last_assistant_message` for the
reply. A typed turn is these two hooks and nothing else; a `roost send`
turn is the same two hooks after `send` pastes the text.

- **roost keeps a reply for every turn that ends with words, typed or
  sent.** Three turns, typed, sent, typed, were kept as turns 1, 2 and 3,
  one sequence. `roost read --json` gave each, `stale: false`, as its turn
  ended, and `roost read --json --turn 1` still gave the first.
- **Only `sent_by` tells them apart**: `null` for a typed turn, the
  `--from` label for a sent one.
- **While the next typed turn runs, the reply reads `stale: true`**, with
  the earlier turn's number, until that turn's Stop records its own.

So roost's current reply is the newest turn's on a real fleet, and the card
detail's merge (`withRoostReply`, server/board/detail.ts) places it as the
newest only when it is newer than the transcript's last prompt. It goes out
of step with the transcript only when a turn ends with no reply recorded
and the badge set by a plain `roost state done`, as a test can do; roost's
Stop hook records or clears the reply as each turn ends. roost's code says
the same: `scripts/roost-agent-state`, in its Stop branch, appends a kept
turn for each reply, and nothing there asks how the turn began.


## Fleet map zoom (#117, 2026-12-03)

The built board's SVG map, in headless Chromium 159.0.8154.6 on macOS 26.3
at 1440 × 900, showed the 70-agent sample with 36 links. After 60 warmup
frames, the test sampled 372 animation-frame intervals while cycling from
105% to 320% of fit zoom. Working-node breathing and recent prompt and
reply pulses were active. The median and 95th percentile were both 16.7 ms,
with 0 of 372 intervals over 25 ms.

Run `scripts/record-readme-map --review DIR` to repeat the measurement
and capture the same layouts. This measures the desktop renderer with the
sample stream and does not measure physical phone or trackpad performance.

## Session identity (issue #10, item 2)

Measured 2026-12-25 with Claude Code 2.1.358, Codex CLI 0.171.0 and roost
0.20.0. Both harnesses sent `session_id`, `transcript_path` and `cwd` on
`SessionStart`. The working directory matched the probe directory throughout.

| Operation | Claude Code | Codex |
| --- | --- | --- |
| First prompt | `startup`, new id and path | `startup`, new id and path |
| `/clear` and another prompt | `clear`, both changed | `clear`, both changed |
| Resume the original conversation | `resume`, original pair | `resume`, original pair by the next turn |

Run under `scripts/with-canary` and `startRoostServer()` with a temporary
working directory and fresh homes for both harnesses. Point Claude Code's
messages endpoint and a Codex Responses provider at a loopback HTTP server
that streams a fixed text reply and ends the turn without tools. Register
command hooks that append their JSON input to a temporary file. For Codex,
use a fresh hooks file containing only these logging commands and enable
hook trust for this invocation. Compare the three fields on each start
with prompt submission and `Stop`. Use
`roost spawn` and `roost send`, then open the first conversation by id with
`claude --resume` or `codex resume`. Exit the cleared Codex session first.
In one run the resumed conversation was visible before its start hook was
recorded. Send a turn before judging the log. SHA-256 checks of the real
Claude settings and Codex config and hooks matched before and after.

## Phone routing (issue #10, item 3)

Checked 2026-12-25. Native `URLPattern` starts with iOS Safari **26.0**
([release notes](https://webkit.org/blog/17333/),
[compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/URLPattern.json)).
The 18.2 boundary in litro-router 0.3.2's README is too early.

In a fresh iOS 26.5 simulator, serve the installed router's `dist/index.js`
and `path.js` over loopback. In Safari, import the router, give
`LitroRouter.setRoutes` a component for `/card/:key`, then run the compiled
pattern's `exec({ pathname: '/card/probe' })`. Repeat in a fresh document
after deleting `globalThis.URLPattern` before import. Both returned
`pathname.groups.key` equal to `probe`. The first used native `URLPattern`.
The second installed `LitroURLPattern` globally. Its constructor compiles
the pathname to an anchored regular expression and maps captures to names.
This checks the board's parameter syntax. The older runtime was unavailable.

## Streaming a Server Action (issue #10, item 4)

Measured 2026-12-25 with Node 24.22.1, litro 0.18.0, Nitro 2.14.0 and
h3 1.15.11. In a temporary copy, replace the feed handler with an async
generator yielding a JSON string with a counter and millisecond timestamp
from 0 through 600, one second apart. Run litro dev on a free loopback port
with a temporary home and polling enabled. Redeem the link and POST as
`board/feed-browser.ts` does. Log elapsed time on each fetch body read and
check the final NDJSON frame.

- **Direct.** HTTP 200. The first counter arrived at 1.96 s. All 601
  counters arrived in order, with a longest gap of 1.11 s. The done frame
  arrived at 603.3 s. A second simultaneous reader also reached the end.
- **Buffering.** Send the same POST concurrently through a local Node HTTP
  proxy that collects every upstream chunk and calls `end` with the joined
  body only at EOF. The client received zero lines. Node fetch failed with
  `UND_ERR_HEADERS_TIMEOUT` after about 302 s because the proxy held the
  headers too. This is a deliberately buffering control. A proxy that
  forwards headers immediately could still hold the body past the card
  contract's 35 s silence limit.
- **Dev reload.** On a separate run, add a server API route while reading.
  Nitro rebuilt. The client got HTTP 200 and counters 0 through 13, then
  the reader threw `terminated` (`UND_ERR_SOCKET`) at 18 s without a done
  frame. The board must reopen the feed for a fresh snapshot (card contract
  section 10). This tests the worker restart with a fetch reader. A page
  running litro's dev reload script may also navigate.

## Serve and a shared device (issue #10, item 5)

Documentation checked 2026-12-25. Read the **Identity headers** section of
[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve).
The page describes current Serve and gives no version floor for sharing.
No live tailnet test was run.

Serve strips incoming copies of `Tailscale-User-Login`,
`Tailscale-User-Name` and `Tailscale-User-Profile-Pic` and supplies the
requester's identity. An external user who accepts a share of the serving
device gets headers too. A tagged client has no user headers. Funnel also
omits them. A login can therefore belong to someone outside the tailnet.
Phase 4 assumes a trusted local proxy and a loopback backend. A local
caller can forge headers by reaching that backend directly. The login
allowlist in the plan must still reject missing and unlisted logins.
