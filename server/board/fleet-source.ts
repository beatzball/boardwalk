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
import { harnessOf, type PaneFacts, type RoostReply } from './build.js';
import { FleetModel } from './model.js';
import { gitProject, ProjectNames } from './project.js';
import { MemorySource, type BoardChange, type BoardSnapshot, type CardSource, type Viewer } from './source.js';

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
const TRANSCRIPTS_AT_ONCE = 8;
const REPLIES_AT_ONCE = 4;

export interface FleetSourceDeps {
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
  private statusAgain = false;
  private lastStatusAt = Number.NEGATIVE_INFINITY;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  /** The transcript each pane's summary was read from, and its stamp then. */
  private stamps = new Map<string, string>();
  /** The finished turn each pane's recorded reply was read for. */
  private replyFor = new Map<string, string>();

  constructor(private readonly deps: FleetSourceDeps) {
    this.projects = new ProjectNames(deps.project, () => this.publish());
    this.model = this.newModel();
    this.readyPromise = new Promise((resolve) => (this.resolveReady = resolve));
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  snapshot(_viewer: Viewer): BoardSnapshot {
    return this.store.snapshot();
  }

  subscribe(viewer: Viewer, listener: (change: BoardChange) => void): () => void {
    return this.store.subscribe(viewer, listener);
  }

  start(): void {
    if (this.mode !== 'new') return;
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.tickTimer.unref?.();
    void this.boot();
  }

  stop(): void {
    this.mode = 'stopped';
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

  private async runStatus(): Promise<void> {
    // Never two at once: one asked for during a read runs after it.
    if (this.statusBusy) {
      this.statusAgain = true;
      return;
    }
    const gen = this.gen;
    this.statusBusy = true;
    this.lastStatusAt = this.deps.now();
    try {
      const snap = await this.deps.reader.read();
      if (gen !== this.gen) return;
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
    } catch (err) {
      if (gen !== this.gen) return;
      this.statusWarnings = [{ code: 'read-failed', text: `The board could not read the fleet: ${messageOf(err)}` }];
      this.publish();
    } finally {
      this.statusBusy = false;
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
      if (f.state !== 'done' || readsTranscript(harnessOf(f.pane))) continue;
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
    this.publish();
  }

  private warnings(): Warning[] {
    const seen = new Set<string>();
    const out: Warning[] = [];
    for (const w of [...this.statusWarnings, ...this.eventWarnings]) {
      const id = `${w.code}\n${w.text}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ code: w.code, text: w.text });
    }
    return out;
  }

  /** The whole board, as a `hello` to every feed. */
  private rebuild(): void {
    const cards = this.model.cards(this.deps.now());
    const warnings = this.warnings();
    this.sent = new Map(cards.map((c) => [c.key, JSON.stringify(c)]));
    this.sentWarnings = JSON.stringify(warnings);
    this.building = false;
    this.store.reset(cards, warnings);
    this.markReady();
  }

  /** One `card` or `gone` line for each card that changed, and the warnings when they did. */
  private publish(): void {
    if (this.building || !this.isReady || this.mode === 'stopped') return;
    const cards: Card[] = this.model.cards(this.deps.now());
    const keys = new Set<string>();
    for (const c of cards) {
      keys.add(c.key);
      const json = JSON.stringify(c);
      if (this.sent.get(c.key) === json) continue;
      this.sent.set(c.key, json);
      this.store.put(c);
    }
    for (const key of [...this.sent.keys()]) {
      if (keys.has(key)) continue;
      this.sent.delete(key);
      this.store.remove(key);
    }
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
    reader: deps.reader ?? fleetReader(),
    summarise: deps.summarise ?? ((path, harness) => summariseTranscript(path, harness)),
    fileStamp: deps.fileStamp ?? fileStamp,
    project: deps.project ?? ((dir) => gitProject(dir)),
    now: deps.now ?? Date.now,
    home: deps.home ?? homedir(),
  });
}
