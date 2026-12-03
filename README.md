# boardwalk

boardwalk is a read-only browser board for a [roost fleet](https://github.com/beatzball/roost).
It shows what agents are doing, what needs your attention, and how agents
are connected. The board runs locally and adapts to narrow screens.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/fleet-map-dark.webp">
  <img src="docs/media/fleet-map-light.webp" alt="The fleet map zooms out to group totals, selects a group and shows its links, then zooms in to agent names and states.">
</picture>

## What works today

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/board-dark.webp">
  <img src="docs/media/board-light.webp" alt="Compiler moves from Working to Needs you in the Attention column. The Build chip filters the board, then all sessions return and Compiler’s card detail opens and closes.">
</picture>

- The live board sorts agents into Attention, Idle, Waiting, Working, and
  Done. Session chips filter the board, and **Group by session** groups the
  cards within each column.
- Agents that roost reports as asking appear in Waiting. Panes that die
  unexpectedly can appear under **Ended unexpectedly** in Done for
  24 hours. Harness badges identify agents on the board, card detail, and
  fleet map.
- Open a card to see its latest prompt and reply. For Claude Code and Codex,
  card detail also shows the conversation newest first, with earlier
  messages available as you go.
- The fleet map shows agents by session, recent activity, and prompt and
  fan-out links. Pan, zoom, search, and select agents or groups to inspect
  them. The map shows group totals at a distance and agent names and
  states up close.

## Requirements

- roost 0.20.0, the version used in the test suite.
- Node.js 24 or later with npm. Setup needs network access to install
  dependencies.
- tmux 3.4 or later. Exit-code and signal details need tmux 3.6 or later.

## Run from a checkout

In the boardwalk checkout, set the path to your roost checkout and select
the socket of a running roost server. This example uses the socket named
`roost` and serves the board on port 7421.

```sh
export ROOST_HOME=/path/to/roost
export ROOST_SOCKET=roost
export ROOST_SOCKET_FLAG=-L

bin/roost-board setup
BOARDWALK_PORT=7421 bin/roost-board
```

For a socket path, set `ROOST_SOCKET` to the path and use `-S`. Without a
port override, the launcher uses the last port it used in this checkout,
or 7420 on the first start.

The launcher listens on `127.0.0.1` and prints a one-time link. Open the
full link in your browser within 15 minutes. It signs that browser in.
The board stays in the foreground. Press Ctrl-C in its terminal to stop it.

From another terminal in the checkout, check whether it is running and
see its address and version.

```sh
bin/roost-board status
```

## Planned

- Reply to agents, answer approval prompts, and start or manage work from
  the board.
- Dispatch work to several agents and compare their results.
- Remote access, phone notifications, file and usage views, and fleets on
  several machines.

## More information

- [Project plan](docs/airig/plans/2026-09-29-boardwalk-plan.md)
- [Phase 1 card contract](docs/airig/specs/2026-12-01-phase1-card-contract.md)
- [Measurements and findings](docs/findings.md)
- [Contributing](AGENTS.md) and the [changelog](CHANGELOG.md)

[MIT license](LICENSE)
