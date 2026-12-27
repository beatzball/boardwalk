/**
 * The board's real card source: the model of the fleet (card spec, section
 * 9), kept current from roost, as the page and the live feed see it.
 *
 * Its life, as section 9 gives it:
 *
 * 1. **Start** (`boot`): read `status --json` and the pane options, then the
 *    whole event log once, then each transcript and each recorded reply the
 *    cards need. Then send the board as one `hello`.
 * 2. **Follow** `roost events --follow` from the log's last cursor, and apply
 *    each line at once: a state change is on the page in well under a
 *    second. A `status` read follows each batch of lines.
 * 3. **When the follow ends**: roost stopped (an empty board, the warning,
 *    a `status` read every 5 s until it runs again); the cursor left the log
 *    (start again); the log is off (a `status` read every 2 s instead).
 * 4. **A new tmux server** on an event line: start again.
 * 5. **A pane a status read no longer lists** is removed (model.ts).
 *
 * Everything is read through the fleet reader (server/fleet/), the transcript
 * summary (server/transcript/) and git (project.ts). A failed read keeps the
 * last good value and adds a warning; nothing here throws into a request.
 */
import { statSync } from 'node:fs';
import { allowed } from '../drive/rules.js';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { Card, Warning } from '../../board/card.js';
import {
  fleetReader,
  type EventsEnd,
  type FleetReader,
  type FleetWarning,
  type Follow,
  type ReplyRead,
  type RoostEvent,
} from '../fleet/index.js';
import { readsTranscript, summariseTranscript, type TranscriptHarness, type TranscriptSummary } from '../transcript/index.js';
import { lastChars, questionLine, REPLY_CHARS } from '../transcript/text.js';
import type { Store } from '../gate/store.js';
import { rawDir, harnessOf, paneKey, place, type PaneFacts, type RoostReply } from './build.js';
import { grouped, Reviews } from './review.js';
import { FleetModel } from './model.js';
import { gitProject, ProjectNames } from './project.js';
import { MemorySource, type BoardChange, type BoardSnapshot, type CardSource, type CardTarget, type Viewer } from './source.js';

/** A `status` read at least this often while the event log is followed (section 9). */
export const STATUS_EVERY_MS = 10_000;
/** After an event line, wait this long for more before the `status` read. */
export const STATUS_BATCH_MS = 500;
/** And then read at most once in this long. */
export const STATUS_GAP_MS = 2_000;
/** With the event log off, `status` this often instead. */
export const STATUS_LOG_OFF_MS = 2_000;
/** With roost not running, ask this often whether it runs again. */
export const STATUS_DOWN_MS = 5_000;
/** Rows that depend on time are checked this often. */
export const TICK_MS = 30_000;
/** After the follow fails for another reason, start again after this long. */
export const RESTART_AFTER_MS = 30_000;
const WRITE_READ_LIMIT_MS = 15_000;
const TRANSCRIPTS_AT_ONCE = 8;
const REPLIES_AT_ONCE = 4;
/** A closed pane's conversation stays openable this long, as a died card stays (row 1). */
export const CLOSED_FOR_MS = 24 * 60 * 60 * 1000;
/** And at most this many closed panes are remembered, the oldest dropped first. */
export const CLOSED_KEPT = 500;

/** What the card detail needs of a pane, kept from the last time the board sent its card. */
interface Kept {
  card: Card;
  /** The pane's `%N`. */
  paneId: string;
  roostId: string | null;
  /**
   * The model it was seen in, and the tmux server's boot key: a `%N` names
   * this pane only on that server. The model is new each time the board
   * builds it again (a new server, roost restarting); the boot key can be
   * unknown until the first event line.
   */
  model: FleetModel;
  server: string | null;
  transcript: CardTarget['transcript'];
}

export interface FleetSourceDeps {
  marks?: Store;
  reader: FleetReader;
  summarise: (path: string, harness: TranscriptHarness) => Promise<TranscriptSummary>;
  /** A value that changes when the file does (its size and time), or `null` when there is no file. */
  fileStamp: (path: string) => Promise<string | null>;
  /** The project name for a directory, from git. */
  project: (dir: string) => Promise<string | null>;
  now: () => number;
  /** The home folder, written `~` in a card's directory. */
  home: string;
}

/**
 * - `live`: the event log is followed;
 * - `polling`: the event log is off or failed, so `status` is read every 2 s;
 * - `down`: roost is not running;
 * - `unset`: the board was not told which roost to read, so it reads nothing.
 */
type Mode = 'new' | 'starting' | 'live' | 'polling' | 'down' | 'unset' | 'stopped';

export class FleetSource implements CardSource {
  private readonly store = new MemorySource();
  private readonly projects: ProjectNames;
  private model: FleetModel;
  private fresh = false;
  private readonly firstSeen = new Map<string,number>();
  private mode: Mode = 'new';
  /** Bumped at every start and stop; a read that finishes under an older one is dropped. */
  private gen = 0;
  /** True from the start of a build to its `hello`: no card goes out half built. */
  private building = false;
  private isReady = false;
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;

  private follow: Follow | null = null;
  private cursor: string | null = null;
  private statusWarnings: FleetWarning[] = [];
  private eventWarnings: FleetWarning[] = [];

  /** What each card was when it last went out, as JSON, so only a change is sent. */
  private sent = new Map<string, string>();
  private sentWarnings = '[]';

  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private statusDue = Number.POSITIVE_INFINITY;
  private statusBusy = false;
  private statusSequence = 0;
  private readonly writeReads = new Map<(ok: boolean) => void, number>();
  private statusAgain = false;
  private lastStatusAt = Number.NEGATIVE_INFINITY;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  /** The transcript each pane's summary was read from, and its stamp then. */
  private stamps = new Map<string, string>();
  /** The finished turn each pane's recorded reply was read for. */
  private replyFor = new Map<string, string>();

  /** Each open pane's card and conversation, by card key, as last sent. */
  private openTargets = new Map<string, Kept>();
  /**
   * Panes that left the model while this server ran, by card key, so a
   * closed session still opens (issue #8). Memory only: the store holds no
   * conversation (AGENTS.md section 8), and after a restart a died card
   * still opens from the event log, with roost's kept replies.
   */
  private closedTargets = new Map<string, Kept & { closedAt: number }>();

  private readonly reviews: Reviews;
  private readonly turns = new Map<string, string>();

  constructor(private readonly deps: FleetSourceDeps) {
    this.reviews = new Reviews(deps.now, () => this.publish());
    this.projects = new ProjectNames(deps.project, () => this.publish());
    this.model = this.newModel();
    this.readyPromise = new Promise((resolve) => (this.resolveReady = resolve));
  }

  /** A numeric pane ID is meaningful to graph consumers only in this boot. */
  graphBoot(): string | null {
    return this.mode === 'live' && !this.building ? this.model.server : null;
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  private readonly readers = new Map<string, Set<(change: BoardChange) => void>>();

  /** Private to the store. The feed never carries a read cursor.
   * A running turn with no earlier end has the same baseline as a fresh pane.
   */
  private endOf(card: Card): string {
    if (card.group === 'ended') return JSON.stringify(['closed', card.since]);
    return JSON.stringify(this.model.factsFor(card)?.ended ?? null);
  }

  private forViewer(card: Card, session: string): Card | null {
    const marks = this.deps.marks;
    if (!marks) return card;
    const ended = this.endOf(card);
    const died = card.group === 'ended';
    const seen = marks.seen(session, card.key, died ? 'null' : ended);
    if (died) return seen === ended ? null : { ...card, unread: true };
    if (ended === 'null' || seen === ended) return card;
    const facts = this.model.factsFor(card);
    if (!facts) return { ...card, unread: true };
    const { column, group, chip, reason } = place(facts, this.deps.now(), true);
    return grouped({ ...card, unread: true, column, group, chip, reason });
  }

  snapshot(viewer: Viewer): BoardSnapshot {
    const snap = this.store.snapshot();
    const session = viewer.session;
    if (!session || !this.deps.marks) return snap;
    this.deps.marks.visitBoard(session);
    return { ...snap, cards: snap.cards.map(c => this.forViewer(c, session)).filter(c => c !== null) };
  }

  subscribe(viewer: Viewer, listener: (change: BoardChange) => void): () => void {
    const session = viewer.session;
    if (!session || !this.deps.marks) return this.store.subscribe(viewer, listener);
    const tabs = this.readers.get(session) ?? new Set();
    this.readers.set(session, tabs);
    tabs.add(listener);
    // An old completion can first enter Done when this viewer connects.
    this.cards();
    const unsubscribe = this.store.subscribe(viewer, change => {
      if (change.t === 'hello') listener({ t: 'hello', ...this.snapshot(viewer) });
      else if (change.t === 'card') {
        const card = this.forViewer(change.card, session);
        listener(card ? { t: 'card', card } : { t: 'gone', key: change.card.key });
      } else listener(change);
    });
    return () => {
      unsubscribe();
      tabs.delete(listener);
      if (!tabs.size) this.readers.delete(session);
    };
  }

  markRead(session: string, key: string | null): void {
    const marks = this.deps.marks;
    if (!marks) throw new Error('No board store');
    const one = key === null ? null : this.store.get(key);
    if (key !== null && !one) return;
    const cards = one ? [one] : this.store.snapshot().cards;
    marks.markRead(session, new Map(cards.map(c => [c.key, this.endOf(c)])), key);
    for (const listener of this.readers.get(session) ?? []) {
      for (const card of cards) listener(card.group === 'ended' ? { t: 'gone', key: card.key } : { t: 'card', card });
    }
  }

  /**
   * Where a card's conversation is (issue #8). In order: an open pane; a
   * `tmp:<%N>` key whose pane has its stable ID now; a pane that closed while
   * this server ran; a card the board still shows with no pane behind it (a
   * died card from the event log, a session outside roost).
   */
  target(key: string): CardTarget | null {
    const open = this.openTargets.get(key);
    if (open) return { card: this.store.get(key) ?? open.card, open: true, replyPane: open.roostId ?? open.paneId, transcript: open.transcript };
    if (key.startsWith('tmp:')) {
      const id = key.slice(4);
      for (const t of this.openTargets.values()) {
        if (t.paneId === id) return this.target(paneKey({ roostId: t.roostId, id: t.paneId }));
      }
    }
    // A closed pane's replies are read by its `%N`, and only on the tmux
    // server it ran on: after a restart the same `%N` can be another pane,
    // and its reply is not this card's. Its transcript is still its own.
    const closed = this.closedTargets.get(key);
    if (closed) {
      return {
        // A died card keeps the key its pane had, and the model updates it
        // (its reason, its age): the newest card wins over the one kept.
        card: this.store.get(key) ?? closed.card,
        open: false,
        replyPane: this.sameServer(closed) ? closed.paneId : null,
        transcript: closed.transcript,
      };
    }
    const card = this.store.get(key);
    if (!card) return null;
    // A died card the event log gave, keyed `died:<server>:<%N>`.
    const died = /^died:(.+):(%\d+)$/.exec(key);
    if (card.origin === 'roost' && died) {
      return { card, open: false, replyPane: died[1] === this.model.server ? died[2]! : null, transcript: null };
    }
    return { card, open: card.origin === 'roost', replyPane: null, transcript: null };
  }

  /** Is the tmux server a closed pane ran on still the one roost runs? */
  private sameServer(t: Kept): boolean {
    return t.model === this.model || (t.server !== null && t.server === this.model.server);
  }

  /**
   * Remember where each open pane's conversation is, and keep a pane that
   * left as closed. Called each time cards go out.
   */
  private noteTargets(cards: readonly Card[]): void {
    const now = this.deps.now();
    const byKey = new Map(cards.map((c) => [c.key, c]));
    const next = new Map<string, Kept>();
    for (const f of this.model.facts()) {
      const key = paneKey(f.pane);
      const card = byKey.get(key);
      if (!card) continue;
      const harness = harnessOf(f.pane);
      next.set(key, {
        card,
        paneId: f.pane.id,
        roostId: f.pane.roostId,
        model: this.model,
        server: this.model.server,
        transcript: readsTranscript(harness) && f.pane.transcript ? { path: f.pane.transcript, harness } : null,
      });
    }
    const openIds = new Set([...next.values()].map((t) => t.paneId));
    for (const [key, t] of this.openTargets) {
      if (next.has(key)) continue;
      // A `tmp:<%N>` card whose pane got its stable ID: the pane is still open.
      if (key.startsWith('tmp:') && openIds.has(t.paneId)) continue;
      this.closedTargets.delete(key);
      // Closed in this model: the line that closed it named its server.
      const server = t.model === this.model ? this.model.server : t.server;
      this.closedTargets.set(key, { ...t, server, closedAt: now });
    }
    for (const key of next.keys()) this.closedTargets.delete(key);
    this.openTargets = next;
    for (const [key, t] of this.closedTargets) {
      if (now - t.closedAt < CLOSED_FOR_MS && this.closedTargets.size <= CLOSED_KEPT) break;
      this.closedTargets.delete(key);
    }
  }

  start(): void {
    if (this.mode !== 'new') return;
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.tickTimer.unref?.();
    void this.boot();
  }

  stop(): void {
    this.mode = 'stopped';
    for (const done of this.writeReads.keys()) done(false);
    this.reviews.stop();
    this.gen += 1;
    this.stopFollow();
    this.clearStatusTimer();
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.tickTimer = null;
    this.restartTimer = null;
    this.markReady();
  }

  private newModel(): FleetModel {
    return new FleetModel(this.deps.home, (dir) => this.projects.of(dir));
  }

  // ---- life ----

  /** Step 1: build the model from nothing, send it as a `hello`, and follow the log. */
  private async boot(): Promise<void> {
    if (this.mode === 'stopped') return;
    const gen = ++this.gen;
    this.mode = 'starting';
    this.building = true;
    this.stopFollow();
    this.clearStatusTimer();
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    try {
      const snap = await this.deps.reader.read();
      if (gen !== this.gen) return;
      this.fresh = snap.ok && snap.running;
      this.statusWarnings = snap.warnings;
      this.eventWarnings = [];
      if (snap.warnings.some((w) => w.code === 'roost-unset')) {
        // Nothing to read, and nothing will change that but a restart with
        // the variables set: no timers.
        this.mode = 'unset';
        this.model = this.newModel();
        this.rebuild();
        return;
      }
      if (!snap.running) return this.goDown(gen);

      const model = this.newModel();
      model.applySnapshot(snap);
      this.model = model;
      this.stamps.clear();
      this.replyFor.clear();

      const log = await this.deps.reader.readEventLog();
      if (gen !== this.gen) return;
      if (!log.ok && log.end === 'no-server') return this.goDown(gen);
      if (log.ok) {
        model.applyLog(log.lines, this.deps.now());
        this.cursor = log.cursor;
      }
      this.eventWarnings = log.warnings;

      await this.refreshTranscripts(gen);
      await this.readReplies(gen);
      if (gen !== this.gen) return;

      this.mode = log.ok ? 'live' : 'polling';
      this.rebuild();
      if (log.ok) this.startFollow(gen);
      else if (log.end !== 'log-off') this.restartLater(gen);
      this.wantStatus(this.everyMs());
    } catch (err) {
      if (gen !== this.gen) return;
      this.fresh = false;
      this.statusWarnings = [{ code: 'read-failed', text: `The board could not read the fleet: ${messageOf(err)}` }];
      this.mode = 'down';
      this.rebuild();
      this.wantStatus(STATUS_DOWN_MS);
    }
  }

  /** Step 3, roost stopped: an empty board with the warning, and a `status` read every 5 s. */
  private goDown(gen: number): void {
    if (gen !== this.gen) return;
    this.stopFollow();
    this.mode = 'down';
    this.model = this.newModel();
    this.stamps.clear();
    this.replyFor.clear();
    this.rebuild();
    this.wantStatus(STATUS_DOWN_MS);
  }

  private restartLater(gen: number): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (gen === this.gen) void this.boot();
    }, RESTART_AFTER_MS);
  }

  private startFollow(gen: number): void {
    this.follow = this.deps.reader.followEvents({
      since: this.cursor,
      onLine: (e) => {
        if (gen === this.gen) this.onLine(e, gen);
      },
      // A fan-out line with no pane changes no card, but the cursor still
      // moves past it, so a resume never starts before it (issue #63).
      onUnused: (cursor) => {
        if (gen === this.gen) this.cursor = cursor;
      },
      onEnd: (end, warnings) => {
        if (gen === this.gen) this.onFollowEnd(end, warnings, gen);
      },
    });
  }

  private stopFollow(): void {
    const f = this.follow;
    this.follow = null;
    f?.stop();
  }

  private onLine(e: RoostEvent, gen: number): void {
    this.cursor = e.cursor;
    if (e.event === 'closed' && e.server === this.model.server) {
      const pane = this.model.factsOf(e.pane)?.pane.roostId;
      if (pane) this.deps.marks?.ledger.pin(pane,false);
    }
    const r = this.model.applyEvent(e, this.deps.now());
    if (r.newServer) {
      void this.boot();
      return;
    }
    this.publish();
    if (r.unknownPane) this.wantStatus(0);
    else this.wantStatus(STATUS_BATCH_MS, true);
    void this.afterChange(gen, e.pane);
  }

  private onFollowEnd(end: EventsEnd, warnings: FleetWarning[], gen: number): void {
    this.follow = null;
    switch (end) {
      case 'server-stopped':
      case 'no-server':
        this.statusWarnings = [];
        this.eventWarnings = warnings;
        return this.goDown(gen);
      case 'cursor-lost':
      case 'bad-cursor':
        void this.boot();
        return;
      case 'log-off':
      case 'failed':
        this.eventWarnings = warnings;
        this.mode = 'polling';
        this.publish();
        this.wantStatus(0);
        if (end === 'failed') this.restartLater(gen);
        return;
      case 'stopped':
        return;
    }
  }

  private everyMs(): number {
    if (this.mode === 'down') return STATUS_DOWN_MS;
    if (this.mode === 'polling') return STATUS_LOG_OFF_MS;
    return STATUS_EVERY_MS;
  }

  // ---- status reads ----

  /**
   * A `status` read in `delayMs`. `spaced`: also at least 2 s after the last
   * one began (a batch of event lines). An earlier read already due stands.
   */
  private wantStatus(delayMs: number, spaced = false): void {
    if (this.mode === 'unset' || this.mode === 'stopped') return;
    const now = this.deps.now();
    let at = now + delayMs;
    if (spaced) at = Math.max(at, this.lastStatusAt + STATUS_GAP_MS);
    if (this.statusTimer !== null && this.statusDue <= at) return;
    this.clearStatusTimer();
    this.statusDue = at;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.statusDue = Number.POSITIVE_INFINITY;
      void this.runStatus();
    }, Math.max(0, at - now));
  }

  private clearStatusTimer(): void {
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = null;
    this.statusDue = Number.POSITIVE_INFINITY;
  }

  // A read already under way may have sampled the pane before the write.
  // Keep both active and queued waiters reachable until they settle, even
  // if the reader or a later transcript read never returns.
  readForWrite(): Promise<boolean> {
    if (this.mode !== 'live' && this.mode !== 'polling') return Promise.resolve(false);
    const result = new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.writeReads.delete(done);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), WRITE_READ_LIMIT_MS);
      this.writeReads.set(done, this.statusSequence + 1);
    });
    this.clearStatusTimer();
    void this.runStatus();
    return result;
  }

  private async runStatus(): Promise<void> {
    // Never two at once: one asked for during a read runs after it.
    if (this.statusBusy) {
      this.statusAgain = true;
      return;
    }
    const gen = this.gen;
    const sequence = ++this.statusSequence;
    let updated = false;
    this.statusBusy = true;
    this.lastStatusAt = this.deps.now();
    try {
      const snap = await this.deps.reader.read();
      if (gen !== this.gen) return;
      this.fresh = snap.ok && snap.running;
      this.statusWarnings = snap.warnings;
      if (this.mode === 'down') {
        if (snap.running) void this.boot();
        else this.publish();
        return;
      }
      if (snap.ok && !snap.running) {
        this.eventWarnings = [];
        return this.goDown(gen);
      }
      this.model.applySnapshot(snap);
      this.forgetGonePanes();
      this.publish();
      await this.afterChange(gen);
      updated = this.fresh;
    } catch (err) {
      if (gen !== this.gen) return;
      this.fresh = false;
      this.statusWarnings = [{ code: 'read-failed', text: `The board could not read the fleet: ${messageOf(err)}` }];
      this.publish();
    } finally {
      this.statusBusy = false;
      for (const [done, needed] of this.writeReads) {
        if (needed === sequence) done(updated && gen === this.gen);
      }
      if (this.writeReads.size) {
        if (gen === this.gen && (this.mode === 'live' || this.mode === 'polling')) {
          this.statusAgain = false;
          void this.runStatus();
          return;
        }
        for (const done of this.writeReads.keys()) done(false);
      }
      if (gen === this.gen) {
        if (this.statusAgain) {
          this.statusAgain = false;
          this.wantStatus(0, true);
        } else {
          this.wantStatus(this.everyMs());
        }
      }
    }
  }

  // ---- transcripts and replies ----

  /** Drop what was kept for panes the model no longer has. */
  private forgetGonePanes(): void {
    const live = new Set<string>();
    for (const f of this.model.facts()) live.add(f.pane.id);
    for (const id of [...this.stamps.keys()]) if (!live.has(id)) this.stamps.delete(id);
    for (const id of [...this.replyFor.keys()]) if (!live.has(id)) this.replyFor.delete(id);
  }

  /** Read what a change made due, and send the cards it changed. */
  private async afterChange(gen: number, paneId?: string): Promise<void> {
    const read = await this.refreshTranscripts(gen, paneId);
    const replied = await this.readReplies(gen);
    if (gen === this.gen && (read || replied)) this.publish();
  }

  /**
   * Read the summary again for each pane whose transcript changed size or
   * time (section 9), or for one pane. Returns whether any summary changed.
   */
  private async refreshTranscripts(gen: number, paneId?: string): Promise<boolean> {
    let changed = false;
    const todo: PaneFacts[] = [];
    const panes = paneId === undefined ? [...this.model.facts()] : [this.model.factsOf(paneId)];
    for (const f of panes) {
      if (!f) continue;
      if (readsTranscript(harnessOf(f.pane)) && f.pane.transcript) todo.push(f);
      else if (f.summary !== null) {
        f.summary = null;
        changed = true;
      }
    }
    await eachLimited(todo, TRANSCRIPTS_AT_ONCE, async (f) => {
      const path = f.pane.transcript!;
      const harness = harnessOf(f.pane) as TranscriptHarness;
      const stamp = `${harness}\n${path}\n${(await this.deps.fileStamp(path)) ?? 'none'}`;
      if (f.summary !== null && this.stamps.get(f.pane.id) === stamp) return;
      const summary = await this.deps.summarise(path, harness);
      if (gen !== this.gen) return;
      this.stamps.set(f.pane.id, stamp);
      f.summary = summary;
      changed = true;
    });
    return changed;
  }

  /**
   * roost's recorded reply, once per finished turn, for each pane whose
   * harness keeps no transcript the board reads (section 9). Returns whether
   * any reply changed.
   */
  private async readReplies(gen: number): Promise<boolean> {
    const due: PaneFacts[] = [];
    for (const f of this.model.facts()) {
      if ((f.state !== 'done' && f.state !== 'asking') || readsTranscript(harnessOf(f.pane))) continue;
      const turnEnd = `${f.since ?? ''}:${f.turn ?? ''}`;
      if (this.replyFor.get(f.pane.id) === turnEnd) continue;
      this.replyFor.set(f.pane.id, turnEnd);
      due.push(f);
    }
    let changed = false;
    await eachLimited(due, REPLIES_AT_ONCE, async (f) => {
      const reply = await this.readRoostReply(f.pane.roostId ?? f.pane.id, f.turn, f.since);
      // `undefined`: the read failed, so the last good reply stays.
      if (gen !== this.gen || reply === undefined) return;
      if (JSON.stringify(reply) === JSON.stringify(f.roostReply)) return;
      f.roostReply = reply;
      changed = true;
    });
    return changed;
  }

  /**
   * `roost read --json --turn N` for the turn that ended, else `roost read
   * --json`. The line that ends a turn names turn N when the same call
   * recorded the reply, and N+1 when the reply was recorded before it (roost
   * numbers a line by the turn not yet recorded), so a `--turn` read that
   * finds nothing falls back to the newest reply. `null`: no usable reply.
   */
  private async readRoostReply(pane: string, turn: number | null, at: number | null): Promise<RoostReply | null | undefined> {
    if (turn !== null) {
      const r = await this.deps.reader.readReply(pane, { turn });
      if (r.ok) return usableReply(r.reply, at);
    }
    const r = await this.deps.reader.readReply(pane);
    return r.ok ? usableReply(r.reply, at) : undefined;
  }

  // ---- sending ----

  private tick(): void {
    if (!this.isReady || this.mode === 'stopped') return;
    this.model.expire(this.deps.now());
    this.deps.marks?.forgetExpired(this.deps.now());
    this.publish();
  }

  refreshWrites(): void {
    this.publish();
    this.wantStatus(0,true);
  }

  writeCard(key: string, own?: string): Card | undefined {
    const card = this.store.get(key);
    if (!card) return undefined;
    const live = this.withActions({ ...card, queue: { ...card.queue } }, own);
    const facts = this.model.factsFor(card);
    // The feed abbreviates paths for display. Only the server uses the raw directory.
    if (facts) live.dir = rawDir(facts);
    return live;
  }

  private withActions(card: Card, own?: string): Card {
    const facts = this.model.factsFor(card);
    if (facts) {
      card.session = facts.pane.sessionId;
      card.turn = facts.turn;
    }
    const fresh = this.fresh && (this.mode === 'live' || this.mode === 'polling');
    const dir = facts ? rawDir(facts) : card.dir?.replace(/^~(?=\/|$)/, () => this.deps.home);
    const dialog = facts?.dialog;
    card.dialog = null;
    if (dialog && typeof dialog === 'object' && !dialog.answered) {
      // Only the detail reader can establish that the request is whole.
      card.dialog = { fingerprint: dialog.fingerprint, kind: dialog.kind, openedAt: facts?.since ?? null,
        answerable: false, why: 'Read the whole request first' };
    }
    this.deps.marks?.ledger.decorate(card, own);
    if (!this.firstSeen.has(card.key)) this.firstSeen.set(card.key,this.deps.now());
    const starting = facts?.state === null && !!this.deps.marks?.ledger.starting(card.key,this.firstSeen.get(card.key)!);
    if (starting && !this.deps.marks?.ledger.blocked(card.key)) card.reason = 'starting';
    if (card.pinned && facts && place(facts,this.deps.now()).row > 7) {
      card.column = 'pinned';
      card.group = null;
    }
    let directory = false;
    if (dir && card.session && (card.harness === 'claude' || card.harness === 'codex')) {
      try {
        directory = statSync(dir).isDirectory();
      } catch {
        // A removed checkout disables only Fork.
      }
    }
    card.actions = allowed(card, facts, fresh, this.deps.now(), directory, starting);
    if (this.deps.marks?.ledger.blocked(card.key)) {
      for (const name of Object.keys(card.actions) as (keyof Card['actions'])[]) card.actions[name] = card.reason;
    }
    return card;
  }

  private cards(): Card[] {
    const cards = this.model.cards(this.deps.now());
    // One request per directory, with turn ends taking priority over a
    // periodic read. A browser can keep a card in Done after row 12 ages out.
    const wanted = new Map<string, boolean>();
    const paths = new Map<string, string>();
    for (const session of this.model.outsideSessions()) {
      if (session.cwd?.startsWith('/')) paths.set('s:' + session.sessionId, session.cwd);
    }
    for (const card of cards) {
      const facts = this.model.factsFor(card);
      const dir = facts && rawDir(facts);
      if (!facts || !dir?.startsWith('/') || card.group === 'ended') continue;
      paths.set(card.key, dir);
      // Read marks also change on permission dialogs. Review follows the
      // actual terminal badge, whether it came from status or the event log.
      const { state, since, turn } = facts;
      const terminal = state === 'done' || state === 'asking' || state === 'error' || state === 'idle';
      const end = terminal ? JSON.stringify([state, since, turn]) : '';
      const previous = this.turns.get(card.key);
      this.turns.set(card.key, end);
      const finished = terminal && previous !== undefined && previous !== end;
      if (finished || card.column === 'done' ||
          [...this.readers.keys()].some(session => this.forViewer(card, session)?.column === 'done')) {
        wanted.set(dir, finished || !!wanted.get(dir));
      }
    }
    for (const key of this.turns.keys()) if (!paths.has(key)) this.turns.delete(key);
    this.reviews.retain(new Set(paths.values()));
    for (const [dir, finished] of wanted) this.reviews.read(dir, finished);
    return cards.map(card => this.withActions(this.reviews.apply(card, paths.get(card.key) ?? '')));
  }

  reviewDetail(key: string): void {
    const card = this.store.get(key);
    const facts = card && this.model.factsFor(card);
    const dir = facts ? rawDir(facts) : this.model.outsideSessions().find(o => 's:' + o.sessionId === key)?.cwd;
    if (dir?.startsWith('/')) this.reviews.read(dir);
  }

  private warnings(): Warning[] {
    const seen = new Set<string>();
    const out: Warning[] = [];
    for (const w of [...this.statusWarnings, ...this.eventWarnings, ...this.reviews.warnings()]) {
      const id = `${w.code}\n${w.text}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ code: w.code, text: w.text });
    }
    return out;
  }

  private seedNewCard(card: Card): void {
    if (!this.sent.has(card.key) && card.group !== 'ended') this.deps.marks?.seedCard(card.key, this.endOf(card));
  }

  /** The whole board, as a `hello` to every feed. */
  private rebuild(): void {
    const cards = this.cards();
    const warnings = this.warnings();
    // The first panes after roost starts arrive in a hello, before any
    // status poll. Compare with the previous keys before replacing them.
    for (const card of cards) this.seedNewCard(card);
    this.sent = new Map(cards.map((c) => [c.key, JSON.stringify([c, this.endOf(c)])]));
    this.sentWarnings = JSON.stringify(warnings);
    this.building = false;
    if (this.mode === 'live' || this.mode === 'polling') this.deps.marks?.pruneMarks(new Set(this.sent.keys()));
    this.store.reset(cards, warnings);
    this.noteTargets(cards);
    this.markReady();
    if (this.readers.size) this.publish();
  }

  /** One `card` or `gone` line for each card that changed, and the warnings when they did. */
  private publish(): void {
    if (this.building || !this.isReady || this.mode === 'stopped') return;
    const cards: Card[] = this.cards();
    const keys = new Set<string>();
    for (const c of cards) {
      keys.add(c.key);
      const json = JSON.stringify([c, this.endOf(c)]);
      if (this.sent.get(c.key) === json) continue;
      this.seedNewCard(c);
      this.sent.set(c.key, json);
      this.store.put(c);
    }
    for (const key of [...this.sent.keys()]) {
      if (keys.has(key)) continue;
      this.sent.delete(key);
      this.firstSeen.delete(key);
      this.deps.marks?.forgetCard(key);
      this.store.remove(key);
    }
    this.noteTargets(cards);
    const warnings = this.warnings();
    const json = JSON.stringify(warnings);
    if (json !== this.sentWarnings) {
      this.sentWarnings = json;
      this.store.warn(warnings);
    }
  }

  private markReady(): void {
    if (this.isReady) return;
    this.isReady = true;
    this.resolveReady();
  }
}

/** A reply the card may show: `source` `reply` or `record`, and not stale (section 5). */
export function usableReply(r: ReplyRead, at: number | null): RoostReply | null {
  if ((r.source !== 'reply' && r.source !== 'record') || r.stale) return null;
  const question = r.final ? questionLine(r.text) : null;
  return {
    text: lastChars(r.text, REPLY_CHARS),
    at,
    final: r.final,
    question: question === null ? null : lastChars(question, REPLY_CHARS),
  };
}

async function eachLimited<T>(items: readonly T[], atOnce: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      try {
        await fn(item);
      } catch {
        // A read that fails keeps the last good value.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function fileStamp(path: string): Promise<string | null> {
  try {
    const s = await stat(path);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return null;
  }
}

/** The source over the board's own environment. */
export function createFleetSource(deps: Partial<FleetSourceDeps> = {}): FleetSource {
  return new FleetSource({
    marks: deps.marks,
    reader: deps.reader ?? fleetReader(),
    summarise: deps.summarise ?? ((path, harness) => summariseTranscript(path, harness)),
    fileStamp: deps.fileStamp ?? fileStamp,
    project: deps.project ?? ((dir) => gitProject(dir)),
    now: deps.now ?? Date.now,
    home: deps.home ?? homedir(),
  });
}
