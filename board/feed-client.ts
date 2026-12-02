/**
 * The page's side of the live feed (card spec, section 10): applies each line
 * to the board, and decides when the stream has dropped.
 *
 * Everything that touches the browser (fetch, timers, the clock, a reload)
 * comes in through `FeedDeps`, so every drop rule is a unit test
 * (test/board-feed-client.test.ts). board/feed-browser.ts wires it to the
 * page.
 *
 * The rule it keeps: an old board is never shown as current. Until the first
 * `hello` the board is the one the server rendered ("as of" its time). After
 * a drop the page says when live updates stopped, and the board is greyed.
 */
import { FEED_VERSION, SILENCE_MS, type Card, type FeedLine, type PageBoard, type Warning } from './card.js';

/**
 * - `fresh`: the board the server rendered, before the first `hello`.
 * - `live`: lines are arriving.
 * - `resuming`: the tab came back and a new stream is opening.
 * - `dropped`: the stream dropped; a retry is due at `retryAt`.
 * - `paused`: the tab is hidden, so there is no stream.
 */
export type LiveState = 'fresh' | 'live' | 'resuming' | 'dropped' | 'paused';

export interface BoardView {
  /** The server's model id, or empty when the server could not say. */
  model: string;
  cards: Card[];
  warnings: Warning[];
  state: LiveState;
  /** When the board was last known to be current, epoch milliseconds. */
  asOf: number;
  /** When the next try is due, while dropped; null while a try is open. */
  retryAt: number | null;
  /** The page's clock, for ages. Moves on every line and every tick. */
  now: number;
}

export interface FeedDeps {
  /**
   * Opens one stream and yields its lines, each a feed line as JSON text.
   * Throwing, or ending, means the connection is gone.
   */
  open(signal: AbortSignal): AsyncIterable<string>;
  now(): number;
  /** 0 to 1, for the spread on each retry. */
  random(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Reloads the page. False when it will not (a reload just happened). */
  reload(): boolean;
}

/** Waits before each try after a drop, in seconds: then 30 s each time. */
export const RETRY_SECONDS = [1, 2, 4, 8, 16] as const;
export const RETRY_LATER_SECONDS = 30;
/** Each wait is spread by up to this much either way. */
export const RETRY_SPREAD = 0.2;
/** How often ages on the cards move on with no line arriving. */
export const TICK_MS = 30_000;

export function retryDelayMs(attempt: number, random: number): number {
  const base = attempt < RETRY_SECONDS.length ? RETRY_SECONDS[attempt] : RETRY_LATER_SECONDS;
  return Math.round(base * 1000 * (1 - RETRY_SPREAD + 2 * RETRY_SPREAD * random));
}

export class BoardFeed {
  view: BoardView;
  private cards: Map<string, Card>;
  private listeners = new Set<() => void>();
  /** Which stream is current. A line or an error from an older one is ignored. */
  private generation = 0;
  private abort: AbortController | null = null;
  private expected = 0;
  /** Tries since the last `hello`, for the backoff. */
  private attempt = 0;
  private retryTimer: unknown = null;
  private silenceTimer: unknown = null;
  private tickTimer: unknown = null;
  private running = false;

  constructor(
    seed: PageBoard,
    private readonly deps: FeedDeps,
  ) {
    this.cards = new Map(seed.cards.map((c) => [c.key, c]));
    this.view = {
      model: seed.model,
      cards: seed.cards,
      warnings: seed.warnings,
      state: 'fresh',
      asOf: seed.at,
      retryAt: null,
      now: deps.now(),
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Opens a stream: on first load, and each time the tab shows again. */
  start(): void {
    if (this.running) return;
    this.running = true;
    // A drop stays on screen until a `hello` proves the board is current.
    const state = this.view.state === 'paused' ? 'resuming' : this.view.state;
    this.set({ state, retryAt: null, now: this.deps.now() });
    this.scheduleTick();
    this.connect();
  }

  /** Closes the stream and stops every timer: the tab is hidden, or the page left. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.clear('retryTimer');
    this.clear('silenceTimer');
    this.clear('tickTimer');
    // A dropped board stays marked dropped; anything else is paused.
    this.set({ state: this.view.state === 'dropped' ? 'dropped' : 'paused', retryAt: null });
  }

  private connect(): void {
    const generation = ++this.generation;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.expected = 0;
    this.armSilence(generation);
    void this.read(generation, abort.signal);
  }

  private async read(generation: number, signal: AbortSignal): Promise<void> {
    try {
      for await (const text of this.deps.open(signal)) {
        if (generation !== this.generation) return;
        if (!this.accept(text)) return this.drop(generation);
        if (generation !== this.generation) return; // a reload or a stop
      }
    } catch {
      // A connection that failed or broke: the same as one that closed.
    }
    this.drop(generation);
  }

  /** Applies one line. False when the line itself is a drop. */
  private accept(text: string): boolean {
    let line: FeedLine;
    try {
      line = JSON.parse(text) as FeedLine;
    } catch {
      return false;
    }
    if (!line || typeof line !== 'object' || line.v !== FEED_VERSION) return false;
    if (line.seq !== this.expected) return false;
    if (this.expected === 0 && line.t !== 'hello') return false;
    this.expected++;
    this.armSilence(this.generation);
    const now = this.deps.now();

    switch (line.t) {
      case 'hello': {
        if (this.view.model && line.model && line.model !== this.view.model && this.deps.reload()) {
          // A new board server, maybe with new code: the page reloads and
          // this stream is finished.
          this.generation++;
          this.abort?.abort();
          return true;
        }
        this.cards = new Map(line.cards.map((c) => [c.key, c]));
        this.attempt = 0;
        this.set({
          model: line.model,
          cards: line.cards,
          warnings: line.warnings,
          state: 'live',
          asOf: now,
          retryAt: null,
          now,
        });
        return true;
      }
      case 'card':
        this.cards.set(line.card.key, line.card);
        this.set({ cards: [...this.cards.values()], asOf: now, now });
        return true;
      case 'gone':
        this.cards.delete(line.key);
        this.set({ cards: [...this.cards.values()], asOf: now, now });
        return true;
      case 'warn':
        this.set({ warnings: line.warnings, asOf: now, now });
        return true;
      default:
        // `beat`, or a type a later server adds: the stream is alive.
        this.set({ asOf: now, now });
        return true;
    }
  }

  private drop(generation: number): void {
    if (generation !== this.generation || !this.running) return;
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.clear('silenceTimer');
    const delay = retryDelayMs(this.attempt, this.deps.random());
    this.attempt++;
    const now = this.deps.now();
    this.set({ state: 'dropped', retryAt: now + delay, now });
    this.clear('retryTimer');
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      if (!this.running) return;
      // The try is happening now: the page says so, not a time now past.
      this.set({ retryAt: null, now: this.deps.now() });
      this.connect();
    }, delay);
  }

  private armSilence(generation: number): void {
    this.clear('silenceTimer');
    this.silenceTimer = this.deps.setTimeout(() => {
      this.silenceTimer = null;
      this.drop(generation);
    }, SILENCE_MS);
  }

  private scheduleTick(): void {
    this.clear('tickTimer');
    this.tickTimer = this.deps.setTimeout(() => {
      this.tickTimer = null;
      if (!this.running) return;
      this.set({ now: this.deps.now() });
      this.scheduleTick();
    }, TICK_MS);
  }

  private clear(name: 'retryTimer' | 'silenceTimer' | 'tickTimer'): void {
    if (this[name] !== null) this.deps.clearTimeout(this[name]);
    this[name] = null;
  }

  private set(patch: Partial<BoardView>): void {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }
}
