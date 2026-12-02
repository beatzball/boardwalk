import type { Card } from '../../board/card.js';
import { EDGE_LIFETIME_MS, type GraphActivity, type GraphEdge, type GraphSnapshot } from '../../graph/data.js';
import type { CardSource, Viewer } from '../board/source.js';
import { fleetReader, type FleetReader, type Follow, type RoostEvent } from '../fleet/index.js';
import type { PaneLessFanout } from '../fleet/events.js';
import { readFanoutOwners, readTurnSender, type TurnAddress } from '../fleet/graph.js';

type Event = RoostEvent | PaneLessFanout;
type Turn = TurnAddress & {
  id: string;
  endedAt: number | null;
  sender?: string | null;
};

const RECENT = 20;
const READS_AT_ONCE = 4;
const RETRY_MS = 3_000;
const STABLE_PANE_ID = /^p-[a-z0-9]{3}-[a-z0-9]{3}-[a-z0-9]$/;
const STATE_TEXT: Record<string, string> = {
  working: 'started working', blocked: 'needs attention', done: 'finished a turn',
  idle: 'went idle', error: 'ended with an error', asking: 'asked a question',
};

function senderKey(label: string, cards: Card[], byPane: ReadonlyMap<string, Card>): string | null {
  const address = label.startsWith('pane:') ? label.slice(5) : label;
  if (/^%\d+$/.test(address)) return byPane.get(address)?.key ?? null;
  if (STABLE_PANE_ID.test(address)) {
    return cards.find((card) => card.pane?.roostId === address)?.key ?? null;
  }
  const exact = cards.filter((card) => card.name === label);
  return exact.length === 1 ? exact[0]!.key : null;
}

interface GraphReads {
  reader: Pick<FleetReader, 'readEventLog' | 'followEvents'>;
  readSender: typeof readTurnSender;
  readOwners: typeof readFanoutOwners;
}

/** One event reader and sender cache for the graph, independent of browser sessions. */
export class GraphSource {
  private readonly listeners = new Set<() => void>();
  private readonly end = new AbortController();
  private follow: Follow | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private unlisten: (() => void) | null = null;
  private boot: string | null = null;
  private cursor: string | null = null;
  private turns = new Map<string, Turn>();
  private activeTurns = new Map<string, string>();
  private recent: RoostEvent[] = [];
  private seen = new Map<string, number>();
  private fanouts = new Map<string, {
    workers: Map<string, { pane: string; sentAt: number; returnedAt: number | null }>;
    endedAt: number | null;
    seenAt: number;
  }>();
  private owners = new Map<string, string>();
  private ownerRequest = false;
  private ownersDirty = false;
  private pending = 0;
  private queued = false;
  private eventWarning: string | null = null;

  constructor(
    private readonly cards: CardSource,
    private readonly cardBoot: () => string | null,
    private readonly reads: GraphReads = { reader: fleetReader(), readSender: readTurnSender, readOwners: readFanoutOwners },
  ) {}

  async ready(): Promise<void> {
    await this.cards.ready();
    if (!this.unlisten && !this.end.signal.aborted) {
      this.unlisten = this.cards.subscribe({ session: null }, () => {
        // The board updates its pane targets after publishing the card changes.
        this.changed();
      });
      void this.open();
    }
  }

  stop(): void {
    this.end.abort();
    this.unlisten?.();
    this.follow?.stop();
    if (this.retry) clearTimeout(this.retry);
    this.listeners.clear();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(viewer: Viewer, now = Date.now()): GraphSnapshot {
    const { cards, warnings } = this.cards.snapshot(viewer);
    const snapshot: GraphSnapshot = {
      v: 1, at: now,
      nodes: cards.map((card) => ({
        key: card.key, name: card.name, session: card.pane?.session ?? 'Outside roost',
        chip: card.chip, reason: card.reason, harness: card.harness,
      })),
      edges: [], activity: [], warnings,
    };
    if (this.eventWarning) snapshot.warnings = [...warnings, { code: 'graph-events', text: this.eventWarning }];
    // The board and the graph have separate event follows. Wait for the
    // card model to catch up before a numeric ID can identify either end.
    if (this.boot === null || this.boot !== this.cardBoot()) return snapshot;
    const open = cards.filter((card) => card.pane && this.cards.target(card.key)?.open);
    const byPane = new Map(open.map((card) => [card.pane!.id, card]));
    const byKey = new Map(cards.map((card) => [card.key, card]));
    const latest = new Map<string, GraphEdge>();
    const edge = (id: string, pane: string, label: string, sentAt: number, returnedAt: number | null, kind: GraphEdge['kind']) => {
      const to = byPane.get(pane)?.key;
      if (!to || now - (returnedAt ?? sentAt) >= EDGE_LIFETIME_MS) return;
      const from = senderKey(label, open, byPane);
      const key = JSON.stringify([kind, from ?? label, to]);
      const entry = { id: key, from, label, to, sentAt, returnedAt, kind };
      if (sentAt >= (latest.get(key)?.sentAt ?? 0)) latest.set(key, entry);

      const name = from ? byKey.get(from)?.name ?? label : label;
      snapshot.activity.push({
        id: `${id}:send`, at: sentAt, node: to, text: kind === 'fanout' ? 'joined a fan-out' : 'received a prompt',
        detail: name,
      });
      if (returnedAt !== null) snapshot.activity.push({
        id: `${id}:return`, at: returnedAt, node: to, text: kind === 'fanout' ? 'finished fan-out work' : 'finished a turn',
        detail: name,
      });
    };

    for (const [id, fanout] of this.fanouts) {
      const owner = this.owners.get(id);
      if (!owner) continue;
      for (const [worker, job] of fanout.workers) {
        edge(`${id}:${worker}`, job.pane, owner, job.sentAt, job.returnedAt, 'fanout');
      }
      if (fanout.endedAt !== null && now - fanout.endedAt < EDGE_LIFETIME_MS) snapshot.activity.push({
        id: `${id}:finished`, at: fanout.endedAt, node: senderKey(owner, open, byPane), text: 'fan-out finished', detail: owner,
      });
    }
    // The manifest can give a bare stable ID while the worker's first
    // turn prefixes it with "pane:". Both records describe the same dispatch.
    const fanoutStartKey = (label: string, to: string) => {
      const address = label.slice(5);
      const owner = label.startsWith('pane:') && STABLE_PANE_ID.test(address) ? address : label;
      return JSON.stringify([owner, to]);
    };
    const fanoutStarts = new Set([...latest.values()].map(({ label, to }) => fanoutStartKey(label, to)));
    for (const turn of this.turns.values()) {
      const to = byPane.get(turn.pane)?.key;
      if (!turn.sender || !to || (turn.startedAt === null && turn.endedAt === null)) continue;
      if (turn.turn === 1 && fanoutStarts.has(fanoutStartKey(turn.sender, to))) continue;
      edge(turn.id, turn.pane, turn.sender, turn.startedAt ?? turn.endedAt!, turn.endedAt, 'send');
    }
    for (const e of this.recent) {
      const node = byPane.get(e.pane)?.key;
      const text = e.to && STATE_TEXT[e.to];
      if (node && text) snapshot.activity.push({ id: e.cursor, node, text, at: e.ts * 1000, detail: null });
    }
    snapshot.edges = [...latest.values()];
    snapshot.activity.sort((a, b) => b.at - a.at);
    const shown = new Set<string>();
    snapshot.activity = snapshot.activity.filter(({ node, at, text }) => {
      const key = JSON.stringify([node, at, text]);
      if (shown.has(key)) return false;
      shown.add(key);
      return true;
    });
    snapshot.activity.length = Math.min(snapshot.activity.length, RECENT);
    return snapshot;
  }

  private async open(): Promise<void> {
    const nullFanout: PaneLessFanout[] = [];
    const result = await this.reads.reader.readEventLog(this.cursor, (e) => nullFanout.push(e));
    if (this.end.signal.aborted) return;
    if (!result.ok) return this.disconnected(result.end);
    this.eventWarning = null;
    // Pane-less lines describe the fan-out itself. Their timestamps give
    // its lifecycle, independently of the order in which worker lines arrive.
    for (const e of [...nullFanout, ...result.lines]) this.accept(e);
    this.cursor = result.cursor;
    this.follow = this.reads.reader.followEvents({
      since: this.cursor,
      onLine: (e) => this.onLine(e),
      onFanout: (e) => this.onLine(e),
      onEnd: (why) => this.disconnected(why),
    });
    this.changed();
  }

  private disconnected(why: string): void {
    if (this.end.signal.aborted) return;
    this.follow = null;
    if (why === 'server-stopped' || why === 'no-server') this.reset(null);
    else if (why === 'cursor-lost' || why === 'bad-cursor') this.cursor = null;
    this.eventWarning = 'Graph activity is unavailable. Agent states still come from the board.';
    this.changed();
    const unavailable = why === 'log-off' || this.cards.snapshot({ session: null }).warnings.some((w) => w.code === 'roost-unset');
    if (!unavailable) this.retry = setTimeout(() => void this.open(), RETRY_MS);
  }

  private reset(boot: string | null): void {
    this.boot = boot;
    this.cursor = null;
    this.turns.clear();
    this.activeTurns.clear();
    this.recent.length = 0;
    this.seen.clear();
    this.fanouts.clear();
    this.owners.clear();
    this.ownersDirty = false;
  }

  private onLine(e: Event): void {
    this.accept(e);
    this.cursor = e.cursor;
    this.changed();
  }

  private accept(e: Event): void {
    if (e.server !== this.boot) this.reset(e.server);
    const at = e.ts * 1000;
    if (Date.now() - at >= EDGE_LIFETIME_MS || this.seen.has(e.cursor)) return;
    this.seen.set(e.cursor, at);
    if (e.event.startsWith('fanout-')) {
      this.fanout(e);
      return;
    }
    if (e.pane === null) return;
    if (e.event === 'closed') this.activeTurns.delete(e.pane);
    if (e.event !== 'state') return;
    this.recent = [...this.recent.slice(1 - RECENT), e];
    if (!e.turn || e.turn < 1) return;
    const key = `${e.pane}:${e.turn}`;
    const current = this.turns.get(key);
    const begins = e.to === 'working' && e.from !== 'working' && e.from !== 'blocked';
    const ends = ['done', 'idle', 'error', 'asking'].includes(e.to ?? '') ||
      (e.to === null && e.from === 'working');
    if (begins) {
      this.turns.set(key, { id: e.cursor, server: e.server, pane: e.pane, turn: e.turn, startedAt: at, endedAt: null });
      this.activeTurns.set(e.pane, key);
    } else if (ends && (e.from === 'working' || e.from === 'blocked')) {
      const active = this.turns.get(this.activeTurns.get(e.pane) ?? '');
      this.activeTurns.delete(e.pane);
      // If a separate call recorded the reply, roost's state event can
      // name N+1. The working transition still names the turn that ended.
      const ending = active && (active.turn === e.turn || active.turn + 1 === e.turn) ? active : current;
      if (ending) ending.endedAt ??= at;
      else this.turns.set(key, { id: e.cursor, server: e.server, pane: e.pane, turn: e.turn, startedAt: null, endedAt: at });
    }
  }

  private fanout(e: Event): void {
    const [id, worker] = e.reason.split(' ', 2);
    if (!id || !/^f-[a-z0-9]{3}-[a-z0-9]{3}$/.test(id)) return;
    const at = e.ts * 1000;
    let fanout = this.fanouts.get(id);
    if (!fanout) {
      fanout = { workers: new Map(), endedAt: null, seenAt: at };
      this.fanouts.set(id, fanout);
      this.ownersDirty = true;
    }
    fanout.seenAt = Math.max(fanout.seenAt, at);
    if (e.event === 'fanout-finish') fanout.endedAt = at;
    if (!worker) return;
    if (e.event === 'fanout-add' && e.pane && !fanout.workers.has(worker)) {
      fanout.workers.set(worker, { pane: e.pane, sentAt: at, returnedAt: null });
    }
    const job = fanout.workers.get(worker);
    if (job && e.event === 'fanout-done') job.returnedAt = at;
  }

  private changed(): void {
    if (this.queued || this.end.signal.aborted) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.end.signal.aborted) return;
      this.refresh();
      for (const listener of this.listeners) listener();
    });
  }

  private refresh(): void {
    const cutoff = Date.now() - EDGE_LIFETIME_MS;
    for (const [cursor, at] of this.seen) if (at < cutoff) this.seen.delete(cursor);
    const running = new Set(this.cards.snapshot({ session: null }).cards
      .filter((card) => card.pane && card.turn && ['working', 'background', 'needs-you'].includes(card.chip))
      .map((card) => `${card.pane!.id}:${card.turn}`));
    for (const [key, turn] of this.turns) {
      if ((turn.endedAt ?? turn.startedAt ?? 0) >= cutoff || running.has(key)) continue;
      this.turns.delete(key);
      if (this.activeTurns.get(turn.pane) === key) this.activeTurns.delete(turn.pane);
    }
    for (const [id, job] of this.fanouts) {
      for (const [worker, entry] of job.workers) {
        if ((entry.returnedAt ?? entry.sentAt) < cutoff) job.workers.delete(worker);
      }
      if (!job.workers.size && job.seenAt < cutoff) this.fanouts.delete(id);
    }
    if (this.ownersDirty && !this.ownerRequest) {
      this.ownersDirty = false;
      this.ownerRequest = true;
      const boot = this.boot;
      void this.reads.readOwners().then((owners) => {
        if (this.boot === boot && owners) this.owners = owners;
        if (this.boot === boot && !owners) this.eventWarning = 'The graph could not read fan-out owners.';
      }).finally(() => {
        this.ownerRequest = false;
        this.changed();
      });
    }
    if (this.boot !== this.cardBoot()) return;
    // New turns outrank history when the log is first opened. Reserving each
    // entry before awaiting keeps every browser and replay on one lookup.
    const turns = [...this.turns.values()].reverse();
    for (const turn of turns) {
      if (this.pending >= READS_AT_ONCE) break;
      if (turn.sender !== undefined) continue;
      turn.sender = null;
      this.pending++;
      void this.reads.readSender(turn, this.end.signal).then((sender) => {
        turn.sender = sender;
      }).finally(() => {
        this.pending--;
        this.changed();
      });
    }
  }
}

let graph: GraphSource | null = null;

export function setGraphSource(source: GraphSource): void {
  graph = source;
}

export function graphSource(): GraphSource {
  if (!graph) throw new Error('The fleet graph source has not started');
  return graph;
}
