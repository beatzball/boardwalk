# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/). Before 1.0,
a change that breaks what a user has set up bumps the middle number and says
so here.

## [Unreleased]

- The board prints a read or write link when needed. Start it outside roost
  for write access and use `--new-link` at startup to add a browser.

- Done cards now show local changes, commits ahead and behind, and open
  pull requests with their checks. Landing and Ready for review group
  cards that still need work (#58).

- Unread dots follow completed turns and new dialogs across tabs. Open a
  card or mark all read, filter by Unread or Needs you, and press N to
  jump to the next visible agent that needs you (#57).

- Card detail can render a Markdown reply containing two consecutive low
  surrogates without interrupting the server (#136).

- The fleet map uses a shorter search hint so it fits in the search box
  on desktop and phone (#121).

- Select fleet-map groups to see their agents and links, or Shift-select
  several groups at once. The map shows group totals when zoomed out and
  agent names and states up close (#118).

- The fleet graph fills the window with a zoomable map, searchable agents and
  sessions, group filters, and an inspector that opens as a bottom sheet on
  phones (#117).

- The fleet graph at `/graph` groups live agents by tmux session, shows
  prompt and fan-out links and recent activity, and opens each agent's
  card detail. Sends and replies light their links as they happen (#82).

- Every request to the board now passes one gate, static files included: a
  loopback peer, a loopback `Host`, the board's own `Origin` on a write, and a
  browser session. A browser gets its session only from the one-time link the
  server prints when it starts. Every response is `Cache-Control: no-store`,
  with a Content-Security-Policy that allows no inline script. Refusals and
  new sessions are written to an audit log in the board's store.
- A transcript reader for Claude Code and Codex (#5): what a card shows
  (name, directory, branch, last prompt and reply, context use, turn state,
  the tool call it waits on, queued prompts, API errors), and the
  conversation a page at a time. It reads only the end of a large file.
- A fleet reader (#4): the one place the board asks roost what is in the
  fleet. It reads `roost status --json`, the pane options, `roost events`
  and `roost read --json`, and the Claude Code sessions outside roost. A
  missing roost, a missing `claude` or a slow call is a warning, never an
  error page. It only reads.
- The question test now counts a reply that asks its question and then
  lists the answers, or adds a note in brackets (#28).
- An agent that ends its turn on a peck, a round of questions closed by the
  line "Reply `defaults` to take every recommendation, or answer only the
  ones you want to change.", is now in WAITING, not DONE. Its card shows the
  peck's first question (#73).
- The board and fleet graph show agents with roost's `asking` badge as
  waiting. The board also checks `done` panes for questions, including
  turns that finished before a roost upgrade (#80).
- With roost 0.20.0, crashed panes can show their exit code or signal on
  the board and card detail. A successful exit removes the card. The board
  checks for a live harness before marking a shell-backed pane as failed
  when roost cannot confirm the agent is alive (#109).
- **The extension now asks for access to your agents.** Its manifest declares
  `"needs": ["fleet"]`, because the board reads every pane. That is more
  authority than before, when it asked for none: `roost ext update` shows the
  change on its own line and asks again (#9).
- `roost board` starts the board in the terminal you run it from, and prints
  its address and a one-time link when needed. A second `roost board` refuses and says
  where the first one is. `roost board status` says whether it is running, its
  address and its version. An installed board is built once with
  `roost board setup` (it needs npm and the network), and again after each
  `roost ext update`. Setup builds the commit roost pinned in its lockfile,
  never whatever the clone's HEAD names. The port is `BOARDWALK_PORT`, else
  the last one used, else 7420. The store, the pid and port files and the
  build live in roost's state directory for the extension, or `data/` in a
  checkout, never in the installed copy, so `roost ext verify` still matches
  after a run (#9).
- The home page is now the board (#7): every agent in roost as a card, in
  the column the card spec's truth table gives it (ATTENTION, IDLE, WAITING,
  WORKING, DONE), with its last prompt and the end of its last reply. It is
  drawn on the server, so the first paint is the real board (46 ms at 60
  cards), and kept live from roost's event log: a state change is on screen
  within a second. When the stream drops, the page says when live
  updates stopped, greys the board and tries again; a hidden tab closes the
  stream. Sessions outside roost are greyed, and a card stays in ATTENTION
  for a day when its pane closed while it worked. When roost is not
  running, or the board was not told which roost to read, the page says so
  at the top and still draws the board. Everything that shows chat text or
  a path carries the `sensitive` class. Not yet: unread marks (#57) and
  review state, from git and pull requests (#58).
- A fan-out (`roost fanout`, roost 0.16.0) no longer puts "roost events gave
  N line(s) this board cannot read" at the top of the board. The fan-out
  lines that name no pane are skipped without a warning, and the board
  still resumes the log after them. The tests now run against roost
  0.16.0 (#63).
- A card for a pane that closed while its agent worked now goes to the end
  of DONE, under "Ended unexpectedly", instead of ATTENTION. It still shows
  as failed and leaves after 24 hours, and the header no longer counts it as
  needing you. An agent that left a shell in its pane stays in ATTENTION
  (#64).
- The board removes cards when roost reports a deliberate pane close. In
  "Ended unexpectedly", cards show how the pane closed. A program that
  exited leaves a card only if its pane was blocked or in error (#69).
- Cards in "Ended unexpectedly" keep their names and detail links when
  the status poll sees the pane disappear before the close event (#127).
- A card's name now opens its detail page (#8): the whole conversation,
  oldest first, from the transcript, 100 messages at a time with a button
  for the ones before. The newest reply is the one roost recorded, whole.
  An earlier turn's reply and the pane's screen are shown apart, labelled,
  never as the reply. The agent's words are rendered from Markdown on the
  server, with code highlighted; raw HTML in a reply is shown as text,
  pictures are not fetched, and only web links are links. The page follows
  the conversation through the board's live feed; after `/clear` it shows
  the new conversation and says so. A pane that closed while the board ran
  still opens for a day, from its transcript and roost's kept replies.
- The board and the card detail have a new look (#61). A card that needs
  you, or has failed, is drawn in its state's colour (amber, red), so it
  shows from across the room and on a phone; every other card stays quiet,
  with its state in a solid pill. Column names are big, over a bar in the
  column's colour. Colour, type, space, shape, elevation and motion come
  from one set of style tokens, light and dark, which the detail page shares.
  Text meets WCAG AA contrast in both themes, a focus ring 3:1 even on a
  coloured card, and reduced motion turns the one animation off. The five
  columns share the width of any screen 1024 px wide or more, and stack on
  a narrower one. No fonts or files come from the network.
- The board page at 60 cards is less than half its old size, 220 KiB of
  HTML instead of 496 KiB: the cards now share one stylesheet in each
  column, where each card used to carry its own copy (#55).
- A WAITING card's question no longer shows Markdown marks: a peck's
  `**Q1 · How many retries**` reads "Q1 · How many retries" (#77).
- The board can show only the tmux sessions you pick (#81, #102). A row of
  chips under the board's name has one per session, with its card count,
  plus "All" and "Outside roost". Click a session's chip to select it, and
  the board shows only the sessions selected; click more to add them, and
  click a selected chip to take it out. With nothing selected, or after
  "All", the board shows every session; it never shows none. A selected
  chip is filled, and one not selected stays plain. "Group by session" puts
  each column's cards under a heading per session. The board says what is
  shown ("Showing 3 of 9 sessions"), and an agent that needs you is still
  counted in the summary, its column, its session's chip and the tab title
  while its session is not shown. A session that starts while a selection
  is on is not shown until you select it. The selection is kept in the
  address (`?session=web,api&group=session`) and in the browser, never on
  the server; the live feed still carries every card. Opening a card and
  going back to the board keeps the selection.
- An agent that runs a long shell command, or that a script started, no
  longer shows in ATTENTION as "died" while it works. tmux names such a pane
  after the shell, so the board now also looks for the agent's own process
  under the pane, with one `ps` per read. Only a shell with no agent
  process under it, at two reads in a row, is died. The roost#315 note now
  shows only when Claude Code runs on the pane, not on every pane that
  `codex exec` started (#93).
- The card detail now shows the conversation newest first, as the owner
  asked: the latest message at the top, and "Show earlier messages" at the
  bottom, adding the older ones below. A new message goes in at the top;
  a reader who has scrolled down stays on what they were reading. Earlier
  messages you loaded stay when a live update arrives while they load
  (#88).
- roost's recorded reply is no longer drawn as the newest message when it
  is older than the transcript's last turn. It takes the place of the
  transcript's copy of the same turn, or is shown apart as an earlier
  turn's reply, below the conversation (#84).
- Each card, the card detail's title, and each node of the fleet graph
  and its side panel have a small badge for the agent's harness (#89): a
  monogram on a colour of its own, CC for Claude Code, Cx for Codex, Cp
  for Copilot CLI, oc for opencode and pi for pi, and a dashed "?" for a
  harness the board does not know. They are our own
  marks, not the harnesses' logos, and load nothing from the network. A
  screen reader reads the harness's name, and so does the tooltip.
