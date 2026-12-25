/**
 * The board's real card source (server/board/fleet-source.ts) over a stand-in
 * fleet reader: the model's life (card spec, section 9), when each source is
 * read, and which recorded replies a card may show. The real reader against
 * a real roost is test/integration/board-source.test.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_IDLE_MS, Store } from '../server/gate/store.js';
import { GitReader } from '../server/board/review.js';
import { FeedStream } from '../server/board/feed.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSED_FOR_MS,
  FleetSource,
  STATUS_DOWN_MS,
  STATUS_EVERY_MS,
  STATUS_LOG_OFF_MS,
  usableReply,
} from '../server/board/fleet-source.js';
import type { BoardChange } from '../server/board/source.js';
import type {
  EventLog,
  FleetReader,
  FleetSnapshot,
  FollowOptions,
  ReplyRead,
  ReplyResult,
} from '../server/fleet/index.js';
import type { TranscriptSummary } from '../server/transcript/index.js';
import { event, recordedPane, snapshot } from './lib/fleet-facts.js';

const DOWN: FleetSnapshot = snapshot([], { running: false, warnings: [{ code: 'roost-down', text: 'roost is not running' }] });

class StandInReader implements FleetReader {
  /** What each `read()` answers, in turn; the last one repeats. */
  answers: FleetSnapshot[] = [];
  reads = 0;
  log: EventLog = { ok: true, lines: [], cursor: null, skipped: 0, warnings: [] };
  follows: FollowOptions[] = [];
  stops = 0;
  replyReads: { pane: string; turn: number | null }[] = [];
  reply: (pane: string, turn: number | null) => ReplyResult = () => ({ ok: false, warnings: [] });

  read(): Promise<FleetSnapshot> {
    const i = Math.min(this.reads, this.answers.length - 1);
    this.reads += 1;
    return Promise.resolve({ ...this.answers[i]!, startedAt: Date.now() });
  }
  readEventLog(): Promise<EventLog> {
    return Promise.resolve(this.log);
  }
  followEvents(opts: FollowOptions) {
    this.follows.push(opts);
    return { stop: () => void (this.stops += 1) };
  }
  readReply(pane: string, opts?: { turn?: number | null }): Promise<ReplyResult> {
    const turn = opts?.turn ?? null;
    this.replyReads.push({ pane, turn });
    return Promise.resolve(this.reply(pane, turn));
  }
  /** The follow running now. */
  get follow(): FollowOptions {
    const f = this.follows.at(-1);
    if (!f) throw new Error('nothing is followed');
    return f;
  }
}

let reader: StandInReader;
let summarised: string[];
let stamp: string;

function source(marks?: Store): FleetSource {
  return new FleetSource({
    reader,
    marks,
    summarise: async (path) => {
      summarised.push(path);
      return { problem: 'missing', turn: null } as TranscriptSummary;
    },
    fileStamp: async () => stamp,
    project: async () => null,
    now: () => Date.now(),
    home: '/tmp/boardwalk-fixture/u',
  });
}

function listen(s: FleetSource): BoardChange[] {
  const changes: BoardChange[] = [];
  s.subscribe({ session: null }, (c) => changes.push(c));
  return changes;
}

const reply = (fields: Partial<ReplyRead>): ReplyRead => ({
  pane: '%3',
  source: 'reply',
  state: 'done',
  stale: false,
  errorReason: null,
  turn: 2,
  text: 'Merged the fix.',
  lossy: false,
  sentBy: null,
  final: true,
  background: null,
  ...fields,
});

let running: FleetSource[] = [];
function started(): FleetSource {
  const s = source();
  running.push(s);
  s.start();
  return s;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_796_183_200_000 });
  reader = new StandInReader();
  summarised = [];
  stamp = 'a';
});

afterEach(() => {
  for (const s of running) s.stop();
  running = [];
  vi.useRealTimers();
});

describe('the start (step 1)', () => {
  it('is ready once the board is built, from the status read, the log and the transcripts', async () => {
    reader.answers = [snapshot([recordedPane('%1'), recordedPane('%3')])];
    const s = started();
    await s.ready();
    expect(s.snapshot({ session: null }).cards.map((c) => c.column).sort()).toEqual(['done', 'working']);
    expect(summarised).toHaveLength(2);
    expect(reader.follows).toHaveLength(1);
  });

  it('with no roost named, says why in words, and reads nothing more', async () => {
    const text = 'The board does not know which roost server to read: ROOST_SOCKET_FLAG is not set.';
    reader.answers = [snapshot([], { running: false, warnings: [{ code: 'roost-unset', text }] })];
    const s = started();
    await s.ready();
    expect(s.snapshot({ session: null })).toEqual({ cards: [], warnings: [{ code: 'roost-unset', text }] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reader.reads).toBe(1);
    expect(reader.follows).toHaveLength(0);
  });

  it('with roost not running, an empty board and the warning, then the board once roost runs', async () => {
    reader.answers = [DOWN];
    const s = started();
    await s.ready();
    expect(s.snapshot({ session: null })).toEqual({ cards: [], warnings: [{ code: 'roost-down', text: 'roost is not running' }] });
    const changes = listen(s);
    reader.answers = [DOWN, snapshot([recordedPane('%1')])];
    await vi.advanceTimersByTimeAsync(STATUS_DOWN_MS);
    const hello = changes.find((c) => c.t === 'hello');
    expect(hello).toMatchObject({ t: 'hello', warnings: [] });
    expect(hello?.t === 'hello' && hello.cards.map((c) => c.key)).toEqual(['p-0t0-ga4-c']);
    expect(reader.follows).toHaveLength(1);
  });
});

describe('following the event log (step 2)', () => {
  it('sends a card line for an event at once, then reads status 500 ms later, and at most once in 2 s', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const changes = listen(s);
    const before = reader.reads;
    reader.follow.onLine(event({ pane: '%1', from: 'working', to: 'done', ts: Date.now() / 1000 }));
    expect(changes).toEqual([expect.objectContaining({ t: 'card', card: expect.objectContaining({ column: 'done' }) })]);
    await vi.advanceTimersByTimeAsync(499);
    expect(reader.reads).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(reader.reads).toBe(before + 1);
    reader.follow.onLine(event({ pane: '%1', from: 'done', to: 'working', ts: Date.now() / 1000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reader.reads).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reader.reads).toBe(before + 2);
  });

  it('reads status every 10 s when nothing happens, and sends nothing that did not change', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const changes = listen(s);
    const before = reader.reads;
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS);
    expect(reader.reads).toBe(before + 1);
    expect(changes).toEqual([]);
  });

  it('reads a transcript again only when it changed', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS);
    expect(summarised).toHaveLength(1);
    stamp = 'b';
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS);
    expect(summarised).toHaveLength(2);
  });

  it('follows from after a fan-out line with no pane, and such a line changes nothing and reads nothing (issue #63)', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    // A log whose last line was unused: the reader gives that line's cursor.
    reader.log = { ok: true, lines: [], cursor: 'c-fanout-new', skipped: 0, warnings: [] };
    const s = started();
    await s.ready();
    expect(reader.follow.since).toBe('c-fanout-new');
    const changes = listen(s);
    const before = reader.reads;
    reader.follow.onUnused?.('c-fanout-finish');
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS - 1);
    expect(changes).toEqual([]);
    expect(reader.reads).toBe(before);
    expect(s.snapshot({ session: null }).warnings).toEqual([]);
  });

  it('reads status at once for a line about a pane it does not know', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const before = reader.reads;
    reader.follow.onLine(event({ pane: '%9', to: 'working' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.reads).toBe(before + 1);
  });

  it('starts again on a line from a new tmux server (step 4)', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const changes = listen(s);
    reader.follow.onLine(event({ pane: '%1', to: 'working' }));
    reader.follow.onLine(event({ pane: '%1', to: 'working', server: '1796199999-1' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.some((c) => c.t === 'hello')).toBe(true);
    expect(reader.follows).toHaveLength(2);
    expect(reader.stops).toBe(1);
  });
});

describe('turn ends for review', () => {
  const mockGit = () => vi.spyOn(GitReader.prototype, 'checkout').mockResolvedValue({
    repo: 'local', github: null, branch: 'topic', ahead: 0, behind: 0, dirty: false, added: 0, removed: 0,
  });

  it('skips mid-turn dialogs and reads when the final question arrives', async () => {
    const checkout = mockGit();
    try {
      reader.answers = [snapshot([recordedPane('%1', { state: 'working' })])];
      const fleet = started();
      await fleet.ready();
      const send = (to: string, ts: number) => reader.follow.onLine(event({ pane: '%1', to, ts, turn: 3 }));
      send('blocked', 10);
      reader.follow.onLine(event({ pane: '%1', event: 'blocked_on', to: 'blocked', ts: 11, turn: 3 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(checkout).not.toHaveBeenCalled();
      send('working', 12);
      send('asking', 13);
      await vi.advanceTimersByTimeAsync(0);
      expect(checkout).toHaveBeenCalledTimes(1);
    } finally {
      checkout.mockRestore();
    }
  });

  it('uses status alone for another completion within the minute, without repeating it on each poll', async () => {
    const checkout = mockGit();
    try {
      const snap = (state: string, since: number) => snapshot([recordedPane('%1', { state, since })]);
      const now = Date.now() / 1000;
      reader.answers = [snap('done', now), snap('working', now + 1), snap('done', now + 2)];
      const fleet = started();
      await fleet.ready();
      reader.follow.onEnd('log-off', []);
      await vi.advanceTimersByTimeAsync(STATUS_LOG_OFF_MS * 3);
      expect(checkout).toHaveBeenCalledTimes(2);
    } finally {
      checkout.mockRestore();
    }
  });
});

describe('when the follow ends (step 3)', () => {
  it('roost stopped: an empty board with the warning, and a status read every 5 s', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const changes = listen(s);
    reader.answers = [DOWN];
    reader.follow.onEnd('server-stopped', [{ code: 'roost-down', text: 'roost is not running' }]);
    expect(changes).toEqual([{ t: 'hello', cards: [], warnings: [{ code: 'roost-down', text: 'roost is not running' }] }]);
    const before = reader.reads;
    await vi.advanceTimersByTimeAsync(STATUS_DOWN_MS);
    expect(reader.reads).toBe(before + 1);
  });

  it('the log is off: the warning, and a status read every 2 s', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    const changes = listen(s);
    const off = { code: 'events-off' as const, text: "roost's event log is off; the board updates every 2 s" };
    reader.follow.onEnd('log-off', [off]);
    expect(changes).toEqual([{ t: 'warn', warnings: [off] }]);
    const before = reader.reads;
    // One at once, then one every 2 s.
    await vi.advanceTimersByTimeAsync(STATUS_LOG_OFF_MS * 3);
    expect(reader.reads).toBe(before + 4);
  });

  it('the cursor left the log: starts again', async () => {
    reader.answers = [snapshot([recordedPane('%1')])];
    const s = started();
    await s.ready();
    reader.follow.onEnd('cursor-lost', []);
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.follows).toHaveLength(2);
  });
});

describe("roost's recorded reply, for a harness whose transcript the board does not read", () => {
  const opencodeDone = () => snapshot([recordedPane('%3', { harness: 'opencode', transcript: null })]);

  it('is read for the turn that ended, and a "record" source is used', async () => {
    reader.answers = [opencodeDone()];
    reader.log = { ok: true, lines: [event({ pane: '%3', to: 'done', turn: 2 })], cursor: 'c', skipped: 0, warnings: [] };
    reader.reply = (_pane, turn) => (turn === 2 ? { ok: true, reply: reply({ source: 'record' }) } : { ok: false, warnings: [] });
    const s = started();
    await s.ready();
    expect(reader.replyReads).toEqual([{ pane: 'p-ya1-z1f-w', turn: 2 }]);
    expect(s.snapshot({ session: null }).cards[0]!.reply?.text).toBe('Merged the fix.');
  });

  it('reads the recorded question for an asking pane whose transcript the board does not read', async () => {
    const pane = recordedPane('%3', { state: 'asking', harness: 'opencode', transcript: null });
    reader.answers = [snapshot([pane])];
    reader.reply = () => ({ ok: true, reply: reply({ state: 'asking', text: 'Which port should it use?' }) });
    const s = started();
    await s.ready();
    expect(reader.replyReads).toEqual([{ pane: 'p-ya1-z1f-w', turn: null }]);
    expect(s.snapshot({ session: null }).cards[0]).toMatchObject({
      column: 'waiting',
      chip: 'waiting',
      reason: 'Which port should it use?',
      reply: { text: 'Which port should it use?' },
    });
  });

  it('falls back to the newest reply when that turn is not recorded yet', async () => {
    reader.answers = [opencodeDone()];
    reader.log = { ok: true, lines: [event({ pane: '%3', to: 'done', turn: 3 })], cursor: 'c', skipped: 0, warnings: [] };
    reader.reply = (_pane, turn) => (turn === null ? { ok: true, reply: reply({}) } : { ok: false, warnings: [] });
    const s = started();
    await s.ready();
    expect(reader.replyReads.map((r) => r.turn)).toEqual([3, null]);
    expect(s.snapshot({ session: null }).cards[0]!.reply?.text).toBe('Merged the fix.');
  });

  it('is read once per finished turn, not at every status read', async () => {
    reader.answers = [opencodeDone()];
    reader.reply = () => ({ ok: true, reply: reply({}) });
    const s = started();
    await s.ready();
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 2);
    expect(reader.replyReads).toHaveLength(1);
    reader.follow.onLine(event({ pane: '%3', from: 'working', to: 'done', ts: Date.now() / 1000, turn: 3 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.replyReads).toHaveLength(2);
  });

  it('uses only a reply or record that is not stale; the screen is never a reply', () => {
    expect(usableReply(reply({ source: 'reply' }), 1)?.text).toBe('Merged the fix.');
    expect(usableReply(reply({ source: 'record' }), 1)?.text).toBe('Merged the fix.');
    expect(usableReply(reply({ source: 'screen' }), 1)).toBeNull();
    expect(usableReply(reply({ stale: true }), 1)).toBeNull();
  });

  it('runs the question test on the whole reply (row 11)', () => {
    const r = usableReply(reply({ text: 'I fixed it.\n\nShall I push?\n\n- yes\n- no' }), 1);
    expect(r?.question).toBe('Shall I push?');
    expect(usableReply(reply({ text: 'Shall I push?', final: false }), 1)?.question).toBeNull();
  });
});

describe('where a card\'s conversation is (issue #8)', () => {
  const DOCS = 'p-ya1-z1f-w';
  const API = 'p-0t0-ga4-c';

  it('an open pane: its transcript, and its stable ID for roost read', async () => {
    reader.answers = [snapshot([recordedPane('%1'), recordedPane('%3')])];
    const s = started();
    await s.ready();
    const t = s.target(DOCS);
    expect(t).toMatchObject({
      open: true,
      replyPane: DOCS,
      transcript: { harness: 'claude', path: recordedPane('%3').transcript },
    });
    expect(t?.card.key).toBe(DOCS);
    expect(s.target('p-zzz-zzz-z')).toBeNull();
  });

  it('a pane with no transcript the board reads has none', async () => {
    reader.answers = [snapshot([recordedPane('%3', { harness: 'opencode', command: 'opencode' })])];
    const s = started();
    await s.ready();
    expect(s.target(DOCS)).toMatchObject({ open: true, transcript: null });
  });

  it('a tmp key finds its pane after the pane gets its stable ID', async () => {
    reader.answers = [snapshot([recordedPane('%3', { roostId: null })]), snapshot([recordedPane('%3')])];
    const s = started();
    await s.ready();
    expect(s.target('tmp:%3')).toMatchObject({ open: true, replyPane: '%3' });
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 100);
    expect(s.snapshot({ session: null }).cards.map((c) => c.key)).toEqual([DOCS]);
    expect(s.target('tmp:%3')).toMatchObject({ open: true, replyPane: DOCS, card: { key: DOCS } });
  });

  it('a pane that closed still opens for a day, read by its %N', async () => {
    reader.answers = [snapshot([recordedPane('%1'), recordedPane('%3')])];
    const s = started();
    await s.ready();
    reader.answers = [snapshot([recordedPane('%1')])];
    reader.follow.onLine(event({ pane: '%3', event: 'closed', from: 'done', ts: Date.now() / 1000 }));
    expect(s.snapshot({ session: null }).cards.map((c) => c.key)).toEqual([API]);
    expect(s.target(DOCS)).toMatchObject({
      open: false,
      replyPane: '%3',
      transcript: { harness: 'claude', path: recordedPane('%3').transcript },
      card: { key: DOCS },
    });
    vi.setSystemTime(Date.now() + CLOSED_FOR_MS + 1000);
    reader.follow.onLine(event({ pane: '%1', from: 'working', to: 'done', ts: Date.now() / 1000 }));
    expect(s.target(DOCS)).toBeNull();
  });

  it.each(['close event', 'status read'])('a pane that died keeps its transcript with the %s first', async (first) => {
    reader.answers = [snapshot([recordedPane('%1'), recordedPane('%3')])];
    const s = started();
    await s.ready();
    reader.answers = [snapshot([recordedPane('%3')], { at: Date.now() + STATUS_EVERY_MS })];
    if (first === 'status read') {
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS);
      expect(s.snapshot({ session: null }).cards.map((c) => c.key)).toEqual([DOCS]);
    }
    reader.follow.onLine(event({ pane: '%1', event: 'closed', from: 'working', ts: Date.now() / 1000 }));
    expect(s.target(API)).toMatchObject({
      open: false,
      replyPane: '%1',
      transcript: { harness: 'claude', path: recordedPane('%1').transcript },
      card: { key: API, chip: 'failed' },
    });
  });

  it('after a tmux server restart, a closed pane\'s %N is not read: it may be another pane now', async () => {
    reader.answers = [snapshot([recordedPane('%1'), recordedPane('%3')])];
    const s = started();
    await s.ready();
    reader.follow.onLine(event({ pane: '%1', from: 'done', to: 'working', ts: Date.now() / 1000 }));
    reader.answers = [snapshot([recordedPane('%1')])];
    reader.follow.onLine(event({ pane: '%3', event: 'closed', from: 'done', ts: Date.now() / 1000 }));
    expect(s.target(DOCS)).toMatchObject({ open: false, replyPane: '%3' });
    // A line from a new server: the board builds its model again.
    reader.log = { ok: true, lines: [event({ pane: '%1', to: 'done', server: '1796199999-1' })], cursor: 'c-9', skipped: 0, warnings: [] };
    reader.follow.onLine(event({ pane: '%1', to: 'working', server: '1796199999-1' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(s.target(DOCS)).toMatchObject({ open: false, replyPane: null, transcript: { harness: 'claude' } });
  });

  it('a died card from the event log alone is read by the %N in its key', async () => {
    reader.answers = [snapshot([recordedPane('%3')])];
    reader.log = {
      ok: true,
      lines: [event({ pane: '%9', event: 'closed', from: 'working', ts: Date.now() / 1000 - 60 })],
      cursor: 'c',
      skipped: 0,
      warnings: [],
    };
    const s = started();
    await s.ready();
    const died = s.snapshot({ session: null }).cards.find((c) => c.key.startsWith('died:'));
    expect(died).toBeDefined();
    expect(s.target(died!.key)).toMatchObject({ open: false, replyPane: '%9', transcript: null });
  });
});

describe('read marks through the fleet feed', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'board-marks-'));
  let root: string;
  let marks: Store;
  beforeEach(() => {
    root = dir();
    marks = Store.open(root);
    reader.answers = [snapshot([recordedPane('%1')])];
  });
  afterEach(() => {
    marks.close();
    rmSync(root, { recursive: true, force: true });
  });

  function startFleet() {
    const fleet = source(marks);
    running.push(fleet);
    fleet.start();
    return fleet;
  }

  it('drops marks for a removed card or an expired browser and retains live marks on reopen', () => {
    const session = marks.createSession().id;
    marks.seen(session, 'one', 'first');
    marks.seen(session, 'two', 'second');
    marks.close();
    marks = Store.open(root);
    expect(marks.seen(session, 'one', 'changed')).toBe('first');
    marks.pruneMarks(new Set(['two']));
    expect(marks.seen(session, 'one', 'changed')).toBe('changed');
    expect(marks.seen(session, 'two', 'changed')).toBe('second');
    marks.forgetExpired(Date.now() + SESSION_IDLE_MS + 1);
    expect(marks.seen(session, 'two', 'changed')).toBe('changed');
  });

  it('refreshes once for a shared directory while only one live viewer has it in Done', async () => {
    const checkout = vi.spyOn(GitReader.prototype, 'checkout').mockResolvedValue({
      repo: 'local', github: null, branch: 'topic', ahead: 2, behind: 0, dirty: false, added: 0, removed: 0,
    });
    try {
      const fleet = startFleet();
      await fleet.ready();
      const viewer = { session: marks.createSession().id };
      const key = fleet.snapshot(viewer).cards[0]!.key;
      const off = fleet.subscribe(viewer, () => {});
      reader.follow.onLine(event({ pane: '%1', to: 'done', turn: 1, ts: 100, sessionId: 'one' }));
      await vi.advanceTimersByTimeAsync(0);
      reader.answers.push(snapshot([recordedPane('%1', { state: 'done', since: 100 })]));
      const other = { session: marks.createSession().id };
      const leave = fleet.subscribe(other, () => {});
      expect(fleet.snapshot(other).cards[0]?.column).toBe('idle');
      expect(fleet.snapshot(viewer).cards[0]).toMatchObject({ column: 'done', group: 'review', branch: 'topic' });
      expect(checkout).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(checkout).toHaveBeenCalledTimes(2);
      off();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(checkout).toHaveBeenCalledTimes(2);
      await fleet.reviewDetail(key);
      expect(checkout).toHaveBeenCalledTimes(3);
      leave();
    } finally {
      checkout.mockRestore();
    }
  });

  it('shares reads across two feeds, isolates visitors and never consumes a running turn', async () => {
    const fleet = startFleet();
    const session = marks.createSession().id;
    const a = new FeedStream(fleet, { session }, { model: 'm' });
    const b = new FeedStream(fleet, { session }, { model: 'm' });
    const first = JSON.parse((await a.next()).value!).cards[0];
    expect(first.unread).toBe(false);
    await b.next();
    const line = async (feed: FeedStream) => JSON.parse((await feed.next()).value!).card;
    const send = (to: string, turn: number | null, sessionId = 'one', ts = 100) =>
      reader.follow.onLine(event({ pane: '%1', to, turn, ts, sessionId }));
    send('done', 1);
    expect(await line(a)).toMatchObject({ unread: true, column: 'done', group: 'done' });
    expect((await line(b)).unread).toBe(true);
    const other = { session: marks.createSession().id };
    expect(fleet.snapshot(other).cards[0]).toMatchObject({ unread: false, column: 'idle' });
    send('working', 2);
    fleet.markRead(session, first.key);
    expect(await line(b)).toMatchObject({ unread: false, turn: 2 });
    send('done', 2);
    expect((await line(a)).unread).toBe(true);
    expect(fleet.snapshot(other).cards[0]?.unread).toBe(true);
    fleet.markRead(session, null);
    expect((await line(b)).unread).toBe(false);
    expect(fleet.snapshot(other).cards[0]?.unread).toBe(true);
    send('working', 1, 'two');
    expect((await line(a)).unread).toBe(false);
    send('blocked', 1, 'two');
    expect((await line(a)).unread).toBe(true);
    fleet.markRead(session, first.key);
    reader.follow.onLine(event({ pane: '%1', event: 'blocked_on', to: 'blocked', cursor: 'second', turn: 1, sessionId: 'two' }));
    expect((await line(b)).unread).toBe(true);
    send('idle', null, 'two', 200);
    fleet.markRead(session, null);
    send('error', null, 'two', 201);
    expect((await line(a)).unread).toBe(true);
    expect(marks.auditRows().at(-1)).toMatchObject({ verdict: 'read', session_id: session });
    a.close();
    b.close();
  });

  it('seeds the first cards after roost starts and keeps the baseline through another rebuild', async () => {
    reader.answers = [DOWN, snapshot([recordedPane('%3')])];
    const fleet = startFleet();
    await fleet.ready();
    const viewer = { session: marks.createSession().id };
    expect(fleet.snapshot(viewer).cards).toHaveLength(0);
    // The browser stays disconnected while roost starts, then the log restarts.
    await vi.advanceTimersByTimeAsync(STATUS_DOWN_MS);
    const lines = [1, 2].map(turn => event({ pane: '%3', to: 'done', turn }));
    for (const line of lines) reader.follow.onLine(line);
    reader.log = { ok: true, lines, cursor: 'after-two', skipped: 0, warnings: [] };
    reader.follow.onEnd('cursor-lost', []);
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.follows).toHaveLength(2);
    expect(fleet.snapshot(viewer).cards.map(c => c.unread)).toEqual([true]);
  });

  it.each(['empty', 'pruned'])('seeds later cards for a disconnected browser with an %s board', async (start) => {
    reader.answers = [
      snapshot(start === 'empty' ? [] : [recordedPane('%1')]),
      snapshot([]),
      snapshot([recordedPane('%3')]),
    ];
    const fleet = startFleet();
    await fleet.ready();
    const viewer = { session: marks.createSession().id };
    const newcomer = { session: marks.createSession().id };
    expect(fleet.snapshot(viewer).cards).toHaveLength(start === 'empty' ? 0 : 1);
    // No feed and no further snapshot until both turns finish.
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS);
    for (const turn of [1, 2]) {
      reader.follow.onLine(event({ pane: '%3', to: 'done', turn }));
    }
    expect(fleet.snapshot(viewer).cards.map(c => c.unread)).toEqual([true]);
    expect(fleet.snapshot(newcomer).cards.map(c => c.unread)).toEqual([false]);
  });

  it('seeds a later card, dismisses a crash per browser and rebuilds from a deleted store', async () => {
    reader.answers.push(snapshot([recordedPane('%1'), recordedPane('%3')]));
    const fleet = startFleet();
    await fleet.ready();
    const viewer = { session: marks.createSession().id };
    expect(fleet.snapshot(viewer).cards).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS);
    expect(fleet.snapshot(viewer).cards.map(c => c.unread)).toEqual([false, false]);
    reader.follow.onLine(event({ pane: '%1', event: 'closed', from: 'working', ts: Date.now() / 1000 }));
    const crash = fleet.snapshot(viewer).cards.find(c => c.group === 'ended')!;
    expect(crash.unread).toBe(true);
    fleet.markRead(viewer.session, crash.key);
    expect(fleet.snapshot(viewer).cards).toHaveLength(1);
    expect(fleet.snapshot({ session: marks.createSession().id }).cards.find(c => c.group === 'ended')?.unread).toBe(true);
    reader.follow.onLine(event({ pane: '%3', to: 'done', turn: 3 }));
    expect(fleet.snapshot(viewer).cards[0]?.unread).toBe(true);
    marks.close();
    rmSync(join(root, 'board.db'));
    marks = Store.open(root);
    const fresh = startFleet();
    await fresh.ready();
    expect(fresh.snapshot({ session: marks.createSession().id }).cards.map(c => c.unread)).toEqual([false, false]);
  });
});
