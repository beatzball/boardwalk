# Phase 1 card contract: what a card shows, and where each field comes from

Issue #1. Written 2026-12-01 against roost 0.15.0, Claude Code 2.1.332 and
2.1.333, and codex-cli 0.171.0. Status: **agreed 2026-12-01** (section 1).

This spec is the contract that the Phase 1 tasks build against: the fleet
reader (#4), the transcript summary (#5) and the board page (#7). The card
detail (#8) uses it for what a detail shares with a card: the key, the
fields, and the feed. What else the detail shows is #8's to say.

This spec says which panes become cards, what is on a card, where each field
comes from and in which order of trust, which column a card is in, how the
server keeps its model of the fleet and what that costs, and what one line of
the live feed carries.

## Words used here

- **card**: one agent on the board.
- **turn**: one prompt and everything the agent does until it stops,
  numbered per pane as `roost send` numbers them.
- **unknown**: the sources were read and none gave an answer. The board says
  "unknown" and why. It never shows unknown as idle or done.
- **badge**: roost's state for a pane (`working`, `blocked`, `asking`,
  `done`, `idle`, `error`), set by the harness's hooks. roost's
  `state-badges.md` has them.
- **hook**: a command the harness runs at an event, such as a prompt or the
  end of a turn. roost's hooks set the badge.
- **held**: roost keeps a Claude Code pane `working` after its turn ends,
  while background work that the turn started still runs (`state-badges.md`,
  "The background badge").
- **restore**: roost brings the fleet's panes back after its tmux server
  restarts. Each pane gets a new `%N` and keeps its stable ID; `was` is the
  old `%N`.
- **boot key**: the `server` field on every `roost events` line. It is new
  each time roost's tmux server starts.
- **shim**: roost's wrapper that starts codex with `--no-daemon` in a roost
  pane, so each codex pane badges itself.
- **process tree**: a pane's own process (tmux's `#{pane_pid}`) and every
  process below it.
- **the store**: the board's own `node:sqlite` database under
  `ROOST_EXT_STATE` (plan section 4.3). It holds only what nothing else
  records.
- **browser session**: the session cookie the board gives a browser on its
  first local visit (plan section 5; built in #6).
- **`sensitive`**: a CSS class on every element that shows chat text or a
  path. A later phase's blur switch blurs every element that has it.
- **peck**: a round of questions an agent asks its owner at the end of a
  turn, in the peck skill's format (airig 0.13.0, `skills/peck/SKILL.md`):
  `**Q1 · <short title>**` and the rest, each with a recommendation, then a
  fixed closing line (section 7).

## 1. Decisions

The card key and points 1, 2, 3 and 5 of issue #1 are the owner's to agree.
Points 1 and 3 (the card, the order of trust) are section 5 as a whole.
Point 2 (columns) is section 7, with D2 and D3. Point 5 (the feed) is
section 10, with D4. D5 is the plan's 300 ms target (plan section 8, item 1),
which the measurement changed.

The owner agreed the spec on 2026-12-01 and took the recommended answer for
all five (`defaults`: 1A 2A 3A 4A 5A). The other way for D1, D3 and D4 is
kept below each, for the record.

| # | Question | Answer | Agreed |
|---|---|---|---|
| D1 | What is a card keyed on? | The stable pane ID (`roost_id`). The session id is a field of the card (section 4) | A, 2026-12-01 |
| D2 | What does WAITING mean? | roost reports `asking`, or it reports `done` and the reply passes the question test (section 7) | A, 2026-12-01, question test changed 2026-12-02 (#28), peck rule added 2026-12-02 (#73), and native `asking` support added 2026-12-02 (#80) |
| D3 | Where does a card go when no source can tell its state? | IDLE, with a grey "unknown" chip, never the idle chip (section 7) | A, 2026-12-01 |
| D4 | What does one line of the live feed carry? | One snapshot when the stream opens, then one line per changed card (section 10) | A, 2026-12-01 |
| D5 | The 300 ms target | First paint from the server's model in 300 ms; a change on screen within 1 s of the agent's hook (section 9) | A, 2026-12-01 |
| D6 | Where does a card go after an unexpected close (row 1)? | DONE, in a last group "Ended unexpectedly", with the `failed` chip, for 24 hours. Row 2, an agent that left a shell in its pane, stays in ATTENTION (section 7, #64) | owner, 2026-12-02 |

**D2's question test changed on 2026-12-02**, by the user's decision on
#28 (option A). The first test read only the reply's last line, so a
question followed by its options, or by a note in brackets, did not count:
#5 measured 16 caught and 47 near misses in 2069 finished turns. The test
now skips a trailing list and a trailing note first (section 7).

**D2's question test gained a second rule on 2026-12-02** (#73, part 1).
A peck ends on its fixed closing line, which has no `?`, so an agent that
waited on its owner's answers was in DONE. In the 250 newest Claude Code
transcripts, 14 of 1954 finished turns end on that line, and the question
mark rule found none of them (`docs/findings.md`, "Transcripts"). The peck
rule (section 7) puts them in WAITING. Part 2 of #73 uses roost's `asking`
badge when available (#80, section 11).

**D6 was decided by the owner on 2026-12-02** (#64). Row 1 first put a
pane that closed while it worked in ATTENTION. A pane that is gone cannot
be answered, so its card belongs in DONE. The rule was refined on
2026-12-02 (#69, #109) using roost's close reasons and exit details.
Intentional closes and successful exits remove the card. Exit details
also identify a crash from `working` (row 1).

**Point 4 of issue #1 is settled by roost, with no fallback module.** It
asked what Phase 1 does while roost's Phase 0 was not merged. roost shipped
it: the identity fields (`session_id`, `cwd`, `harness`, `transcript`) in
`status --json` and `roost events` in 0.7.0 (#141, #98); turn-over from the
transcript in 0.10.0 and 0.11.0 (#95, #105); stable pane IDs that survive a
restore in 0.14.0. This spec is written against 0.15.0. The fleet reader
(#4) has no fallback that finds a transcript by directory.

## 2. Which panes become cards

A pane in `roost status --json` is a card when one of these is true:

- its `command` is a shell (`sh`, `bash`, `zsh`, `dash`, `fish`) and its
  `state` is `working` or `blocked`. Either the agent left and its badge
  stayed, which row 2 of the truth table shows as died, or the agent is
  alive below a shell that tmux names in its place, and the card is
  working. Row 2 uses roost's liveness report or the pane's process tree;
- its `command` is not a shell, and `harness` is not `null` or `state` is
  not `null`;
- its `command` is the name of a harness (`claude`, `codex`, `opencode`,
  `copilot`, `pi`), or matches `^[0-9]+\.[0-9]+\.[0-9]+$`, which is how tmux
  names a pane running Claude Code (`docs/findings.md`).

Any other pane is not a card. That includes a shell where an agent once ran
and left cleanly: roost keeps the old identity fields on such a pane
(`driving-a-fleet.md`, "`roost status --json`"), but nothing runs there.

A **session outside roost** is a Claude Code session in `claude agents
--json`, either `kind`, whose `sessionId` is no roost pane's `session_id`.
It is a card, shown greyed, with the line "not in a roost pane: the board
cannot reach it". While roost#315 is open, a Claude Code pane whose identity
a `codex exec` took over also shows its own session here; this is accepted
until roost fixes it.

Phase 1 lists no other harness's sessions outside roost. opencode 2 can hold
chats that no pane shows (roost#151); they are not listed until the board
reads opencode's server API (roost#152).

## 3. The sources, and what each costs

Costs are from `docs/findings.md`, measured at about 70 panes on a loaded
machine.

| source | what it gives | cost |
|---|---|---|
| `"$ROOST_HOME/bin/roost" status --json` | every pane: `roost_id`, `%N`, tmux session, window and pane numbers, `name`, `command`, `state`, `since`, the four identity fields, `subagents`, `background`, `worktree`, `branch`, `dialog`, `was`, `agent_alive` (roost 0.20.0). No boot key | 0.7 to 1.2 s a call |
| `roost events` | one line per change: `event` (`state`, `blocked_on` for a new dialog on a pane that is already blocked, `closed`), `%N`, `server`, `session_id`, `from`, `to`, `turn`, `reason`, `cursor`. Closed lines may include `exit_status` and `exit_signal` (roost 0.20.0) | 0.1 to 0.2 s to read the whole log; `--follow` costs nothing between lines, and roost checks for new lines twice a second |
| the pane options, one `tmux "$ROOST_SOCKET_FLAG" "$ROOST_SOCKET" list-panes -a -F …` call | `@roost-blocked-on` (what the open dialog asks, or `trust dialog: <folder>`), `@roost-error-reason` (why a pane is in error), `@roost-background` (`"<stamp> N"` or `"<stamp> ?"`: the pane is held, with or without a count), and `#{pane_pid}`, where row 2's process check starts | about 25 ms for all panes |
| `ps -ww -A -o pid=,ppid=,comm=`, once after status and pane options when a pane needs the process tree | every process, its parent and its name: which harnesses are alive in each pane's process tree (row 2 when `agent_alive` is false, null or missing, and the roost#315 note for a pane with a Codex transcript) | about 0.1 s at 1,600 processes |
| `roost read --json [--turn N]` | the harness's own last reply, whole, with `source`, `stale`, `final`, `background`, `error_reason`, `sent_by` | about 0.4 s a call |
| the transcript (#5) | name, directory, branch, last prompt, last reply, context use, the pending tool call, interrupts, API errors, subagents. Claude Code and Codex only | 0.7 s for all 44 cold, read at once; nothing when the file has not changed |
| `claude agents --json` | Claude Code sessions, including those outside roost | about 0.6 s |
| git, run in the card's directory with `--no-optional-locks` | lines added and removed, uncommitted changes, commits ahead of and behind the default branch | 70 to 140 ms a call; three calls a directory |
| `gh pr list`, run once per repository | open pull requests by branch, and their checks | about 0.6 to 0.8 s a call; 1 to 2 GraphQL points |
| the store | unread marks (Phase 1); pins (Phase 2) | a local read |

`status --json` does not say what a dialog asks, why a pane is in error, or
whether a held pane has a count. The board reads all three from the pane
options. For the first two it falls back to the `reason` on the pane's last
`roost events` line.

**How the board reaches roost.** roost gives an extension that declares
`needs: ["fleet"]` the variables `ROOST_HOME`, `ROOST_SOCKET` and
`ROOST_SOCKET_FLAG` (roost's `writing-an-extension.md`). The board calls
roost as `"$ROOST_HOME/bin/roost"`, never a bare `roost`, and reads the
pane options as `tmux "$ROOST_SOCKET_FLAG" "$ROOST_SOCKET"`. It reads both
variables with no fallback: a guess at the socket can reach the user's own
tmux. Tests set all three to a throwaway server.

**Limits on every child process.** A timeout, after which the call counts as
failed and the last good value stays: `status` 10 s, `events` without
`--follow` 10 s, `read` 5 s, the pane options 5 s, `ps` 5 s, git 5 s,
`gh` 15 s, `claude agents` 10 s. Output is capped at 16 MiB a call, and a transcript
tail at 16 MiB.

## 4. The card key (D1)

**A card is keyed on the pane's stable ID, `roost_id`** (for example
`p-k7q-2x9-z`). The key does not change when roost restores the fleet. The
store keeps unread marks and (in Phase 2) pins against it.

- The session id is a field of the card, not its key. A `/clear` gives the
  pane a new session id: the card stays, and its conversation is the new
  session's (section 8 says what that does to unread).
- `roost events` lines name a pane by `%N`, not by `roost_id`. The board
  joins them through the `%N` to `roost_id` map from its last `status
  --json`. A line for a `%N` not in the map makes the board read `status
  --json` again.
- A pane whose `roost_id` is still `null` (roost gives the ID a moment after
  the pane opens) is keyed `tmp:<%N>`. A `%N` is unique while one tmux
  server runs, and the board rebuilds its model when the server changes
  (section 9), so this cannot collide. When a later `status --json` gives
  the ID, the feed sends `gone` for `tmp:<%N>` and `card` for the new key.
  The new card starts read (section 8).
- A session outside roost is keyed `s:<sessionId>`.
- Phase 6 (several machines) puts the host in front of every key.

The other way, keying on the session id, would make `/clear` end one card and
start another, and would carry a card to a new pane on resume. It was not
chosen because roost's turn numbers, its replies and its badges all belong to
the pane, and the board's writes (Phase 2) all go to a pane.

## 5. The card table

"Shows when unknown" is what the card shows when every source has no answer.
Text from a chat, and paths, carry the `sensitive` class. All text is shown
as text, never as HTML. Section 10 gives each field's name and type in the
feed.

| field | source, in order of trust | refreshed | shows when unknown |
|---|---|---|---|
| key | `roost_id`; `tmp:<%N>`; `s:<sessionId>` (section 4) | every `status` read | never unknown |
| name | the chat's own title (Claude Code `/rename`, from the transcript); roost `name`, unless it is only a harness's name or the command's (roost names a pane nobody named after its harness); `window_name`; the last folder of the directory | `status` read; transcript change | the pane's `%N` |
| harness | `status.harness`; the pane `command` (section 2) | `status` read | "unknown harness" |
| directory | `status.worktree`; the transcript's most recent `cwd` (Claude Code); `status.cwd` | `status` read; transcript change | "directory unknown" |
| project (for the filter) | the folder name of the repository's main checkout (`git rev-parse --path-format=absolute --git-common-dir`, its parent); else the last folder of the directory | once per directory | "no project" |
| branch | git in the directory, when its last read is under 60 s old; `status.branch`; the transcript's `gitBranch` (Claude Code) | review refresh (section 9) | nothing shown |
| column, group, chip, reason | the truth table (section 7) | every change of any input, and the 30 s tick (section 9) | never unknown: row 18 places it |
| since | `status.since`; `ts` of the pane's last event line | `status` read; each event | nothing shown |
| turn | `turn` of the pane's last event line | each event | nothing shown |
| last prompt | the transcript: the last prompt a person or `roost send` gave, a prompt taken mid-turn included, harness-written turns excluded (#5). First 200 characters, and when | transcript change | "not recorded by <harness>" for a harness the board reads no transcript for; else "no prompt yet" |
| end of last reply | the transcript's last reply text (Claude Code, Codex). For every other harness, `roost read --json --turn N` when turn N ends, or `roost read --json` when `turn` is `null` or turn N is not recorded yet; only a read with `source` `"reply"` or `"record"` and `stale: false` is used (a `--turn` read, and a read of a closed pane, answer `"record"`; `"screen"` is never a reply). Last 400 characters | transcript change; turn end | "no reply recorded" |
| context bar | the transcript's last usage record. The window size where the harness records one (Codex), else from a table by model that #5 measures | transcript change | the token count with no bar; nothing when there is no count |
| blocked on | `@roost-blocked-on`; the `reason` of the pane's last `blocked` or `blocked_on` event; `dialog.kind` in words; for a question, the options from the transcript's pending tool call | `status` read; each event | "a dialog roost could not name" |
| error reason | `@roost-error-reason`; the `reason` of the last `error` event; the transcript's API error and its kind (Claude Code) | `status` read; each event | "failed, no reason recorded" |
| subagents | `status.subagents` (Claude Code only) | `status` read | nothing shown (`null` means not reported) |
| background work | `@roost-background`: a count, or held with no count (Claude Code only). A value that is not a whole number above zero or `?` is not a hold, as roost reads it | `status` read | nothing shown |
| review state | git and `gh` (section 6) | section 9 | nothing shown |
| unread | the store (section 8) | each turn end; each time you open or mark read | read |
| notes | known errors in the sources, below | `status` read; transcript change | none |
| origin | `roost` or `outside` in Phase 1. Phase 3 adds board, phone, terminal and agent | `status` read | never unknown |
| host | this machine in Phase 1 | once | never unknown |

### The order of trust

The first source in a field's list that has an answer wins. When two sources
both answer and differ, the first still wins. roost is first wherever roost
and another source mean the same thing (plan section 4.3). The exceptions,
each with its reason:

- **name**: the chat's own title comes before roost's `name`. A person set it
  on the chat, after the pane was named.
- **directory**: roost's `cwd` is where the session started; the
  transcript's is where the agent works now. Only the worktree roost made
  for the pane beats both, because the agent was put there on purpose.
- **branch**: git now beats a recorded branch name, but only while the git
  read is under 60 s old.
- **end of last reply**, for Claude Code and Codex: the transcript's last
  reply and roost's recorded reply come from the same hook payload, and the
  board reads the transcript anyway, so it saves a 0.4 s `roost read` per
  turn. In the card detail (#8), `roost read --json` is read and wins.
- **state**: roost's badge wins, except rows 2 and 4 of the truth table.
  Row 2 checks agent liveness. Row 4 uses the transcript to detect an
  interrupt that roost checks when it runs `send`, `read` or `wait-done`.

### What each harness can fill

| harness | transcript the board reads | last prompt | reply | blocked on |
|---|---|---|---|---|
| Claude Code | yes | yes | transcript | yes |
| Codex | yes | yes | transcript | yes |
| opencode 2 | no: it keeps no transcript file | "opencode 2 keeps no transcript; roost's recorded reply is all there is (roost#152)" | `roost read --json` | permission dialogs only; its own question reads working (roost#227) |
| opencode 1.x | no | "not recorded by opencode" | `roost read --json` | yes |
| Copilot CLI | no | "not recorded by copilot" | `roost read --json` | yes |
| pi | not in Phase 1 (#5 covers Claude Code and Codex) | "not read in Phase 1" | `roost read --json` | only with a permission gate installed |

### Known errors in the sources

Each shows as a line in the card's `notes`, and changes nothing else.

- **roost#315**: when `harness` is `codex`, the transcript's
  `session_meta` says `source: "exec"`, and Claude Code runs on the pane,
  the pane is almost surely a Claude Code pane that ran `codex exec`.
  Claude Code runs on the pane when its process is alive in the pane's
  process tree; when the process check could not run, when tmux names the
  pane after Claude Code (`claude`, or its version). The note reads "roost
  names this pane codex because of a `codex exec` it ran; the real agent may
  be Claude Code (roost#315)". The card shows roost's harness and that
  transcript, as roost says. A pane that really runs Codex, such as a script
  that runs `codex exec`, gets no note (changed 2026-12-02 by #93).
- **roost#297**: a pane whose `command` is `codex` with `harness` and
  `state` both `null` is a codex that skipped roost's shim. It falls to row
  18; the reason reads "codex runs here but has not reported to roost
  (roost#297)".
- **opencode 2 hidden tabs** (roost#151): the badge follows the chat in
  front. The note reads "opencode 2: only the chat in front is shown".

### In the card detail

The card detail (#8) shows a card's fields as this table gives them, then
its whole conversation. Added 2026-12-02 (#88, #84):

- **Newest first.** The newest message is at the top, then older ones, each
  with its time where its source gives one. The button for the messages
  before the newest page is at the bottom, and adds them below. The owner
  chose this order on 2026-12-02 (#88); #8 had oldest first. The card's
  header stays above the list.
- **A new message goes in at the top.** A reader who has scrolled down from
  the newest message stays on what they were reading: the page scrolls by
  as much as the messages above it moved.
- **What is shown apart goes below the list**, above the button: roost's
  stale reply and the pane's screen. A stale reply is an earlier turn's,
  shown whole while the next turn runs; above the list it would push the
  newest message out of view.
- **roost's reply is never placed as newer than it is.** A read with
  `source` `reply` or `record` and `stale: false` wins over the transcript's
  copy. "Newer than the last prompt" means the pane's `since` is at or after
  the time of the transcript's last prompt. The first rule that holds
  places it:
  1. the same words as the agent's last message after the last prompt: it
     takes that message's place;
  2. the transcript has no reply after its last prompt yet, and roost's
     reply is not older than that prompt (or a time is missing): it is the
     newest message;
  3. there is evidence it is older than the transcript's newest turn: it
     came before the last prompt, or the transcript says that turn is over
     and ended with other words (the card's reply, `final`). Then it takes
     the place of the newest earlier message from the agent with the same
     words, skipping one whose prompt came after the pane's `since`.
     Words alone are no evidence: an agent can end two turns with the same
     "Done.";
  4. newer than the last prompt: it is the newest message;
  5. otherwise it is shown apart, as an earlier turn's reply.

  roost keeps a reply for every turn that ends with words, a turn typed
  into the pane as much as one sent with `roost send` (docs/findings.md,
  measured on roost 0.17.0), so on a real fleet its reply is the newest
  turn's.

## 6. Review state

Read for a card in DONE, and for its detail. Reading only: Phase 1 has no
merge button.

| part | how | shows |
|---|---|---|
| the default branch | `git symbolic-ref refs/remotes/origin/HEAD`; else `origin/main`; else `origin/master`, whichever exists. Read once per repository | nothing; when none exists, ahead and behind are unknown |
| size of the change | `git --no-optional-locks diff --shortstat HEAD` | `+42 −18`, or nothing when there is no change |
| uncommitted changes | `git --no-optional-locks status --porcelain=v2 --untracked-files=no` | a dot when the tree has changes |
| ahead and behind | `git --no-optional-locks rev-list --left-right --count <default branch>...HEAD`. Measured against the default branch, not the upstream, so a pushed branch with no pull request still reads ahead | `↑3` or `↑3 ↓1` |
| pull request | `gh pr list --state open --json number,headRefName,isCrossRepository,isDraft,statusCheckRollup --limit 100`, once per repository, matched by branch only for same-repository pull requests | `#12`, and draft or open |
| checks | from `statusCheckRollup`: every check passed, skipped or neutral is **pass**; any failure, error, cancel or time-out is **fail**; anything else is **pending** | a tick, a cross or a dot |

Rules:

- git always runs with `--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0`, so the
  board never takes a lock in an agent's checkout. It never fetches.
- No `gh` call for a directory that is not a git repository, or whose
  `origin` is not on GitHub. When `gh` is missing or not signed in, the board
  shows one warning and no pull request state. It never asks for a login.
- A pull request from a fork never matches a branch in the base repository.
  When `origin` is the fork, its pull request targeting the upstream repository
  may be absent. The board lists open pull requests against `origin` only.
- A failed or timed-out call leaves the last good value, with its age.

## 7. Columns (D2, D3)

Six columns, left to right: ATTENTION, PINNED, IDLE, WAITING, WORKING, DONE.

- **ATTENTION**: a person is needed now. An open dialog nobody has answered,
  a failed turn, or an agent that left a shell in its pane (row 2).
  An unexpected close (row 1) goes in DONE (D6).
- **PINNED**: a card you pinned. Pinning is a Phase 2 write, so in Phase 1
  this column is always empty and is not drawn. ATTENTION wins over PINNED;
  PINNED wins over every other column.
- **IDLE**: nothing is happening and nothing is new.
- **WAITING** (D2): roost reports `asking`, or it reports `done` and the
  reply passes the question test.
  A question in a dialog (Claude Code's question tool) is an open dialog,
  so it is in ATTENTION.
- **WORKING**: a turn is running. That includes a held pane, and a dialog
  that `roost answer` answered while its tool runs.
- **DONE**: the turn ended under 30 minutes ago, or you have not read it yet,
  or the pane closed unexpectedly in the last 24 hours (row 1). DONE has
  four groups, each under its own heading in the column, in this order.
  Three come from section 6: **Landing** (a pull request is open for the
  branch), **Ready for review** (the branch is ahead of the default branch
  or the tree has changes, with no pull request), and **Done** (nothing to
  review, or review state unknown). The last is **Ended unexpectedly**: the
  cards of row 1 (D6). An empty group is not drawn.

**The question test** (row 11, changed 2026-12-02 by #28 and #73) extracts
the question line from the transcript or roost's recorded reply, in the
order in section 5. For an `asking` pane the line is optional. If neither
rule finds one, the card still shows the end of the reply as usual. Either
rule can also put a `done` pane in WAITING. A live roost upgrade can leave
the `done` badge on panes whose last turn ended before the upgrade.

The question mark rule, in order:

1. Drop blank lines at the end.
2. While the last lines are list items (after any indent, `- `, `* `, or a
   number and `. `), drop them, with the blank lines between them.
3. If the last line ends in a note in round brackets (brackets inside it
   must balance; only spaces, `*` or `_` may follow it), drop the note. If
   nothing but spaces is left, drop that line too.
4. The reply ends on a question when the last line that is not blank, with
   trailing spaces and `*`, `_`, `)` and `` ` `` removed, ends with `?`.
   That line is the question the card shows.

A question inside the dropped note, or written as a list item, does not
count.

The peck rule (#73). The peck skill (airig 0.13.0, `skills/peck/SKILL.md`,
"A round") tells an agent to close a round of questions with this line:

> Reply `defaults` to take every recommendation, or answer only the ones you want to change.

The reply ends on a question when the last line that is not blank is that
line exactly, with only spaces around it and at most one `>` before it (the
skill shows the line as a quote, and 2 of the 21 pecks measured over every
transcript kept the quote). Any other wording does not count: the rule
matches the skill's fixed line, not a pattern. The line the card shows is
the peck's first question: the nearest line above the closing line that,
after any indent, starts `**Q1` and then no digit, trimmed. When no line
above it does (the questions came in an earlier message), the card shows
the closing line, without the `>`.

The test reads each line once from the end and uses no pattern that can
backtrack, so no reply can stall the board. #5 measured the question mark
rule on real replies, and #73 the peck rule (`docs/findings.md`,
"Transcripts").

### The truth table

The board reads the rows from the top. The first row that matches decides.
Each row is one unit test in #7.

The states the board knows are `working`, `blocked`, `asking`, `done`,
`idle`, `error` and `null`. Any other value falls to row 18.

Inputs: the roost `state`; `dialog` and `dialog.answered`; the held value
from `@roost-background`; whether the pane's `command` is a shell; whether
roost's recorded agent is alive, or which harnesses are alive in the pane's
process tree; the pane's `closed` event, reason and exit details; what the
transcript says (a turn is running, the turn is over, it was interrupted,
it ended on an API error, or it cannot tell); the reply's question test;
the age of `since`; unread.

| # | when | column | chip | reason shown |
|---|---|---|---|---|
| 1 | a `closed` event from `working`, `blocked` or `error` with reason `server-gone`, `unknown`, empty or unrecognized; an `exited` event from those states with a nonzero status or a signal; or an `exited` event from `blocked` or `error` with both exit fields null | DONE, group "Ended unexpectedly" (D6) | failed | "died: the pane closed while it was <from> (<close reason in words>)" |
| 2 | `state` is `working` or `blocked`, the pane's `command` is a shell, roost does not confirm the agent is alive, and the process tree shows no live harness or is unavailable, at two `status` reads in a row | ATTENTION | failed | "died: the agent left and a shell has the pane" |
| 3 | `state` is `error` | ATTENTION | failed | the error reason (section 5) |
| 4 | `state` is `working` or `blocked`, the harness is Claude Code, and the transcript's newest records are Claude Code's own interrupt records, written after `since` | IDLE | interrupted | "stopped by you" |
| 5 | `state` is `done`, `idle` or `null`, and the transcript's last turn ended on an API error | ATTENTION | failed | "API error (<kind>)" |
| 6 | `state` is `blocked`, and `dialog` is `null` or `dialog.answered` is `null` | ATTENTION | needs you | blocked on (section 5) |
| 7 | pinned (Phase 2) | PINNED | the chip rows 8 to 18 give | |
| 8 | `state` is `blocked`, `dialog.answered` is set | WORKING | working | "answered <action>; the tool is running" |
| 9 | `state` is `working`, and the pane is held | WORKING | background | "N background tasks", or "background work" when there is no count |
| 10 | `state` is `working` | WORKING | working | |
| 11 | `state` is `asking`, or `state` is `done` and the reply passes the question test | WAITING | waiting | the question line if the test found one, or the peck's first question |
| 12 | `state` is `done`, and `since` is under 30 minutes old or the card is unread | DONE | done | review state (section 6) |
| 13 | `state` is `done` | IDLE | idle | "done <age> ago" |
| 14 | `state` is `idle` | IDLE | idle | |
| 15 | `state` is `null`, a harness is known, and the transcript says the turn was interrupted | IDLE | interrupted | "stopped by you" |
| 16 | `state` is `null`, a harness is known, and the transcript says the turn is over | IDLE | idle | "no badge from roost; the transcript says the turn is over" |
| 17 | `state` is `null`, a harness is known, and the transcript says a turn is running | WORKING | working | "no badge from roost; the transcript says a turn is running" |
| 18 | anything else: `state` is `null` and nothing can tell, or `state` is a value the board does not know | IDLE (D3) | unknown | why: "no report since restore", "no transcript to read", "roost reported state <x>, which this board does not know", or a reason from section 5 |

Notes on the rows:

- **Row 1** keeps the card after the pane is gone, last in DONE under
  "Ended unexpectedly" (D6, owner, 2026-12-02): a pane that is gone cannot
  be answered, so it does not wait in ATTENTION, and the header's count of
  agents that need you does not count it. The chip stays `failed`. It is
  dismissed per browser session: opening it or marking it read removes it
  for that browser, and after 24 hours it is gone for every browser. A died
  card is unread on a browser's first load (the one exception to section
  8's first load rule). The board finds these from the `roost events` log
  when it starts (section 9), so a restart of the board does not lose them.
  roost 0.18.0 reports how the pane closed in `reason` (#69).
  `roost close`, `roost close --force`, `kill-pane`, `kill-window`
  and `kill-session` remove the card at any state. An empty reason is
  the legacy format. A new reason the board cannot interpret uses the
  same rule as `unknown`. When roost gives exit details, the card and its
  detail page say "exited with status 1" or "stopped by signal TERM", using
  the reported code or signal. With both fields null, an exited pane that
  leaves a died card says "the pane program exited".
- **Any other `closed` event** removes the card. This includes closes
  from `asking`, `done`, `idle` or `null`, every `exited` with status 0 and
  no signal, and `exited` from `working` with both exit fields null.
- **Row 2** (changed 2026-12-02 by #93 and #109). A shell in the pane does
  not prove the agent left. tmux names a pane after the leader of its terminal's
  foreground process group, so a harness that runs a shell command in the
  foreground (Codex runs each tool call as `/bin/zsh -lc …`), or a script
  that runs a harness, shows a shell while the agent works. An `agent_alive`
  of `true` confirms the agent is alive. With `false`, `null` or a missing
  field, the board checks the process tree for a live harness because a
  clock correction can make roost report `false` for a live agent
  (roost#371). If the check has no process evidence, the shell alone decides.
  A failed `ps` is a warning. Row 2 waits for two reads in a row with the
  agent gone because the pane's command can change during startup.
  `status --json` shows the stored badge, and roost clears a dead agent's
  badge only when `send`, `read` or `wait-done` runs. `docs/findings.md`,
  "Row 2 on the live fleet", has the measurement.
- **Row 4.** After Esc, or No at a Claude Code dialog, Claude Code fires no
  hook. roost clears the badge only when `send`, `read` or `wait-done` reads
  the transcript and finds Claude's own interrupt records written after the
  badge (`state-badges.md`, Claude Code; roost measured the records on
  Claude Code 2.1.310). Until then `status --json` still says `working` or
  `blocked`. The board makes the same check on the transcript it already
  reads. When roost has cleared the badge, `state` is `null` and row 15
  applies.
- **Row 8 has a known gap.** `dialog.answered` is set only by `roost
  answer`. A dialog answered by hand in the pane leaves it `null`, so the
  card stays in ATTENTION until the tool ends and the next hook fires. In
  Phase 1 every answer is by hand. For most tools this is seconds; for a
  long command it is the whole run. Section 11 asks roost for a fix.
- **Rows 4, 5 and 15 to 17** need the transcript to say "interrupted", "an
  API error (<kind>)" and "a turn is running". These are not yet measured on
  the versions in use. #5 measures them first and records them in
  `docs/findings.md` (plan section 10).
- **Sessions outside roost** are not in the table. They show greyed, in
  WORKING when `claude agents` says `busy` and in IDLE otherwise, with the
  chip "outside". Whether `busy` means a turn is running is not yet measured
  (plan section 10).
- **D3, the other way**: row 18 in ATTENTION. It is the safer mistake, but at
  the measured fleet about four cards would sit in ATTENTION until their
  agents next took a turn, and a column that is never empty stops being
  read.

### Order within a column

Cards keep roost's own layout order: tmux session name, then window number,
then pane number. Sessions outside roost come last, by `startedAt`. A card
moves only when its column changes or the panes are moved in tmux. It needs
no store. In Phase 2 a card moves to the top of its column when you send to
it.

## 8. Unread

The store keeps, per browser session and per card key, the last turn seen,
its session id, and when.

- When a browser session first loads the board, every card is marked seen at
  its current turn, except died cards (section 7, row 1). Nothing else is
  unread on a first visit.
- A card that appears later starts seen at its current turn.
- A card is **unread** when a turn ended after the one seen: an event to
  `done`, `error` or `idle`, or a new dialog (`blocked`, or `blocked_on`).
  A new session id on the card (a `/clear`) makes it unread only when such a
  turn ends.
- Where roost records no turn numbers (`turn` is `null`), the time of the
  last such event is compared with the time seen.
- Opening a card marks it seen at its last ended turn; a turn still running
  is not marked. "Mark all read" marks every card the same way.
- The board offers All and Unread, a "needs you" filter (ATTENTION and
  WAITING), and one key to jump to the next card that needs you.

Unread changes the column (row 12), so DONE and IDLE are per browser
session. The server keeps one model of the fleet and works out the
per-browser fields (`unread`, and the column and group they decide) when it
writes each browser's feed lines.

Deleting the store loses only these marks. Every card comes back, read.

## 9. The model, its cost, and the targets (D5)

A full build costs about 2 s at 70 panes (`docs/findings.md`), so the board
never rebuilds per change. The server keeps one model of the fleet and
updates it in place.

### Its life

1. **Start.** Read `status --json` and the pane options. Then read the whole
   `roost events` log once, without `--follow`. From it take, for each pane
   in the model, the `reason` and `turn` of its last line; and for each
   `closed` line in the last 24 hours that matches row 1, for a pane not
   in the model, a died card. Keep the last line's `cursor`.
2. **Follow.** Start `roost events --follow --since <cursor>` (no `--since`
   when the log was empty). Apply each line as below.
3. **When `--follow` ends.**
   - Exit 0 (the server stopped) or 2 (no server): empty the model, show the
     warning "roost is not running", and send a `hello` with no cards. Read
     `status --json` every 5 s. When it says `running: true`, go to step 1.
   - Exit 3 (the cursor left the log): go to step 1.
   - Exit 1 with the log off (`ROOST_EVENTS=""`): show the warning "roost's
     event log is off; the board updates every 2 s", and read `status
     --json` every 2 s instead.
4. **A new server.** When an event line's `server` differs from the one
   before, the tmux server has restarted and every `%N` may mean another
   pane. Go to step 1.
5. **A pane that is gone with no `closed` line** (a server that stopped
   writes none, and a pane whose lines rotated out gets none): when a
   `status` read no longer lists a pane in the model, the card is removed
   with a `gone` line. It is not shown as died: there is no evidence of how
   the pane closed. The model keeps the pane's last facts for 30 s so a late
   `closed` line from the same server can still make a died card with the
   original key and name (#127).

### Applying an event line

- `event` is `state` or `blocked_on`: set `state` to `to`, `since` to `ts`,
  and `turn`; keep `reason` when `to` is `blocked` or `error`.
- `to` is `blocked` (either event): the stored `dialog` is set to "not read
  yet", which row 6 treats as unanswered, until the next `status` read
  fills it. A new dialog is never shown as answered.
- `from` is `blocked` and `to` is not: the stored `dialog` is cleared.
- `to` is not `working`: the stored held value is cleared.
- `event` is `closed`: row 1, or the card is removed. A second `closed`
  line for a pane already closed (same boot key, same `%N`) changes nothing:
  tmux gives no `%N` to a second pane while its server runs. Seen once in
  CI (#78), where it made a second died card with no name.
- A `status` read that started before an event line for a pane arrived does
  not overwrite that pane's `state` and `since`: the event is newer.

### When each source is read

| what | when | cost it was measured at |
|---|---|---|
| `roost events --follow` | one process for the life of the model (above) | nothing between lines |
| `roost status --json` and the pane options | after a batch of event lines (wait 500 ms for more, then at most once every 2 s); after a line for an unknown `%N`; every 10 s otherwise. Never two at once | 0.7 to 1.2 s, plus 25 ms |
| transcript summary | for a card whose transcript changed size or time, checked at each `status` read and each event for that card. Only the tail is read | 0.7 s for all, cold; a file check when nothing changed |
| `roost read --json` | once per finished turn, only for a harness whose transcript the board does not read; and in the card detail | 0.4 s a call |
| git (section 6) | at each turn end, for that card's directory; every 60 s for the directories of cards in DONE. At most four git processes at once | 70 to 140 ms a call |
| `gh pr list` | every 120 s per repository that has a card in DONE; at a turn end in that repository, at most once every 60 s | about 0.8 s and 1 to 2 GraphQL points a call; at most 60 calls an hour per repository |
| `claude agents --json` | every 30 s, when `claude` is on the `PATH` | 0.6 s |
| the tick | every 30 s: rows that depend on time (DONE after 30 minutes, died cards after 24 hours) are checked again, and a `card` line goes out for each card that moved | none |

### Targets (D5)

The plan's target was a full board build under 300 ms. A full build cannot
meet it while `status --json` costs more than that. The targets are:

- **First paint in 300 ms**, at 60 cards: measured in the server, from the
  request arriving to the last byte of the page sent, with the page rendered
  from the model. When the board server has just started and has no model
  yet, the first request waits for the first build (about 2 s) and then
  renders the real board, never a spinner.
- **A change on screen within 1 s**: measured in #7's browser test, from a
  `roost state working` on a throwaway pane returning to that card being
  visible in WORKING. roost checks its log twice a second; the board sends
  one feed line per changed card. This covers what an event line carries
  (state, since, turn, reason).
- **Fields only `status --json` gives** (the dialog, the held count, the
  subagent count, identity) follow within about 5 s: up to 500 ms of
  batching, up to 2 s of spacing, and the call itself.
- `scripts/measure/board-build.mjs` measures only the cost of a full build,
  for comparison. The cost of `status --json` is roost's to lower; the board
  asks roost for it (section 11) and does not depend on it.

## 10. The live feed (D4)

The board page reads the feed from one streaming litro Server Action, as
NDJSON: one JSON object per line. Whether such a stream lives for minutes
under Nitro's dev server is not yet measured (plan section 8, item 4); the
drop rules below hold either way.

Every line has `v` (the feed's version, `1`), `t` (its type), `seq` (one
higher than the last line in this stream, starting at 0) and `at` (the
server's time, epoch milliseconds).

```json
{"v":1,"t":"hello","seq":0,"at":1796140000000,"model":"m-5f2c","cards":[],"warnings":[]}
{"v":1,"t":"card","seq":1,"at":1796140001200,"card":{}}
{"v":1,"t":"gone","seq":2,"at":1796140003000,"key":"p-k7q-2x9-z"}
{"v":1,"t":"warn","seq":3,"at":1796140004000,"warnings":[]}
{"v":1,"t":"beat","seq":4,"at":1796140019000}
```

| type | carries | the page |
|---|---|---|
| `hello` | every card, every warning, and `model`: an id that changes each time the board server starts | replaces the whole board. If `model` differs from the last `hello` this page saw, the page reloads, because the server's code may have changed |
| `card` | one whole card | replaces the card with that key, or adds it |
| `gone` | a key | removes that card |
| `warn` | the whole list of warnings now | replaces the warning list |
| `beat` | nothing more; sent when 15 s pass with no other line | notes the stream is alive |

### The card object

This spec owns these names. #4 and #5 produce the values; #7 and #8 read
them. A value the sources could not give is `null`; the page shows section
5's "shows when unknown" text for it. Every field is always present.

| field | type | from section 5 |
|---|---|---|
| `key` | string | key |
| `origin` | `"roost"` or `"outside"` | origin |
| `pane` | `{"roostId": string or null, "id": string, "session": string, "window": integer, "index": integer}`, or `null` outside roost | |
| `name` | string | name |
| `harness` | string or `null` | harness |
| `dir` | string or `null`, with the home folder shown as `~` | directory |
| `project` | string or `null` | project |
| `branch` | string or `null` | branch |
| `column` | `"attention"`, `"pinned"`, `"idle"`, `"waiting"`, `"working"` or `"done"` | column |
| `group` | `"landing"`, `"review"`, `"done"` or `"ended"` in DONE; `null` elsewhere | DONE's groups (`"ended"`: row 1, D6) |
| `chip` | `"needs-you"`, `"failed"`, `"working"`, `"background"`, `"waiting"`, `"done"`, `"idle"`, `"interrupted"`, `"unknown"` or `"outside"` | status chip |
| `reason` | string or `null` | the reason the truth table gives |
| `since` | integer (epoch seconds) or `null` | since |
| `turn` | integer or `null` | turn |
| `prompt` | `{"text": string, "at": integer or null}` or `null` | last prompt |
| `reply` | `{"text": string, "at": integer or null, "final": boolean}` or `null` | end of last reply |
| `context` | `{"used": integer, "window": integer or null}` or `null` | context bar |
| `subagents` | integer or `null` | subagents |
| `background` | integer, `"held"` (no count), or `null` (not held) | background work |
| `review` | `{"added": integer, "removed": integer, "dirty": boolean, "ahead": integer or null, "behind": integer or null, "pr": {"number": integer, "draft": boolean, "checks": "pass", "fail", "pending" or null} or null, "at": integer}` or `null` | review state |
| `unread` | boolean, for this browser session | unread |
| `notes` | list of strings | notes |
| `order` | `[string, integer, integer]`: tmux session name, window, pane | order within a column |

A card carries no transcript path and no path outside `dir`. A warning is
`{"code": string, "text": string}`. The codes are `roost-down`,
`events-off`, `claude-missing`, `gh-missing`, `gh-signed-out` and
`read-failed` (a source timed out or failed; `text` names it). A new code
may be added without a new `v`; the page shows `text` for a code it does not
know.

### When the stream drops

No line for 35 s, a `seq` that skips a number, a line that is not JSON, a `v`
the page does not know, or the connection closing: each counts as a drop.
Then the page:

1. says so at the top, in words: "Live updates stopped at 11:07:42. The
   board below is from then.";
2. greys every card, so an old board is never shown as current;
3. tries again after 1, 2, 4, 8 and 16 seconds, then every 30 seconds, each
   wait with up to 20% random spread;
4. on the next `hello`, replaces the board and removes the notice.

While the tab is hidden, the page closes the stream. When the tab shows
again, it opens a new one and gets a new `hello`.

D4, the other way: every line a whole board. It is simpler for the page, but
at 70 cards that is about 70 KB a line, sent on every change, which is too
much for a phone on the move (Phase 4).

### The session filter (#81, #102)

The page can show only some tmux sessions. The feed still carries every
card, and the store keeps nothing: the filter is the page's alone
(`board/sessions.ts`).

- A row of chips under the board's name: "All", one chip per session in
  roost's order with its card count, "Outside roost" for the sessions
  outside roost, and "Group by session". The row shows while the board has
  two sessions or more, or while a session is selected or the board is
  grouped.
- The chips **select what to show** (owner, 2026-12-02). With nothing
  selected, the board shows every session and "All" is on. A click on a
  session's chip adds it to the selection, and the board shows only the
  sessions selected. A click on a selected chip takes it out; taking out
  the last one shows every session again. "All" clears the selection. No
  click can make the board show no session.
- A selected chip is filled; a chip not selected is plain. Each chip is a
  button with `aria-pressed`.
- A selection of every session on the board is still a selection: a
  session that starts later is not shown until it is selected. Its chip
  still shows its count, and a mark while one of its agents needs you.
- What is not shown is counted, never lost: a line says what is shown
  ("Showing 1 of 2 sessions, 1 of 3 agents"), the summary says how many
  agents that need you are in a session not shown, each column says how many
  more cards it holds, and the tab's title counts every agent that needs
  you.
- When the sessions selected have no agent now (they ended, or a bookmark
  names one that is gone), the board shows no card and says so; their chips
  stay, selected, so they can be cleared.
- The selection is kept in the address, `?session=a,b` (no `session` means
  All; `group=session` groups), so a view can be bookmarked, and in the
  browser's local storage, so a plain visit comes back to it. An empty
  `session=`, which PR #90 wrote for "no session", now reads as All. A
  card's link carries the filter, so its way back keeps it.

## 11. What roost could give the board

None blocks Phase 1. Each would let the board drop a fallback or a gap.

- A cheaper `status --json` (section 9).
- `blocked_on`, `error_reason` and the held value in `status --json`, so the
  board needs no pane-option read.
- `status --json` applying the interrupt check that `send`, `read` and
  `wait-done` apply, so row 4 can use roost's answer.
- roost 0.20.0 adds `agent_alive` to `status --json` (roost#361). It
  reports `true` or `false` for the recorded process and `null` without
  evidence. The board trusts `true` in row 2 and checks the process tree
  otherwise (section 3, #109).
- roost 0.20.0 adds `exit_status` and `exit_signal` to `closed` lines
  (roost#360), for commands started by roost on tmux 3.6 or later with
  the current roost config loaded. When roost has no exit evidence,
  the fields are null or absent and the board uses the legacy close
  rules (row 1, #109).
- A way to tell that a dialog answered by hand has closed while its tool
  runs (row 8's gap).
- roost#315: a `codex exec` run from a Claude Code pane must not take over the
  pane's identity or badge.
- roost#227 (opencode 2's question reads working), roost#152 (opencode's
  server API), roost#76 (a fresh pane is not listed before its first turn).
- roost 0.19.0 adds the `asking` badge (roost#365). The board maps
  `asking` from `status --json` or a state event's `to` field to WAITING
  with the `waiting` chip on the board and the fleet graph (#80). A
  subsequent state event with `from: "asking"` takes the card to the new
  state. For an event to `asking`, `reason` is the rule that matched
  (`peck`, `question` or `ask`). The question text comes from the reply.
  `read --json` uses the existing reply format. The board's fixtures
  record all three reasons on roost 0.20.0 (#108, #109).

## 12. How this is checked

The oracle is automated, in the tasks that build on this spec:

- every row of the truth table, and every rule under "Applying an event
  line", is one unit test in #7, over a recorded `status --json` document,
  event lines and a fixture transcript;
- each field's "shows when unknown" is a unit test in #4 or #5, with the
  source missing;
- the feed's drop rules are a browser test in #7: a planted stream that skips
  a `seq` must make the page show the notice;
- the two D5 targets are measured in #7 as section 9 says, and the numbers
  go in its pull request.
