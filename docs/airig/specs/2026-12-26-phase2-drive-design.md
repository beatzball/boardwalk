# Phase 2, drive: reply to agents and answer their dialogs from the board

Issue #147. Written 2026-12-26 against roost 0.20.0, Claude Code 2.1.358 and codex-cli
0.171.0. Status: **agreed 2026-12-27** (section 1).

This spec says what the board may do to an agent, how each action reaches
roost, what the page shows when an action works, fails or cannot be proved,
and who may act. The plan is `docs/airig/plans/2026-09-29-boardwalk-plan.md`
(Phase 2 and section 5). The card, its columns and the live feed are in
`docs/airig/specs/2026-12-01-phase1-card-contract.md`, called "the card
contract" below.

**Size:** Build. **How we know it works:** automated tests, plus one pass by
a person at the end (section 11).

## Words used here

- **pane**, **badge**, **turn**, **the store**, **browser session**: as in the
  card contract, "Words used here".
- **dialog**: a prompt a harness shows that stops the agent until a person
  picks an answer. The pane's badge is then `blocked`.
- **fingerprint**: roost's 12-character name for one dialog, new for each
  dialog. `roost answer --expect <fingerprint>` answers that dialog or none.
- **write**: any request from a page that changes an agent, or that changes
  what the board's store will later do to one. Adding, editing or removing a
  queued text is a write. So are a pin and dismissing a problem.
- **write key**: a secret a browser must send with each write, on top of the
  session cookie (section 4).
- **ledger**: the store's table of writes, one row per write (section 5).
- **delivery**: what roost says about its keys when a verb ends: `none` (no
  key was sent and nothing was made), `sent`, or `maybe` (section 2, R14).
- **unsure**: the board started a write and cannot tell whether it reached
  the agent.
- **hold to approve**: press a button and keep it pressed for 600 ms.

## 1. Decisions

The owner took the recommended answer for all three on 2026-12-27.

| # | question | recommended | the other way, and its cost |
|---|---|---|---|
| D1 | How do you approve? | **Hold to approve, every time.** Deny and picking an answer to a question are one tap | One tap for "safe" tools and hold for the rest, as the plan said. The board must then judge which commands are safe. A harness already runs most read-only commands without asking, so few dialogs would get the one tap, and a wrong judgement runs a harmful command |
| D2 | Do line comments on a diff stay in Phase 2? | **Move them to Phase 5**, with the file viewer | Keep them. The board shows only the size of a change today, so a whole diff view must be built first |

| D3 | Where do you start the board, if it may write? | **In a normal terminal, outside roost**. Any agent can read any roost pane with `roost screen`, so a link printed there can be taken by an agent, and with it the right to approve. A board started inside roost still works, for reading only | Allow writes from a roost pane too. It is handier, but the first program to open the printed link gets the write key |

Everything else in this spec follows from these three, the plan, or a rule in
`AGENTS.md`.

## 2. What the plan got wrong, and what roost needs first

Read in roost 0.20.0's source and docs on 2026-12-26:

- **roost cannot stop a working agent.** The plan says `roost answer --key
  escape`. That flag does not exist, and `roost answer` refuses a pane that
  is not blocked. `roost stop` is another name for `roost kill`: it ends one
  named session, or the whole server. The board must never run it.
- **roost answers only some Claude Code dialogs**: a permission prompt for
  `Bash`, `Write` or `Edit`, and one single-choice question with two to four
  options and no previews. It has no keys for any Codex dialog. The reason it gives is
  roost#145, which is now closed.
- **roost does not keep the whole request.** `@roost-blocked-on` holds the
  tool's name and at most 120 characters. A command cut at 120 characters
  must not be approved from a browser.
- **`roost send` can type into a shell.** When an agent leaves, its pane keeps
  the old badge and identity, and plain `send` then pastes into the shell and
  presses Enter: the shell runs your reply. `send --agent-only` checks this,
  but refuses text of more than one line and an agent that runs under a shell.
- **An exit code does not always say whether a key was sent.** `send`, `close`,
  `spawn` and `revive` can exit 1 after they acted.
- **`roost close` types the exit command without looking at the input box.** A
  half-typed prompt there is sent with it.

`AGENTS.md` section 7 says the board never works around a missing roost
primitive. So these are roost issues, built in roost first:

| # | roost gets | what the board needs from it | blocks |
|---|---|---|---|
| R14, roost#386 | guards on `send` | `--expect-session ID`: type only while that agent session is the live foreground agent of the pane, checked again with every paste and key, also for an agent started from a shell. Text of more than one line arrives as one paste and is submitted once; where roost cannot be sure of that (bracketed paste is off), it refuses before it types. `--expect-turn N`: type only while the pane rests after turn N. An `ended_turn` on `roost events` lines: the turn that really ended, in the number `--expect-turn` takes, because on Pi today the line's `turn` is one too high. `--input-wait S`: how long to wait on an occupied input box. And `--json` prints `delivery: none, sent or maybe` on failure too, as every verb the board writes with must | Reply, Queue, Fork's first prompt, Rename |
| R11, roost#387 | `roost dialog --json TGT`: the open dialog, whole | the fingerprint, the digest, the tool's name, its complete input, a question's text and options, and `complete: false` when anything was cut. The hook writes it together with the fingerprint; the verb fails when the two do not match the pane. Kept in roost's record folder, mode 0600, deleted when the dialog ends | Approve |
| R10, roost#388 | `roost interrupt --expect-session ID --turn N TGT`: send the harness's measured stop key once, only while turn N really runs | a name that is not `stop`; refuses `blocked`, a turn already interrupted (read from the transcript), and a pane held only by background work; measured on Claude Code and Codex, with text in the input box and with prompts queued in the harness | Stop |
| R12, roost#389 | Codex rows in `roost answer` | approve and deny for Codex's command prompt, measured again on the Codex version in use | Codex approvals only |
| R13 | roost#76: badge `idle` at session start | the board can tell that a new pane is ready | Fork |
| R15, roost#390 | `close --expect-session ID`, with `send`'s pane lock, and only when roost can read the input box and it is empty | nothing is typed over a person's text or into another agent | Close |

Each of these ships in a numbered roost release. The board reads `roost
--version` when it starts and turns off what that release does not have, with
the reason: "needs roost X or later". It never tries a verb to see whether it
exists: an unknown word can open a window. When a step in section 9 needs a
newer roost for everything it adds, the `roost` range in `roost-ext.json`
goes up with it.

## 3. What you can do, and when

One **action** is one row. "Allowed when" is checked in the server when the
write arrives, and again just before roost runs. The page uses the same rule to
draw the button, so a button that cannot work is disabled and says why. "Row"
means a row of the card contract's truth table: the rules start from what the
card shows, not from the raw badge, which can be out of date. It is the row the
card has **before** pinning (row 7), so a pin never changes what is allowed.

| action | roost verb | allowed when |
|---|---|---|
| Reply | `roost send --json --from board:<id> --expect-session <s> <pane> <text>` | the agent rests: the badge is `done`, `idle`, `asking` or `error`, or the card is in row 4 or 15 (you stopped it), or there is no badge and the pane is ready (below) |
| Queue a reply | none until its turn comes; then Reply with `--expect-turn` | a turn runs, or a dialog is open |
| Send into this turn | Reply's command | row 9 or 10. A second choice beside Queue, never the default |
| Approve, deny | `roost answer --json --expect <fingerprint> <pane> --approve` or `--deny` | row 6, the dialog's kind is `permission`, and R11 gave it whole |
| Pick an answer | the same, with `--option N` | row 6, the kind is `question`, and R11 gave it whole. Deny is allowed too |
| Stop | `roost interrupt` (R10) | row 10, with a turn number |
| Close | `roost close --json --expect-session <s> <pane>` | the badge is `done`, `idle` or `asking`. Never with no badge: roost then ends the pane without asking the agent, and its turn may still run |
| Fork | `roost spawn --json --cwd <dir> <name> <command>` | the harness is Claude Code or Codex, its session ID is a valid UUID, and the directory exists. Also for a card whose agent has left or whose pane is gone |
| Rename | Reply, with `/rename <name>` | the harness is Claude Code, the badge is `done` or `idle`, and the measurement in section 10 passed |
| Pin, unpin | none; the store | always, for a card with a stable pane ID |

Rules for all of them:

- **Nothing is typed into a pane whose agent has left.** The board already has
  this check for row 2 (`agentLeft` in `server/board/build.ts`). Here it holds
  for every badge. The card then says "the agent left; a shell has the pane"
  and offers Fork. roost checks the same thing at the key (R14).
- **The target is the stable pane ID** (`roost_id`), never `%N`, which tmux
  gives out again after a server restart. A card with no stable ID takes no
  writes except Fork, which acts on no pane.
- **The page says what it saw.** Each write carries the agent session ID the
  page was showing, and the ledger keeps it. The board refuses when the pane
  has another session, and R14 makes roost refuse too, because the session can
  change while roost waits. Your text stays in the box.
- **Old data allows nothing.** While the board's last read of the fleet
  failed, or roost is down, every action is off.
- **A session outside roost takes no writes.** Its card says so today.
- **The board never uses `--force`**, on any verb.
- **One write at a time per pane**, in the order they arrived. At most four
  panes at once.
- **A pane with no badge is ready** when roost has recorded the harness and
  session for it, which only the harness's own hook does. Many panes have no
  badge after a restore, and they must take a reply. The exception is a pane
  made by Fork: it is ready only when it has a badge (R13). Until
  then its card says "starting". The ledger keeps the new pane's ID. If roost
  did not give one, or the write is unsure, every pane with no badge that
  appeared after that write began counts as starting.

### Reply

The box is on the card's detail page, below the header. Enter adds a line;
Command-Enter or Control-Enter sends. A reply is at most 64 KB. Text that
starts with `!` runs as a shell command in Claude Code and Codex, and the box
says so before you send. If someone has text in the agent's input box, roost
waits 30 s (`--input-wait`) and then sends nothing. A person who starts to type
in the pane after roost's last look can still mix with the reply; roost says so
in its own docs, and the board cannot prevent it.

A draft is kept in the browser. Send freezes a copy of it (section 5). Each
edit gives the draft a new revision number. When the send is proved, a tab
clears its box only if it still holds the revision that was sent.

### Queue

The queue is the board's, in the store, one list per pane, oldest first. You
can edit and delete an item while it is `queued`; once the board has taken it
to send, it cannot change. The board sends **one** item after a turn ends.

A turn end counts only when all of these are true:

- a `roost events` line says the pane went to `done` or `idle` and gives an
  `ended_turn` N (R14);
- the board has read the reply of **that** turn, and it passes no question
  test;
- the pane still has the item's session.

The board then sends with `--expect-turn N`. If you started a turn in the
pane in the meantime, roost types nothing and the item waits for the next end.
The ledger keeps N with the item, and takes one automatic send for each pane,
session and N, so one turn end never sends two items, also after a restart. An
item queued while the pane already rests after turn N counts as "after turn
N".

Everything else holds the queue, and the card says why: the agent asked you a
question, the turn failed, you stopped it, roost gave no turn number, the reply
could not be read, or the item before it failed, is unsure, or started no turn
(exit 4). "Send next now" is then a normal Reply, with Reply's rules.
After you dismiss the item before it, the queue goes on from the next turn end.

A new session (`/clear`) holds the queue for good: each item belongs to the
conversation it was written for. You can copy an item to the reply box or
delete it. The queue does not use `roost send --when-idle`, which keeps a
process waiting per item. A queue survives a restart of the board.

### Dialogs

- **The whole request is shown**, from R11 and only to a browser with the write
  key (section 4), as text in a fixed-width font.
  Characters that do not show or that change the direction of text are drawn
  as visible marks, so a command cannot look like another one.
- **Not whole, not answerable.** If R11 says `complete: false`, or the request
  is over 256 KB, the card says "answer this in its pane".
- **Every other dialog is answered in its pane**: an MCP form, a folder-trust
  dialog, a plan, several questions at once, a subagent's dialog, and any
  dialog with no measured keys. The inbox still lists it, with the pane's
  stable ID and its session and window, and no buttons.
- **What you see is what you approve.** The panel is one unit: the pane, the
  session, the fingerprint, the digest, the text, and the buttons. It is
  replaced whole or not at all, and a late reply for another fingerprint is
  dropped. The press, and the keyboard's Confirm, carry the fingerprint and
  digest the panel had when they began. If the dialog changes before they end,
  they are cancelled. The server also refuses a press for a request it did not
  serve to that browser session.
- **One dialog, one answer.** The ledger takes one answer per fingerprint. A
  second is allowed only after one with delivery `none`. An `unsure` answer is
  never tried again. A result changes only the dialog with its fingerprint.
- **The board never sends "always allow"**. roost has no key for it.
- **After Deny**, the agent stops. The reply box takes the focus so you can
  say what to do instead.

### Close

A click on Close opens a panel and closes nothing. The panel reads git at that
moment and shows changed files, untracked files, and commits that are in no
remote branch this checkout knows of (the board does not fetch). When there are
none, "Close agent" is one tap. When there are some, or git cannot be read,
that button needs a hold. This is the plan's hold for uncommitted changes.

The board does not remove worktrees in this phase. `roost worktree remove`
deletes files that git ignores, such as a local note or an environment file,
and keeping the branch does not bring them back. When roost made a worktree for
the pane, the panel shows its path and says that it stays.

Asking the agent to finish up before a close (the plan's "macro") moves to
Phase 3, where macros are built. Until then, send it as a reply.

### Fork

Fork opens a new pane that continues a copy of the conversation. It runs
`claude --resume <id> --fork-session` or `codex fork <id>`, and leaves the old
pane as it is. It is also how you continue after an agent left its pane or a
pane ended unexpectedly.

The plan also asks for resume. `roost revive` is not used here: in the same
pane it replaces the shell, with any command you were typing, and it refuses a
pane whose old badge still says `working`. For a pane that is gone it takes
only `%N`. A person can still run it by hand. Finding conversations that have
no card is Phase 5's search.

The command line holds only fixed words and an ID checked as a UUID, because
roost runs it through a shell. So the board gives no first prompt there: you
type it once the pane is ready. This changes the plan, which put the first
prompt on the command line.

### Pins

One list for the whole board, not one per browser. A pin is removed when you
unpin, or when roost's event log says the pane closed. A card that is missing
because roost is down or being restored keeps its pin. This turns on row 7 of
the card contract's truth table.

## 4. Who may write

Today a read needs the session cookie, and that is not enough for a write:
the browser sends that cookie to every server on `127.0.0.1`, on any port
(#24). An agent's own dev server could log it and use it.

So each write needs **two** things:

1. the session cookie, checked by the gate as today;
2. the **write key**: 32 random bytes made when a **write link** is opened.
   The server's redirect carries it after the `#` of the address, which a
   browser never sends to a server. A script file on the page puts it in
   `localStorage` and clears the address. The browser keeps `localStorage`
   apart per port, so another local server cannot read it. The store keeps
   only its hash, on the session's row.

The page sends the write key in the body of each write. It is never in a page
the server renders, in a cookie, in a URL the server sees, or in the audit
log.

**Some reads need it too**, because a stolen cookie must not give more than the
board shows today: the whole text of a dialog, a queued or unsent text, and a
ledger row by its ID. The feed and the server's first HTML never hold these.
Any browser with a write key may read them: the board has one owner.

**Who gets a write link** (D3). Each link is marked `read` or `write` when it
is made, and the session it opens keeps that mark.

- A board started in a terminal outside roost prints a write link.
- A board started in a roost pane prints a read link, and one line that says
  how to get writes. It runs no writes and no queue, even with a write key
  from before. It does not hide where it runs.
- Under `npm run dev` it is the same as in a roost pane (#25). To test writes,
  set `BOARDWALK_DEV_WRITES=1`, outside roost, with a store that is not the
  installed board's.
- A new link is printed at start only when no session can use the board as it
  was started, or when it is started with `--new-link`. The flag works only at
  start, and the two rules above decide which kind of link it prints. Today one is printed at every
  start, and often nobody opens it.
- The board shows how many browsers can write and when each joined, with
  "Remove" for each.

The driver (section 8) checks the same mark, so stored work cannot run on a
board that may not write. A browser that joined before this change can read,
and says "open a write link to reply".

What this does not stop, as in Phase 1: a program running as the same user can
read the store or run roost itself, with `--force`. Also, a program that takes
the board's port after the board stops could read the write key from a page you
open there. Both need a program that sets out to attack. The README says this
in plain words when step 1 ships.

## 5. No write lands twice

The board promises **at most once**. When it cannot know, it says "unsure" and
a person looks. It cannot promise exactly once, because roost and the ledger
do not share one transaction.

**Pressing Send freezes the write**: the pane, the agent session, the action
and the text, with a random ID. The page keeps the frozen copy in
`localStorage` before it sends it, and sends the same copy after a reload or a
lost connection. Typing more makes a new draft, with its own ID later.

- The button is off from the press until the answer, which covers a double
  click.
- Two tabs that each press Send are two sends, and you see both. The draft is
  shared, so after the first the other tab says "sent from another tab", and
  clears its box only by the revision rule in section 3.
- An answer also counts by its fingerprint (section 3), so two tabs still give
  one answer.

The server puts a row in the ledger **before** it runs anything:

| column | holds |
|---|---|
| `id`, `digest` | the page's ID, unique; and a SHA-256 of the frozen write |
| `session_id`, `at` | which browser session, when |
| `action`, `card`, `pane` | what, and to which stable pane ID |
| `agent_session`, `after_turn`, `fingerprint` | the agent session the page saw; for a queued item, turn N; for an answer, the dialog |
| `child` | roost's process group and its start time, while it runs |
| `made_pane` | the pane that Fork made |
| `state` | `queued`, `running`, `done`, `failed`, `unsure` |
| `exit`, `delivery`, `reason` | what roost said, and the words shown |
| `turn` | the turn a reply started, when roost named it |
| `text` | the reply, until it is `done` or dismissed; then removed |

- **The same ID and digest again** is answered with the row, and nothing runs.
  The same ID with another digest is refused.
- **roost starts only after its row is saved.** The board starts a small shell
  that waits for one line on its input and then becomes roost. The board writes
  that shell's process group to the ledger and then sends the line. If the
  board dies before that, the input closes and the shell exits: nothing ran.
- **The board stops in the middle.** roost runs in its own process group and
  can live on, still waiting to type. At the next start the board sends
  SIGTERM to each recorded group that is still the same process, waits until
  it is gone, and only then marks the row `unsure`. Until then that pane takes
  no writes. A `running` row is never run again by itself.
- **The page loses the connection:** it asks for the row by its ID.
- **Rows stay.** The text is removed, but the ID is kept, so an old tab cannot
  repeat a send. A row without its text is about 200 bytes. Removing the store
  loses queued texts and pins, and no session or conversation.

The audit log also gets one row per write: the browser session, the action,
the pane, a SHA-256 of the text or the fingerprint, and the result. It never
holds the text. `--from board:<first 8 characters of the session ID>` puts the
same name beside the turn in roost's own record.

### What the page says

`delivery` decides the state, not the exit code:

| roost ended with | ledger | Try again? |
|---|---|---|
| exit 0 | `done` | |
| a failure, delivery `none` | `failed` | yes, when still allowed |
| a failure, delivery `sent` or `maybe` | `unsure` | no |
| a failure with no delivery, or output the board cannot read | `unsure` | no |
| roost could not be started (`not-found`, `error` in `server/fleet/run.ts`) | `failed` | yes |
| the time limit or the output cap | `unsure` | no |

One exception: `send` exit 4 is `done`, with "Delivered. No new turn has
started."

The exit code picks the words. A "Not sent" line is used only with delivery
`none`. With `sent` or `maybe` the page says "The board cannot tell whether this
arrived. Look at the pane", then roost's own line.

| verb | exit | the page says |
|---|---|---|
| `send` | 0 | "Delivered", and "a new turn started" only when roost says `started` |
| `send` | 3 | "Not sent: a dialog is open", or roost's own line for a pane still being restored |
| `send` | 6 | "Not sent: someone has text in this agent's input box" |
| `send` | the R14 refusals | "Not sent: this pane has another conversation now", "the agent left", or "a new turn has started" |
| `answer` | 0 | "Approved", "Denied", or the option |
| `answer` | 6 | "Already answered, or no longer open" |
| `answer` | 7 | "The agent now asks something else" |
| `answer` | 8, 9 | "Answer this in its pane", and why |
| `answer` | 10 | "The key was sent and roost did not see it land. Look at the pane" |
| `interrupt` | 0 | "Stopped" |
| `close` | 0 | the card leaves |
| `close` | 2 | the board reads the fleet again: "already gone" only when the pane is gone |
| `spawn` | 0 | the new pane's card, "starting" |
| any | any other | roost's own line |

**Failed** shows in red on the card, on the board and on its detail page, with
Dismiss, and Try again as above. Try again is a new write with a new ID.
**Unsure** shows in red with "Look at the pane" and Dismiss. Only an unsure
reply has Send again, and it asks you to confirm. No reason shown on a card
repeats the text of a reply.

Time limits: `send` 150 s (60 s for the pane's lock, 30 s for the input box,
then the paste and the new turn), `answer` 100 s, the others 60 s. At the limit
the board sends SIGTERM, so that roost clears its draft and its lock, and
SIGKILL 5 s later. While a write runs over 2 s, the card says what it waits
for.

## 6. The inbox

A page at `/inbox`, and a link with a count on every page. It lists every open
dialog in the fleet, **oldest first**.

Each row: the card's name, harness, project and branch; how long it has
waited; the whole request; and the buttons. The card's detail page shows the
same panel for its own dialog. Cards on the board show that a dialog is open
and link to it, with no approve button there.

Rows must not move under your finger:

- a new dialog goes at the bottom;
- an answered row stays in its place and says what was done ("Approved",
  "Denied", "Answered: <the option>", or "Not sure: look at the pane"). It leaves when you press "Clear
  answered" or open the page again, never by a timer;
- when a row's dialog changes, its buttons are off for 600 ms.

A pane can be blocked with no dialog that roost could name. It has a row too,
with no buttons.

`n` and `p` move between rows. No single key approves. With a keyboard or a
screen reader, pressing Approve shows "Approve this command?" with Confirm and
Cancel, in place of the hold. The focus starts on Cancel, and a key that
repeats because it is held down does not confirm.

The order comes from when the dialog opened. That is the time of the
`blocked` or `blocked_on` event for that dialog, and `since` when there is no
event.

## 7. What changes on a card

New fields on the card object of the card contract, section 10. Every field is
always present. The feed stays at version 1, because a new board server makes
every page reload.

| field | type | holds |
|---|---|---|
| `session` | string or `null` | the agent session ID, which each write sends back |
| `pinned` | boolean | |
| `dialog` | `{"fingerprint": string or null, "kind", "openedAt", "answerable", "why"}` or `null` | `why` says why it cannot be answered here. The whole request is not in the feed: the panel reads it when it opens |
| `actions` | an object: action name to `null` (allowed) or the reason it is off | |
| `queue` | `{"count": integer, "held": string or null}` | the texts are read by the detail page |
| `problem` | `{"id", "action", "state", "reason", "at"}` or `null` | the newest `failed` or `unsure` write not dismissed |

After `answer` exits 0 or 10, the server marks the dialog **with that
fingerprint** answered in its model at once, so it takes no second answer. After
exit 10 the card still says "not sure", not "approved". It does not wait for the next `status --json`, which can take
5 s. A card you send to goes to the top of its column, as the card contract
says; the ledger has the time.

## 8. Parts, and what each one owns

| part | owns | depends on |
|---|---|---|
| `server/drive/verbs.ts` | the exact command line of each verb, its time limit, and roost's result to a ledger state. The only file that runs a roost verb that writes | `server/fleet/run.ts`, which gains the SIGTERM step |
| `server/drive/rules.ts` | "allowed when" (section 3), as pure functions of the model | the card model |
| `server/drive/ledger.ts` | the ledger, the queue and the pins tables | the store |
| `server/drive/driver.ts` | takes one write: may this board write, check, record, run, record, tell the feed. The per-pane order, the queue, and the clean-up at start | the three above |
| `server/drive/*.server.ts` | one Server Action per action. Each checks the write key first | the driver |
| `components/bw-reply.ts`, `bw-dialog.ts`, `bw-hold.ts` | the reply box, the dialog panel, the hold button | the feed |
| `pages/inbox.ts` | the inbox | `bw-dialog.ts` |

A test fails if any file but `verbs.ts` names a roost verb that writes, or if
a Server Action that writes does not check the write key.

## 9. Order of work

Each step names the roost work it waits for, and does not wait for the rest.
The `delivery` word is part of the roost work of each step: R14 brings it to
`send`, R11 to `answer`, R10 to `interrupt`, R15 to `close` and R13 to `spawn`.

| step | boardwalk | needs | closes or settles |
|---|---|---|---|
| 1, #148 | read and write links, the write key, the ledger, the audit rows, `verbs.ts` | | the write part of #24 and #25 |
| 2, #149 | Reply, and failed and unsure writes on the card | 1, R14 | |
| 3, #150 | Dialogs on the detail page, then the inbox | 1, R11 (R12 adds Codex) | the inbox part of #20 |
| 4, #151 | Stop | 1, R10 | |
| 5, #152 | Queue, and Send into this turn | 2 | |
| 6, #153 | Pin; Close | 1, R15 | |
| 7, #154 | Fork | 2, R13 | |
| 8, #155 | Rename | 2, section 10 | #30 |

Each step is one or more pull requests and leaves a board that works. Steps 1
to 4 are the core. If time is short, a release after step 4 is useful by
itself. Step 2 raises the lowest roost version in `roost-ext.json` (0.6.0
today) to the release that has R14, and CI's roost pin moves with it.

A stolen cookie can still read what the board shows today. #24 is edited to say
that and stays open as a read-only risk, to settle before Phase 4. #25 stays
open for reads and WebSocket upgrades under `npm run dev`.

## 10. To measure before building on it

Each goes in `docs/findings.md` with its version.

- Claude Code: whether `SessionStart` runs only after a folder-trust dialog is
  answered. Section 3's "ready" depends on it. If it runs before, a pane with
  no badge is ready only after its first turn.
- Codex: when a forked pane first gets a session ID and a badge. roost's docs
  say Codex says nothing before its first prompt. If that is so for a fork, the
  first prompt of a Codex fork is typed in its pane, and the card says so.
- Claude Code: what `/rename <name>` sent with `roost send` writes to the
  transcript, and which exit code `send` gives. If the name does not appear in
  the transcript, Rename is dropped from this phase.
- Whether `!` runs a shell command when it arrives as a paste, in Claude Code
  and in Codex.
- `roost send` to 20 restored panes with no badge: that each takes the prompt
  (on a throwaway server).
- Safari, Chrome and Firefox: that the part after `#` survives the 303
  redirect, and that `localStorage` is apart per port.

## 11. How this is checked

**Automated, in CI.** A throwaway roost server with fake agents, as in Phase 1.
The fake agent learns to show a dialog with the lines roost looks for, to log
every byte it gets, and to die or go slow at a named moment.

- Every row of section 5's two tables, and every "allowed when" rule, is a unit
  test.
- **Wrong place.** A reply types nothing when: the pane is at a shell, with
  each badge; the session changes, or the agent exits, **while roost waits**;
  a dialog is open; the last fleet read failed. Text of three lines
  is submitted once with bracketed paste on, and not typed with it off. Close
  does nothing to a pane with no badge whose turn runs, or with text in its
  input box.
- **Twice.** One write ID sent twice at the same moment: the fake agent's log
  holds the text once. The board killed after the ledger row and before roost
  starts, and between starting the shell and saving its process: zero times. Killed after the fake agent logged it: once. Killed while
  roost waits on the input box, then started again and the box cleared: zero
  times, and the pane takes no write before the old process is gone. In all of
  these the row is `unsure` after the restart. The same ID with other text is
  refused.
- **Unknown results.** A stand-in for roost that types and then fails to print
  its result gives `unsure`, with no Try again.
- **Dialogs.** The details of dialog A arriving after dialog B opened show
  nothing of A in B's panel. A dialog replaced during a hold, and while
  keyboard Confirm is open, gets no key. Two tabs that answer one dialog send
  one key. A result for A does not mark B answered.
- **Queue.** One item per turn end, also when the board restarts between the
  end and the send. It holds for each reason in section 3, with a reply that
  is read late, and when a person starts a turn first.
- **Rights.** A cookie with no write key cannot change the queue, a pin or a
  problem, or read a dialog's whole text, a queued text or a ledger row. A read
  link never gives a write key. A board that may not write does not send a
  queued item it finds in the store.
- A pin is still there after roost was down and came back. Pinning a working
  card leaves Stop on.
- One item per turn end on Pi too, where the badge comes after the reply.
- The `curl` matrix gains: a write with no cookie, with a cookie and no write
  key, with a wrong write key, and with another session's write key. All are
  refused, and a planted control with the checks off must fail the matrix.
- Browser tests check that each button, each red message and the inbox are
  visible, that a press of 300 ms does not approve, and that no row moves when
  a dialog arrives or is answered.

**On a machine with the real harnesses**, against a local stand-in for the
API: a real Claude Code dialog is approved, denied and answered from the page,
a real turn is stopped, and the same for Codex once R12 is there. The audit
row names the browser session. This is the plan's acceptance test. It is not in
CI, so it runs again after each harness upgrade, as roost's own
`tests/live/answer-smoke.sh` does.

**By a person, once, at the end of step 4 and again at the end of step 8:** a
list of about ten things to try on the live fleet, on a wide and a narrow
window.

## 12. Not in this phase

- Line comments on a diff (D2, Phase 5).
- `roost revive` from the board, removing a worktree, and reordering a queue.
- The sequence number the plan asks for beside each write's ID. The order is
  kept per pane by the server, and the ID and digest already stop a repeat.
- Macros, dispatching new work, and fan-out (Phase 3).
- Use from a phone or another machine, alerts, and viewer-only access
  (Phase 4). The board stays on this machine.
- Attachments and pasted images (Phase 5).
- "Always allow", approving several dialogs at once, and any automatic answer.
