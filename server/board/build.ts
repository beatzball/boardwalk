/**
 * Builds the card objects of the card spec (docs/airig/specs/
 * 2026-12-01-phase1-card-contract.md, section 10) from what the model knows
 * about each pane: roost's last status read, the event lines applied since,
 * the transcript summary, and roost's recorded reply.
 *
 * Pure: no roost, no files, and no clock but the one passed in. `place()` is
 * the truth table of section 7, read from the top; each row is one unit test
 * in test/board-truth.test.ts. The fields follow section 5's order of trust.
 *
 * Not built in Phase 1's first board, and why (each has an issue):
 *
 * - **review state** (section 6, git and `gh`; #58): `review` is `null`, so
 *   every card in DONE is in its "Done" group, which is what section 7 says
 *   for review state that is unknown, except a died card (row 1), which is
 *   in "Ended unexpectedly";
 * - **unread** (section 8; #57): `false` for every card. Nothing on the board
 *   can mark a card read until the card detail (#8), so an unread mark would
 *   hold every finished card in DONE for good.
 */
import { basename } from 'node:path';
import type { Card, CardPane, CardReply, Chip, Column, Group } from '../../board/card.js';
import { ageText, backgroundText } from '../../board/display.js';
import { isKnownState, type Dialog, type DialogAnswer, type FleetPane, type OutsideSession, type RoostEvent } from '../fleet/index.js';
import { readsTranscript, type TranscriptSummary } from '../transcript/index.js';

/**
 * The dialog an event line says is open, before a `status` read has filled it
 * in (section 9, "Applying an event line"). Row 6 treats it as unanswered: a
 * new dialog is never shown as answered.
 */
export const DIALOG_NOT_READ = 'not-read' as const;

/** roost's recorded reply, as the card uses it, with the question test already run on the whole text. */
export interface RoostReply extends CardReply {
  question: string | null;
}

/** Everything the model knows about one pane. */
export interface PaneFacts {
  /** The pane as the last good `status` read listed it. */
  pane: FleetPane;
  /** The badge: the status read's, or a newer event line's. */
  state: string | null;
  since: number | null;
  dialog: Dialog | typeof DIALOG_NOT_READ | null;
  background: number | 'held' | null;
  /** True while an event line is newer than the last status read: its reason beats the pane options. */
  fromEvent: boolean;
  /** `turn` of the pane's last event line. */
  turn: number | null;
  /** `reason` of the pane's last `blocked` or `blocked_on` line. */
  blockedReason: string | null;
  /** `reason` of the pane's last line to `error`. */
  errorReason: string | null;
  /** How many good status reads in a row found the agent gone from the pane (row 2; `agentLeft`). */
  leftReads: number;
  /** The transcript summary, for Claude Code and Codex. */
  summary: TranscriptSummary | null;
  /** roost's recorded reply, for a harness whose transcript the board does not read. */
  roostReply: RoostReply | null;
}

export interface Place {
  /** The truth table row that decided (section 7). */
  row: number;
  column: Column;
  group: Group | null;
  chip: Chip;
  reason: string | null;
}

/** A turn that ended this recently is in DONE (row 12). */
export const DONE_FOR_S = 30 * 60;

const HARNESS_COMMANDS: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode', 'copilot', 'pi']);
/** tmux names a pane running Claude Code after its version (docs/findings.md). */
const VERSION_COMMAND = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** The harness: roost's, else the one the pane's command names (section 5). */
export function harnessOf(pane: Pick<FleetPane, 'harness' | 'command'>): string | null {
  if (pane.harness) return pane.harness;
  if (HARNESS_COMMANDS.has(pane.command)) return pane.command;
  if (VERSION_COMMAND.test(pane.command)) return 'claude';
  return null;
}

/** A path with the home folder written `~` (section 10). */
export function tildePath(path: string | null, home: string): string | null {
  if (!path) return null;
  const h = home.replace(/\/+$/, '');
  if (!h) return path;
  if (path === h) return '~';
  if (path.startsWith(`${h}/`)) return `~${path.slice(h.length)}`;
  return path;
}

/** The card key (section 4): the stable ID, else `tmp:<%N>`. */
export function paneKey(pane: Pick<FleetPane, 'roostId' | 'id'>): string {
  return pane.roostId ?? `tmp:${pane.id}`;
}

/**
 * What one status read says for row 2: a shell has the pane, and roost's
 * agent is gone. Without roost's answer, check the process tree. A harness
 * that runs a shell in the foreground also shows a shell (issue #93).
 * When the fallback has no process evidence, the shell alone decides.
 */
export function agentLeft(pane: Pick<FleetPane, 'shell' | 'agentAlive' | 'agentsAlive'>): boolean {
  if (!pane.shell) return false;
  if (pane.agentAlive !== null) return !pane.agentAlive;
  return pane.agentsAlive === null || pane.agentsAlive.length === 0;
}

/** Facts for a pane just read, with nothing from an event line yet. */
export function freshFacts(pane: FleetPane): PaneFacts {
  return {
    pane,
    state: pane.state,
    since: pane.since,
    dialog: pane.dialog,
    background: pane.background,
    fromEvent: false,
    turn: null,
    blockedReason: null,
    errorReason: null,
    leftReads: agentLeft(pane) ? 1 : 0,
    summary: null,
    roostReply: null,
  };
}

const row = (n: number, column: Column, chip: Chip, reason: string | null, group: Group | null = null): Place => ({
  row: n,
  column,
  group,
  chip,
  reason,
});

/** The truth table (section 7). The first row that matches decides. Row 1 is `diedCard`; row 7 is Phase 2. */
export function place(f: PaneFacts, nowMs: number): Place {
  const { state, pane } = f;
  const harness = harnessOf(pane);
  const s = f.summary;
  const told = s && !s.problem ? s.turn : null;
  const running = state === 'working' || state === 'blocked';

  if (running && agentLeft(pane) && f.leftReads >= 2) {
    return row(2, 'attention', 'failed', 'died: the agent left and a shell has the pane');
  }
  if (state === 'error') return row(3, 'attention', 'failed', errorReason(f));
  if (running && harness === 'claude' && told === 'interrupted' && writtenAfter(s!.turnAt, f.since)) {
    return row(4, 'idle', 'interrupted', 'stopped by you');
  }
  if ((state === 'done' || state === 'idle' || state === null) && told === 'error') {
    return row(5, 'attention', 'failed', apiErrorText(s!));
  }
  if (state === 'blocked') {
    const d = f.dialog;
    if (d === null || d === DIALOG_NOT_READ || d.answered === null) return row(6, 'attention', 'needs-you', blockedOn(f));
    return row(8, 'working', 'working', answeredText(d.answered));
  }
  if (state === 'working') {
    if (f.background !== null) return row(9, 'working', 'background', backgroundText(f.background));
    return row(10, 'working', 'working', null);
  }
  if (state === 'asking') return row(11, 'waiting', 'waiting', questionOf(f, harness));
  if (state === 'done') {
    // A roost upgrade can leave earlier question turns badged as done.
    const question = questionOf(f, harness);
    if (question !== null) return row(11, 'waiting', 'waiting', question);
    if (f.since !== null && nowMs / 1000 - f.since < DONE_FOR_S) return row(12, 'done', 'done', null, 'done');
    return row(13, 'idle', 'idle', f.since === null ? 'done' : `done ${ageText(f.since, nowMs)}`);
  }
  if (state === 'idle') return row(14, 'idle', 'idle', null);
  if (state === null && harness !== null) {
    if (told === 'interrupted') return row(15, 'idle', 'interrupted', 'stopped by you');
    if (told === 'over') return row(16, 'idle', 'idle', 'no badge from roost; the transcript says the turn is over');
    if (told === 'running') return row(17, 'working', 'working', 'no badge from roost; the transcript says a turn is running');
  }
  return row(18, 'idle', 'unknown', unknownWhy(f, harness));
}

/** Row 4: the interrupt records were written after the badge was set. */
function writtenAfter(at: number | null, since: number | null): boolean {
  if (at === null) return false;
  return since === null || at >= since;
}

function apiErrorText(s: TranscriptSummary): string {
  return `API error (${s.apiError?.kind ?? 'unknown kind'})`;
}

/** Section 5, error reason: the pane option, the last error line, the transcript's API error. */
function errorReason(f: PaneFacts): string | null {
  const option = f.pane.options?.errorReason ?? null;
  const fromLine = f.errorReason || null;
  const first = f.fromEvent ? (fromLine ?? option) : (option ?? fromLine);
  if (first) return first;
  if (f.summary?.turn === 'error') return apiErrorText(f.summary);
  return null;
}

/**
 * Section 5, blocked on: the pane option, the last blocked line, the dialog's
 * kind in words. While an event line is newer than the status read, its
 * reason comes first: the option is from before the dialog opened.
 */
function blockedOn(f: PaneFacts): string | null {
  const option = f.pane.options?.blockedOn ?? null;
  const fromLine = f.blockedReason || null;
  const first = f.fromEvent ? (fromLine ?? option) : (option ?? fromLine);
  if (first) return first;
  return f.dialog === DIALOG_NOT_READ ? null : dialogWords(f.dialog, f.summary);
}

function dialogWords(d: Dialog | null, s: TranscriptSummary | null): string | null {
  switch (d?.kind) {
    case 'question': {
      const q = s?.pending?.find((p) => p.questions?.length)?.questions?.[0];
      if (!q) return 'a question';
      return q.options.length ? `${q.text} (${q.options.join(' / ')})` : q.text;
    }
    case 'permission':
      return 'a permission dialog';
    case 'elicitation':
      return 'a form to fill in';
    default:
      return null;
  }
}

function answeredText(a: DialogAnswer): string {
  if (a.action === 'option' && a.option !== null) return `answered option ${a.option}; the tool is running`;
  return `answered ${a.action ?? 'the dialog'}; the tool is running`;
}

/** Row 11: the question the end of the last reply asks, from whichever source section 5 gives it. */
function questionOf(f: PaneFacts, harness: string | null): string | null {
  if (readsTranscript(harness)) return f.summary?.question ?? null;
  return f.roostReply?.question ?? null;
}

/** Row 18's reason: why nothing could tell. */
function unknownWhy(f: PaneFacts, harness: string | null): string {
  const { state, pane } = f;
  if (state !== null && !isKnownState(state)) return `roost reported state ${state}, which this board does not know`;
  if (pane.command === 'codex' && pane.harness === null) return 'codex runs here but has not reported to roost (roost#297)';
  if (pane.was !== null) return 'no report since restore';
  if (harness === null) return 'no report from roost yet';
  if (!readsTranscript(harness) || !f.summary || f.summary.problem) return 'no transcript to read';
  return 'the transcript does not say whether a turn is running';
}

/** The directory before `~`: the worktree roost made, the transcript's, roost's `cwd` (section 5). */
export function rawDir(f: Pick<PaneFacts, 'pane' | 'summary'>): string | null {
  const transcriptDir = f.summary?.harness === 'claude' ? f.summary.dir : null;
  return f.pane.worktree ?? transcriptDir ?? f.pane.cwd;
}

/**
 * roost's `name`, when someone gave one. roost fills it with a harness's own
 * name (`claude`) for a pane nobody named, and a card called "claude" says
 * nothing the harness field does not, so the window's name is next.
 */
function givenName(pane: FleetPane, harness: string | null): string | null {
  const n = pane.name;
  if (!n || n === harness || n === pane.command || HARNESS_COMMANDS.has(n)) return null;
  return n;
}

const NOTE_315 =
  'roost names this pane codex because of a `codex exec` it ran; the real agent may be Claude Code (roost#315)';

/**
 * Whether roost#315's note fits (section 5, "Known errors in the sources"):
 * roost says codex, the transcript says `codex exec` started it, and Claude
 * Code runs on the pane. A pane that really runs Codex, from a script that
 * runs `codex exec` for one, gets no note (issue #93). Claude Code is on the
 * pane when its process is alive in the pane's process tree; when the process
 * check could not run, when tmux names the pane after Claude Code.
 */
function note315(f: PaneFacts, harness: string | null): boolean {
  if (harness !== 'codex' || f.summary?.source !== 'exec') return false;
  const { agentsAlive, command } = f.pane;
  if (agentsAlive !== null) return agentsAlive.includes('claude');
  return command === 'claude' || VERSION_COMMAND.test(command);
}

/**
 * One pane's card. `project` is the repository's main checkout folder name
 * from git (section 5), or `null` until git has answered.
 */
export function paneCard(f: PaneFacts, nowMs: number, home: string, project: string | null = null): Card {
  const { pane, summary: s } = f;
  const harness = harnessOf(pane);
  const dir = rawDir(f);
  const where = place(f, nowMs);
  const fromTranscript = readsTranscript(harness);
  const cardPane: CardPane = { roostId: pane.roostId, id: pane.id, session: pane.session, window: pane.window, index: pane.index };
  return {
    key: paneKey(pane),
    origin: 'roost',
    pane: cardPane,
    name: s?.title ?? givenName(pane, harness) ?? pane.windowName ?? (dir ? basename(dir) : ''),
    harness,
    dir: tildePath(dir, home),
    project: project ?? (dir ? basename(dir) : null),
    branch: pane.branch ?? (s?.harness === 'claude' ? s.branch : null),
    column: where.column,
    group: where.group,
    chip: where.chip,
    reason: where.reason,
    since: f.since,
    turn: f.turn,
    prompt: fromTranscript ? (s?.prompt ?? null) : null,
    reply: fromTranscript ? (s?.reply ?? null) : f.roostReply ? { text: f.roostReply.text, at: f.roostReply.at, final: f.roostReply.final } : null,
    context: s?.context ?? null,
    subagents: pane.subagents,
    background: f.background,
    review: null,
    unread: false,
    notes: note315(f, harness) ? [NOTE_315] : [],
    order: [pane.session, pane.window, pane.index],
  };
}

/** Row 1: explain an unexpected close, or return null to remove the card. */
export function diedReason({ from, reason, exitStatus, exitSignal }: RoostEvent): string | null {
  if (from !== 'working' && from !== 'blocked' && from !== 'error') return null;
  let detail: string;
  switch (reason) {
    case 'roost close':
    case 'roost close --force':
    case 'kill-pane':
    case 'kill-window':
    case 'kill-session':
      return null;
    case 'exited':
      // Normal quits can leave a stale working badge. Only exit evidence
      // distinguishes these from a crash during a turn.
      if (exitSignal !== null) detail = `stopped by signal ${exitSignal}`;
      else if (exitStatus === 0) return null;
      else if (exitStatus !== null) detail = `exited with status ${exitStatus}`;
      else if (from === 'working') return null;
      else detail = 'the pane program exited';
      break;
    case 'server-gone':
      detail = 'the roost server stopped';
      break;
    case '':
      detail = 'roost did not report a close reason';
      break;
    default:
      detail = 'roost could not determine the close reason';
      break;
  }
  const state = from === 'error' ? 'in error' : from;
  return `died: the pane closed while it was ${state} (${detail})`;
}

/**
 * A pane that closed unexpectedly goes to DONE's last group with a failed
 * chip. A pane that is gone cannot be answered (owner, 2026-12-02, #64).
 */
export function diedCard(base: Card, reason: string, at: number): Card {
  return {
    ...base,
    column: 'done',
    group: 'ended',
    chip: 'failed',
    reason,
    since: at,
  };
}

/** A died card for a pane the board never read: only its closed line is known. */
export function closedLineCard(key: string, paneId: string, at: number, turn: number | null): Card {
  return {
    key,
    origin: 'roost',
    pane: { roostId: null, id: paneId, session: '', window: 0, index: 0 },
    name: '',
    harness: null,
    dir: null,
    project: null,
    branch: null,
    column: 'done',
    group: 'ended',
    chip: 'failed',
    reason: null,
    since: at,
    turn,
    prompt: null,
    reply: null,
    context: null,
    subagents: null,
    background: null,
    review: null,
    unread: false,
    notes: [],
    order: ['', 0, 0],
  };
}

/** A Claude Code session outside roost (sections 2 and 7): greyed, in WORKING when busy, else IDLE. */
export function outsideCard(o: OutsideSession, home: string, project: string | null): Card {
  return {
    key: `s:${o.sessionId}`,
    origin: 'outside',
    pane: null,
    name: o.name ?? (o.cwd ? basename(o.cwd) : ''),
    harness: 'claude',
    dir: tildePath(o.cwd, home),
    project: project ?? (o.cwd ? basename(o.cwd) : null),
    branch: null,
    column: o.status === 'busy' ? 'working' : 'idle',
    group: null,
    chip: 'outside',
    reason: o.kind === 'background' && o.state ? `a background session: ${o.state}` : null,
    since: null,
    turn: null,
    prompt: null,
    reply: null,
    context: null,
    subagents: null,
    background: null,
    review: null,
    unread: false,
    notes: [],
    // Outside sessions come last, by when they started (section 7).
    order: ['', o.startedAt ?? 0, 0],
  };
}
