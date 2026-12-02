/**
 * The page's side of the live feed: every drop rule of card spec section 10,
 * and that an old board is never shown as current.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Card, PageBoard } from '../board/card.js';
import { BoardFeed, retryDelayMs, type FeedDeps } from '../board/feed-client.js';
import { card } from './lib/cards.js';

/** One stream the test writes lines into. */
class Pipe implements AsyncIterable<string> {
  private lines: string[] = [];
  private ended: Error | 'end' | null = null;
  private wake: (() => void) | null = null;
  aborted = false;

  constructor(signal: AbortSignal) {
    signal.addEventListener('abort', () => {
      this.aborted = true;
      this.fail(new Error('aborted'));
    });
  }

  send(line: object | string): void {
    this.lines.push(typeof line === 'string' ? line : JSON.stringify(line));
    this.wake?.();
  }
  end(): void {
    this.ended = 'end';
    this.wake?.();
  }
  fail(err: Error): void {
    this.ended = err;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      if (this.lines.length) {
        yield this.lines.shift()!;
        continue;
      }
      if (this.ended === 'end') return;
      if (this.ended) throw this.ended;
      await new Promise<void>((r) => (this.wake = r));
    }
  }
}

const SEED: PageBoard = { model: 'm-1', at: 1000, cards: [], warnings: [] };

let pipes: Pipe[];
let reloads: number;
let reloadAllowed: boolean;
let deps: FeedDeps;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_796_140_000_000);
  pipes = [];
  reloads = 0;
  reloadAllowed = true;
  deps = {
    open: (signal) => {
      const pipe = new Pipe(signal);
      pipes.push(pipe);
      return pipe;
    },
    now: () => Date.now(),
    random: () => 0.5,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    reload: () => {
      reloads++;
      return reloadAllowed;
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
});

const hello = (cards: Card[] = [], seq = 0, model = 'm-1') => ({
  v: 1,
  t: 'hello',
  seq,
  at: Date.now(),
  model,
  cards,
  warnings: [],
});

/** Let the feed read every line sent so far. */
const settle = () => vi.advanceTimersByTimeAsync(0);

function started(seed: PageBoard = SEED) {
  const feed = new BoardFeed(seed, deps);
  feed.start();
  return feed;
}

describe('the page before the first hello', () => {
  it('shows the board the server rendered, as of its time, not as live', () => {
    const a = card();
    const feed = started({ ...SEED, cards: [a], at: 1234 });
    expect(feed.view).toMatchObject({ state: 'fresh', asOf: 1234, cards: [a] });
  });
});

describe('applying lines', () => {
  it('a hello replaces the board and makes it live', async () => {
    const feed = started({ ...SEED, cards: [card()] });
    const b = card({ name: 'b' });
    pipes[0].send(hello([b]));
    await settle();
    expect(feed.view.state).toBe('live');
    expect(feed.view.cards).toEqual([b]);
  });

  it('card replaces or adds; gone removes; warn replaces the warnings', async () => {
    const feed = started();
    const a = card();
    pipes[0].send(hello([a]));
    pipes[0].send({ v: 1, t: 'card', seq: 1, at: 0, card: { ...a, chip: 'working' } });
    const b = card();
    pipes[0].send({ v: 1, t: 'card', seq: 2, at: 0, card: b });
    pipes[0].send({ v: 1, t: 'gone', seq: 3, at: 0, key: a.key });
    pipes[0].send({ v: 1, t: 'warn', seq: 4, at: 0, warnings: [{ code: 'x', text: 'y' }] });
    await settle();
    expect(feed.view.cards).toEqual([b]);
    expect(feed.view.warnings).toEqual([{ code: 'x', text: 'y' }]);
    expect(feed.view.state).toBe('live');
  });

  it('a beat, or a line type it does not know, only notes the stream is alive', async () => {
    const feed = started();
    pipes[0].send(hello());
    pipes[0].send({ v: 1, t: 'beat', seq: 1, at: 0 });
    pipes[0].send({ v: 1, t: 'something-later', seq: 2, at: 0 });
    await settle();
    expect(feed.view.state).toBe('live');
  });

  it('a hello from another model reloads the page', async () => {
    const feed = started();
    pipes[0].send(hello([], 0, 'm-2'));
    await settle();
    expect(reloads).toBe(1);
    expect(feed.view.state).toBe('fresh');
    expect(pipes[0].aborted).toBe(true);
  });

  it('a page whose server could not name its model takes any hello without a reload', async () => {
    const feed = started({ ...SEED, model: '' });
    pipes[0].send(hello([], 0, 'm-2'));
    await settle();
    expect(reloads).toBe(0);
    expect(feed.view).toMatchObject({ state: 'live', model: 'm-2' });
  });

  it('when a reload is refused (one just happened), it takes the new board instead', async () => {
    reloadAllowed = false;
    const feed = started();
    pipes[0].send(hello([], 0, 'm-2'));
    await settle();
    expect(feed.view).toMatchObject({ state: 'live', model: 'm-2' });
  });
});

describe('what counts as a drop', () => {
  async function live() {
    const feed = started();
    pipes[0].send(hello());
    await settle();
    expect(feed.view.state).toBe('live');
    return feed;
  }

  it('a seq that skips a number', async () => {
    const feed = await live();
    pipes[0].send({ v: 1, t: 'beat', seq: 2, at: 0 });
    await settle();
    expect(feed.view.state).toBe('dropped');
    expect(pipes[0].aborted).toBe(true);
  });

  it('a line that is not JSON', async () => {
    const feed = await live();
    pipes[0].send('{"v":1,');
    await settle();
    expect(feed.view.state).toBe('dropped');
  });

  it('a v the page does not know', async () => {
    const feed = await live();
    pipes[0].send({ v: 2, t: 'beat', seq: 1, at: 0 });
    await settle();
    expect(feed.view.state).toBe('dropped');
  });

  it('a first line that is not a hello', async () => {
    const feed = started();
    pipes[0].send({ v: 1, t: 'beat', seq: 0, at: 0 });
    await settle();
    expect(feed.view.state).toBe('dropped');
  });

  it('the connection closing', async () => {
    const feed = await live();
    pipes[0].end();
    await settle();
    expect(feed.view.state).toBe('dropped');
  });

  it('the connection failing', async () => {
    const feed = await live();
    pipes[0].fail(new Error('network'));
    await settle();
    expect(feed.view.state).toBe('dropped');
  });

  it('no line for 35 s, and not before', async () => {
    const feed = await live();
    await vi.advanceTimersByTimeAsync(34_999);
    expect(feed.view.state).toBe('live');
    await vi.advanceTimersByTimeAsync(1);
    expect(feed.view.state).toBe('dropped');
    expect(pipes[0].aborted).toBe(true);
  });

  it('a beat resets the 35 s', async () => {
    const feed = await live();
    await vi.advanceTimersByTimeAsync(20_000);
    pipes[0].send({ v: 1, t: 'beat', seq: 1, at: 0 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(feed.view.state).toBe('live');
  });
});

describe('after a drop', () => {
  it('says when live updates stopped: the time of the last good line', async () => {
    const feed = started();
    pipes[0].send(hello());
    await settle();
    const lastLine = Date.now();
    await vi.advanceTimersByTimeAsync(10_000);
    pipes[0].end();
    await settle();
    expect(feed.view).toMatchObject({ state: 'dropped', asOf: lastLine });
  });

  it('tries again after 1, 2, 4, 8 and 16 s, then every 30 s', async () => {
    const feed = started();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      pipes[pipes.length - 1].end();
      await settle();
      expect(feed.view.state).toBe('dropped');
      waits.push(feed.view.retryAt! - Date.now());
      const before = pipes.length;
      await vi.advanceTimersByTimeAsync(waits[i] - 1);
      expect(pipes.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(pipes.length).toBe(before + 1);
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('spreads each wait by up to 20% either way', () => {
    expect(retryDelayMs(0, 0)).toBe(800);
    expect(retryDelayMs(0, 1)).toBe(1200);
    expect(retryDelayMs(2, 0.5)).toBe(4000);
    expect(retryDelayMs(9, 1)).toBe(36000);
  });

  it('stays dropped through a retry until a hello arrives, then is live and starts the waits over', async () => {
    const feed = started();
    pipes[0].end();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(pipes).toHaveLength(2);
    // Trying now: no time that is already past.
    expect(feed.view).toMatchObject({ state: 'dropped', retryAt: null });
    pipes[1].send(hello([card({ name: 'back' })]));
    await settle();
    expect(feed.view).toMatchObject({ state: 'live', retryAt: null });
    pipes[1].end();
    await settle();
    expect(feed.view.retryAt! - Date.now()).toBe(1000);
  });

  it('ignores a late line from a stream it already dropped', async () => {
    const feed = started();
    pipes[0].send(hello());
    pipes[0].send({ v: 1, t: 'beat', seq: 5, at: 0 });
    await settle();
    expect(feed.view.state).toBe('dropped');
    pipes[0].send({ v: 1, t: 'card', seq: 1, at: 0, card: card() });
    await settle();
    expect(feed.view.cards).toEqual([]);
  });
});

describe('a hidden tab', () => {
  it('closes the stream and stops every timer; showing again opens a new one', async () => {
    const feed = started();
    pipes[0].send(hello());
    await settle();
    feed.stop();
    expect(pipes[0].aborted).toBe(true);
    expect(feed.view.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pipes).toHaveLength(1);
    expect(feed.view.state).toBe('paused');

    feed.start();
    expect(pipes).toHaveLength(2);
    expect(feed.view.state).toBe('resuming');
    pipes[1].send(hello());
    await settle();
    expect(feed.view.state).toBe('live');
  });

  it('a board that had dropped stays marked dropped when the tab shows again', async () => {
    const feed = started();
    pipes[0].end();
    await settle();
    feed.stop();
    expect(feed.view.state).toBe('dropped');
    feed.start();
    expect(feed.view.state).toBe('dropped');
    expect(pipes).toHaveLength(2);
  });
});
