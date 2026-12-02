/**
 * The truth table of the card spec (section 7), one test per row, over the
 * panes of a recorded `status --json`, recorded event lines and the fixture
 * transcripts (test/lib/fleet-facts.ts). Then the fields of section 5, in
 * their order of trust.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DIALOG_NOT_READ, outsideCard, paneCard, place, tildePath, type PaneFacts } from '../server/board/build.js';
import { FleetModel } from '../server/board/model.js';
import type { TranscriptSummary } from '../server/transcript/index.js';
import { event, facts, options, recordedPane, snapshot, summaryOf } from './lib/fleet-facts.js';

/** The board's clock in these tests, and a time 5 minutes before it. */
const NOW_S = 1_796_190_000;
const NOW = NOW_S * 1000;
const RECENT = NOW_S - 5 * 60;

const at = (f: PaneFacts) => place(f, NOW);

/** A home folder for tests that need one of their own: synthetic, never a real one. */
const HOME = '/tmp/boardwalk-fixture/u';

let interrupted: TranscriptSummary;
let apiError: TranscriptSummary;
let over: TranscriptSummary;
let running: TranscriptSummary;
let question: TranscriptSummary;
let peck: TranscriptSummary;

beforeAll(async () => {
  interrupted = await summaryOf('claude-turn-interrupted.jsonl', RECENT + 60);
  apiError = await summaryOf('claude-turn-api-error.jsonl', RECENT);
  over = await summaryOf('claude-turn-done.jsonl', RECENT);
  running = await summaryOf('claude-turn-running.jsonl', RECENT);
  question = await summaryOf('claude-turn-question.jsonl', RECENT);
  peck = await summaryOf('claude-turn-peck.jsonl', RECENT);
});

describe('the fixture transcripts say what the rows need', () => {
  it('interrupted, an API error, over, running, and a question', () => {
    expect([interrupted.turn, apiError.turn, over.turn, running.turn, question.turn]).toEqual([
      'interrupted',
      'error',
      'over',
      'running',
      'over',
    ]);
    expect(question.question).toBe('Should I open a pull request?');
    expect(peck.turn).toBe('over');
    expect(peck.question).toBe('**Q1 · How many retries**');
  });
});

describe('the truth table (card spec, section 7), read from the top', () => {
  it('row 1: a pane that closed unexpectedly is a died card, last in DONE, still failed', () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([recordedPane('%1')]));
    model.applyEvent(event({ pane: '%1', event: 'closed', from: 'working', to: null, ts: RECENT }), NOW);
    const [card] = model.cards(NOW);
    expect(card).toMatchObject({
      key: 'p-0t0-ga4-c',
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was working (roost did not report a close reason)',
    });
  });

  it('row 1, the other way: a pane that closed from done is removed', () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([recordedPane('%3')]));
    model.applyEvent(event({ pane: '%3', event: 'closed', from: 'done', to: null }), NOW);
    expect(model.cards(NOW)).toEqual([]);
  });

  it('row 2: working with a shell in the pane and no harness under it, at two status reads in a row, is died', () => {
    const shell = { command: 'bash', shell: true, state: 'working', agentsAlive: [] };
    expect(at(facts(shell, { leftReads: 2 }))).toMatchObject({
      row: 2,
      column: 'attention',
      chip: 'failed',
      reason: 'died: the agent left and a shell has the pane',
    });
    expect(at(facts({ ...shell, state: 'blocked' }, { leftReads: 2 })).row).toBe(2);
    // One read is not enough: a harness that starts can show its shell for a moment.
    expect(at(facts(shell, { leftReads: 1 })).row).toBe(10);
  });

  it('row 2, the other way: a shell in the pane with a harness alive under it is working (#93)', () => {
    // Codex running a tool call as `/bin/zsh -lc …`, or a script that runs
    // `codex exec`: tmux names the shell, and the agent is alive.
    const busy = { command: 'zsh', shell: true, state: 'working', agentsAlive: ['codex'] };
    expect(at(facts(busy, { leftReads: 0 }))).toMatchObject({ row: 10, column: 'working', chip: 'working' });
    // The process check decides at this read, whatever the count says.
    expect(at(facts(busy, { leftReads: 5 })).row).toBe(10);
  });

  it('row 2, with no process check: the shell alone decides, as before #93', () => {
    const shell = { command: 'bash', shell: true, state: 'working', agentsAlive: null };
    expect(at(facts(shell, { leftReads: 2 })).row).toBe(2);
  });

  it('row 3: error, with the reason from the pane option, then the event line', () => {
    expect(at(facts({ state: 'error', options: options({ errorReason: 'rate limit' }) }, { errorReason: 'old' }))).toMatchObject({
      row: 3,
      column: 'attention',
      chip: 'failed',
      reason: 'rate limit',
    });
    expect(at(facts({ state: 'error' }, { errorReason: 'Claude Code stopped: overloaded' })).reason).toBe(
      'Claude Code stopped: overloaded',
    );
    expect(at(facts({ state: 'error' })).reason).toBeNull();
  });

  it("row 4: working, but Claude Code's own interrupt records came after the badge, is stopped by you", () => {
    expect(at(facts({ state: 'working', since: RECENT }, { since: RECENT, summary: interrupted }))).toMatchObject({
      row: 4,
      column: 'idle',
      chip: 'interrupted',
      reason: 'stopped by you',
    });
    // An interrupt from before the badge is an older turn.
    expect(at(facts({ state: 'working' }, { since: RECENT + 120, summary: interrupted })).row).toBe(10);
  });

  it('row 5: done, but the transcript ended on an API error, is failed', () => {
    expect(at(facts({ state: 'done' }, { since: RECENT, summary: apiError }))).toMatchObject({
      row: 5,
      column: 'attention',
      chip: 'failed',
      reason: `API error (${apiError.apiError!.kind})`,
    });
  });

  it('row 6: blocked on a dialog nobody answered needs you, and says what it asks', () => {
    const p = recordedPane('%2');
    expect(at(facts({ ...p, options: options({ blockedOn: 'Bash: rm -rf build/' }) }, {}, '%2'))).toMatchObject({
      row: 6,
      column: 'attention',
      chip: 'needs-you',
      reason: 'Bash: rm -rf build/',
    });
    // No option: the last blocked line's reason, then the dialog's kind in words.
    expect(at(facts({}, { blockedReason: 'Edit: src/a.ts' }, '%2')).reason).toBe('Edit: src/a.ts');
    expect(at(facts({}, {}, '%2')).reason).toBe('a permission dialog');
    // A dialog an event line opened, not yet read: unanswered, and nothing to name it.
    expect(at(facts({ state: 'blocked' }, { state: 'blocked', dialog: DIALOG_NOT_READ }))).toMatchObject({ row: 6, reason: null });
  });

  it('row 7 (pinned) is Phase 2: no card is placed in PINNED', () => {
    for (const state of ['working', 'blocked', 'done', 'idle', 'error', null, 'odd']) {
      expect(at(facts({ state }, { state })).column).not.toBe('pinned');
    }
  });

  it('row 8: blocked on a dialog `roost answer` answered is working while its tool runs', () => {
    const answered = { at: RECENT, action: 'approve', option: null, by: 'program' };
    const p = recordedPane('%2');
    expect(at(facts({ dialog: { ...p.dialog!, answered } }, {}, '%2'))).toMatchObject({
      row: 8,
      column: 'working',
      chip: 'working',
      reason: 'answered approve; the tool is running',
    });
  });

  it('row 9: working and held by background work', () => {
    expect(at(facts({}, { background: 2 }))).toMatchObject({ row: 9, column: 'working', chip: 'background', reason: '2 background tasks' });
    expect(at(facts({}, { background: 'held' })).reason).toBe('background work');
  });

  it('row 10: working', () => {
    expect(at(facts())).toMatchObject({ row: 10, column: 'working', chip: 'working', reason: null });
  });

  it('row 11: done, and the reply ends on a question, is WAITING with that question', () => {
    expect(at(facts({ state: 'done' }, { since: RECENT, summary: question }))).toMatchObject({
      row: 11,
      column: 'waiting',
      chip: 'waiting',
      reason: 'Should I open a pull request?',
    });
    // From roost's recorded reply, for a harness whose transcript the board does not read.
    const roostReply = { text: 'Done. Merge it?', at: RECENT, final: true, question: 'Done. Merge it?' };
    expect(at(facts({ state: 'done', harness: 'opencode', transcript: null }, { since: RECENT, roostReply })).row).toBe(11);
  });

  it('row 11: done, and the reply is a peck, is WAITING with its first question (#73)', () => {
    expect(at(facts({ state: 'done' }, { since: RECENT, summary: peck }))).toMatchObject({
      row: 11,
      column: 'waiting',
      chip: 'waiting',
      reason: '**Q1 · How many retries**',
    });
  });

  it('row 12: done under 30 minutes ago is DONE, in the Done group while review state is unknown', () => {
    expect(at(facts({ state: 'done' }, { since: RECENT, summary: over }))).toMatchObject({
      row: 12,
      column: 'done',
      group: 'done',
      chip: 'done',
    });
  });

  it('row 13: done longer ago is IDLE, and says when', () => {
    expect(at(facts({ state: 'done' }, { since: NOW_S - 45 * 60, summary: over }))).toMatchObject({
      row: 13,
      column: 'idle',
      chip: 'idle',
      reason: 'done 45 min ago',
    });
  });

  it('row 14: idle', () => {
    expect(at(facts({ state: 'idle' }, { state: 'idle' }))).toMatchObject({ row: 14, column: 'idle', chip: 'idle', reason: null });
  });

  it('row 15: no badge, and the transcript says the turn was interrupted', () => {
    expect(at(facts({ state: null }, { state: null, summary: interrupted }))).toMatchObject({
      row: 15,
      column: 'idle',
      chip: 'interrupted',
      reason: 'stopped by you',
    });
  });

  it('row 16: no badge, and the transcript says the turn is over', () => {
    expect(at(facts({ state: null }, { state: null, summary: over }))).toMatchObject({
      row: 16,
      column: 'idle',
      chip: 'idle',
      reason: 'no badge from roost; the transcript says the turn is over',
    });
  });

  it('row 17: no badge, and the transcript says a turn is running', () => {
    expect(at(facts({ state: null }, { state: null, summary: running }))).toMatchObject({
      row: 17,
      column: 'working',
      chip: 'working',
      reason: 'no badge from roost; the transcript says a turn is running',
    });
  });

  it('row 18: anything else is IDLE, unknown, and says why', () => {
    const why = (pane: Parameters<typeof facts>[0], f: Partial<PaneFacts> = {}) => {
      const p = at(facts(pane, { state: pane?.state ?? null, ...f }));
      expect(p).toMatchObject({ row: 18, column: 'idle', chip: 'unknown' });
      return p.reason;
    };
    expect(why({ state: 'thinking' })).toBe('roost reported state thinking, which this board does not know');
    expect(why({ state: null, command: 'codex', harness: null })).toBe('codex runs here but has not reported to roost (roost#297)');
    expect(why({ state: null, was: '%9' })).toBe('no report since restore');
    expect(why({ state: null, harness: null, command: 'node' })).toBe('no report from roost yet');
    expect(why({ state: null, harness: 'opencode' })).toBe('no transcript to read');
    expect(why({ state: null }, { summary: { ...over, turn: null } })).toBe('the transcript does not say whether a turn is running');
  });
});

describe('the card fields (card spec, section 5)', () => {
  const card = (f: PaneFacts, project: string | null = null) => paneCard(f, NOW, '/tmp/bw-0123456789ab-Fixture', project);

  it('is keyed on the stable pane ID, else tmp:<%N>', () => {
    expect(card(facts()).key).toBe('p-0t0-ga4-c');
    expect(card(facts({ roostId: null })).key).toBe('tmp:%1');
  });

  it("names the card by the chat's title, then roost's name, the window, the folder", () => {
    expect(card(facts({}, { summary: { ...over, title: 'Fix the login' } })).name).toBe('Fix the login');
    expect(card(facts({ name: 'api-fixer' })).name).toBe('api-fixer');
    // roost names a pane nobody named after its harness: that is no name.
    expect(card(facts({ name: 'claude' })).name).toBe('api');
    expect(card(facts({ name: 'claude', harness: 'opencode' })).name).toBe('api');
    expect(card(facts({ name: null })).name).toBe('api');
    expect(card(facts({ name: null, windowName: null })).name).toBe('api');
    expect(card(facts({ name: null, windowName: null, cwd: null })).name).toBe('');
  });

  it('takes the harness from roost, else from the command', () => {
    expect(card(facts({ harness: null, command: 'codex' })).harness).toBe('codex');
    expect(card(facts({ harness: null, command: '2.1.334' })).harness).toBe('claude');
    expect(card(facts({ harness: null, command: 'node' })).harness).toBeNull();
  });

  it('takes the directory from the worktree, the transcript, then roost, with the home folder as ~', () => {
    expect(card(facts({ worktree: '/tmp/bw-0123456789ab-Fixture/wt/a' })).dir).toBe('~/wt/a');
    expect(card(facts({}, { summary: { ...over, dir: '/tmp/bw-0123456789ab-Fixture/work/api/sub' } })).dir).toBe('~/work/api/sub');
    expect(card(facts()).dir).toBe('~/work/api');
    expect(tildePath('/elsewhere', HOME)).toBe('/elsewhere');
    // A folder whose name only starts with the home folder's is not under it.
    expect(tildePath('/tmp/boardwalk-fixture/u2/x', HOME)).toBe('/tmp/boardwalk-fixture/u2/x');
  });

  it("files the card under git's project, else the directory's last folder", () => {
    expect(card(facts(), 'boardwalk').project).toBe('boardwalk');
    expect(card(facts()).project).toBe('api');
  });

  it('takes the prompt and reply from the transcript for Claude Code, and the reply from roost for others', () => {
    const prompted = { ...over, prompt: { text: 'Add a test for the empty list case.', at: RECENT } };
    const claude = card(facts({}, { summary: prompted }));
    expect(claude.prompt).toEqual(prompted.prompt);
    expect(claude.reply?.text).toBe(over.reply!.text);
    const roostReply = { text: 'All done.', at: RECENT, final: true, question: null };
    const other = card(facts({ harness: 'opencode', transcript: null }, { summary: over, roostReply }));
    expect(other.prompt).toBeNull();
    expect(other.reply).toEqual({ text: 'All done.', at: RECENT, final: true });
  });

  it('carries no transcript path', () => {
    expect(JSON.stringify(card(facts({}, { summary: over })))).not.toContain('.jsonl');
  });

  it('notes roost#315 on a codex pane started by `codex exec` when Claude Code runs on the pane', () => {
    const exec = { ...over, harness: 'codex' as const, source: 'exec' };
    // Claude Code alive in the pane's process tree: it ran the `codex exec`.
    expect(card(facts({ harness: 'codex', agentsAlive: ['claude', 'codex'] }, { summary: exec })).notes[0]).toContain('roost#315');
    // No process check: tmux naming the pane after Claude Code is the evidence.
    expect(card(facts({ harness: 'codex', command: '2.1.334', agentsAlive: null }, { summary: exec })).notes[0]).toContain('roost#315');
    expect(card(facts({}, { summary: over })).notes).toEqual([]);
  });

  it('gives no roost#315 note to a pane that really runs Codex (#93)', () => {
    const exec = { ...over, harness: 'codex' as const, source: 'exec' };
    // A script that runs `codex exec`: only Codex is alive under the pane.
    expect(card(facts({ harness: 'codex', command: 'zsh', shell: true, agentsAlive: ['codex'] }, { summary: exec })).notes).toEqual([]);
    expect(card(facts({ harness: 'codex', command: 'codex', agentsAlive: null }, { summary: exec })).notes).toEqual([]);
  });

  it("keeps roost's layout order", () => {
    expect(card(facts()).order).toEqual(['main', 1, 1]);
  });

  it('shows a session outside roost greyed: WORKING when busy, else IDLE', () => {
    const o = {
      sessionId: 'abc',
      kind: 'interactive',
      cwd: `${HOME}/src/site`,
      name: null,
      status: 'busy',
      state: null,
      startedAt: 1_796_000_000,
      pid: 1,
    };
    expect(outsideCard(o, HOME, null)).toMatchObject({
      key: 's:abc',
      origin: 'outside',
      pane: null,
      name: 'site',
      dir: '~/src/site',
      column: 'working',
      chip: 'outside',
    });
    expect(outsideCard({ ...o, status: 'idle' }, HOME, null).column).toBe('idle');
  });
});
