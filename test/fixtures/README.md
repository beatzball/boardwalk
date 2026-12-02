# Test fixtures

Written by hand for this repository. Nothing here is a capture of a real
session, and no text came from one.

## `transcripts/`

Claude Code transcript records, one turn per file, shaped after what Claude
Code 2.1.333 writes (the version the card spec was measured on). A fake agent
appends one to its transcript with `transcript <file>`
(`FakeAgent.transcriptAppend`). Each file is the end of a turn as the truth
table in `docs/airig/specs/2026-12-01-phase1-card-contract.md` (section 7)
reads it:

| file | the turn |
|---|---|
| `claude-turn-done.jsonl` | a prompt, a reply, and `turn_duration`: over |
| `claude-turn-typed.jsonl` | the same turn as Claude Code 2.1.334 writes it: the prompt carries `origin.kind` `human`, which the conversation view needs to show it as a prompt (issue #8) |
| `claude-turn-question.jsonl` | over, and the reply ends on a question (WAITING) |
| `claude-turn-peck.jsonl` | over, and the reply is a peck: questions, then the peck's closing line, no `?` at the end (WAITING, #73) |
| `claude-turn-peck-reworded.jsonl` | the same peck with its closing line reworded: not the skill's line, so DONE |
| `claude-turn-running.jsonl` | a tool call with no result yet: running |
| `claude-turn-interrupted.jsonl` | a reply cut off, then `[Request interrupted by user]` |
| `claude-turn-api-error.jsonl` | an assistant record with `isApiErrorMessage` |

The `claude/` and `codex/` folders beside them are the transcript summary's
(issue #5), read by `test/transcript*.test.ts`; `docs/findings.md` says how
their shapes were measured.

## `roost/`

What roost 0.15.1 printed on a throwaway server (test/lib) with fake agents
in eight panes: a plain shell, then agents working, blocked on a permission
dialog, done, held by two background tasks, failed on an API error, gone
with a shell left behind while working, and a program roost knows nothing
about. The temp folder is replaced with `/tmp/bw-0123456789ab-Fixture` and
the run token with `0123456789ab`. The fleet reader's unit tests
(`test/fleet.test.ts`, issue #4) read them.

| file | what |
|---|---|
| `status-fleet.json` | `roost status --json`, as printed |
| `events.ndjson` | `roost events`, as printed |
| `events-closed.ndjson` | roost 0.18.0 close lines from a throwaway server, with its run token replaced. Includes both roost close commands, pane/window/session kills, programs exiting in three states, a reconciliation without a removal hint, and reconciliation after the server stopped. The last line was read with roost's event reader using the recorded boot key |
| `read-done.json` | `roost read --json` for the done pane |
| `status-not-running.json` | `roost status --json` on a socket with no server |
| `status-new-fields.json` | `status-fleet.json` with fields roost has never printed (at the top, on a pane, in a dialog) and a state the board does not know |
| `status-no-identity.json` | written by hand: a document without the fields roost added after its first `status --json` (the identity fields, the stable ID, the worktree) |
| `events-fanout.ndjson` | `roost events`, as printed by roost 0.16.0 on another throwaway server with `ROOST_FANOUT_GRACE=0`, after `roost fanout new`, two `fanout add --no-prompt` workers running `/bin/sh`, the second one's pane killed, `fanout done` for the first, `fanout wait` and `fanout forget`. A third worker, `ghost`, is the folder and `claimed` file that an `add` stopped between its claim and its spawn leaves, made by hand so `wait` marks it gone having never started. Three lines have `"pane": null` (issue #63); `forget` writes none. Nothing in it needed replacing |
| `status-asking.json`, `events-asking.ndjson` | Recorded on roost 0.20.0 and tmux 3.6. Fake agents entered `asking` by publishing a question, publishing a peck, and running `roost ask` before ending a turn. The event fixture keeps the transitions into and out of `asking`. |
| `events-exit-status.ndjson` | Recorded on roost 0.20.0 and tmux 3.6. Panes started by `roost spawn` exited with status 0 or 1, or received `KILL`. |
| `status-agent-alive.json` | Recorded on roost 0.20.0 with tmux 3.4. The fixture keeps three panes whose foreground command was a shell. A valid process stamp identifies a live fake agent, a stale stamp identifies an exited one, and the third pane has no stamp. |

## `hooks/`

Payloads for roost's Claude Code hook script, which the fake agent runs with
`hook STATE FLAG FILE [JSON]` for what only a hook can tell roost: a
permission dialog (`permission-request.json`), background work and the reply
(`stop.json`), and an API error (`stop-failure.json`). The JSON argument
replaces top-level keys, so one file serves every tool, count and kind.

## Placeholders

`{{session_id}}`, `{{cwd}}`, `{{transcript}}` and `{{now}}` are filled in by
the fake agent, JSON-escaped, when it reads a file.
