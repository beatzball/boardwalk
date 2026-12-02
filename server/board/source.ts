/**
 * Where the board's cards come from: one small interface between the board
 * page and whatever builds cards, so the page and the live feed never depend
 * on how the fleet is read.
 *
 * The card spec (docs/airig/specs/2026-12-01-phase1-card-contract.md,
 * section 9) says the server keeps one model of the fleet and updates it in
 * place; a `CardSource` is that model as the page sees it. The page renders
 * from `snapshot()`, and the feed sends `snapshot()` as its `hello`, then one
 * line for each change `subscribe()` reports.
 *
 * `snapshot()` and `subscribe()` are synchronous on purpose. The feed calls
 * them one after the other in the same tick, so no change can fall between
 * the snapshot and the first change after it, and none is sent twice out of
 * order. `ready()` is the only wait: the first request after the board
 * server starts waits for the first build, and then renders the real board,
 * never a spinner (section 9, "Targets").
 */
import { randomBytes } from 'node:crypto';
import type { Card, Warning } from '../../board/card.js';

/** Who is looking: the browser session, for the per-browser fields (`unread`). */
export interface Viewer {
  session: string | null;
}

export interface BoardSnapshot {
  cards: Card[];
  warnings: Warning[];
}

/**
 * One change to the board. `hello` is a whole new board: the source sends it
 * when it rebuilds its model (roost stopped, roost's server restarted), and
 * the feed passes it on as a `hello` line.
 */
export type BoardChange =
  | { t: 'card'; card: Card }
  | { t: 'gone'; key: string }
  | { t: 'warn'; warnings: Warning[] }
  | { t: 'hello'; cards: Card[]; warnings: Warning[] };

export interface CardSource {
  /** Resolves once the first board is built. */
  ready(): Promise<void>;
  /** The board now, as this viewer sees it. Call after `ready()`. */
  snapshot(viewer: Viewer): BoardSnapshot;
  /** Every change from now on, as this viewer sees it. Returns the way to stop. */
  subscribe(viewer: Viewer, listener: (change: BoardChange) => void): () => void;
}

/**
 * The feed's `model`: new each time the board server starts. A page that
 * sees a `hello` with another model reloads, because the server's code may
 * have changed (spec section 10).
 */
export const MODEL = `m-${randomBytes(6).toString('hex')}`;

/**
 * A source held in memory. Tests write cards into it by hand; the built
 * server uses an empty one until the fleet reader is plugged in.
 */
export class MemorySource implements CardSource {
  private cards = new Map<string, Card>();
  private warnings: Warning[] = [];
  private listeners = new Set<(change: BoardChange) => void>();

  constructor(cards: Card[] = [], warnings: Warning[] = []) {
    for (const card of cards) this.cards.set(card.key, card);
    this.warnings = warnings;
  }

  ready(): Promise<void> {
    return Promise.resolve();
  }

  snapshot(): BoardSnapshot {
    return { cards: [...this.cards.values()], warnings: [...this.warnings] };
  }

  subscribe(_viewer: Viewer, listener: (change: BoardChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How many feeds are listening: a test checks a closed feed let go. */
  get listening(): number {
    return this.listeners.size;
  }

  put(card: Card): void {
    this.cards.set(card.key, card);
    this.emit({ t: 'card', card });
  }

  remove(key: string): void {
    if (this.cards.delete(key)) this.emit({ t: 'gone', key });
  }

  warn(warnings: Warning[]): void {
    this.warnings = warnings;
    this.emit({ t: 'warn', warnings });
  }

  reset(cards: Card[], warnings: Warning[]): void {
    this.cards = new Map(cards.map((c) => [c.key, c]));
    this.warnings = warnings;
    this.emit({ t: 'hello', cards, warnings });
  }

  private emit(change: BoardChange): void {
    for (const listener of this.listeners) listener(change);
  }
}

let current: CardSource = new MemorySource();

export function cardSource(): CardSource {
  return current;
}

/** Called once at startup by the plugin that builds the real source. */
export function setCardSource(source: CardSource): void {
  current = source;
}
