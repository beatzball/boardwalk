import type { Action, Card } from '../../board/card.js';
import { agentLeft, place, type PaneFacts } from '../board/build.js';

const actions: Action[] = [
  'reply',
  'queue',
  'sendNow',
  'approve',
  'deny',
  'option',
  'stop',
  'close',
  'fork',
  'rename',
  'pin',
  'unpin',
];

export function allowed(
  card: Card,
  facts: PaneFacts | undefined,
  fresh: boolean,
  now: number,
  directory = false,
  starting = false,
  renameMeasured = false,
): Card['actions'] {
  const off = (reason: string): Card['actions'] => Object.fromEntries(actions.map((action) => [action, reason]));
  if (!fresh) return off('The fleet is unavailable');
  if (card.origin !== 'roost') return off('Outside roost');
  const can = off('Unavailable for this pane');
  if (
    card.session &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(card.session) &&
    directory &&
    (card.harness === 'claude' || card.harness === 'codex')
  )
    can.fork = null;
  if (!card.pane?.roostId) return can;
  can.pin = can.unpin = null;
  if (starting) return can;
  if (
    !facts ||
    card.group === 'ended' ||
    agentLeft(facts.pane) ||
    !card.session ||
    facts.pane.sessionId !== card.session
  )
    return can;
  const { state, pane } = facts;
  const { row } = place(facts, now);
  const ready = state === null && pane.harness && pane.sessionId;
  if (
    ready ||
    state === 'done' ||
    state === 'idle' ||
    state === 'asking' ||
    state === 'error' ||
    row === 4 ||
    row === 15
  ) {
    can.reply = null;
  }
  if (state === 'done' || state === 'idle' || state === 'asking') can.close = null;
  if (row === 9 || row === 10) can.sendNow = null;
  if (row === 8 || row === 9 || row === 10 || row === 6) can.queue = null;
  if (row === 10 && Number.isSafeInteger(facts.turn) && (pane.harness === 'claude' || pane.harness === 'codex'))
    can.stop = null;
  if (row === 6 && card.dialog?.answerable && card.dialog.fingerprint) {
    if (card.dialog.kind === 'permission') can.approve = can.deny = null;
    if (card.dialog.kind === 'question') can.option = can.deny = null;
  }
  if (renameMeasured && pane.harness === 'claude' && (state === 'done' || state === 'idle')) can.rename = null;
  return can;
}
