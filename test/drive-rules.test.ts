import { expect, it } from 'vitest';
import { allowed } from '../server/drive/rules.js';
import { card } from './lib/cards.js';
import { facts } from './lib/fleet-facts.js';

const session = '00000000-0000-4000-8000-000000000001';
const target = card({ session, harness: 'claude' });
const agent = { harness: 'claude', sessionId: session, shell: false };

it.each(['done', 'idle', 'asking', 'working', 'blocked', 'error', null])('checks the foreground for %s', (state) => {
  const f = facts(agent, { state, turn: 1, background: null, dialog: null });
  const can = allowed(target, f, true, 0, true);
  expect(can.reply === null).toBe(state !== 'working' && state !== 'blocked');
  expect(can.close === null).toBe(['done', 'idle', 'asking'].includes(state!));
  expect(can.queue === null).toBe(state === 'working' || state === 'blocked');
  expect(can.stop === null).toBe(state === 'working');
  expect(can.sendNow === null).toBe(state === 'working');
  expect(can.rename).toBeTruthy();
  expect(allowed(target, f, true, 0, true, false, true).rename === null).toBe(['done', 'idle'].includes(state!));
  expect(can.fork).toBeNull();
  expect(can.pin).toBeNull();
  expect(Object.values(allowed(target, f, false, 0, true))).not.toContain(null);
  expect(Object.values(allowed({ ...target, origin: 'outside' }, f, true, 0, true))).not.toContain(null);
  f.pane.shell = true;
  f.pane.agentAlive = false;
  f.pane.agentsAlive = [];
  const gone = allowed(target, f, true, 0, true);
  expect(gone.reply).toBeTruthy();
  expect(gone.close).toBeTruthy();
  expect(gone.stop).toBeTruthy();
  expect(gone.fork).toBeNull();
});

it('uses the unpinned row and requires a turn and a stable target', () => {
  const f = facts(agent, { state: 'working', turn: 3, background: null });
  expect(allowed({ ...target, pinned: true }, f, true, 0).stop).toBeNull();
  f.turn = null;
  expect(allowed(target, f, true, 0).stop).toBeTruthy();
  f.state = null;
  expect(allowed(target, f, true, 0, true, true).reply).toBeTruthy();
  f.pane.harness = null;
  expect(allowed(target, f, true, 0).reply).toBeTruthy();
  expect(allowed({ ...target, pane: null }, f, true, 0).pin).toBeTruthy();
  expect(allowed({ ...target, session: 'wrong' }, f, true, 0, true).fork).toBeTruthy();
  expect(allowed(target, f, true, 0, false).fork).toBeTruthy();
});

it.each(['permission', 'question', 'other'])('only allows whole supported dialogs (%s)', (kind) => {
  const f = facts(agent, { state: 'blocked', dialog: null });
  const dialog = { kind, fingerprint: 'same', openedAt: 1, answerable: true, why: null };
  const can = allowed({ ...target, dialog }, f, true, 0);
  expect(can.approve === null).toBe(kind === 'permission');
  expect(can.option === null).toBe(kind === 'question');
  expect(can.deny === null).toBe(kind !== 'other');
  dialog.answerable = false;
  expect(allowed({ ...target, dialog }, f, true, 0).deny).toBeTruthy();
});
