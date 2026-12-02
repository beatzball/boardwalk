import { describe, expect, it, vi } from 'vitest';
import { EDGE_LIFETIME_MS } from '../graph/data.js';
import { MemorySource } from '../server/board/source.js';
import type { FollowOptions } from '../server/fleet/events.js';
import type { RoostEvent } from '../server/fleet/index.js';
import { GraphSource } from '../server/graph/source.js';
import { card } from './lib/cards.js';

const FIRST_BOOT = '1796180000-42';
const NEXT_BOOT = '1796180001-43';
const viewer = { session: null };

async function fleet(label = 'pane:%1', owners = new Map<string, string>()) {
  const sender = card({ key: 'p-one-001-a', name: 'sender' });
  const receiver = card({ key: 'p-two-002-b', name: 'receiver' });
  sender.pane!.id = '%1';
  receiver.pane!.id = '%2';
  const cards = new MemorySource([sender, receiver]);
  const readSender = vi.fn(async () => label);
  const readOwners = vi.fn(async () => owners);
  let boardBoot = FIRST_BOOT;
  let stream!: FollowOptions;
  const source = new GraphSource(cards, () => boardBoot, {
    reader: {
      readEventLog: async () => ({ ok: true, lines: [], cursor: null, skipped: 0, warnings: [] }),
      followEvents: (options) => {
        stream = options;
        return { stop: () => {} };
      },
    },
    readSender,
    readOwners,
  });
  await source.ready();
  await vi.waitFor(() => expect(stream).toBeDefined());
  const ts = Math.floor(Date.now() / 1000);
  let serial = 0;
  function event(fields: Partial<RoostEvent> = {}): RoostEvent {
    return {
      ts, server: FIRST_BOOT, pane: '%2', window: '@2', sessionId: null,
      event: 'state', from: 'idle', to: 'working', turn: 1, reason: '',
      exitStatus: null, exitSignal: null,
      cursor: String(++serial), ...fields,
    };
  }
  return { source, stream, cards, sender, receiver, readSender, readOwners, event, setBoardBoot: (boot: string) => { boardBoot = boot; } };
}

describe('graph relationships', () => {
  it('resolves a numeric ID only in the current boot and reads each turn once', async () => {
    const f = await fleet();
    try {
      const begins = f.event();
      f.stream.onLine(begins);
      f.stream.onLine(begins);
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { from: f.sender.key, to: f.receiver.key, returnedAt: null },
      ]));
      // A later state event can name N+1 when the reply was recorded separately.
      const ends = f.event({ from: 'working', to: 'done', turn: 2 });
      f.stream.onLine(ends);
      expect(f.source.snapshot(viewer).edges[0]?.returnedAt).toBe(ends.ts * 1000);
      expect(f.readSender).toHaveBeenCalledTimes(1);
      expect(f.source.snapshot(viewer, ends.ts * 1000 + EDGE_LIFETIME_MS).edges).toEqual([]);

      // The graph sees the new boot before the board replaces the old roster.
      f.stream.onLine(f.event({ server: NEXT_BOOT }));
      expect(f.source.snapshot(viewer).edges).toEqual([]);
      expect(f.readSender).toHaveBeenCalledTimes(1);
      const replacement = card({ key: 'p-new-001-c', name: 'replacement' });
      replacement.pane!.id = '%1';
      f.setBoardBoot(NEXT_BOOT);
      f.cards.reset([replacement, f.receiver], []);
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { from: replacement.key, to: f.receiver.key },
      ]));
      expect(f.readSender).toHaveBeenCalledTimes(2);
    } finally {
      f.source.stop();
    }
  });

  it("carries each card's harness on its node, for the node's badge (#89)", async () => {
    const f = await fleet();
    try {
      expect(f.source.snapshot(viewer).nodes.map((n) => [n.name, n.harness])).toEqual([
        ['sender', 'claude'],
        ['receiver', 'claude'],
      ]);
    } finally {
      f.source.stop();
    }
  });

  it('ends a turn at asking and describes the question in graph activity', async () => {
    const f = await fleet();
    try {
      f.stream.onLine(f.event());
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([{ returnedAt: null }]));
      const asks = f.event({ from: 'working', to: 'asking', reason: 'peck' });
      f.stream.onLine(asks);
      const graph = f.source.snapshot(viewer);
      expect(graph.edges[0]?.returnedAt).toBe(asks.ts * 1000);
      expect(graph.activity).toContainEqual(expect.objectContaining({ text: 'asked a question', detail: null }));
    } finally {
      f.source.stop();
    }
  });

  it('keeps an unmatched sender as a label on a receiver', async () => {
    const f = await fleet('outside-job');
    try {
      f.stream.onLine(f.event());
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { from: null, label: 'outside-job', to: f.receiver.key },
      ]));
      expect(f.source.snapshot(viewer).nodes).toHaveLength(2);
    } finally {
      f.source.stop();
    }
  });

  it('deduplicates a fan-out first turn when the owner labels have different spellings', async () => {
    const id = 'f-abc-123';
    const f = await fleet('pane:p-one-001-a', new Map([[id, 'p-one-001-a']]));
    try {
      f.stream.onLine(f.event());
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { kind: 'send', from: f.sender.key, to: f.receiver.key },
      ]));

      f.stream.onFanout!({ ...f.event({ event: 'fanout-new', reason: id }), pane: null });
      f.stream.onLine(f.event({ event: 'fanout-add', reason: `${id} worker` }));
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { kind: 'fanout', from: f.sender.key, to: f.receiver.key },
      ]));

      f.stream.onLine(f.event({ turn: 2, from: 'done' }));
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { kind: 'fanout', from: f.sender.key, to: f.receiver.key },
        { kind: 'send', from: f.sender.key, to: f.receiver.key },
      ]));
    } finally {
      f.source.stop();
    }
  });

  it('joins pane-less fan-out lifecycle events and worker events to the manifest owner', async () => {
    const id = 'f-abc-123';
    const f = await fleet('human', new Map([[id, 'pane:p-one-001-a']]));
    try {
      f.stream.onFanout!({ ...f.event({ event: 'fanout-new', reason: id }), pane: null });
      f.stream.onLine(f.event({ event: 'fanout-add', reason: `${id} worker` }));
      await vi.waitFor(() => expect(f.source.snapshot(viewer).edges).toMatchObject([
        { kind: 'fanout', from: f.sender.key, to: f.receiver.key, returnedAt: null },
      ]));
      expect(f.readOwners).toHaveBeenCalledTimes(1);
      const done = f.event({ event: 'fanout-done', reason: `${id} worker` });
      f.stream.onLine(done);
      f.stream.onFanout!({ ...f.event({ event: 'fanout-finish', reason: id }), pane: null });
      expect(f.source.snapshot(viewer).edges[0]?.returnedAt).toBe(done.ts * 1000);
      expect(f.source.snapshot(viewer).activity).toContainEqual(expect.objectContaining({ text: 'fan-out finished' }));
      expect(f.readSender).not.toHaveBeenCalled();
    } finally {
      f.source.stop();
    }
  });
});
