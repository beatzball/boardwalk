# boardwalk

A board over every agent in your [roost](https://github.com/beatzball/roost),
in the browser and on your phone. Each card is a live chat you can read and
reply to. The columns show what each agent needs from you. One bar starts new
work as its own pane.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/fleet-map-dark.webp">
  <img src="docs/media/fleet-map-light.webp" alt="The fleet map zooms into a session, opens an agent's inspector, switches to vertical group controls, and fits the whole fleet again.">
</picture>

**Status: design.** Nothing useful runs yet: the app builds and serves a
placeholder page. The plan is in [`docs/airig/plans/`](docs/airig/plans/). The
code lands through pull requests, one phase at a time, and this file changes
when there is something to install.

## What it will be

- **A roost extension.** `roost ext install beatzball/boardwalk` will pin it
  to a commit, show what authority it asks for, and add `roost board`. roost
  stays a bash tool; boardwalk is the Node half.
- **Built on [litro](https://github.com/beatzball/litro).** One Nitro server,
  Lit web components rendered on the server, Server Actions for every write,
  one request gate in one place.
- **Every write goes through a `roost` verb.** `roost send` for prompts,
  `roost answer` for dialogs, `roost spawn` for new work. The board never
  types into a terminal itself, so a prompt and a dialog answer can never be
  confused for one another.
- **Made for many agents at once.** One list of every open approval, unread
  marks, the size of each agent's change on its card, and phone alerts that
  stay quiet while you are at your desk.
- **Safer than a local web tool usually is.** Writes need a browser session an
  agent on the same machine cannot get. File reads stay inside the fleet's
  folders. Remote access is over Tailscale or Cloudflare Access, never a
  password in clear text on the LAN.

## Contributing

Read [AGENTS.md](AGENTS.md) first. It applies to people and to coding agents
alike. In short: this repository is public, `main` changes only through a
squash-merged pull request, and every pull request closes an issue.

Node 24 (see `.nvmrc`) and npm:

```sh
npm ci            # install exactly the committed lockfile
npm run dev       # the dev server, on http://127.0.0.1:3000
npm run build     # the Nitro server, in dist/server/
npm run preview   # serve that build on 127.0.0.1:3000; PORT=<n> moves it
npm test          # build, typecheck, unit tests, and the loopback test
npm run test:gate # build, then the request gate's curl matrix and its control
npm run test:integration   # throwaway roost servers and fake agents
npm run test:browser       # build, then Playwright against the board
scripts/test-in-ubuntu     # all three in Ubuntu 24.04, as CI runs them (docker)
```

The integration and browser suites need tmux and roost, and the browser suite
needs Chromium (`npx playwright install chromium`). Each test starts its own
roost server, on a socket in a temp directory, and never touches yours. The
tests find roost through `BOARDWALK_TEST_ROOST_HOME`, else `ROOST_HOME`, else
the `roost` on your `PATH`; `scripts/fetch-roost DIR` puts the version CI is
pinned to in `DIR`. Both suites run through `scripts/with-canary`, which fails
the run if anything reached your real home. It also gives the run its own
`TMUX_TMPDIR`, so a bare `roost` call in a test finds no server, not your live
one. The browser suite opens its board session itself, through the one-time
link the board prints, and keeps the board's state in the temp directory.
The harness is in `test/lib/`.

Both servers listen on `127.0.0.1` only. The built server refuses to start
without a loopback host, so start it with `npm run preview` or set
`NITRO_HOST=127.0.0.1`.

### Reading your fleet from a checkout

The board reads roost through the three variables roost hands an extension:
`ROOST_HOME`, `ROOST_SOCKET` and `ROOST_SOCKET_FLAG` (`-L` for a socket name,
`-S` for a path). It never guesses them: a guess at the socket can reach your
own tmux. A run from a checkout does not get all three: a roost pane carries
the first two, but not the flag. So set all three yourself:

```sh
ROOST_HOME=/path/to/roost ROOST_SOCKET=roost ROOST_SOCKET_FLAG=-L npm run dev
```

Without them the board reads nothing and shows why.

### The request gate

Every request, static files included, passes one gate first
(`server/gate/gate.ts`). It wants a loopback peer, a `Host` of `localhost`,
`127.0.0.1` or `[::1]` with the board's port, the board's own `Origin` on
anything but GET and HEAD, and a browser session. A browser gets a session
only through the one-time link the server prints when it starts:

```
boardwalk: open the board with this one-time link. It works once, for 15 minutes:
  http://127.0.0.1:3000/__boardwalk/session?token=...
```

Open it in the browser. Without a session the board answers `401` and shows
nothing else. Restart the server to print a new link. The sessions and an
audit log of every refusal live in `board.db` under `ROOST_EXT_STATE`, or
`data/` in a checkout.

The gate keeps out other machines, other websites, and a process on this
machine that only speaks HTTP. It cannot keep out a process running as you
that reads the terminal the link was printed in, or the store file itself.

## License

[MIT](LICENSE)
