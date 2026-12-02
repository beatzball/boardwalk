import { describe, expect, it } from 'vitest';
import { arrange, compareCards, doneGroups, drawnColumns } from '../board/columns.js';
import { card } from './lib/cards.js';

describe('the board columns (card spec, section 7)', () => {
  it('draws every column but PINNED, left to right, even when empty', () => {
    expect(drawnColumns(arrange([]))).toEqual(['attention', 'idle', 'waiting', 'working', 'done']);
  });

  it('draws PINNED only when a card is in it', () => {
    const pinned = card({ column: 'pinned' });
    expect(drawnColumns(arrange([pinned]))).toEqual(['attention', 'pinned', 'idle', 'waiting', 'working', 'done']);
  });

  it('puts each card in its column', () => {
    const a = card({ column: 'attention' });
    const w = card({ column: 'working' });
    const out = arrange([a, w]);
    expect(out.get('attention')).toEqual([a]);
    expect(out.get('working')).toEqual([w]);
    expect(out.get('idle')).toEqual([]);
  });

  it('draws a card with a column it does not know in IDLE, never drops it', () => {
    const odd = card({ column: 'sideways' as never });
    expect(arrange([odd]).get('idle')).toEqual([odd]);
  });

  it("keeps roost's layout order: session name, then window, then pane", () => {
    const b10 = card({ order: ['b', 1, 0] });
    const a20 = card({ order: ['a', 2, 0] });
    const a11 = card({ order: ['a', 1, 1] });
    const a10 = card({ order: ['a', 1, 0] });
    expect(arrange([b10, a20, a11, a10]).get('idle')).toEqual([a10, a11, a20, b10]);
  });

  it('puts sessions outside roost after every roost pane', () => {
    const outside = card({ origin: 'outside', pane: null, order: ['', 1, 0] });
    const roost = card({ order: ['zzz', 9, 9] });
    expect(arrange([outside, roost]).get('idle')).toEqual([roost, outside]);
  });

  it('breaks a tie by key, so two renders agree', () => {
    const x = card({ key: 'p-b', order: ['s', 0, 0] });
    const y = card({ key: 'p-a', order: ['s', 0, 0] });
    expect(compareCards(x, y)).toBeGreaterThan(0);
    expect(arrange([x, y]).get('idle')).toEqual([y, x]);
  });

  it("lists DONE's groups in order and leaves out an empty one", () => {
    const done = card({ column: 'done', group: 'done' });
    const landing = card({ column: 'done', group: 'landing' });
    const unknown = card({ column: 'done', group: null });
    const groups = doneGroups([done, landing, unknown]);
    expect(groups.map((g) => g.group)).toEqual(['landing', 'done']);
    expect(groups[1].cards).toEqual([done, unknown]);
  });

  it('lists the ended group last, below Done (#64)', () => {
    const ended = card({ column: 'done', group: 'ended', chip: 'failed' });
    const done = card({ column: 'done', group: 'done' });
    const review = card({ column: 'done', group: 'review' });
    expect(doneGroups([ended, done, review]).map((g) => g.group)).toEqual(['review', 'done', 'ended']);
  });
});
