# boardwalk: a board over a roost fleet, design and execution plan

First written 2026-09-29 against roost `0.6.1` and litro `0.17.2`. Revised
2026-12-01 against roost `0.14.2` and litro `0.18.0`: the project was renamed
to boardwalk, Phase 0 is done, fan-out moved into roost (D3), and the phases
gained the ideas listed under each. Brought up to date the same day for roost
`0.15.1`: spawn into a worktree (R4) shipped in 0.15.0, fan-out (R9) is
designed, and roost #311, which blocked it, is fixed in 0.15.1.

## 1. Verdict in one paragraph

A board in the browser, and on a phone, over every agent in a roost fleet is
possible, and most of it is already there. roost is the terminal driver and
most of the state: it runs each agent in its own tmux pane, badges it from the
harness's own hooks, and gives every write a verb (`send`, `answer`, `spawn`,
`close`). litro is the web stack: one Nitro server, Lit components rendered on
the server, and a request gate for every write. What boardwalk adds is the
part that only exists because there is a browser: the board itself, its
store, its logins and devices, and its phone alerts. It ships as a **roost
extension** (`roost ext install beatzball/boardwalk`, `needs: ["fleet"]`), not
inside roost core, so roost stays a bash tool and the board is pinned, diffed
and asked about like any other extension.

## 2. What the board must do

| Capability | How boardwalk does it | Depends on |
|---|---|---|
| Find every live agent | `roost status --json`; sessions outside roost (from `claude agents --json --all`) shown greyed, not drivable | roost R1 |
| Know the state of each one | roost badges (`working`, `blocked`, `done`, `idle`, `error`) plus the transcript's last message for turn-over; `roost events` for changes | roost R1, R2, R7 |
| Know what a dialog asks | `@roost-blocked-on` and the dialog fingerprint; the transcript's pending tool call; the screen as narrow evidence | roost R3 (#93) |
| Show the conversation | read the harness's transcript; `roost read --json --turn N` for replies | transcripts in `~/.claude/projects`, `~/.codex/sessions` |
| Subagents and background work | roost's subagent count and background-work badge; subagent records beside the transcript | roost R5 |
| Context, API errors, an expired login | transcript `usage`, `isApiErrorMessage`, `error` fields | transcripts |
| Send a prompt | `roost send --from board:<session>`; a board queue that sends one item when the pane is `done` or `idle` | roost R6 |
| Stop | `roost interrupt`, not built yet: `roost answer` refuses a working pane (corrected 2026-12-27) | roost R10 |
| Approve, deny, answer a question or another dialog | `roost answer` with `--expect`. An MCP form and a folder-trust dialog also badge the pane `blocked`; the board shows them and never types into them | roost R3; roost #106 (0.14.3); R4's trust watcher (0.15.0) |
| Close | close macro, wait for the turn, then `roost close`; hold when the tree has uncommitted changes or a worktree is left | roost R8 |
| Resume, fork, attach | `roost spawn` (and `roost revive` after a crash) | roost |
| Rename | `/rename` live; for a closed chat, the harness's own rename record | transcripts |
| Pin, order, unread | the board's store | boardwalk |
| Dispatch new work | `roost spawn --worktree [--base REF] --cwd DIR`; `roost worktree list` and `remove` | roost R4 (#40, 0.15.0); roost #311 (0.15.1) |
| Fan-out and best-of-N | `roost fanout new`, `add`, `wait`, `read`, `status`, `list`; the board shows each worker and compares results | roost R9 (#288) |
| Sign-in status | `claude auth status --json`, `codex login status` | the CLIs |
| File viewer and attachments | scoped reads (section 5); attachments under XDG state | boardwalk |
| Remote access | Tailscale Serve first, Cloudflare Access second | D2 |
| Phone alerts | Web Push from the board's server | boardwalk |
| Install | `roost ext install`, pinned to a commit | roost |

## 3. What roost and litro already cover

### roost covers (no new code)

| Board need | roost has | Note |
|---|---|---|
| A terminal host for every agent | tmux `-L roost` server, stable pane IDs (`p-xxx-xxx-x`), `roost spawn` / `split` / `view` | IDs survive save and restore |
| Type a prompt | `roost send` | bracketed paste, verifies submit, **refuses a blocked pane**, prints the turn it started, `--when-idle`, `--from` |
| Read a reply | `roost read [--turn N] [--json]` | the harness's own last message, kept whole on disk per turn, survives a closed pane |
| See the screen | `roost screen` | |
| Wait for an agent | `roost wait-done --turn N` | error, timeout and died are distinct exits |
| State for five harnesses | hook-driven badges for claude, codex, opencode, copilot, pi | each codex pane roost starts badges itself (0.14.4, #145); a codex typed by hand from Homebrew still shares one server (#297) |
| Session identity | session id, cwd, harness and transcript path on each pane, in `status --json` | R1, shipped |
| A stream of changes | `roost events` | R2, shipped |
| Answer a dialog | `roost answer`, a person's verb, refused from an agent's pane | R3, shipped |
| Close one agent | `roost close` | R8, shipped |
| Start work in its own worktree | `roost spawn --worktree`, `roost worktree list` and `remove`; branches `roost/<name>-<suffix>`, based on the freshly fetched default branch | R4, shipped in 0.15.0 |
| A dialog nobody reported | a watcher badges a folder-trust dialog `blocked` (0.15.0); an MCP form badges `blocked` (0.14.3); `send` refuses both | a person answers them |
| Install hooks | `roost install` and roost-owned wiring, no edit to user config | |
| Several machines | `roost ssh` | #85 designs the rest |
| Install the board | `roost ext install <repo>` pinned to a SHA, `needs` shown before install, diff on update | |

### litro covers (no new code)

| Board need | litro has |
|---|---|
| One server for pages and actions | one Nitro server, one port in dev and prod, one middleware layer |
| Page data and writes | `definePageData` for SSR, Server Actions (`*.server.ts`) for write verbs, typed end to end |
| A CSRF gate | the Server Actions gate stack: `Sec-Fetch-Site` must be `same-origin` or `none`, the `Origin` host must match the request host, a custom header on POST |
| A live feed | an action that returns an async iterable streams NDJSON to the client (`@beatzball/litro/stream`) |
| Raw file routes | `server/api/` h3 handlers |
| Components that render on the server | Lit web components with Declarative Shadow DOM, so the phone gets HTML first |
| PWA manifest, service worker | `public/` static assets |
| A store | Node's `node:sqlite`, on the Node target |

## 4. What has to be built

### 4.1 In roost

| # | Primitive | Why the board needs it | Status (2026-12-01) |
|---|---|---|---|
| R1 | Session identity on the pane, in `status --json` | every card keys on session id, pane and transcript | shipped (#141) |
| R2 | `roost events` | a push feed instead of polling | shipped (#98) |
| R3 | `roost answer` with a dialog fingerprint | the human's verb for dialogs, kept out of the web app | shipped (#142, #93) |
| R4 | `roost spawn --cwd DIR --worktree` | dispatch new work into its own worktree | shipped (#40, 0.15.0) |
| R5 | Subagent count and background-work badge | WORKING stays right while helpers run | shipped (#97, #188, #193) |
| R6 | `roost send --from LABEL` | an audit trail of who sent what | shipped (#56) |
| R7 | Turn-over from the transcript | a turn that is over reads as over | shipped (#95, #105) |
| R8 | `roost close` | end one agent the harness's own way | shipped (#143) |
| R9 | Fan-out: start N workers, wait for all, read each report | agents run it, so it is roost's job (D3) | designed (#288); its blocker #311 is fixed (0.15.1) |

R9's design is roost's `docs/airig/specs/2026-12-01-worktree-spawn-and-fanout-design.md`:
the verbs `roost fanout new|add|done|wait|read|status|list|forget`, a
manifest per fan-out, a worker is done only when `roost fanout done` runs for
it (a worker whose turn ends without it reads `idle`), and a worker whose pane
closes reads `gone`, never in its first 15 seconds.

Fixed on 2026-12-01 in 0.15.1: a send right after a spawn could answer a
trust dialog that had not drawn yet (#311). `send` now waits for a freshly
spawned pane and checks again before every key. The board needs roost 0.15.1
or later from Phase 2 on.

Still open in roost and worth doing before the phase that needs them:
a fresh pane has no badge before its first turn (#76), which Phase 2 needs so
the board can tell a new pane is ready; opencode 2 has no transcript, so its cards
need its server API (#152); repository and branch per pane (#45); a codex typed by hand from
Homebrew shares one server (#297).

### 4.2 In litro (none blocks Phase 1; not filed yet)

| # | Ask | Why |
|---|---|---|
| L1 | A documented **live-tail GET** helper (SSE or NDJSON replay-then-tail) with a client helper | the board's live feed; a POST stream works today |
| L2 | A **"local tool" preset**: bind `127.0.0.1`, Host allowlist, cookie-bound CSRF token for actions, `Cache-Control: no-store`, and a `create-litro` recipe | every local web tool needs this |
| L3 | Document how a Nitro middleware reads the **socket peer address** on the Node target, and that it is absent on edge targets | the remote gate needs it |
| L4 | Verify **URLPattern on iOS Safari** for `litro-router`, or ship the polyfill path in docs | the board must work on a phone |
| L5 | Confirm **SSR of a page whose data changes every second** does not fight hydration | the home page |

### 4.3 The board itself (this repository, a roost extension)

- **Shape**: manifest `needs: ["fleet"]`, commands `board` (run the
  supervisor), `board setup`, `board status`. `roost ext install` pins it.
  State under `ROOST_EXT_STATE`: `board.db`, `.env`, logs.
- **Stack**: litro fullstack recipe, Lit, SSR, Node target, Nitro. One Server
  Action per write verb. One streaming action for the live board.
  `server/api/` for raw files. `node:sqlite` for the store.
- **Sources of truth**, in this order: roost (`status --json`, `read --json`,
  pane options, `events`), then transcripts, then `claude agents --json --all`
  for sessions that are not in a roost pane (shown, not drivable).
- **Every write goes through a `roost` verb**: `send` (prompts), `answer`
  (dialogs), `spawn` (dispatch, resume, fork), `close` (close). The board never
  calls `tmux send-keys`. A prompt and a dialog answer are two code paths with
  two guards.
- **Columns**: ATTENTION, PINNED, IDLE, WAITING, WORKING, DONE. DONE splits by
  review state once Phase 1 reads it (section 6).
- **The store holds only** what nothing else records: pins, unread marks, the
  board queue, dispatch intent, devices, settings and the audit log. Deleting
  it loses no session.
- **The code is written here** (D4). Behaviour of Claude Code, Codex and the
  other harnesses is measured by this project and recorded in
  `docs/findings.md` with the version it was measured on.

## 5. Security model

Threats, most serious first.

| Threat | Control |
|---|---|
| **An agent on the same machine drives the board.** A prompt-injected agent could approve another agent's dialog through the board's own API | every write needs a **session cookie** the browser got on its first local visit (`HttpOnly`, `SameSite=Strict`, 32 random bytes, in the store). Agents in panes have no cookie. `roost answer` also refuses a caller inside an agent's pane |
| **Reaching the board means a shell on the machine** | say so in SECURITY.md; an **audit log** of every write with identity (cookie id, Access email, Tailscale login), target pane and text hash; `roost send --from board:<id>` |
| **Another website drives localhost** (DNS rebinding, CSRF) | litro's gate (`Origin`, host, `Sec-Fetch-Site`, custom header) plus one Nitro middleware for the peer address and a Host allowlist. Every POST route is checked, not only page actions |
| **A password in clear on the LAN** | no such mode. Remote access is **Tailscale Serve** (HTTPS, device identity, `Tailscale-User-Login`, nothing bound beyond loopback) or **Cloudflare Access** (verify the Access JWT: RS256, `kid` from the team's certs, `aud`, `exp`, `nbf`, 60 s skew). A request over plain HTTP from another machine gets `426` |
| **A tunnel without Access is open to anyone** | refuse to turn the tunnel on unless a probe of the public hostname returns the Access redirect |
| **A lost or stolen phone** | phones join by a **one-use pairing code** shown on the local board, valid for minutes, which becomes a cookie for that one device. A device list with revoke. A read-only "viewer" role. Writes that widen what the next spawn may do (directories, macros, hooks, remote switches) need the local board or a passkey again. Remote switches turn on only from the local board |
| **Any file on disk is readable** | reads **scoped to the fleet**: a pane's cwd, its worktree, the repo's main checkout, paths in a recorded reply; a hard denylist for `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.claude/.credentials.json`, `.env*`, `ROOST_EXT_STATE` and the roost record dir |
| **Dispatch into any directory** | an allowlist: directories with live panes plus configured repos. A directory outside it needs a click on the **local** board |
| **Listing slash commands runs code** (a headless harness loads the folder's MCP servers and plugins) | list only for folders in the allowlist; say so the first time per folder |
| **Supply chain** | `roost ext install` pins a SHA, shows `needs`, diffs on `update`, `verify` detects tampering. Node deps: lockfile, `npm ci`, `osv-scanner` in CI |
| **Secrets in `ps` or in tmux options** | tokens to helper processes by environment only; **never** a board token in a tmux option, which every pane can read. `.env` at 0600 under `ROOST_EXT_STATE` |
| **Attachments in a shared `/tmp`** | under `${XDG_STATE_HOME:-~/.local/state}/boardwalk/attachments/<pane>/`, 0700, uid check, exclusive create; deleted on `forget` |
| **Queued text lands in a dialog** | `roost send` exits 3 on a blocked pane, so the queue cannot type into a dialog |
| **A retry sends twice** | every write carries a client id and a sequence number; a repeat is answered, not done again; an answer to a dialog that is already gone says so |
| **A destructive approval by mistake** | approving a destructive tool (`rm -rf`, a force push, a write to a system path) needs a press and hold, never one tap, and is never offered on a lock-screen notification |
| **Screenshots leak content** | a `sensitive` class and a blur switch |
| **Credentials** | the board never collects, stores or relays Claude.ai credentials or session tokens. Anthropic's terms require sign-in to complete through Anthropic's own flow (code.claude.com/docs/en/legal-and-compliance, read 2026-11-30). The board drives the unmodified CLIs in panes and never the Agent SDK on a subscription login |

### What roost could add for everyone

- A strong "caller is a person" test for `roost answer` beyond `$TMUX_PANE`
  (#105's process-ancestry check is the base).
- `roost doctor` could check that no `@roost-*` option holds anything that
  looks like a secret.

### What litro could add for everyone

- L2, the local-tool preset with a cookie-bound CSRF token, solves the
  "agent on loopback" problem once for every local tool built on litro.

## 6. Phases

Each phase is its own airig design, spec, plan and pane-driven build. One
pane per PR, one worktree per pane, report files, the user merges. Version
bump and changelog inside each feature PR.

### Phase 0: roost groundwork (done)

R1, R2, R3, R5, R6, R7 and R8 shipped in roost 0.7.0 to 0.10.0, between
2026-10-21 and 2026-10-24. R4 (#40) shipped in 0.15.0 on 2026-12-01. R9
(fan-out, #288) is designed; #311, which blocked it, is fixed in 0.15.1.
Only Phase 3 needs R9.

### Phase 1: read-only board

Scaffold with `create-litro` fullstack (Lit, SSR). The home page: six columns
from `roost status --json` plus `events` plus transcript summaries. Card
detail: the conversation from the transcript, the last 100 messages first
with a way to load earlier ones (a transcript's last few MB can hold only a
handful of messages), a reply from `roost read --json --turn N`. Sessions
outside roost shown greyed. Local only, a session cookie, one Nitro gate
middleware, the audit log table. Ships as `roost ext install`.

Also in this phase:

- **Unread and stable order.** A card moves only when you send to it. New
  output marks it unread. All and Unread, mark all read, a "needs you"
  filter, one key to jump to the next.
- **Review state on each card.** The size of the change (`+42 −18`) from
  `git diff --stat` in the pane's directory; whether the branch is ahead, a PR
  is open, and its checks pass. DONE splits into "Ready for review" and
  "Landing". Reading only; no merge button.
- **Filters and a failed state.** Filter by harness, project, host, origin and
  status. "Failed" (an errored turn, a died pane) is its own state, not idle.
- **A chat you can read on a phone.** Tool calls grouped, an icon per tool,
  diffs folded. A prompt the harness took mid-turn is shown too (Claude Code
  records it differently from a typed prompt; see section 10).

Acceptance: Playwright asserts each column is **visible** (not merely a 200)
against a throwaway roost server with two fake agents; the gate refuses
`curl` with a forged `Origin` and no cookie.

### Phase 2: drive

Designed 2026-12-27 in `docs/airig/specs/2026-12-26-phase2-drive-design.md`.
Where that spec and this section differ, the spec wins. The main changes:
approving always needs a press and hold; review comments move to Phase 5; the
close macro moves to Phase 3; Fork replaces resume; a board that may write is
started outside roost; and roost needs new guards first (R10 to R15 there).

Reply (`roost send`, with the board queue sending one item per turn when the
pane is `done` or `idle`), stop (`roost answer --key escape`), approve, deny,
questions and other dialogs (`roost answer`), close (macro, wait, `roost
close`, with holds for uncommitted changes and a leftover worktree), resume
and fork (`roost spawn`), rename, pin. Resume and fork start a new pane, so a
reply sent right after must not land in a folder-trust dialog. roost 0.15.1
(#311) makes `send` wait for a new pane to draw, but only for 15 s, and not
for a command that prints before its harness draws. So the board does not rely
on that wait alone: its first prompt to a new pane goes on the harness's
command line where the harness takes one, and any other send to a new pane
waits until roost reports the pane ready (a badge from the harness's own
hook; roost #76 would give one at session start). A pane still unready, or
`blocked`, gets nothing and shows as needing you.

Also in this phase:

- **One approvals inbox.** Every open dialog in the fleet in one list, oldest
  first, answered in place. One tap for a read-only tool; press and hold for a
  destructive one; the command shown on the card.
- **Every write lands once** (client id and sequence number, section 5).
- **A message that did not send** shows on its card in red with the reason.
- **Review comments.** Line comments on a card's diff go out as one
  `roost send`.

Acceptance: a live drive answers a real permission prompt from the board and
the audit row names the cookie session.

### Phase 3: dispatch, fan-out and best-of-N

roost first: R9. R4 is there (0.15.0). Dispatch follows Phase 2's rule for a
new pane: the first prompt on the command line, no send until roost reports
the pane ready, never on roost's 15 s wait alone (#311 narrowed the race in
0.15.1; #76 would close it). Then the dispatch bar
over `roost spawn --worktree`, a directory picker with the allowlist, macros,
and the fan-out view over `roost fanout status --json` and `roost events`:
one pill per worker with its live state (`working`, `idle`, `done`, `gone`),
and the parent done only when every worker is done or gone. A new agent that
stops on a folder-trust dialog shows as needing you; the board never answers
that dialog itself.
**Best-of-N across harnesses**: one prompt to Claude Code, Codex and
opencode, each in its own worktree (`roost fanout new --worktree`, then one
`roost fanout add` per harness); compare the size of the change, tests,
tokens and time side by side; keep one and close the rest. An origin mark on
each pane (board, phone, terminal, agent).

Acceptance: a three-worker fan-out completes with one wait and the board shows
each worker's report.

### Phase 4: remote and phone

Tailscale Serve mode (identity from headers, checked against a configured
login), Cloudflare Access mode, one mode at a time, switched on only locally.
Device pairing (section 5). A narrow-screen layout, a blur switch,
diagnostics, and a supervisor (health probe, restart, pid files, refuses to
run twice).

**Background push** is the centre of this phase: Web Push from the board's
server, so alerts arrive with every tab closed.

- Two kinds: "needs you" (a dialog or a question) at once; "finished" only
  when the board's queue for that pane is empty.
- Quiet: no push to a phone while you are active at the machine; only to the
  device you used last; nothing for a card you have open.
- Self-clearing: each push carries a tag for its cause, so answering it
  anywhere removes it everywhere.
- Allow and deny on the notification only for read-only tools.

Acceptance: from a phone on the tailnet, approve a prompt; the `curl` matrix
(loopback with and without cookie, LAN address, forged Host, tunnel without
token, plain HTTP from another machine) returns the expected 403, 401, 426
and 200 set, with a planted control.

### Phase 5: files, usage and services

A scoped file viewer with the denylist, a raw route with a `sandbox` CSP, a
fallback to the main checkout when a worktree is gone; attachments under XDG
state; slash-command lists gated by the allowlist. **Usage**: tokens per card
from the transcripts, a plan-limit pace meter, tokens per merged PR, and an
offer to continue when a limit resets. **Search** over past sessions on disk.
ATTENTION shows `claude auth status --json` and `codex login status`. Signing
in stays in each CLI's own flow (section 5); check Anthropic's terms again
before any sign-in help is built.

### Phase 6: several machines

`roost ssh` already forwards verbs. The board reads `status --json` from each
configured host, groups cards by host, and prefixes pane IDs with the host.
Depends on roost #85's design; do not start before it is decided.

## 7. Test strategy

- **The fake is a real throwaway tmux server**, roost's `tests/lib.sh` pattern
  (`mktemp -d`, `TMUX_TMPDIR`, the named-socket guard).
- **Drive real harnesses** against a local Messages-API stand-in, so `answer`
  key maps are proven on the harness version in use and recorded with it.
- **Playwright asserts visibility**, never status codes alone, with a planted
  broken page as the control.
- **An Ubuntu container run before every PR**: tmux 3.4, dash as `sh`, no
  `claude`.
- **The gate has a `curl` matrix** with one row that must fail, so a green run
  proves the check runs.
- **Every measured fact goes into `docs/findings.md`** with the version it was
  measured on and how it was measured.

## 8. Unknowns to measure before Phase 1

The target for a full build was 300 ms. For session identity, roost #141
stamps the pane on the first event. The measurements cover both and the
three remaining questions.

1. [Board build time at 10, 30 and 60 panes](../../findings.md#the-cost-of-a-board-build-issue-10-item-1)
2. [Session identity on start, clear and resume](../../findings.md#session-identity-issue-10-item-2)
3. [URLPattern on iOS Safari (L4)](../../findings.md#phone-routing-issue-10-item-3)
4. [Ten-minute Server Action, buffering and dev reloads](../../findings.md#streaming-a-server-action-issue-10-item-4)
5. [Serve identity headers for a shared device](../../findings.md#serve-and-a-shared-device-issue-10-item-5)

## 9. Decisions

**D1. Where the board lives.** Decided 2026-09-30: A.
Option A: a separate repository installed as a roost extension. roost core
stays bash with no Node dependency; the board is pinned and diffed; `needs:
["fleet"]` tells the user what it can do. Option B: inside the roost
repository under `board/`, which would put a Node toolchain into roost's
installer and tests and the board into every roost release.

**D2. The remote path.** Decided 2026-09-30: A.
Option A: Tailscale Serve first, Cloudflare Access second, no plain-text LAN
mode. Option B: also offer a password over plain HTTP on the LAN. A gives
HTTPS and identity on the LAN with no password in the clear, and
notifications work there.

**D3. Where fan-out lives.** Decided 2026-12-01: in roost. Agents start
workers, wait for them and read their reports, so the verbs belong with
`spawn`, `send` and `wait-done`. The board only shows fan-outs and compares
results.

**D4. Where the code comes from.** Decided 2026-12-01: boardwalk's code is
written in this repository. No code is copied from other projects. How the
harnesses behave is measured here and recorded in `docs/findings.md`.

**D5. The name.** Decided 2026-12-01: boardwalk. The repository had another
name until then; old links redirect.

## 10. Behaviour to measure before relying on it

Each of these shapes a piece of the board. Measure it on the harness version
in use, record it in `docs/findings.md`, and only then build on it.

- Claude Code: whether `status: busy` from `claude agents` means a turn is
  running, or only that the process is alive.
- Claude Code: whether helper agents fire `SubagentStop` with an empty
  `agent_type` and no `SubagentStart`.
- Claude Code: the `waitingFor` values `claude agents` reports, and which keys
  answer each kind of dialog: a permission prompt, AskUserQuestion (single and
  multi select, previews, notes), a tool's own yes/no confirmation, other
  numbered dialogs. Whether keys sent too fast are dropped.
- Claude Code: what `/clear` does to the process and the session id.
- Claude Code: how a prompt taken mid-turn, a task notification and the input
  queue appear in the transcript.
- Claude Code: `--session-id` and `--name` at launch, and forking under a new
  id. roost measured the launch flags on 2026-12-01 (M4 in its
  worktree-and-fan-out spec); boardwalk relies on roost for them.
- Claude Code: whether a permission prompt can be open while the transcript
  does not yet hold its tool call.
- Codex: which keys approve and deny, how a paste submits, and how sessions
  are named. Shared `app-server` hooks: roost 0.14.4 starts codex with
  `--no-daemon` in its panes (#145), so each codex pane reports for itself.
- Both: how an expired login and a server error appear in the transcript.

## 11. What is out of scope, on purpose

- Rewriting roost in Node. roost stays bash; the board is the Node half.
- Driving any terminal other than roost's tmux server.
- Driving a harness through its SDK instead of its CLI in a pane.
- A relay service of our own. Tailscale and Cloudflare Access do that job.
- Windows. WSL is the path, as roost already says (#104).
- A hosted service. Everything runs on the user's machine or tailnet.
