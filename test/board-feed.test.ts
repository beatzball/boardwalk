/**
 * The server's side of the live feed (card spec, section 10): what lines one
 * browser gets from a card source, in what order, and that a closed feed
 * lets go of the source.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeedLine } from '../board/card.js';
import { FeedStream } from '../server/board/feed.js';
import { MemorySource, type CardSource } from '../server/board/source.js';
import { card } from './lib/cards.js';

const viewer = { session: 's-1' };

function feedOf(source: CardSource, beatMs = 15_000) {
  let clock = 1_796_140_000_000;
  return new FeedStream(source, viewer, { model: 'm-test', beatMs, now: () => clock++ });
}

async function nextLine(feed: FeedStream): Promise<FeedLine> {
  const r = await feed.next();
  if (r.done) throw new Error('the feed ended');
  return JSON.parse(r.value) as FeedLine;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the live feed', () => {
  it('opens with a hello that carries every card, every warning and the model', async () => {
    const a = card();
    const source = new MemorySource([a], [{ code: 'gh-missing', text: 'gh is not installed' }]);
    const line = await nextLine(feedOf(source));
    expect(line).toMatchObject({ v: 1, t: 'hello', seq: 0, model: 'm-test', cards: [a] });
    expect(line.t === 'hello' && line.warnings).toEqual([{ code: 'gh-missing', text: 'gh is not installed' }]);
    expect(typeof line.at).toBe('number');
  });

  it('sends each line as one JSON string, which litro does not keep', async () => {
    const r = await feedOf(new MemorySource()).next();
    expect(typeof r.value).toBe('string');
  });

  it('then one line per change, numbered one higher each time', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    const a = card();
    source.put(a);
    source.warn([{ code: 'roost-down', text: 'roost is not running' }]);
    source.remove(a.key);
    // A card and then its removal: the queue keeps only the newest per card,
    // at the back, so the removal goes after the warning.
    expect(await nextLine(feed)).toMatchObject({ t: 'warn', seq: 1 });
    expect(await nextLine(feed)).toMatchObject({ t: 'gone', key: a.key, seq: 2 });
  });

  it('keeps only the newest change per card while the browser reads slowly', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    const a = card();
    const b = card();
    source.put(a);
    source.put(b);
    source.put({ ...a, chip: 'working', column: 'working' });
    expect(await nextLine(feed)).toMatchObject({ t: 'card', card: { key: b.key } });
    expect(await nextLine(feed)).toMatchObject({ t: 'card', card: { key: a.key, chip: 'working' } });
  });

  it('passes a rebuilt board on as a hello, and drops what was queued before it', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    source.put(card());
    const fresh = card();
    source.reset([fresh], [{ code: 'roost-down', text: 'roost is not running' }]);
    const line = await nextLine(feed);
    expect(line).toMatchObject({ t: 'hello', seq: 1, model: 'm-test', cards: [fresh] });
  });

  it('sends a beat when nothing else happened for the beat interval', async () => {
    vi.useFakeTimers();
    const feed = feedOf(new MemorySource(), 15_000);
    await nextLine(feed);
    const pending = nextLine(feed);
    await vi.advanceTimersByTimeAsync(14_999);
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ t: 'beat', seq: 1 });
  });

  it('a change wakes a waiting feed at once', async () => {
    vi.useFakeTimers();
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    const pending = nextLine(feed);
    source.put(card({ name: 'now' }));
    expect(await pending).toMatchObject({ t: 'card', card: { name: 'now' } });
  });

  it('subscribes only once the hello is taken, in the same tick as the snapshot', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    expect(source.listening).toBe(0);
    await nextLine(feed);
    expect(source.listening).toBe(1);
  });

  it('closing ends a waiting next() at once and lets go of the source', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    const pending = feed.next();
    feed.close();
    expect(await pending).toEqual({ done: true, value: undefined });
    expect(source.listening).toBe(0);
    expect(await feed.next()).toEqual({ done: true, value: undefined });
  });

  it('return() closes it too, as litro calls it when the stream is cancelled', async () => {
    const source = new MemorySource();
    const feed = feedOf(source);
    await nextLine(feed);
    await feed.return();
    expect(source.listening).toBe(0);
  });

  it('waits for the first build before the hello', async () => {
    let ready!: () => void;
    const inner = new MemorySource([card({ name: 'built' })]);
    const source: CardSource = {
      ready: () => new Promise<void>((r) => (ready = r)),
      snapshot: () => inner.snapshot(),
      subscribe: (v, l) => inner.subscribe(v, l),
      target: (key) => inner.target(key),
    };
    const pending = nextLine(feedOf(source));
    let settled = false;
    void pending.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    ready();
    expect(await pending).toMatchObject({ t: 'hello', cards: [{ name: 'built' }] });
  });
});
