/**
 * The board's store: sessions, links, read marks, write ledger, pins and audit log.
 *
 * One `node:sqlite` file, `board.db`, under `ROOST_EXT_STATE` when roost
 * starts the board, or under `data/` in a checkout (plan section 4.3). It holds
 * only what nothing else records (AGENTS.md section 8). Deleting it loses no
 * agent and no conversation. Each browser needs a new link and starts with fresh marks.
 * It also loses pending replies, pins and the IDs that prevent replay.
 *
 * Secrets are stored as SHA-256 hashes. Cookies, link tokens and write keys
 * are each 32 random bytes, so the hashes cannot be reversed, and
 * a copy of this file opens no session. The audit log holds no cookie value,
 * no token and no request body.
 *
 * File modes are checked when the store opens: the directory 0700, the file
 * 0600, both owned by the user running the board. roost creates
 * ROOST_EXT_STATE with a plain `mkdir -p` (0755 under the usual umask), so a
 * directory or file that is too open but ours is tightened, and said so on
 * stderr; one that belongs to another user stops the board. This keeps other
 * users on the machine out. It cannot keep out a process of the same user,
 * which can read and write this file like any other: see gate.ts.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, statSync, type Stats } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../drive/ledger.js';

/** How long a one-time link works after it is printed. */
export const LINK_TTL_MS = 15 * 60 * 1000;

/**
 * A session nobody has used for this long is refused, and its cookie expires
 * in the browser after the same time.
 */
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

/** `last_seen_at` is written at most this often per session, not per request. */
const TOUCH_EVERY_MS = 60 * 1000;

/** The directory the store lives in. */
export function stateDir(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  return env.ROOST_EXT_STATE ? resolve(env.ROOST_EXT_STATE) : resolve(cwd, 'data');
}

/** 32 random bytes, as text that is safe in a cookie and a URL. */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export type AuditVerdict = 'refuse' | 'session' | 'link' | 'read';

export interface AuditRow {
  verdict: AuditVerdict;
  reason: string;
  peer?: string;
  host?: string;
  method?: string;
  /** The path only. The query string can hold a link token, so it never reaches the log. */
  path?: string;
  sessionId?: string;
}

export type SessionCheck = { ok: true; id: string; renew?: string } | { ok: false; reason: 'no-session' | 'unknown-session' | 'expired-session' };

export type Access = 'read' | 'write';
export type LinkCheck = { ok: true; access: Access } | { ok: false; reason: 'link-unknown' | 'link-used' | 'link-expired' };

/** Keeps a header value or a path from filling the audit log. */
function clip(value: string | undefined, max = 256): string | null {
  if (value === undefined) return null;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * Checks one path's owner and mode, tightening the mode when the path is
 * ours. `want` is the mode the path must have; any group or other bit is too
 * open.
 */
function checkPath(path: string, stats: Stats, want: number, what: string): void {
  const uid = process.getuid?.();
  if (uid !== undefined && stats.uid !== uid) {
    throw new Error(
      `boardwalk: the ${what} ${path} belongs to uid ${stats.uid}, not to the user running the board (${uid}). ` +
        'Another user could read the board\'s sessions. Move it aside and start again.',
    );
  }
  const mode = stats.mode & 0o777;
  if (mode & 0o077) {
    chmodSync(path, want);
    const after = statSync(path).mode & 0o777;
    if (after & 0o077) {
      throw new Error(`boardwalk: the ${what} ${path} is mode ${after.toString(8)} and could not be set to ${want.toString(8)}.`);
    }
    console.error(`boardwalk: the ${what} ${path} was mode ${mode.toString(8)}; set it to ${want.toString(8)}.`);
  }
}

export class Store {
  readonly ledger: Ledger;

  private constructor(private readonly db: DatabaseSync) {
    this.ledger = new Ledger(db);
  }

  /**
   * Opens (or creates) `board.db` in `dir`, after checking both modes. Throws
   * when either cannot be made safe, so the board does not start.
   */
  static open(dir: string): Store {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dirStats = statSync(dir);
    if (!dirStats.isDirectory()) throw new Error(`boardwalk: the state directory ${dir} is not a directory.`);
    checkPath(dir, dirStats, 0o700, 'state directory');

    const file = join(dir, 'board.db');
    try {
      // Created here, before SQLite sees it, so it is born 0600. SQLite would
      // create it under the umask, which usually means 0644. Its journal file
      // takes the database file's mode.
      closeSync(openSync(file, 'wx', 0o600));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    // lstat, not stat: a symlink in our own 0700 directory is not something
    // the board made, and following it could open a file somewhere else.
    const fileStats = lstatSync(file);
    if (!fileStats.isFile()) throw new Error(`boardwalk: the store ${file} is not a regular file.`);
    checkPath(file, fileStats, 0o600, 'store');

    const db = new DatabaseSync(file);
    db.exec(`
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS sessions (
        id           TEXT PRIMARY KEY,
        cookie_hash  TEXT NOT NULL UNIQUE,
        created_at   INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS seen (
        browser TEXT REFERENCES sessions(id) ON DELETE CASCADE,
        card TEXT NOT NULL,
        ended TEXT NOT NULL,
        seen_at INTEGER NOT NULL,
        PRIMARY KEY (browser, card)
      );
      CREATE INDEX IF NOT EXISTS seen_card ON seen(card);
      CREATE TABLE IF NOT EXISTS links (
        token_hash TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at    INTEGER
      );
      CREATE TABLE IF NOT EXISTS audit (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        at         INTEGER NOT NULL,
        verdict    TEXT NOT NULL,
        reason     TEXT NOT NULL,
        peer       TEXT,
        host       TEXT,
        method     TEXT,
        path       TEXT,
        session_id TEXT
      );
    `);
    // A visit outlives the last card on the board. Existing marks are
    // evidence of a visit when upgrading a store that predates this flag.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'board_loaded'").get()) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN board_loaded INTEGER NOT NULL DEFAULT 0;
        UPDATE sessions SET board_loaded = 1 WHERE id IN (SELECT browser FROM seen);
      `);
    }
    // Pre-upgrade sessions have no key. Outstanding links must never gain one.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'write_hash'").get()) {
      db.exec('ALTER TABLE sessions ADD COLUMN write_hash TEXT');
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('links') WHERE name = 'access'").get()) {
      db.exec("ALTER TABLE links ADD COLUMN access TEXT NOT NULL DEFAULT 'read'");
    }
    return new Store(db);
  }

  /** A new one-time link token. Only its hash is kept; the caller prints the token. */
  mintLink(now = Date.now(), access: Access = 'read'): { token: string; expiresAt: number } {
    const token = newSecret();
    const expiresAt = now + LINK_TTL_MS;
    this.db
      .prepare('INSERT INTO links (token_hash, created_at, expires_at, access) VALUES (?, ?, ?, ?)')
      .run(hashSecret(token), now, expiresAt, access);
    this.audit({ verdict: 'link', reason: 'link-printed' }, now);
    return { token, expiresAt };
  }

  /**
   * Uses a link token up. The UPDATE's own WHERE is the single-use check, so
   * two requests racing with one token cannot both succeed.
   */
  redeemLink(token: string, now = Date.now()): LinkCheck {
    const hash = hashSecret(token);
    const used = this.db
      .prepare('UPDATE links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING access')
      .get(now, hash, now);
    if (used) return { ok: true, access: used.access === 'write' ? 'write' : 'read' };
    const row = this.db.prepare('SELECT used_at FROM links WHERE token_hash = ?').get(hash) as
      | { used_at: number | null }
      | undefined;
    if (!row) return { ok: false, reason: 'link-unknown' };
    return { ok: false, reason: row.used_at === null ? 'link-expired' : 'link-used' };
  }

  /** A new browser session. Returns the cookie value, which is not kept. */
  createSession(now = Date.now(), access: Access = 'read') {
    const id = randomUUID();
    const cookie = newSecret();
    const key = access === 'write' ? newSecret() : undefined;
    this.db
      .prepare('INSERT INTO sessions (id, cookie_hash, created_at, last_seen_at, write_hash) VALUES (?, ?, ?, ?, ?)')
      .run(id, hashSecret(cookie), now, now, key ? hashSecret(key) : null);
    return { id, cookie, key };
  }

  hasSession(writes: boolean, now = Date.now()): boolean {
    return !!this.db.prepare(`
      SELECT 1 FROM sessions WHERE last_seen_at >= ? AND (? = 0 OR write_hash IS NOT NULL) LIMIT 1
    `).get(now - SESSION_IDLE_MS, Number(writes));
  }

  writers(now = Date.now()) {
    return this.db.prepare(`
      SELECT id, created_at FROM sessions WHERE write_hash IS NOT NULL AND last_seen_at >= ? ORDER BY created_at
    `).all(now - SESSION_IDLE_MS);
  }

  removeBrowser(id: string): boolean {
    return this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes === 1;
  }

  writeHash(id: string, now = Date.now()): string | undefined {
    const row = this.db.prepare('SELECT write_hash FROM sessions WHERE id = ? AND last_seen_at >= ?')
      .get(id, now - SESSION_IDLE_MS);
    return typeof row?.write_hash === 'string' ? row.write_hash : undefined;
  }

  /** The session one of the cookie values names, if any is live. */
  findSession(cookies: string[], now = Date.now()): SessionCheck {
    if (cookies.length === 0) return { ok: false, reason: 'no-session' };
    let expired = false;
    const lookup = this.db.prepare('SELECT id, last_seen_at FROM sessions WHERE cookie_hash = ?');
    for (const cookie of cookies) {
      const row = lookup.get(hashSecret(cookie)) as { id: string; last_seen_at: number } | undefined;
      if (!row) continue;
      if (now - row.last_seen_at > SESSION_IDLE_MS) {
        this.db.prepare('DELETE FROM seen WHERE browser = ?').run(row.id);
        expired = true;
        continue;
      }
      if (now - row.last_seen_at > TOUCH_EVERY_MS) {
        this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, row.id);
        return { ok: true, id: row.id, renew: cookie };
      }
      return { ok: true, id: row.id };
    }
    return { ok: false, reason: expired ? 'expired-session' : 'unknown-session' };
  }

  visitBoard(browser: string): void {
    this.db.prepare('UPDATE sessions SET board_loaded = 1 WHERE id = ? AND board_loaded = 0').run(browser);
  }

  /** Tabs may all be closed while the board is still following roost. A
   * new card starts at its first end for every returning browser, so a
   * second turn before reconnecting can still be unread.
   */
  seedCard(key: string, ended: string): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO seen (browser, card, ended, seen_at)
      SELECT id, ?, ?, ? FROM sessions WHERE board_loaded = 1 AND last_seen_at >= ?
    `).run(key, ended, Date.now(), Date.now() - SESSION_IDLE_MS);
  }

  /** Seed a first visit once, even when two tabs connect together. */
  seen(browser: string, key: string, ended: string): string {
    const row = this.db.prepare('SELECT ended FROM seen WHERE browser = ? AND card = ?').get(browser, key);
    if (row) return String(row.ended);
    this.db.prepare('INSERT OR IGNORE INTO seen SELECT id, ?, ?, ? FROM sessions WHERE id = ?')
      .run(key, ended, Date.now(), browser);
    return ended;
  }

  markRead(browser: string, marks: Map<string, string>, key: string | null): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const put = this.db.prepare('INSERT OR REPLACE INTO seen VALUES (?, ?, ?, ?)');
      const now = Date.now();
      for (const [card, ended] of marks) put.run(browser, card, ended, now);
      this.audit({
        verdict: 'read',
        reason: key === null ? 'mark-all' : 'open-card',
        sessionId: browser,
        method: 'POST',
        path: key ?? undefined,
      }, now);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  forgetCard(key: string): void {
    this.db.prepare('DELETE FROM seen WHERE card = ?').run(key);
  }

  forgetExpired(now = Date.now()): void {
    this.db.prepare('DELETE FROM seen WHERE browser IN (SELECT id FROM sessions WHERE last_seen_at < ?)')
      .run(now - SESSION_IDLE_MS);
  }

  pruneMarks(keys: Set<string>): void {
    this.forgetExpired();
    for (const row of this.db.prepare('SELECT DISTINCT card FROM seen').all()) {
      if (!keys.has(String(row.card))) this.forgetCard(String(row.card));
    }
  }

  audit(row: AuditRow, now = Date.now()): void {
    this.db
      .prepare(
        'INSERT INTO audit (at, verdict, reason, peer, host, method, path, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        now,
        row.verdict,
        row.reason,
        clip(row.peer),
        clip(row.host),
        clip(row.method, 16),
        clip(row.path),
        row.sessionId ?? null,
      );
  }

  /** The audit log, oldest first. For tests and for a later audit view. */
  auditRows(): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM audit ORDER BY id').all() as Array<Record<string, unknown>>;
  }

  close(): void {
    this.db.close();
  }
}
