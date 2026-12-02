/**
 * The live feed for one browser: the lines of card spec section 10, made
 * from a `CardSource`, one JSON string per line.
 *
 * Why each line is a string and not an object. litro streams an action's
 * values through one seroval encoder per stream, and that encoder keeps
 * every object it has written in a map, so a later line can point back at
 * it (measured on litro 0.18.0: three entries per small object, never
 * released). A board left open all day sends a card object for every change,
 * so the server and the page would each keep every card ever sent. A string
 * is not kept. The page parses each string itself (board/feed-client.ts).
 *
 * Why this is a hand-written iterator and not an async generator. A
 * generator that is waiting inside `await` cannot be stopped until it next
 * yields, so a browser that went away would hold its subscription until the
 * next beat. `return()` here stops at once: it lets go of the source and
 * wakes the waiting `next()`, which ends the stream.
 *
 * Changes wait in a queue that keeps only the newest change per card, so a
 * browser that reads slowly gets the board as it is now, not every step on
 * the way, and the queue is never longer than the board.
 */
import { BEAT_MS, FEED_VERSION, type FeedLine } from '../../board/card.js';
import type { BoardChange, CardSource, Viewer } from './source.js';

/** The fields every line has, filled in by `FeedStream.line`. */
type Body = BoardChange | { t: 'beat' };

/** A line before its `v`, `seq` and `at` are added. */
type Unnumbered<L> = L extends FeedLine ? Omit<L, 'v' | 'seq' | 'at'> : never;

export interface FeedOptions {
  model: string;
  beatMs?: number;
  now?: () => number;
}

const DONE: IteratorReturnResult<undefined> = { done: true, value: undefined };

export class FeedStream implements AsyncIterableIterator<string> {
  private seq = 0;
  private closed = false;
  private unsubscribe: (() => void) | null = null;
  /** Newest change per card, in the order they first arrived. */
  private queue = new Map<string, Body>();
  private wake: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly beatMs: number;
  private readonly now: () => number;

  constructor(
    private readonly source: CardSource,
    private readonly viewer: Viewer,
    private readonly options: FeedOptions,
  ) {
    this.beatMs = options.beatMs ?? BEAT_MS;
    this.now = options.now ?? Date.now;
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  async next(): Promise<IteratorResult<string, undefined>> {
    if (this.closed) return DONE;
    if (this.seq === 0) {
      await this.source.ready();
      if (this.closed) return DONE;
      // The snapshot and the subscription in one tick: see source.ts.
      const { cards, warnings } = this.source.snapshot(this.viewer);
      this.unsubscribe = this.source.subscribe(this.viewer, (change) => this.push(change));
      return this.line({ t: 'hello', model: this.options.model, cards, warnings });
    }
    while (!this.closed) {
      const body = this.take();
      if (body) return this.line(this.toLine(body));
      const timedOut = await this.waitForChange();
      if (this.closed) break;
      if (timedOut && this.queue.size === 0) return this.line({ t: 'beat' });
    }
    return DONE;
  }

  /** Stops the stream: lets go of the source and ends a waiting `next()`. */
  async return(): Promise<IteratorResult<string, undefined>> {
    this.close();
    return DONE;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.queue.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.wake?.();
    this.wake = null;
  }

  private push(change: BoardChange): void {
    if (this.closed) return;
    if (change.t === 'hello') {
      // A new board makes every queued change old news.
      this.queue.clear();
      this.queue.set('hello', change);
    } else {
      const slot = change.t === 'warn' ? 'warn' : `card:${change.t === 'card' ? change.card.key : change.key}`;
      // Delete first, so the newest change goes to the back of the queue.
      this.queue.delete(slot);
      this.queue.set(slot, change);
    }
    this.wake?.();
  }

  private take(): Body | null {
    for (const [slot, body] of this.queue) {
      this.queue.delete(slot);
      return body;
    }
    return null;
  }

  /** Resolves true when the beat interval passed with no change. */
  private waitForChange(): Promise<boolean> {
    return new Promise((resolve) => {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.wake = null;
        resolve(true);
      }, this.beatMs);
      this.wake = () => {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.wake = null;
        resolve(false);
      };
    });
  }

  private toLine(body: Body): Unnumbered<FeedLine> {
    if (body.t === 'hello') {
      return { t: 'hello', model: this.options.model, cards: body.cards, warnings: body.warnings };
    }
    return body;
  }

  private line(body: Unnumbered<FeedLine>): IteratorResult<string, undefined> {
    const line = { v: FEED_VERSION, ...body, seq: this.seq++, at: this.now() };
    return { done: false, value: JSON.stringify(line) };
  }
}
