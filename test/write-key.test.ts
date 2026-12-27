import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { Store, SESSION_IDLE_MS } from '../server/gate/store.js';
import { canWrite } from '../server/gate/write.js';
import { printLink } from '../server/gate/gate.js';

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'write-key-'));
  store = Store.open(dir);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

it('upgrades old links and sessions to read in place', () => {
  const old = store.createSession();
  const link = store.mintLink();
  store.close();
  const db = new DatabaseSync(join(dir, 'board.db'));
  db.exec('ALTER TABLE sessions DROP COLUMN write_hash; ALTER TABLE links DROP COLUMN access');
  db.close();
  store = Store.open(dir);
  expect(store.findSession([old.cookie])).toMatchObject({ id: old.id });
  expect(store.redeemLink(link.token)).toEqual({ ok: true, access: 'read' });
  expect(store.writers()).toEqual([]);
});

it('prints only for a missing right, an expired browser or an explicit request', () => {
  const lines: string[] = [];
  const start = (writes: boolean, force = false) => {
    lines.length = 0;
    printLink(store, 7420, writes, force, line => lines.push(line));
    return lines.join(' ').includes('?token=');
  };
  expect(start(false)).toBe(true);
  store.createSession();
  expect(start(false)).toBe(false);
  expect(start(true)).toBe(true);
  store.createSession(Date.now() - SESSION_IDLE_MS - 1, 'write');
  expect(start(true)).toBe(true);
  store.createSession(Date.now(), 'write');
  expect(start(true)).toBe(false);
  expect(start(true, true)).toBe(true);
});

it('binds keys to live sessions and fails closed on removal, expiry or store failure', () => {
  const a = store.createSession(Date.now(), 'write');
  const b = store.createSession(Date.now(), 'write');
  const read = store.createSession();
  expect(store.writers().map(row => row.id)).toEqual([a.id, b.id]);
  expect(canWrite(store, true, a.id, a.key)).toBe(true);
  expect(canWrite(store, false, a.id, a.key)).toBe(false);
  expect(canWrite(store, true, a.id, b.key)).toBe(false);
  expect(canWrite(store, true, read.id, a.key)).toBe(false);
  expect(canWrite(store, true, a.id, undefined)).toBe(false);
  expect(canWrite(store, true, undefined, a.key)).toBe(false);
  expect(store.removeBrowser(a.id)).toBe(true);
  expect(store.removeBrowser(a.id)).toBe(false);
  expect(store.findSession([a.cookie]).ok).toBe(false);
  expect(canWrite(store, true, a.id, a.key)).toBe(false);
  const expired = store.createSession(Date.now() - SESSION_IDLE_MS - 1, 'write');
  expect(canWrite(store, true, expired.id, expired.key)).toBe(false);
  store.close();
  expect(canWrite(store, true, b.id, b.key)).toBe(false);
  store = Store.open(dir);
});
