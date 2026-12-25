/**
 * The model of the fleet (card spec, section 9): one per board server,
 * updated in place, never rebuilt per change. It knows panes, died panes and
 * sessions outside roost, and turns them into cards with build.ts. It runs
 * nothing: fleet-source.ts reads roost and feeds it here.
 *
 * What it applies, and the spec's rule for each:
 *
 * - **a status read** (`applySnapshot`): the panes now. A pane it no longer
 *   lists is gone (step 5). A read that started before an event line for a
 *   pane arrived does not overwrite that pane's state, since, dialog or held
 *   value: the event is newer.
 * - **the event log at start** (`applyLog`): the turn and reasons of each
 *   pane's last lines, and a died card for each unexpected close in the
 *   last 24 hours (step 1).
 * - **an event line** (`applyEvent`): "Applying an event line".
 */
import type { Card } from '../../board/card.js';
import type { FleetSnapshot, OutsideSession, RoostEvent } from '../fleet/index.js';
import {
  agentLeft,
  closedLineCard,
  DIALOG_NOT_READ,
  diedCard,
  diedReason,
  freshFacts,
  outsideCard,
  paneCard,
  paneKey,
  rawDir,
  type PaneFacts,
} from './build.js';

/** A died card stays this long (row 1). */
export const DIED_FOR_MS = 24 * 60 * 60 * 1000;
/** Keep the identity of a missing pane long enough for a delayed close line. */
export const MISSING_FOR_MS = 30_000;

interface Entry extends PaneFacts {
  /** When an event line last set the state, in epoch ms; `null` once a newer status read took over. */
  eventAt: number | null;
  /** `ts` of the pane's last event line, for `since` when roost gives none. */
  lastEventTs: number | null;
  /** A later working line must not move the read boundary. */
  ended?: End;
}

interface End {
  session: string | null;
  turn: number | null;
  at: number;
  kind: string;
}

/** A dialog can arrive within a numbered turn, even in the same second. */
function noteEnd(entry: Entry, e: RoostEvent): void {
  const dialog = e.event === 'blocked_on' || e.to === 'blocked';
  if (!dialog && e.to !== 'done' && e.to !== 'error' && e.to !== 'idle') return;
  entry.ended = {
    session: e.sessionId ?? entry.pane.sessionId,
    turn: e.turn,
    at: e.ts,
    kind: dialog ? e.cursor : e.to ?? '',
  };
}

interface Died {
  card: Card;
  /** Epoch seconds of the closed line. */
  at: number;
}

/** What an event line asks of the caller. */
export interface EventResult {
  /** The line named a `%N` the model does not know: read `status` again. */
  unknownPane: boolean;
  /** The tmux server changed: every `%N` may mean another pane. Start again (step 4). */
  newServer: boolean;
}

export class FleetModel {
  /** Live panes, by `%N`. */
  private panes = new Map<string, Entry>();
  /** A status poll can see a pane gone before the event feed reports its close (#127). */
  private missing = new Map<string, { entry: Entry; at: number }>();
  private died = new Map<string, Died>();
  /** When a `closed` line removed each pane, in epoch ms: an older status read must not bring it back. */
  private closedAt = new Map<string, number>();
  /**
   * Every pane a `closed` line has named, as `<boot key>:<%N>`. tmux never
   * gives a `%N` to a second pane while its server runs, so a second
   * `closed` line for one of these is the same pane again, not a new one.
   * Without this, the second line found no live pane and made a second
   * died card, with no name (seen once in CI on #78). It holds one short
   * string per pane closed since the model was made.
   */
  private closedPanes = new Set<string>();
  private outside: OutsideSession[] = [];
  /** The tmux server's boot key, from the event lines. */
  server: string | null = null;

  constructor(
    private readonly home: string,
    /** The project of a directory, from git, or `null` while unknown (section 5). */
    private readonly projectOf: (dir: string | null) => string | null = () => null,
  ) {}

  /** The facts of every live pane, for the source's transcript and reply reads. */
  facts(): Iterable<PaneFacts> {
    return this.panes.values();
  }

  factsOf(paneId: string): PaneFacts | undefined {
    return this.panes.get(paneId);
  }

  outsideSessions(): readonly OutsideSession[] {
    return this.outside;
  }

  applySnapshot(snap: FleetSnapshot): void {
    this.outside = snap.outside;
    // A failed read gives the last good panes, unchanged: nothing to apply.
    if (!snap.ok) return;
    const next = new Map<string, Entry>();
    for (const pane of snap.panes) {
      const closed = this.closedAt.get(pane.id);
      if (closed !== undefined && snap.startedAt < closed) continue;
      this.missing.delete(pane.id);
      const was = this.panes.get(pane.id);
      const same = was !== undefined && (was.pane.roostId === pane.roostId || was.pane.roostId === null);
      if (!same) {
        next.set(pane.id, { ...freshFacts(pane), since: pane.since, eventAt: null, lastEventTs: null });
        continue;
      }
      was.pane = pane;
      was.leftReads = agentLeft(pane) ? was.leftReads + 1 : 0;
      if (was.eventAt === null || snap.startedAt >= was.eventAt) {
        was.state = pane.state;
        was.since = pane.since ?? was.lastEventTs;
        was.dialog = pane.dialog;
        was.background = pane.background;
        was.fromEvent = false;
        was.eventAt = null;
      }
      next.set(pane.id, was);
    }
    for (const [id, entry] of this.panes) {
      if (!next.has(id)) this.missing.set(id, { entry, at: snap.at });
    }
    this.panes = next;
    for (const [id, at] of this.closedAt) if (snap.startedAt >= at) this.closedAt.delete(id);
  }

  /** The whole log, once, at start (step 1). `nowMs` dates the 24 hours of died cards. */
  applyLog(lines: readonly RoostEvent[], nowMs: number): void {
    this.server = lines.length ? lines[lines.length - 1]!.server : null;
    for (const e of lines) {
      if (e.event === 'closed') {
        if (this.noteClosed(e) && !(e.server === this.server && this.panes.has(e.pane))) this.keepDied(e, nowMs);
        continue;
      }
      // A line from an older server names some other pane by this `%N`.
      if (e.server !== this.server) continue;
      const entry = this.panes.get(e.pane);
      if (!entry || (e.event !== 'state' && e.event !== 'blocked_on')) continue;
      noteEnd(entry, e);
      entry.turn = e.turn;
      entry.lastEventTs = e.ts;
      if (entry.since === null) entry.since = e.ts;
      keepReason(entry, e);
    }
  }

  applyEvent(e: RoostEvent, nowMs: number): EventResult {
    if (this.server !== null && e.server !== this.server) return { unknownPane: false, newServer: true };
    this.server = e.server;
    const entry = this.panes.get(e.pane);
    if (e.event === 'closed') {
      if (!this.noteClosed(e)) return { unknownPane: false, newServer: false };
      this.closedAt.set(e.pane, nowMs);
      this.panes.delete(e.pane);
      const missing = this.missing.get(e.pane);
      this.missing.delete(e.pane);
      const recent = missing && nowMs - missing.at < MISSING_FOR_MS ? missing.entry : undefined;
      this.keepDied(e, nowMs, entry ?? recent);
      return { unknownPane: false, newServer: false };
    }
    if (e.event !== 'state' && e.event !== 'blocked_on') return { unknownPane: false, newServer: false };
    if (!entry) return { unknownPane: true, newServer: false };
    noteEnd(entry, e);
    entry.state = e.to;
    entry.since = e.ts;
    entry.turn = e.turn;
    entry.lastEventTs = e.ts;
    keepReason(entry, e);
    if (e.to === 'blocked') entry.dialog = DIALOG_NOT_READ;
    else if (e.from === 'blocked') entry.dialog = null;
    if (e.to !== 'working') entry.background = null;
    entry.fromEvent = true;
    entry.eventAt = nowMs;
    return { unknownPane: false, newServer: false };
  }

  private noteClosed(e: RoostEvent): boolean {
    const closed = `${e.server}:${e.pane}`;
    if (this.closedPanes.has(closed)) return false;
    this.closedPanes.add(closed);
    return true;
  }

  private keepDied(e: RoostEvent, nowMs: number, entry?: Entry): void {
    if (nowMs - e.ts * 1000 >= DIED_FOR_MS) return;
    const reason = diedReason(e);
    if (reason === null) return;
    const base = entry
      ? this.cardOf(entry, nowMs)
      : closedLineCard(`died:${e.server}:${e.pane}`, e.pane, e.ts, e.turn);
    this.died.set(base.key, { card: diedCard(base, reason, e.ts), at: e.ts });
  }

  /** Drop old died cards and expired pane identities (the 30 s tick). */
  expire(nowMs: number): void {
    for (const [key, d] of this.died) if (nowMs - d.at * 1000 >= DIED_FOR_MS) this.died.delete(key);
    for (const [id, gone] of this.missing) if (nowMs - gone.at >= MISSING_FOR_MS) this.missing.delete(id);
  }

  private cardOf(f: PaneFacts, nowMs: number): Card {
    return paneCard(f, nowMs, this.home, this.projectOf(rawDir(f)));
  }

  factsFor(card: Card): Entry | undefined {
    const entry = card.pane && this.panes.get(card.pane.id);
    return entry && paneKey(entry.pane) === card.key ? entry : undefined;
  }

  /** Every card, unsorted: the page sorts (board/columns.ts). */
  cards(nowMs: number): Card[] {
    const out: Card[] = [];
    const keys = new Set<string>();
    for (const f of this.panes.values()) {
      const card = this.cardOf(f, nowMs);
      keys.add(card.key);
      out.push(card);
    }
    for (const [key, d] of this.died) if (!keys.has(key)) out.push(d.card);
    for (const o of this.outside) out.push(outsideCard(o, this.home, this.projectOf(o.cwd)));
    return out;
  }

  /** The key a live pane's card has now. */
  keyOf(paneId: string): string | null {
    const e = this.panes.get(paneId);
    return e ? paneKey(e.pane) : null;
  }
}

function keepReason(entry: PaneFacts, e: RoostEvent): void {
  if (e.to === 'blocked' && e.reason) entry.blockedReason = e.reason;
  if (e.to === 'error' && e.reason) entry.errorReason = e.reason;
}
