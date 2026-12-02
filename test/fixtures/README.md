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
| `claude-turn-question.jsonl` | over, and the reply ends on a question (WAITING) |
| `claude-turn-running.jsonl` | a tool call with no result yet: running |
| `claude-turn-interrupted.jsonl` | a reply cut off, then `[Request interrupted by user]` |
| `claude-turn-api-error.jsonl` | an assistant record with `isApiErrorMessage` |

The `claude/` and `codex/` folders beside them are the transcript summary's
(issue #5), read by `test/transcript*.test.ts`; `docs/findings.md` says how
their shapes were measured.

## `hooks/`

Payloads for roost's Claude Code hook script, which the fake agent runs with
`hook STATE FLAG FILE [JSON]` for what only a hook can tell roost: a
permission dialog (`permission-request.json`), background work and the reply
(`stop.json`), and an API error (`stop-failure.json`). The JSON argument
replaces top-level keys, so one file serves every tool, count and kind.

## Placeholders

`{{session_id}}`, `{{cwd}}`, `{{transcript}}` and `{{now}}` are filled in by
the fake agent, JSON-escaped, when it reads a file.
