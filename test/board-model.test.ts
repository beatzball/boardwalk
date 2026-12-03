/**
 * The model of the fleet (card spec, section 9): each rule under "Applying an
 * event line", the event log read at start, and a pane a status read no
 * longer lists. Over the recorded status document and event lines.
 */
import { describe, expect, it } from 'vitest';
import type { Card } from '../board/card.js';
import { DIED_FOR_MS, FleetModel, MISSING_FOR_MS } from '../server/board/model.js';
import { event, options, recordedEvents, recordedPane, recordedPanes, snapshot, summaryOf } from './lib/fleet-facts.js';

const NOW = 1_796_183_200_000;
const HOME = '/tmp/bw-0123456789ab-Fixture';

const byKey = (cards: Card[]) => Object.fromEntries(cards.map((c) => [c.key, c]));

function modelOf(...ids: string[]): FleetModel {
  const model = new FleetModel(HOME);
  model.applySnapshot(snapshot(ids.map((id) => recordedPane(id))));
  return model;
}

const only = (model: FleetModel) => {
  const cards = model.cards(NOW);
  expect(cards).toHaveLength(1);
  return cards[0]!;
};

describe('a status read', () => {
  it('makes one card per card pane of the recorded document, in ATTENTION, WORKING and DONE as their badges say', () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot(recordedPanes().filter((p) => p.id !== '%0')));
    const cards = byKey(model.cards(NOW));
    expect(cards['p-0t0-ga4-c']).toMatchObject({ column: 'working', name: 'api' });
    expect(cards['p-ves-m71-0']).toMatchObject({ column: 'attention', chip: 'needs-you' });
    expect(cards['p-ya1-z1f-w']).toMatchObject({ column: 'done' });
    expect(cards['p-4h0-jxr-r']).toMatchObject({ column: 'attention', chip: 'failed' });
  });

  it('removes a pane it no longer lists, with no died card (step 5)', () => {
    const model = modelOf('%1', '%3');
    model.applySnapshot(snapshot([recordedPane('%3')]));
    expect(model.cards(NOW).map((c) => c.key)).toEqual(['p-ya1-z1f-w']);
  });

  it('keeps the last good panes when a read fails', () => {
    const model = modelOf('%1');
    model.applySnapshot(snapshot([], { ok: false }));
    expect(model.cards(NOW).map((c) => c.key)).toEqual(['p-0t0-ga4-c']);
  });

  it('keys a pane with no stable ID on tmp:<%N>, then on its ID once roost gives one', () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([recordedPane('%1', { roostId: null })]));
    expect(only(model).key).toBe('tmp:%1');
    model.applyEvent(event({ pane: '%1', from: 'working', to: 'done', turn: 4 }), NOW);
    model.applySnapshot(snapshot([recordedPane('%1', { state: 'done' })], { startedAt: NOW + 1 }));
    expect(only(model)).toMatchObject({ key: 'p-0t0-ga4-c', turn: 4 });
  });

  it('counts the status reads in a row that find a shell in a working pane (row 2)', () => {
    const shell = recordedPane('%6');
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([shell]));
    expect(only(model).chip).toBe('working');
    model.applySnapshot(snapshot([shell]));
    expect(only(model)).toMatchObject({ chip: 'failed', reason: 'died: the agent left and a shell has the pane' });
  });

  it('counts only the reads that find no harness under the shell, and starts again at one that does (#93)', () => {
    const gone = recordedPane('%6', { agentsAlive: [] });
    const alive = recordedPane('%6', { agentsAlive: ['claude'] });
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([alive]));
    model.applySnapshot(snapshot([alive]));
    model.applySnapshot(snapshot([alive]));
    expect(only(model).chip).toBe('working');
    model.applySnapshot(snapshot([gone]));
    expect(only(model).chip).toBe('working');
    model.applySnapshot(snapshot([alive]));
    model.applySnapshot(snapshot([gone]));
    expect(only(model).chip).toBe('working');
    model.applySnapshot(snapshot([gone]));
    expect(only(model)).toMatchObject({ chip: 'failed', reason: 'died: the agent left and a shell has the pane' });
  });

  it.each([
    { evidence: 'a live harness', agentsAlive: ['claude'], expected: { column: 'working', chip: 'working' } },
    { evidence: 'no live harness', agentsAlive: [], expected: { column: 'attention', chip: 'failed' } },
    { evidence: 'an unavailable process tree', agentsAlive: null, expected: { column: 'attention', chip: 'failed' } },
  ])('handles agent_alive false with $evidence over two reads', ({ agentsAlive, expected }) => {
    const gone = recordedPanes('status-agent-alive.json').find((p) => p.windowName === 'agent-gone')!;
    expect(gone).toMatchObject({ shell: true, agentAlive: false });
    const pane = { ...gone, agentsAlive };
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([pane]));
    expect(only(model)).toMatchObject({ column: 'working', chip: 'working' });
    model.applySnapshot(snapshot([pane]));
    expect(only(model)).toMatchObject(expected);
  });
});

describe('applying an event line (section 9)', () => {
  it('state: sets state, since and turn', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', from: 'working', to: 'done', ts: 1_796_183_150, turn: 3 }), NOW);
    expect(only(model)).toMatchObject({ column: 'done', since: 1_796_183_150, turn: 3 });
  });

  it('keeps the reason when the line goes to blocked or error', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', from: 'working', to: 'error', reason: 'Claude Code stopped: overloaded' }), NOW);
    expect(only(model)).toMatchObject({ chip: 'failed', reason: 'Claude Code stopped: overloaded' });
  });

  it('to blocked: the dialog is not read yet, so it is never shown as answered', () => {
    const answered = { at: 1, action: 'approve', option: null, by: 'program' };
    const was = recordedPane('%2');
    const model = new FleetModel(HOME);
    // The last status read saw a dialog that `roost answer` answered (row 8).
    model.applySnapshot(snapshot([{ ...was, dialog: { ...was.dialog!, answered } }]));
    expect(only(model).column).toBe('working');
    // A new dialog opens on the same pane.
    model.applyEvent(event({ pane: '%2', event: 'blocked_on', from: 'blocked', to: 'blocked', reason: 'Bash: npm publish' }), NOW);
    expect(only(model)).toMatchObject({ column: 'attention', chip: 'needs-you', reason: 'Bash: npm publish' });
  });

  it("blocked_on: the line's reason beats the pane option the status read saw before it", () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([recordedPane('%2', { options: options({ blockedOn: 'Bash: ls' }) })]));
    expect(only(model).reason).toBe('Bash: ls');
    model.applyEvent(event({ pane: '%2', event: 'blocked_on', from: 'blocked', to: 'blocked', reason: 'Bash: rm -rf /' }), NOW);
    expect(only(model).reason).toBe('Bash: rm -rf /');
  });

  it('from blocked to anything else: the dialog is cleared', () => {
    const model = modelOf('%2');
    model.applyEvent(event({ pane: '%2', from: 'blocked', to: 'working' }), NOW);
    expect(only(model)).toMatchObject({ column: 'working', chip: 'working' });
  });

  it('to anything but working: the held value is cleared', () => {
    const model = modelOf('%4');
    expect(only(model).chip).toBe('background');
    model.applyEvent(event({ pane: '%4', from: 'working', to: 'done' }), NOW);
    expect(only(model)).toMatchObject({ chip: 'done', background: null });
  });

  it('a legacy close without a reason keeps a died card from blocked', () => {
    const model = modelOf('%1', '%2', '%3');
    model.applyEvent(event({ pane: '%2', event: 'closed', from: 'blocked', to: null }), NOW);
    model.applyEvent(event({ pane: '%3', event: 'closed', from: 'done', to: null }), NOW);
    const cards = byKey(model.cards(NOW));
    expect(cards['p-ves-m71-0']).toMatchObject({
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was blocked (roost did not report a close reason)',
    });
    expect(cards['p-ya1-z1f-w']).toBeUndefined();
  });

  it('a status read that started before the line arrived does not overwrite its state and since', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', from: 'working', to: 'done', ts: 1_796_183_150 }), NOW);
    model.applySnapshot(snapshot([recordedPane('%1')], { startedAt: NOW - 1 }));
    expect(only(model)).toMatchObject({ column: 'done', since: 1_796_183_150 });
    // One that started after it does.
    model.applySnapshot(snapshot([recordedPane('%1')], { startedAt: NOW + 1 }));
    expect(only(model)).toMatchObject({ column: 'working', since: 1_796_183_071 });
  });

  it('a second closed line for the same pane changes nothing: one died card, with its name (#78)', () => {
    const model = modelOf('%1');
    const closed = event({ pane: '%1', event: 'closed', from: 'working', to: null, ts: NOW / 1000 });
    model.applyEvent(closed, NOW);
    const once = model.cards(NOW);
    expect(once).toHaveLength(1);
    expect(model.applyEvent(closed, NOW + 1000)).toEqual({ unknownPane: false, newServer: false });
    expect(model.cards(NOW + 1000)).toEqual(once);
  });

  it('a status read that started before a closed line does not bring the pane back', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', event: 'closed', from: 'done', to: null }), NOW);
    model.applySnapshot(snapshot([recordedPane('%1')], { startedAt: NOW - 1 }));
    expect(model.cards(NOW)).toEqual([]);
  });

  it('keeps the pane\'s card identity when status sees it gone before the closed line (#127)', () => {
    const model = modelOf('%2');
    const live = only(model);
    model.applySnapshot(snapshot([], { startedAt: NOW, at: NOW }));
    expect(model.cards(NOW)).toEqual([]);

    const closed = event({ pane: '%2', event: 'closed', from: 'blocked', reason: 'exited', ts: NOW / 1000 });
    model.applyEvent(closed, NOW + 1_000);
    expect(only(model)).toMatchObject({
      key: live.key,
      name: live.name,
      pane: live.pane,
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was blocked (the pane program exited)',
    });
  });

  it('uses only the close line once the missing pane identity expires', () => {
    const model = modelOf('%2');
    model.applySnapshot(snapshot([], { startedAt: NOW, at: NOW }));
    const closed = event({ pane: '%2', event: 'closed', from: 'blocked', reason: 'exited', ts: NOW / 1000 });
    const late = NOW + MISSING_FOR_MS;
    model.applyEvent(closed, late);
    expect(model.cards(late)).toMatchObject([{ key: `died:${closed.server}:%2`, group: 'ended', chip: 'failed' }]);
  });

  it('asks for a status read on a line for a pane it does not know', () => {
    const model = modelOf('%1');
    expect(model.applyEvent(event({ pane: '%42', to: 'working' }), NOW)).toEqual({ unknownPane: true, newServer: false });
  });

  it('says to start again when the line is from another tmux server (step 4)', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', to: 'working' }), NOW);
    expect(model.applyEvent(event({ pane: '%1', to: 'done', server: '1796199999-1' }), NOW).newServer).toBe(true);
  });
});

describe("roost's asking badge (#80)", () => {
  const askingPanes = recordedPanes('status-asking.json').filter((p) => p.state === 'asking');
  const asking = askingPanes.find((p) => p.windowName === 'question')!;
  const lines = recordedEvents('events-asking.ndjson');

  it('shows an asking status without reply text, then uses the transcript when available', async () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([asking!]));
    expect(only(model)).toMatchObject({ column: 'waiting', chip: 'waiting', reason: null });

    const f = model.factsOf(asking!.id)!;
    f.summary = await summaryOf('claude-turn-question.jsonl', lines[0]!.ts);
    expect(only(model).reason).toBe('Should I open a pull request?');
  });

  it('keeps a done peck waiting when roost also reports an asking pane', async () => {
    const model = new FleetModel(HOME);
    const done = recordedPane('%3');
    model.applySnapshot(snapshot([asking!, done]));
    model.factsOf(done.id)!.summary = await summaryOf('claude-turn-peck.jsonl', lines[0]!.ts);
    expect(byKey(model.cards(NOW))[done.roostId!]).toMatchObject({
      column: 'waiting',
      chip: 'waiting',
      reason: '**Q1 · How many retries**',
    });
  });

  it.each(['question', 'peck', 'ask'])('follows the recorded asking transitions for %s', (reason) => {
    const enter = lines.find((e) => e.to === 'asking' && e.reason === reason)!;
    const leave = lines.find((e) => e.pane === enter.pane && e.from === 'asking')!;
    const pane = askingPanes.find((p) => p.id === enter.pane)!;
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot([{ ...pane, state: enter.from }]));
    model.applyEvent(enter, NOW);
    expect(only(model)).toMatchObject({ chip: 'waiting', column: 'waiting', reason: null, turn: enter.turn });
    model.applyEvent(leave, NOW);
    if (reason === 'ask') {
      expect(leave.event).toBe('closed');
      expect(model.cards(NOW)).toEqual([]);
      const restarted = new FleetModel(HOME);
      restarted.applyLog([enter, leave], NOW);
      expect(restarted.cards(NOW)).toEqual([]);
    } else {
      expect(only(model)).toMatchObject({ chip: 'working', column: 'working', reason: null });
    }
  });
});

describe('the event log, read once at start (step 1)', () => {
  it("takes each pane's turn and reasons from its last lines", () => {
    const model = new FleetModel(HOME);
    model.applySnapshot(snapshot(recordedPanes().filter((p) => p.id !== '%0')));
    model.applyLog(recordedEvents(), NOW);
    const cards = byKey(model.cards(NOW));
    expect(cards['p-ya1-z1f-w']!.turn).toBe(2);
    const lint = recordedEvents().filter((e) => e.pane === '%5' && e.to === 'error').at(-1)!;
    expect(cards['p-4h0-jxr-r']!.reason).toBe(lint.reason);
  });

  it('makes a died card for a pane that closed while it worked in the last 24 hours, and none older', () => {
    const model = modelOf('%1');
    const server = '1796183071-95033';
    model.applyLog(
      [
        event({ pane: '%1', to: 'working', server }),
        event({ pane: '%30', event: 'closed', from: 'working', server, ts: NOW / 1000 - 60, turn: 5 }),
        event({ pane: '%31', event: 'closed', from: 'error', server, ts: NOW / 1000 - DIED_FOR_MS / 1000 - 60 }),
        event({ pane: '%32', event: 'closed', from: 'done', server, ts: NOW / 1000 - 60 }),
      ],
      NOW,
    );
    const died = model.cards(NOW).filter((c) => c.chip === 'failed');
    expect(died).toHaveLength(1);
    expect(died[0]).toMatchObject({
      pane: { id: '%30' },
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was working (roost did not report a close reason)',
      turn: 5,
    });
  });

  it('drops a died card after 24 hours (the tick)', () => {
    const model = modelOf('%1');
    model.applyEvent(event({ pane: '%1', event: 'closed', from: 'working', ts: NOW / 1000 }), NOW);
    model.expire(NOW + DIED_FOR_MS - 1000);
    expect(model.cards(NOW)).toHaveLength(1);
    model.expire(NOW + DIED_FOR_MS);
    expect(model.cards(NOW)).toEqual([]);
  });
});

describe('recorded close reasons (#69, #109)', () => {
  const lines = [...recordedEvents('events-closed.ndjson'), ...recordedEvents('events-exit-status.ndjson')];

  it.each([
    ['working', 'roost close', null, null, null],
    ['working', 'roost close --force', null, null, null],
    ['working', 'kill-pane', null, null, null],
    ['working', 'kill-window', null, null, null],
    ['working', 'kill-session', null, null, null],
    ['working', 'exited', null, null, null],
    ['blocked', 'exited', null, null, 'died: the pane closed while it was blocked (the pane program exited)'],
    ['error', 'exited', null, null, 'died: the pane closed while it was in error (the pane program exited)'],
    ['working', 'unknown', null, null, 'died: the pane closed while it was working (roost could not determine the close reason)'],
    ['working', 'server-gone', null, null, 'died: the pane closed while it was working (the roost server stopped)'],
    ['working', 'exited', 1, null, 'died: the pane closed while it was working (exited with status 1)'],
    ['blocked', 'exited', 1, null, 'died: the pane closed while it was blocked (exited with status 1)'],
    ['working', 'exited', null, 'KILL', 'died: the pane closed while it was working (stopped by signal KILL)'],
    ['working', 'exited', 0, null, null],
    ['blocked', 'exited', 0, null, null],
    ['error', 'exited', 0, null, null],
  ])('from %s with reason %s, status %s and signal %s', (from, reason, exitStatus, exitSignal, cardReason) => {
    const line = lines.find((e) => e.from === from && e.reason === reason && e.exitStatus === exitStatus && e.exitSignal === exitSignal);
    if (!line) throw new Error(`missing close fixture for ${from}: ${reason}`);
    expect(line.event).toBe('closed');
    const now = line.ts * 1000 + 1;
    const pane = recordedPane('%1', { id: line.pane, state: from });
    const live = new FleetModel(HOME);
    live.applySnapshot(snapshot([pane]));
    expect(live.cards(now)).toHaveLength(1);
    live.applyEvent(line, now);
    const statusFirst = new FleetModel(HOME);
    statusFirst.applySnapshot(snapshot([pane]));
    statusFirst.applySnapshot(snapshot([], { startedAt: now, at: now }));
    statusFirst.applyEvent(line, now);
    expect(statusFirst.cards(now)).toEqual(live.cards(now));
    const replay = new FleetModel(HOME);
    replay.applyLog([line], now);
    for (const model of [live, replay]) {
      if (cardReason === null) {
        expect(model.cards(now)).toEqual([]);
      } else {
        expect(model.cards(now)).toMatchObject([{ column: 'done', group: 'ended', chip: 'failed', reason: cardReason }]);
      }
    }
  });

  it('ignores a duplicate close with less evidence on startup', () => {
    const model = new FleetModel(HOME);
    const closed = event({ pane: '%1', event: 'closed', from: 'working', reason: 'roost close' });
    model.applyLog([closed, { ...closed, reason: 'unknown', cursor: 'c-2' }], NOW);
    expect(model.cards(NOW)).toEqual([]);
  });
});
