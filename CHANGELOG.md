# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/). Before 1.0,
a change that breaks what a user has set up bumps the middle number and says
so here.

## [Unreleased]

Nothing runs yet. The repository holds the plan and
the conventions the code will follow.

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
