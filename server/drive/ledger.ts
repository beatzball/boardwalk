import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Action, Card } from '../../board/card.js';

export interface Write {
  id: string;
  action: Action;
  pane: string;
  session: string | null;
  text?: string;
  fingerprint?: string;
  option?: number;
  turn?: number;
  afterTurn?: number;
}

export interface Result {
  state: 'done' | 'failed' | 'unsure';
  reason: string;
  exit?: number | null;
  delivery?: 'none' | 'sent' | 'maybe' | null;
  turn?: number | null;
  madePane?: string | null;
}

export interface Row {
  id: string;
  digest: string;
  action: Action;
  pane: string;
  state: Result['state'] | 'running' | 'queued';
  child: string | null;
  text: string | null;
  reason: string;
  at: number;
  turn: number | null;
  session_id: string;
  agent_session: string | null;
  after_turn: number | null;
  fingerprint: string | null;
  exit: number | null;
  delivery: Result['delivery'];
  made_pane: string | null;
}

// Unix argv cannot contain a NUL. Check bytes before even the launch shell.
export function validText(text: string | undefined): boolean {
  return !!text && !text.includes('\0') && Buffer.byteLength(text) <= 65536;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export class Ledger {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL, session_id TEXT NOT NULL, at INTEGER NOT NULL,
        action TEXT NOT NULL, card TEXT NOT NULL, pane TEXT NOT NULL, agent_session TEXT,
        after_turn INTEGER, fingerprint TEXT, child TEXT, made_pane TEXT, state TEXT NOT NULL,
        exit INTEGER, delivery TEXT, reason TEXT NOT NULL, turn INTEGER, text TEXT, dismissed INTEGER,
        UNIQUE(pane,agent_session,after_turn)
      );
      CREATE INDEX IF NOT EXISTS pane_history ON ledger(pane,at);
      CREATE UNIQUE INDEX IF NOT EXISTS one_answer ON ledger(pane,fingerprint)
        WHERE fingerprint IS NOT NULL AND state <> 'failed';
      CREATE TABLE IF NOT EXISTS pins (pane TEXT PRIMARY KEY);
    `);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('audit') WHERE name='write_id'").get()) {
      db.exec(`
        ALTER TABLE audit ADD COLUMN write_id TEXT;
        ALTER TABLE audit ADD COLUMN action TEXT;
        ALTER TABLE audit ADD COLUMN pane TEXT;
        ALTER TABLE audit ADD COLUMN digest TEXT;
        CREATE UNIQUE INDEX audit_write ON audit(write_id);
      `);
    }
  }

  row(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM ledger WHERE id=?').get(id) as unknown as Row | undefined;
  }

  running(): Row[] {
    return this.db
      .prepare("SELECT * FROM ledger WHERE state='running' OR child IS NOT NULL ORDER BY rowid")
      .all() as unknown as Row[];
  }

  // Reserve the ID and fingerprint in the same transaction as the audit entry.
  take(w: Write, session: string, check: () => void): Row | undefined {
    const digest = hash(JSON.stringify(Object.entries(w).sort(([a], [b]) => a.localeCompare(b))));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.row(w.id);
      if (prior) {
        if (prior.digest !== digest) throw new Error('Write ID already used');
        return prior;
      }
      check();
      const at = Date.now();
      const state = w.action === 'queue' && validText(w.text) ? 'queued' : 'running';
      this.db
        .prepare(
          `INSERT INTO ledger
        (id,digest,session_id,at,action,card,pane,agent_session,after_turn,fingerprint,state,reason,text)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          w.id,
          digest,
          session,
          at,
          w.action,
          w.pane,
          w.pane,
          w.session,
          w.afterTurn ?? null,
          w.fingerprint ?? null,
          state,
          '',
          w.text ?? null,
        );
      this.db
        .prepare(
          `INSERT INTO audit(at,verdict,reason,session_id,write_id,action,pane,digest)
        VALUES (?,'write',?,?,?,?,?,?)`,
        )
        .run(at, state, session, w.id, w.action, w.pane, hash(w.text ?? w.fingerprint ?? ''));
      this.db.exec('COMMIT');
      return undefined;
    } finally {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    }
  }

  record(id: string, child: string): void {
    if (
      !this.db.prepare("UPDATE ledger SET child=? WHERE id=? AND state='running' AND child IS NULL").run(child, id)
        .changes
    ) {
      throw new Error('Write no longer running');
    }
  }

  // Keep the process record through another restart if an unidentified
  // group outlives the bounded startup wait.
  finish(id: string, r: Result, keepChild = false): Row {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE ledger SET state=?,reason=?,exit=?,delivery=?,turn=?,made_pane=?,
        child=CASE WHEN ? THEN child END,text=CASE WHEN ?='done' THEN NULL ELSE text END WHERE id=? AND (state='running' OR (state='unsure' AND child IS NOT NULL))`,
        )
        .run(
          r.state,
          r.reason,
          r.exit ?? null,
          r.delivery ?? null,
          r.turn ?? null,
          r.madePane ?? null,
          Number(keepChild),
          r.state,
          id,
        );
      this.db.prepare('UPDATE audit SET reason=? WHERE write_id=?').run(r.state, id);
      this.db.exec('COMMIT');
      return this.row(id)!;
    } finally {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    }
  }

  starting(pane: string, firstSeen: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM ledger WHERE action='fork' AND
      (made_pane=? OR (at <= ? AND (state IN ('running','unsure') OR (state='done' AND made_pane IS NULL))))`,
      )
      .get(pane, firstSeen);
  }

  dismiss(id: string): void {
    this.db
      .prepare("UPDATE ledger SET dismissed=?,text=NULL WHERE id=? AND state IN ('failed','unsure')")
      .run(Date.now(), id);
  }

  pin(pane: string, pinned: boolean): void {
    this.db.prepare(pinned ? 'INSERT OR IGNORE INTO pins VALUES (?)' : 'DELETE FROM pins WHERE pane=?').run(pane);
  }

  private readonly retiring = new Set<string>();

  retiringPane(pane: string, blocked: boolean): void {
    if (blocked) this.retiring.add(pane);
    else this.retiring.delete(pane);
  }

  blocked(pane: string): boolean {
    return this.retiring.has(pane);
  }

  // An answer reserves the fingerprint at admission. Only its own launch
  // check can ignore that reservation. Finished answers always count.
  decorate(card: Card, own?: string): void {
    const pane = card.key;
    card.pinned = !!this.db.prepare('SELECT 1 FROM pins WHERE pane=?').get(pane);
    card.queue.held = null;
    card.queue.count = Number(
      this.db.prepare("SELECT count(*) AS n FROM ledger WHERE pane=? AND state='queued'").get(pane)?.n,
    );
    if (card.queue.count) {
      const head = this.db
        .prepare("SELECT agent_session FROM ledger WHERE pane=? AND state='queued' ORDER BY rowid LIMIT 1")
        .get(pane);
      if (head?.agent_session !== card.session) card.queue.held = 'The conversation changed';
    }
    const pending = this.db
      .prepare("SELECT at,child FROM ledger WHERE pane=? AND state='running' ORDER BY rowid LIMIT 1")
      .get(pane);
    if (this.blocked(pane)) card.reason = 'Waiting for the previous write process to exit';
    else if (pending && Date.now() - Number(pending.at) >= 2000) {
      card.reason = pending.child ? 'Waiting for roost' : 'Waiting for an earlier write';
    }
    const row = this.db
      .prepare(
        `SELECT id,action,state,reason,at FROM ledger WHERE pane=? AND dismissed IS NULL
      AND state IN ('failed','unsure') ORDER BY rowid DESC LIMIT 1`,
      )
      .get(pane);
    card.problem = (row as Card['problem']) ?? null;
    const recent = this.db
      .prepare(
        `SELECT at FROM ledger WHERE pane=? AND action IN ('reply','sendNow')
      AND state='done' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(pane);
    if (recent && (card.since === null || Number(recent.at) > card.since * 1000)) card.since = Number(recent.at) / 1000;
    if (
      card.dialog?.fingerprint &&
      this.db
        .prepare(
          `SELECT 1 FROM ledger WHERE pane=? AND fingerprint=?
      AND state <> 'failed' AND (state <> 'running' OR id IS NOT ?)`,
        )
        .get(pane, card.dialog.fingerprint, own ?? null)
    ) {
      card.dialog.answerable = false;
      card.dialog.why = 'Already answered or in progress';
    }
  }
}
