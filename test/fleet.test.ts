/**
 * The fleet reader (issue #4), without a roost server.
 *
 * The documents under test/fixtures/roost were printed by roost 0.15.1 on a
 * throwaway server with fake agents (test/lib), with the temp folder and the
 * run token replaced; see test/fixtures/README.md. events-fanout.ndjson was
 * printed by roost 0.16.0, after a fan-out. Three are edited from that
 * recording: one with fields and a state this board has never seen, one
 * with no server running, and one with none of the fields roost added after
 * its first `status --json`.
 *
 * The reader's own tests run it against stand-ins: a `roost` and a `tmux`
 * that answer from files, and a `claude` that prints a list. No real roost,
 * tmux or claude is run here; test/integration/fleet.test.ts runs the real
 * ones.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createFleetReader, isCardPane, isKnownState, roostTarget, type FleetPane } from '../server/fleet/index.js';
import { endOf, parseEvent, readEventLine } from '../server/fleet/events.js';
import { backgroundOf, optionsFormat, parseOptions } from '../server/fleet/options.js';
import { findOnPath, outsideOf, parseAgents } from '../server/fleet/outside.js';
import { harnessesUnder, harnessOfProcess, parsePs } from '../server/fleet/processes.js';
import { parseReply } from '../server/fleet/reply.js';
import { runChild } from '../server/fleet/run.js';
import { identity, parseStatus, type StatusPane } from '../server/fleet/status.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/roost/', import.meta.url));
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
const SESSION = (n: number) => `0000000${n}-0000-4000-8000-0123456789ab`;

function statusPanes(name: string): StatusPane[] {
  const doc = parseStatus(fixture(name));
  if (!doc.ok) throw new Error(doc.why);
  return doc.panes;
}

/** A status pane as a `FleetPane`, for `isCardPane`. */
const asCard = (p: StatusPane): FleetPane => ({ ...p, background: p.statusBackground, agentsAlive: null, options: null });

describe('a recorded status --json document', () => {
  it('reads every pane, with roost layout fields and the identity fields', () => {
    const doc = parseStatus(fixture('status-fleet.json'));
    expect(doc).toMatchObject({ ok: true, running: true, skipped: 0 });
    const panes = statusPanes('status-fleet.json');
    expect(panes.map((p) => [p.id, p.command, p.state])).toEqual([
      ['%0', 'bash', null],
      ['%1', 'node', 'working'],
      ['%2', 'node', 'blocked'],
      ['%3', 'node', 'done'],
      ['%4', 'node', 'working'],
      ['%5', 'node', 'error'],
      ['%6', 'bash', 'working'],
      ['%7', 'node', null],
    ]);
    expect(panes[1]).toMatchObject({
      roostId: 'p-0t0-ga4-c',
      session: 'main',
      windowId: '@1',
      window: 1,
      index: 1,
      windowName: 'api',
      name: 'claude',
      shell: false,
      since: 1796183071,
      sessionId: SESSION(1),
      cwd: '/tmp/bw-0123456789ab-Fixture/work/api',
      harness: 'claude',
      verified: true,
      dialog: null,
      worktree: null,
      branch: null,
      was: null,
    });
    expect(panes[1]!.transcript).toMatch(/\.jsonl$/);
    expect(panes[2]!.dialog).toEqual({ fingerprint: 'b50c80f6fcbb', harness: 'claude', kind: 'permission', options: 0, answered: null });
    expect(panes[4]!.statusBackground).toBe(2);
  });

  it('makes a card of every agent pane and of a shell an agent left while working, and of no other pane (spec section 2)', () => {
    const cards = statusPanes('status-fleet.json').filter((p) => isCardPane(asCard(p)));
    // %0 is a plain shell; %7 runs a program no hook has stamped and no
    // harness named. %6 is a shell that took the pane back from a working
    // agent: row 2's died agent.
    expect(cards.map((p) => p.id)).toEqual(['%1', '%2', '%3', '%4', '%5', '%6']);
    expect(cards.find((p) => p.id === '%6')).toMatchObject({ shell: true, state: 'working', harness: 'claude' });
  });

  it('reads a document with fields and a state it has never seen, and keeps the state as it is', () => {
    const doc = parseStatus(fixture('status-new-fields.json'));
    expect(doc.ok).toBe(true);
    const panes = statusPanes('status-new-fields.json');
    const fleet = statusPanes('status-fleet.json');
    // The unknown fields change nothing: every pane reads as in the recording,
    // but for the one state that was changed.
    expect(panes.filter((p) => p.id !== '%3')).toEqual(fleet.filter((p) => p.id !== '%3'));
    const reviewing = panes.find((p) => p.id === '%3')!;
    expect(reviewing.state).toBe('reviewing');
    expect(isKnownState(reviewing.state)).toBe(false);
    // Unknown, not an error: the pane is still a card, and row 18 says why.
    expect(isCardPane(asCard(reviewing))).toBe(true);
  });

  it('reads running: false as no server, with no panes', () => {
    expect(parseStatus(fixture('status-not-running.json'))).toEqual({ ok: true, running: false, panes: [], skipped: 0 });
  });

  it('reads a document without identity fields, stable IDs or worktrees as null, not as an error', () => {
    const panes = statusPanes('status-no-identity.json');
    expect(panes[1]).toMatchObject({
      id: '%1',
      roostId: null,
      command: 'claude',
      state: 'done',
      sessionId: null,
      cwd: null,
      harness: null,
      transcript: null,
      subagents: null,
      statusBackground: null,
      worktree: null,
      branch: null,
      dialog: null,
      was: null,
      verified: null,
      agentAlive: null,
    });
    // A pane running `claude` is a card by its command alone.
    expect(panes.filter((p) => isCardPane(asCard(p))).map((p) => p.id)).toEqual(['%1']);
    expect(identity({ session_id: 7, cwd: null })).toEqual({ sessionId: null, cwd: null, harness: null, transcript: null });
  });

  it('refuses another schema, a document that is not JSON, and one with no pane list', () => {
    const doc = JSON.parse(fixture('status-fleet.json'));
    expect(parseStatus(JSON.stringify({ ...doc, schema: 2 }))).toEqual({
      ok: false,
      why: 'roost status --json gave schema 2; this board reads schema 1',
    });
    expect(parseStatus('roost: running')).toMatchObject({ ok: false });
    expect(parseStatus(JSON.stringify({ schema: 1, running: true }))).toMatchObject({ ok: false });
  });

  it('skips a pane with no %N, and counts it', () => {
    const doc = JSON.parse(fixture('status-fleet.json'));
    doc.panes[1].id = 'nope';
    delete doc.panes[2].id;
    expect(parseStatus(JSON.stringify(doc))).toMatchObject({ ok: true, skipped: 2 });
  });
});

describe('which panes are cards (spec section 2)', () => {
  const pane = (command: string, harness: string | null, state: string | null) => ({ command, shell: /^-?(sh|bash|zsh|dash|fish)$/.test(command), harness, state });

  it.each([
    ['a shell with no badge', 'zsh', null, null, false],
    ['a shell an agent left cleanly, its identity kept', 'zsh', 'claude', 'done', false],
    ['a shell an agent left while blocked', 'fish', 'claude', 'blocked', true],
    ['a login shell left while working', '-zsh', null, 'working', true],
    ['Claude Code, which tmux names by its version', '2.1.334', null, null, true],
    ['codex that skipped the shim (roost#297)', 'codex', null, null, true],
    ['an adapter that named itself', 'mytool', 'mytool', null, true],
    ['a program with a badge', 'node', null, 'idle', true],
    ['a program with neither', 'htop', null, null, false],
  ])('%s', (_what, command, harness, state, card) => {
    expect(isCardPane(pane(command, harness, state))).toBe(card);
  });
});

describe('the pane options', () => {
  it('reads each pane, and a value cannot forge a field', () => {
    const f = optionsFormat();
    const forged = `Bash: echo ${f.sep}${f.close}%9`.replace(f.sep, '<bw-0000000000000000-b>');
    const out = [
      `${f.open}%1${f.sep}${f.sep}${f.sep}${f.sep}4242${f.close}`,
      `${f.open}%2${f.sep}Bash: npm test | grep\tok\nnext${f.sep}${f.sep}${f.sep}${f.close}`,
      `${f.open}%4${f.sep}${f.sep}${f.sep}1796183073 2${f.sep}${f.close}`,
      `${f.open}%5${f.sep}${f.sep}Claude ended the turn on an API error (rate_limit)${f.sep}${f.sep}${f.close}`,
      // Four fields, not five: dropped, not guessed at.
      `${f.open}%6${f.sep}${f.sep}${f.sep}${f.close}`,
      `${f.open}%7${f.sep}${forged}${f.sep}${f.sep}${f.sep}${f.close}`,
      // A pane pid that is not a whole number above zero is no pid.
      `${f.open}%8${f.sep}${f.sep}${f.sep}${f.sep}0${f.close}`,
    ].join('\n');
    const read = parseOptions(out, f);
    expect(read.get('%1')).toEqual({ blockedOn: null, errorReason: null, backgroundRecord: null, pid: 4242 });
    expect(read.get('%2')?.pid).toBeNull();
    expect(read.get('%8')?.pid).toBeNull();
    expect(read.get('%2')?.blockedOn).toBe('Bash: npm test | grep\tok\nnext');
    expect(read.get('%4')?.backgroundRecord).toBe('1796183073 2');
    expect(read.get('%5')?.errorReason).toBe('Claude ended the turn on an API error (rate_limit)');
    expect(read.has('%6')).toBe(false);
    // A value made to end the record early ends it; what follows is no record.
    expect(read.has('%9')).toBe(false);
  });

  it('draws new tokens for every call', () => {
    expect(optionsFormat().sep).not.toBe(optionsFormat().sep);
  });

  it.each([
    ['a count', 'working', 100, '100 2', 2],
    ['a hold with no count', 'working', 100, '100 ?', 'held'],
    ['no record', 'working', 100, null, null],
    ['a record from an earlier turn', 'working', 100, '99 2', null],
    ['a pane that is not working', 'done', 100, '100 2', null],
    ['no since', 'working', null, '100 2', null],
    ['a zero', 'working', 100, '100 0', null],
    ['a leading zero', 'working', 100, '100 02', null],
    ['junk', 'working', 100, '100 two', null],
    ['a trailing space', 'working', 100, '100 2 ', null],
  ])('background: %s', (_what, state, since, record, want) => {
    expect(backgroundOf(state, since, record)).toBe(want);
  });
});

describe('the process check (row 2)', () => {
  // What `ps -ww -A -o pid=,ppid=,comm=` prints: macOS gives a path, which can
  // hold spaces; Linux a bare name. A process in brackets has exited.
  const PS = [
    '    1     0 /sbin/launchd',
    '  100     1 /usr/local/bin/tmux',
    // A Claude Code pane that roost started: the pane's process is Claude Code.
    '  200   100 /tmp/h/.local/share/claude/versions/2.1.334',
    '  201   200 /bin/zsh',
    '  202   201 sleep',
    // A shell pane where a script runs codex, which runs a tool call.
    '  300   100 -zsh',
    '  301   300 /bin/bash',
    '  302   301 node',
    '  303   302 /tmp/h/lib/node_modules/codex/vendor/codex',
    '  304   303 /bin/zsh',
    // A shell pane the agent left: an exited claude not yet reaped.
    '  400   100 -bash',
    '  401   400 (claude)',
    '  402   400 /Applications/Some App.app/Contents/MacOS/Some App',
    // A Claude Code pane that ran `codex exec` (roost#315).
    '  500   100 zsh',
    '  501   500 claude',
    '  502   501 codex',
    'not a process line',
    '',
  ].join('\n');

  it.each([
    ['claude', 'claude'],
    ['/tmp/h/.local/bin/claude', 'claude'],
    ['/tmp/h/.local/share/claude/versions/2.1.334', 'claude'],
    ['2.1.332', 'claude'],
    ['codex', 'codex'],
    ['opencode', 'opencode'],
    ['copilot', 'copilot'],
    ['pi', 'pi'],
    ['-codex', 'codex'],
    ['(claude)', null],
    ['node', null],
    ['zsh', null],
    ['claude-helper', null],
    ['2.1', null],
  ])('names %s as %s', (comm, want) => {
    expect(harnessOfProcess(comm)).toBe(want);
  });

  it('finds the harnesses at the pane process and anywhere below it', () => {
    const t = parsePs(PS);
    expect(harnessesUnder(t, 200)).toEqual(['claude']);
    expect(harnessesUnder(t, 300)).toEqual(['codex']);
    expect(harnessesUnder(t, 400)).toEqual([]);
    expect(harnessesUnder(t, 500)).toEqual(['claude', 'codex']);
    // A pane process that is not in the table: nothing can be said.
    expect(harnessesUnder(t, 999)).toBeNull();
  });

  it('visits each process once, so a damaged table cannot loop', () => {
    const t = parsePs(['  10    11 zsh', '  11    10 codex'].join('\n'));
    expect(harnessesUnder(t, 10)).toEqual(['codex']);
  });
});

describe('roost events lines', () => {
  it('reads each recorded line', () => {
    const lines = fixture('events.ndjson').trim().split('\n').map(parseEvent);
    expect(lines.every((e) => e !== null)).toBe(true);
    expect(lines[2]).toEqual({
      ts: 1796183072,
      server: '1796183071-95033',
      pane: '%2',
      window: '@2',
      sessionId: SESSION(2),
      event: 'state',
      from: 'working',
      to: 'blocked',
      turn: 1,
      reason: 'Bash: npm test',
      exitStatus: null,
      exitSignal: null,
      cursor: '1796183071-95434:1:616',
    });
  });

  it('keeps an event it does not know, and skips a line it cannot read', () => {
    const line = JSON.parse(fixture('events.ndjson').split('\n')[0]!);
    expect(parseEvent(JSON.stringify({ ...line, event: 'renamed', reason: undefined, extra: 1 }))).toMatchObject({ event: 'renamed', reason: '' });
    expect(parseEvent(JSON.stringify({ ...line, schema: 2 }))).toBeNull();
    expect(parseEvent(JSON.stringify({ ...line, cursor: undefined }))).toBeNull();
    expect(parseEvent('{"schema":1')).toBeNull();
  });

  it('reads the recorded fan-out lines of roost 0.16.0: one that names a pane is an event, one with a null pane is unused', () => {
    const read = fixture('events-fanout.ndjson').trim().split('\n').map(readEventLine);
    expect(read.map((r) => (r?.kind === 'event' ? `${r.event.event} ${r.event.pane}` : r?.kind ?? 'unreadable'))).toEqual([
      'unused', // fanout-new
      'fanout-add %1',
      'fanout-add %2',
      'closed %2',
      'fanout-done %1',
      'unused', // fanout-gone for a worker that never started
      'fanout-gone %2',
      'unused', // fanout-finish
    ]);
    expect(read[0]).toEqual({ kind: 'unused', cursor: '1796188189-45674:1:181' });
    // A worker whose pane had closed: the line names the pane and no window.
    expect(read[6]).toEqual({
      kind: 'event',
      event: {
        ts: 1796188191,
        server: '1796188189-45496',
        pane: '%2',
        window: null,
        sessionId: null,
        event: 'fanout-gone',
        from: 'unbadged',
        to: 'gone',
        turn: null,
        reason: 'f-y9j-3zw two',
        exitStatus: null,
        exitSignal: null,
        cursor: '1796188189-45674:1:1292',
      },
    });
    expect(parseEvent(fixture('events-fanout.ndjson').split('\n')[0]!)).toBeNull();
  });

  it('still cannot read a line with no pane that is not a fan-out line, or one that leaves the pane out', () => {
    const line = JSON.parse(fixture('events-fanout.ndjson').split('\n')[0]!);
    expect(readEventLine(JSON.stringify(line))).toMatchObject({ kind: 'unused' });
    expect(readEventLine(JSON.stringify({ ...line, event: 'state' }))).toBeNull();
    expect(readEventLine(JSON.stringify({ ...line, pane: undefined }))).toBeNull();
    expect(readEventLine(JSON.stringify({ ...line, pane: '' }))).toBeNull();
    expect(readEventLine(JSON.stringify({ ...line, cursor: undefined }))).toBeNull();
    expect(readEventLine(JSON.stringify({ ...line, schema: 2 }))).toBeNull();
  });

  it.each([
    [0, '', 'server-stopped'],
    [2, 'roost events: no roost server is running on roost.', 'no-server'],
    [3, '', 'cursor-lost'],
    [1, 'roost events: the event log is off — ROOST_EVENTS is set to ""', 'log-off'],
    [1, "roost events: 'x' is not a cursor — pass one that roost events printed.", 'bad-cursor'],
    [1, 'usage: roost events', 'failed'],
    [137, '', 'failed'],
  ])('exit %i means %s', (code, stderr, end) => {
    expect(endOf(code, stderr)).toBe(end);
  });
});

describe('roost read --json', () => {
  it('reads a recorded reply', () => {
    expect(parseReply(fixture('read-done.json'))).toEqual({
      pane: '%3',
      source: 'reply',
      state: 'done',
      stale: false,
      errorReason: null,
      turn: 1,
      text: 'Wrote the page. Shall I open a pull request?',
      lossy: false,
      sentBy: null,
      final: true,
      background: null,
    });
  });

  it('reads a missing stale as stale, and refuses another schema', () => {
    const doc = JSON.parse(fixture('read-done.json'));
    delete doc.stale;
    expect(parseReply(JSON.stringify(doc))?.stale).toBe(true);
    expect(parseReply(JSON.stringify({ ...doc, schema: 2 }))).toBeNull();
  });
});

describe('sessions outside roost', () => {
  const agents = JSON.stringify([
    { id: 'a1b2c3d4', sessionId: SESSION(1), cwd: '/w/api', kind: 'interactive', startedAt: 1796183000000, pid: 11, name: 'api', status: 'busy' },
    { sessionId: 'ffffffff-0000-4000-8000-000000000002', cwd: '/w/b', kind: 'background', startedAt: 1796183500000, state: 'blocked' },
    { sessionId: 'ffffffff-0000-4000-8000-000000000001', cwd: '/w/a', kind: 'interactive', startedAt: 1796183100000, pid: 12, name: 'a', status: 'idle' },
    { cwd: '/w/none', kind: 'interactive' },
  ]);

  it('reads Claude Code 2.1.334 fields, with startedAt in seconds', () => {
    const doc = parseAgents(agents);
    expect(doc).toMatchObject({ ok: true, skipped: 1 });
    if (!doc.ok) return;
    expect(doc.sessions[0]).toEqual({
      sessionId: SESSION(1),
      kind: 'interactive',
      cwd: '/w/api',
      name: 'api',
      status: 'busy',
      state: null,
      startedAt: 1796183000,
      pid: 11,
    });
    expect(doc.sessions[1]).toMatchObject({ kind: 'background', status: null, state: 'blocked', pid: null });
  });

  it('lists only sessions no roost pane holds, oldest first', () => {
    const doc = parseAgents(agents);
    if (!doc.ok) throw new Error(doc.why);
    const outside = outsideOf(doc.sessions, [SESSION(1), null]);
    expect(outside.map((s) => s.sessionId)).toEqual(['ffffffff-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000002']);
  });

  it('refuses output that is not a list', () => {
    expect(parseAgents('{}')).toMatchObject({ ok: false });
    expect(parseAgents('Usage: claude')).toMatchObject({ ok: false });
  });
});

describe('finding roost (spec section 3)', () => {
  it('takes the three variables roost sets, and nothing else', () => {
    const env = { ROOST_HOME: '/opt/roost/', ROOST_SOCKET: '/tmp/x/roost', ROOST_SOCKET_FLAG: '-S' };
    const found = roostTarget(env);
    expect(found).toMatchObject({ ok: true, target: { roost: '/opt/roost/bin/roost', socket: '/tmp/x/roost', flag: '-S' } });
  });

  it.each([
    ['nothing set', {}, 'ROOST_HOME, ROOST_SOCKET, ROOST_SOCKET_FLAG are not set'],
    ['no flag, as in a pane', { ROOST_HOME: '/opt/roost', ROOST_SOCKET: 'roost' }, 'ROOST_SOCKET_FLAG is not set'],
    ['a relative home', { ROOST_HOME: 'roost', ROOST_SOCKET: 'roost', ROOST_SOCKET_FLAG: '-L' }, 'absolute path'],
    ['an unknown flag', { ROOST_HOME: '/opt/roost', ROOST_SOCKET: 'roost', ROOST_SOCKET_FLAG: '-x' }, 'must be -L or -S'],
    ['-L with a path', { ROOST_HOME: '/opt/roost', ROOST_SOCKET: '/tmp/x/roost', ROOST_SOCKET_FLAG: '-L' }, 'takes -S'],
    ['-S with a name', { ROOST_HOME: '/opt/roost', ROOST_SOCKET: 'roost', ROOST_SOCKET_FLAG: '-S' }, 'takes -L'],
  ])('refuses %s, with a roost-unset warning', (_what, env, text) => {
    const found = roostTarget(env);
    expect(found.ok).toBe(false);
    if (found.ok) return;
    expect(found.warning.code).toBe('roost-unset');
    expect(found.warning.text).toContain(text);
  });
});

describe('a child process', () => {
  const env = { PATH: '/usr/bin:/bin' };

  it('is killed at its timeout', async () => {
    const t0 = Date.now();
    const r = await runChild('/bin/sh', ['-c', 'sleep 30; echo late'], { env, timeoutMs: 200 });
    expect(r.outcome).toBe('timeout');
    expect(r.stdout).toBe('');
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('is killed when it prints past the cap', async () => {
    const r = await runChild('/bin/sh', ['-c', 'while :; do echo yyyyyyyyyyyyyyyyyyyy; done'], { env, timeoutMs: 10_000, capBytes: 10_000 });
    expect(r.outcome).toBe('capped');
  });

  it('reports a program that is not there, and an exit status', async () => {
    expect((await runChild('/nonexistent/roost', [], { env, timeoutMs: 1_000 })).outcome).toBe('not-found');
    const r = await runChild('/bin/sh', ['-c', 'echo out; echo why >&2; exit 3'], { env, timeoutMs: 5_000 });
    expect(r).toEqual({ outcome: 'exit', code: 3, stdout: 'out\n', stderr: 'why\n' });
  });
});

// ---------------------------------------------------------------------------
// The reader, against stand-ins.

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/**
 * A `roost` and a `tmux` that answer from files in their folders, and a
 * `claude` that does the same. Each records its calls in a `calls` file.
 */
function standIns() {
  const dir = mkdtempSync(join(tmpdir(), 'bw-fleet-'));
  made.push(dir);
  const roostHome = join(dir, 'roost');
  const tmuxBin = join(dir, 'tmux-bin');
  const claudeBin = join(dir, 'claude-bin');
  for (const d of [join(roostHome, 'bin'), tmuxBin, claudeBin]) mkdirSync(d, { recursive: true });
  const script = (file: string, body: string) => {
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  // `<verb>.out` is printed, `<verb>.err` goes to stderr, `<verb>.code` is the
  // exit status, `<verb>.sleep` is a pause first.
  const answer = (d: string, verb: string) =>
    `[ -f "${d}/${verb}.sleep" ] && sleep "$(cat "${d}/${verb}.sleep")"; ` +
    `[ -f "${d}/${verb}.out" ] && cat "${d}/${verb}.out"; [ -f "${d}/${verb}.err" ] && cat "${d}/${verb}.err" >&2; ` +
    `exit "$(cat "${d}/${verb}.code" 2>/dev/null || echo 0)"`;
  const rd = join(roostHome, 'bin');
  script(join(rd, 'roost'), `echo "$*" >> "${rd}/calls"\ncase "$1" in\n  status) ${answer(rd, 'status')} ;;\n  events) ${answer(rd, 'events')} ;;\n  read) ${answer(rd, 'read')} ;;\nesac\nexit 64`);
  // The stand-in tmux fills the format it is given from options.json:
  // {"%N": [blocked-on, error-reason, background, pane-pid]}; a missing
  // pane pid prints empty, as tmux prints it for a pane whose process has gone.
  writeFileSync(
    join(tmuxBin, 'tmux.mjs'),
    `import { readFileSync, appendFileSync, existsSync } from 'node:fs';
const dir = ${JSON.stringify(tmuxBin)};
appendFileSync(dir + '/calls', process.argv.slice(2).join(' ') + '\\n');
if (existsSync(dir + '/tmux.code')) { process.stderr.write('no server running\\n'); process.exit(Number(readFileSync(dir + '/tmux.code', 'utf8'))); }
const format = process.argv[process.argv.length - 1];
const panes = JSON.parse(readFileSync(dir + '/options.json', 'utf8'));
for (const [id, [b, e, g, pid]] of Object.entries(panes)) {
  process.stdout.write(format.replace('#{pane_id}', id).replace('#{@roost-blocked-on}', b).replace('#{@roost-error-reason}', e).replace('#{@roost-background}', g).replace('#{pane_pid}', pid ?? '') + '\\n');
}`,
  );
  script(join(tmuxBin, 'tmux'), `exec "${process.execPath}" "${tmuxBin}/tmux.mjs" "$@"`);
  // A stand-in ps, first on the PATH, so no test reads this machine's processes.
  script(join(tmuxBin, 'ps'), `echo "$*" >> "${tmuxBin}/ps-calls"\n${answer(tmuxBin, 'ps')}`);
  script(join(claudeBin, 'claude'), `echo "$*" >> "${claudeBin}/calls"\n${answer(claudeBin, 'agents')}`);

  const set = (file: string, content: string) => writeFileSync(file, content);
  const calls = (d: string) => {
    try {
      return readFileSync(join(d, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  const env = (withClaude = true) => ({
    PATH: [tmuxBin, ...(withClaude ? [claudeBin] : []), '/usr/bin', '/bin'].join(':'),
    ROOST_HOME: roostHome,
    ROOST_SOCKET: join(dir, 'roost.sock'),
    ROOST_SOCKET_FLAG: '-S',
  });
  set(join(rd, 'status.out'), fixture('status-fleet.json'));
  set(
    join(tmuxBin, 'options.json'),
    JSON.stringify({
      '%0': ['', '', '', '100'],
      '%1': ['', '', '', '101'],
      '%2': ['Bash: npm test', '', '', '102'],
      '%3': ['', '', '', '103'],
      '%4': ['', '', '1796183073 2', '104'],
      '%5': ['', 'Claude ended the turn on an API error (rate_limit)', '', '105'],
      '%6': ['', '', '', '106'],
      '%7': ['', '', '', '107'],
    }),
  );
  // Every pane's process is a shell. %1 to %5 run Claude Code under it; the
  // agent of %6 has left, so nothing runs under its shell.
  set(
    join(tmuxBin, 'ps.out'),
    [
      '  100     1 -bash',
      ...[101, 102, 103, 104, 105].flatMap((pid) => [`  ${pid}     1 -zsh`, `  ${pid}0   ${pid} 2.1.334`]),
      '  106     1 -bash',
      '  107     1 -bash',
      '  1070  107 node',
    ].join('\n'),
  );
  set(join(claudeBin, 'agents.out'), '[]');
  return {
    dir,
    env,
    roost: (file: string, content: string) => set(join(rd, file), content),
    tmux: (file: string, content: string) => set(join(tmuxBin, file), content),
    claude: (file: string, content: string) => set(join(claudeBin, file), content),
    clear: (which: 'roost' | 'tmux' | 'claude', file: string) =>
      rmSync(join(which === 'roost' ? rd : which === 'tmux' ? tmuxBin : claudeBin, file), { force: true }),
    roostCalls: () => calls(rd),
    tmuxCalls: () => calls(tmuxBin),
    psCalls: () => {
      try {
        return readFileSync(join(tmuxBin, 'ps-calls'), 'utf8').trim().split('\n').filter(Boolean);
      } catch {
        return [];
      }
    },
    claudeCalls: () => calls(claudeBin),
  };
}

describe('the reader', () => {
  it('reads an asking status', async () => {
    const s = standIns();
    s.roost('status.out', fixture('status-asking.json'));
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap.panes.map((p) => [p.windowName, p.state])).toEqual([
      ['question', 'asking'], ['peck', 'asking'], ['ask', 'asking'],
    ]);
    expect(isKnownState('asking')).toBe(true);
  });

  it('skips ps for a confirmed live agent and checks the process tree when a shell has no confirmation', async () => {
    const s = standIns();
    const status = JSON.parse(fixture('status-agent-alive.json'));
    const [alive, gone, unknown] = status.panes;
    const reader = createFleetReader({ env: s.env() });

    s.roost('status.out', JSON.stringify({ ...status, panes: [alive] }));
    const known = await reader.read();
    expect(known.panes).toMatchObject([{ agentAlive: true, agentsAlive: null }]);
    expect(s.psCalls()).toEqual([]);

    for (const pane of [gone, unknown]) {
      s.roost('status.out', JSON.stringify({ ...status, panes: [pane] }));
      expect((await reader.read()).panes).toMatchObject([{ agentAlive: pane.agent_alive, agentsAlive: ['claude'] }]);
    }
    expect(s.psCalls()).toEqual(['-ww -A -o pid=,ppid=,comm=', '-ww -A -o pid=,ppid=,comm=']);
  });

  it('joins status, pane options and outside sessions into one snapshot', async () => {
    const s = standIns();
    s.claude(
      'agents.out',
      JSON.stringify([
        { sessionId: SESSION(1), kind: 'interactive', startedAt: 1796183000000, status: 'busy' },
        { sessionId: 'ffffffff-0000-4000-8000-000000000001', cwd: '/w/a', kind: 'interactive', startedAt: 1796183100000, status: 'idle' },
      ]),
    );
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap).toMatchObject({ ok: true, running: true, warnings: [] });
    expect(snap.panes.map((p) => p.id)).toEqual(['%1', '%2', '%3', '%4', '%5', '%6']);
    expect(Object.keys(snap.ids)).toHaveLength(8);
    // Every pane's stable ID, cards or not, for the event join.
    expect(snap.ids['%7']).toBe(JSON.parse(fixture('status-fleet.json')).panes[7].roost_id);
    const byId = Object.fromEntries(snap.panes.map((p) => [p.id, p]));
    expect(byId['%2']!.options).toEqual({ blockedOn: 'Bash: npm test', errorReason: null, backgroundRecord: null, pid: 102 });
    // The process check: Claude Code alive under each working pane, nothing
    // under the shell an agent left.
    expect(byId['%1']!.agentsAlive).toEqual(['claude']);
    expect(byId['%6']!.agentsAlive).toEqual([]);
    expect(byId['%5']!.options?.errorReason).toBe('Claude ended the turn on an API error (rate_limit)');
    expect(byId['%4']!.background).toBe(2);
    expect(byId['%1']!.background).toBeNull();
    expect(snap.outside.map((o) => o.sessionId)).toEqual(['ffffffff-0000-4000-8000-000000000001']);
    expect(snap.startedAt).toBeLessThanOrEqual(snap.at);
    expect(snap.panesAt).toBe(snap.startedAt);

    // tmux was asked by the flag and the socket it was given, for reads only.
    const [tmuxCall] = s.tmuxCalls();
    expect(tmuxCall!.startsWith(`-S ${s.dir}/roost.sock list-panes -a -F `)).toBe(true);
    expect(s.roostCalls()).toEqual(['status --json']);
    expect(s.claudeCalls()).toEqual(['agents --json']);
    // One ps for the whole read, not one per pane.
    expect(s.psCalls()).toEqual(['-ww -A -o pid=,ppid=,comm=']);
  });

  it('reads no process tree with the process check off: the planted control of row 2', async () => {
    const s = standIns();
    const snap = await createFleetReader({ env: s.env(), processCheck: false }).read();
    expect(snap.panes.map((p) => p.agentsAlive)).toEqual([null, null, null, null, null, null]);
    expect(snap.warnings).toEqual([]);
    expect(s.psCalls()).toEqual([]);
  });

  it('says so, and gives no process tree, when ps fails; a pane whose process is gone has none either', async () => {
    const s = standIns();
    const status = JSON.parse(fixture('status-fleet.json'));
    status.panes.find((p: { id: string }) => p.id === '%1').command = 'sh';
    s.roost('status.out', JSON.stringify(status));
    s.tmux('options.json', JSON.stringify({ '%1': ['', '', '', '101'], '%6': ['', '', '', ''] }));
    const reader = createFleetReader({ env: s.env() });
    const good = await reader.read();
    expect(good.panes.find((p) => p.id === '%1')!.agentsAlive).toEqual(['claude']);
    expect(good.panes.find((p) => p.id === '%6')!.agentsAlive).toBeNull();

    s.tmux('ps.code', '1');
    s.tmux('ps.err', 'ps: no proc\n');
    const failed = await reader.read();
    expect(failed.ok).toBe(true);
    expect(failed.panes.map((p) => p.agentsAlive)).toEqual([null, null, null, null, null, null]);
    expect(failed.warnings).toEqual([
      { code: 'read-failed', text: 'ps exited 1: ps: no proc' },
    ]);
  });

  it('takes the hold with no count from the pane option', async () => {
    const s = standIns();
    s.tmux('options.json', JSON.stringify({ '%1': ['', '', '1796183071 ?'] }));
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap.panes.find((p) => p.id === '%1')!.background).toBe('held');
    // A pane missing from the options read has no options, not empty ones.
    expect(snap.panes.find((p) => p.id === '%2')!.options).toBeNull();
  });

  it('reads running: false as roost-down, with no panes and no outside sessions', async () => {
    const s = standIns();
    s.roost('status.out', fixture('status-not-running.json'));
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap).toMatchObject({ ok: true, running: false, panes: [], ids: {}, outside: [], outsideAt: null });
    expect(snap.warnings).toEqual([{ code: 'roost-down', text: 'roost is not running' }]);
  });

  it('reads nothing, and says why, when roost is not named', async () => {
    const s = standIns();
    const { ROOST_SOCKET_FLAG: _flag, ...env } = s.env();
    const snap = await createFleetReader({ env }).read();
    expect(snap).toMatchObject({ ok: true, running: false, panes: [], outside: [] });
    expect(snap.warnings.map((w) => w.code)).toEqual(['roost-unset']);
    expect(s.roostCalls()).toEqual([]);
    expect(s.tmuxCalls()).toEqual([]);
    expect(s.claudeCalls()).toEqual([]);
  });

  it('keeps the last good panes when a status read fails or times out', async () => {
    const s = standIns();
    const reader = createFleetReader({ env: s.env(), timeouts: { status: 2_000 } });
    const good = await reader.read();
    expect(good.panes).toHaveLength(6);

    s.roost('status.code', '1');
    s.roost('status.err', 'roost: tmux exploded\n');
    const failed = await reader.read();
    expect(failed).toMatchObject({ ok: false, running: true, panesAt: good.startedAt });
    expect(failed.panes).toEqual(good.panes);
    expect(failed.warnings).toEqual([{ code: 'read-failed', text: 'roost status --json exited 1: roost: tmux exploded' }]);

    s.clear('roost', 'status.code');
    s.roost('status.sleep', '5');
    const slow = await reader.read();
    expect(slow).toMatchObject({ ok: false, panes: good.panes });
    expect(slow.warnings).toEqual([{ code: 'read-failed', text: 'roost status --json did not answer within 2 s' }]);
  });

  it('refuses another schema as a failed read, not as an empty fleet', async () => {
    const s = standIns();
    s.roost('status.out', JSON.stringify({ ...JSON.parse(fixture('status-fleet.json')), schema: 2 }));
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap).toMatchObject({ ok: false, running: false, panes: [], panesAt: null });
    expect(snap.warnings).toEqual([{ code: 'read-failed', text: 'roost status --json gave schema 2; this board reads schema 1' }]);
  });

  it('keeps the last good pane options when the options read fails', async () => {
    const s = standIns();
    const reader = createFleetReader({ env: s.env() });
    await reader.read();
    s.tmux('tmux.code', '1');
    const snap = await reader.read();
    expect(snap.ok).toBe(true);
    expect(snap.panes.find((p) => p.id === '%2')!.options?.blockedOn).toBe('Bash: npm test');
    expect(snap.warnings).toEqual([{ code: 'read-failed', text: 'the pane options (tmux list-panes) exited 1: no server running' }]);
  });

  it('never runs two reads at once', async () => {
    const s = standIns();
    s.roost('status.sleep', '0.3');
    const reader = createFleetReader({ env: s.env() });
    const [a, b] = await Promise.all([reader.read(), reader.read()]);
    expect(a).toBe(b);
    expect(s.roostCalls()).toEqual(['status --json']);
    await reader.read();
    expect(s.roostCalls()).toEqual(['status --json', 'status --json']);
  });

  it('reads claude agents every 30 s, not at every status read', async () => {
    const s = standIns();
    let clock = 1_000_000;
    const reader = createFleetReader({ env: s.env(), now: () => clock });
    await reader.read();
    clock += 10_000;
    const second = await reader.read();
    expect(s.claudeCalls()).toHaveLength(1);
    expect(second.outsideAt).toBe(1_000_000);
    clock += 21_000;
    await reader.read();
    expect(s.claudeCalls()).toHaveLength(2);
  });

  it('warns claude-missing when there is no claude on the PATH, and goes on', async () => {
    const s = standIns();
    const snap = await createFleetReader({ env: s.env(false) }).read();
    expect(snap.panes).toHaveLength(6);
    expect(snap.outside).toEqual([]);
    expect(snap.warnings).toEqual([
      { code: 'claude-missing', text: 'claude is not on the PATH, so Claude Code sessions outside roost are not listed' },
    ]);
  });

  it('lists nothing outside roost, and does not warn, when claude has no agents --json', async () => {
    const s = standIns();
    s.claude('agents.code', '1');
    s.claude('agents.err', "error: unknown option '--json'\n");
    s.claude('agents.out', '');
    const snap = await createFleetReader({ env: s.env() }).read();
    expect(snap).toMatchObject({ outside: [], warnings: [] });
  });

  it('keeps the last good outside list when claude agents fails', async () => {
    const s = standIns();
    s.claude('agents.out', JSON.stringify([{ sessionId: 'ffffffff-0000-4000-8000-000000000001', startedAt: 1 }]));
    let clock = 0;
    const reader = createFleetReader({ env: s.env(), now: () => clock });
    expect((await reader.read()).outside).toHaveLength(1);
    s.claude('agents.out', 'not json');
    clock += 31_000;
    const snap = await reader.read();
    expect(snap.outside).toHaveLength(1);
    expect(snap.warnings).toEqual([{ code: 'read-failed', text: 'claude agents --json printed something that is not JSON' }]);
  });

  it('reads the event log once, skipping a line it cannot read', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events.ndjson') + 'garbage\n');
    const log = await createFleetReader({ env: s.env() }).readEventLog('1796183071-95434:1:1');
    expect(log.ok).toBe(true);
    if (!log.ok) return;
    expect(log.lines).toHaveLength(9);
    expect(log.skipped).toBe(1);
    expect(log.cursor).toBe('1796183071-95434:1:1865');
    expect(log.warnings.map((w) => w.code)).toEqual(['read-failed']);
    expect(s.roostCalls()).toEqual(['events --since 1796183071-95434:1:1']);
  });

  it('reads a log with fan-out lines without a warning, and keeps the cursor of the last line, used or not (issue #63)', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events-fanout.ndjson'));
    const log = await createFleetReader({ env: s.env() }).readEventLog();
    expect(log).toMatchObject({ ok: true, skipped: 0, warnings: [] });
    if (!log.ok) return;
    expect(log.lines.map((e) => e.event)).toEqual(['fanout-add', 'fanout-add', 'closed', 'fanout-done', 'fanout-gone']);
    // The last line is fanout-finish, which is not in `lines`: the follow starts after it.
    expect(log.cursor).toBe('1796188189-45674:1:1479');
  });

  it('keeps the cursor of a log that holds only unused lines, and still warns about a line it cannot read', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events-fanout.ndjson').split('\n')[0] + '\ngarbage\n');
    const log = await createFleetReader({ env: s.env() }).readEventLog();
    expect(log).toMatchObject({ ok: true, lines: [], cursor: '1796188189-45674:1:181', skipped: 1 });
    expect(log.warnings.map((w) => w.code)).toEqual(['read-failed']);
  });

  it.each([
    [2, 'roost events: no roost server is running on x.', 'no-server', ['roost-down']],
    [3, '', 'cursor-lost', []],
    [1, 'roost events: the event log is off — ROOST_EVENTS is set to ""', 'log-off', ['events-off']],
  ])('reads exit %i from the event log as %s', async (code, err, end, codes) => {
    const s = standIns();
    s.roost('events.code', String(code));
    s.roost('events.err', err);
    const log = await createFleetReader({ env: s.env() }).readEventLog();
    expect(log).toMatchObject({ ok: false, end });
    expect(log.warnings.map((w) => w.code)).toEqual(codes);
  });

  it('follows the log, line by line, until the server stops', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events.ndjson').split('\n').slice(0, 2).join('\n') + '\n');
    const lines: string[] = [];
    const end = await new Promise<string>((resolve) => {
      createFleetReader({ env: s.env() }).followEvents({
        since: 'c1',
        onLine: (e) => lines.push(`${e.pane} ${e.to}`),
        onEnd: (why, warnings) => resolve(`${why} ${warnings.map((w) => w.code).join(',')}`),
      });
    });
    expect(lines).toEqual(['%1 working', '%2 working']);
    expect(end).toBe('server-stopped roost-down');
    expect(s.roostCalls()).toEqual(['events --since c1 --follow']);
  });

  it('follows a fan-out line with no pane quietly, and hands on its cursor (issue #63)', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events-fanout.ndjson') + 'garbage\n');
    const got: string[] = [];
    const end = await new Promise<string>((resolve) => {
      createFleetReader({ env: s.env() }).followEvents({
        onLine: (e) => got.push(`line ${e.event} ${e.pane}`),
        onUnused: (cursor) => got.push(`unused ${cursor}`),
        onSkip: (line) => got.push(`skip ${line}`),
        onEnd: (why, warnings) => resolve(`${why} ${warnings.map((w) => w.code).join(',')}`),
      });
    });
    expect(got).toEqual([
      'unused 1796188189-45674:1:181',
      'line fanout-add %1',
      'line fanout-add %2',
      'line closed %2',
      'line fanout-done %1',
      'unused 1796188189-45674:1:1102',
      'line fanout-gone %2',
      'unused 1796188189-45674:1:1479',
      'skip garbage',
    ]);
    expect(end).toBe('server-stopped roost-down');
  });

  it('stops a follow when asked', async () => {
    const s = standIns();
    s.roost('events.out', fixture('events.ndjson').split('\n')[0] + '\n');
    // A roost that prints a line, then waits as a live follow does.
    s.roost('roost', `#!/bin/sh\ncat "${s.dir}/roost/bin/events.out"\nexec sleep 30\n`);
    const ended = new Promise<string>((resolve) => {
      let follow: { stop(): void } | null = null;
      follow = createFleetReader({ env: s.env() }).followEvents({
        onLine: () => follow?.stop(),
        onEnd: (why) => resolve(why),
      });
    });
    expect(await ended).toBe('stopped');
  });

  it('reads a reply by %N or stable ID, and refuses anything else without running roost', async () => {
    const s = standIns();
    s.roost('read.out', fixture('read-done.json'));
    const reader = createFleetReader({ env: s.env() });
    expect(await reader.readReply('%3', { turn: 1 })).toMatchObject({ ok: true, reply: { text: 'Wrote the page. Shall I open a pull request?' } });
    expect(await reader.readReply('p-ya1-z1f-w')).toMatchObject({ ok: true });
    expect(await reader.readReply('--render')).toMatchObject({ ok: false });
    expect(await reader.readReply('%3', { turn: 0 })).toMatchObject({ ok: false });
    expect(s.roostCalls()).toEqual(['read --json --turn 1 %3', 'read --json p-ya1-z1f-w']);
  });
});

describe('finding claude', () => {
  it('takes the first executable on the PATH, and skips folders that are not absolute', () => {
    const s = standIns();
    const bin = join(s.dir, 'claude-bin');
    expect(findOnPath('claude', `relative:${bin}:/usr/bin`)).toBe(join(bin, 'claude'));
    expect(findOnPath('claude', '/nonexistent')).toBeNull();
    expect(findOnPath('claude', undefined)).toBeNull();
  });
});
