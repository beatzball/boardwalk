/**
 * Inputs for the card builder and the model, from recordings: the panes of
 * test/fixtures/roost/status-fleet.json (roost 0.15.1 on a throwaway server),
 * the event lines of test/fixtures/roost/events.ndjson, and the fixture
 * transcripts the fake agent appends, summarised by the real summary code.
 * A test changes only the fields it is about.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshFacts, type PaneFacts } from '../../server/board/build.js';
import { parseEvent } from '../../server/fleet/events.js';
import { parseStatus } from '../../server/fleet/status.js';
import type { FleetPane, FleetSnapshot, PaneOptions, RoostEvent } from '../../server/fleet/index.js';
import { summariseClaude } from '../../server/transcript/index.js';
import type { TranscriptSummary } from '../../server/transcript/index.js';

const ROOST = fileURLToPath(new URL('../fixtures/roost/', import.meta.url));
const TRANSCRIPTS = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));

/**
 * The cards of the recorded document, as the fleet reader gives them, with no
 * pane options and no process check (`agentsAlive` is `null`).
 */
export function recordedPanes(fixture = 'status-fleet.json'): FleetPane[] {
  const doc = parseStatus(readFileSync(join(ROOST, fixture), 'utf8'));
  if (!doc.ok) throw new Error(doc.why);
  return doc.panes.map(({ statusBackground, ...p }) => ({ ...p, background: statusBackground, agentsAlive: null, options: null }));
}

/** One recorded pane by `%N`, with fields changed. */
export function recordedPane(id: string, fields: Partial<FleetPane> = {}): FleetPane {
  const p = recordedPanes().find((x) => x.id === id);
  if (!p) throw new Error(`no pane ${id} in status-fleet.json`);
  return { ...p, ...fields };
}

export function options(fields: Partial<PaneOptions> = {}): PaneOptions {
  return { blockedOn: null, errorReason: null, backgroundRecord: null, pid: null, ...fields };
}

/** The facts of a pane just read, with fields changed. `%1` is a Claude Code pane that is working. */
export function facts(pane: Partial<FleetPane> = {}, fields: Partial<PaneFacts> = {}, id = '%1'): PaneFacts {
  const p = recordedPane(id, pane);
  return { ...freshFacts(p), ...fields };
}

/** The recorded event lines, parsed. */
export function recordedEvents(fixture = 'events.ndjson'): RoostEvent[] {
  return readFileSync(join(ROOST, fixture), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const e = parseEvent(l);
      if (!e) throw new Error(`${fixture} has a line the reader cannot read: ${l}`);
      return e;
    });
}

/** One event line, shaped as roost writes it. */
export function event(fields: Partial<RoostEvent> & Pick<RoostEvent, 'pane'>): RoostEvent {
  return {
    ts: 1_796_183_100,
    server: '1796183071-95033',
    window: null,
    sessionId: null,
    event: 'state',
    from: null,
    to: null,
    turn: null,
    reason: '',
    exitStatus: null,
    exitSignal: null,
    cursor: 'c-1',
    ...fields,
  };
}

/** A status read of `panes`, as the reader returns a good one. */
export function snapshot(panes: FleetPane[], fields: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    startedAt: 1_796_183_000_000,
    at: 1_796_183_001_000,
    ok: true,
    running: true,
    panesAt: 1_796_183_000_000,
    panes,
    ids: Object.fromEntries(panes.map((p) => [p.id, p.roostId])),
    outside: [],
    outsideAt: null,
    warnings: [],
    ...fields,
  };
}

/**
 * The summary of a fixture transcript (`claude-turn-done.jsonl` and the
 * others), with its records dated `at` (epoch seconds).
 */
export async function summaryOf(fixture: string, at: number): Promise<TranscriptSummary> {
  const dir = mkdtempSync(join(tmpdir(), 'bw-facts-'));
  try {
    const text = readFileSync(join(TRANSCRIPTS, fixture), 'utf8')
      .replaceAll('{{session_id}}', '00000001-0000-4000-8000-0123456789ab')
      .replaceAll('{{cwd}}', '/tmp/bw-0123456789ab-Fixture/work/api')
      .replaceAll('{{now}}', new Date(at * 1000).toISOString());
    const path = join(dir, 'transcript.jsonl');
    writeFileSync(path, text);
    return await summariseClaude(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
