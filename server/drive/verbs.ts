import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { Card } from '../../board/card.js';
import { runChild, type ChildResult } from '../fleet/run.js';
import { roostTarget } from '../fleet/target.js';
import type { Result, Write } from './ledger.js';

export function command(w: Write, browser: string, card: Card): string[] {
  const guard = ['--expect-session', w.session!];
  switch (w.action) {
    case 'reply':
    case 'sendNow':
    case 'rename': {
      const args = ['send', '--json', '--from', 'board:' + browser.slice(0, 8), ...guard, '--input-wait', '30'];
      if (w.afterTurn !== undefined) args.push('--expect-turn', String(w.afterTurn));
      // roost stops parsing flags at the target. Even a leading dash is text.
      return [...args, w.pane, w.action === 'rename' ? '/rename ' + w.text : w.text!];
    }
    case 'approve':
    case 'deny':
    case 'option':
      return [
        'answer',
        '--json',
        '--expect',
        w.fingerprint!,
        w.pane,
        ...(w.action === 'option' ? ['--option', String(w.option)] : ['--' + w.action]),
      ];
    case 'stop':
      return ['interrupt', '--json', ...guard, '--turn', String(w.turn), w.pane];
    case 'close':
      return ['close', '--json', ...guard, w.pane];
    case 'fork': {
      const resume =
        card.harness === 'claude' ? 'claude --resume ' + w.session + ' --fork-session' : 'codex fork ' + w.session;
      const dir = card.dir!.replace(/^~(?=\/|$)/, () => homedir());
      if (!dir.startsWith('/')) throw new Error('Missing working directory');
      return ['spawn', '--json', '--cwd', resolve(dir), 'fork-' + randomUUID().slice(0, 8), resume];
    }
    default:
      throw new Error('No verb for this action');
  }
}

const uncertain = 'The board cannot tell whether this arrived. Look at the pane';
const sent = {
  reply: 'Delivered',
  sendNow: 'Delivered',
  rename: 'Delivered',
  approve: 'Approved',
  deny: 'Denied',
  option: 'Option',
  stop: 'Stopped',
  close: 'Closed',
  fork: 'Starting',
  pin: 'Pinned',
  unpin: 'Unpinned',
  queue: 'Queued',
};

export function result(w: Write, child: ChildResult): Result {
  const { code: exit, outcome, stdout } = child;
  const unknown: Result = { state: 'unsure', reason: uncertain, exit };
  if (outcome === 'not-found' || outcome === 'error') {
    return { state: 'failed', reason: 'Could not start roost', delivery: 'none', exit };
  }
  if (outcome === 'timeout' || outcome === 'capped') return unknown;
  const sends = w.action === 'reply' || w.action === 'sendNow' || w.action === 'rename';
  if (sends && exit === 4)
    return { state: 'done', reason: 'Delivered. No new turn has started.', delivery: 'sent', exit };
  let doc;
  try {
    doc = JSON.parse(stdout);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return unknown;
  } catch {
    return unknown;
  }
  const delivery = ['none', 'sent', 'maybe'].includes(doc.delivery) ? doc.delivery : null;
  if (exit === null) return { ...unknown, delivery };
  if (exit === 0) {
    if (sends && typeof doc.started !== 'boolean') return unknown;
    let reason = sent[w.action];
    if (sends && doc.started === true) reason += '. A new turn started';
    if (w.action === 'option') reason += ' ' + w.option;
    return {
      state: 'done',
      reason,
      exit,
      delivery,
      turn: Number.isSafeInteger(doc.turn) ? doc.turn : null,
      madePane: typeof doc.roost_id === 'string' ? doc.roost_id : null,
    };
  }
  // Both streams can quote the prompt. Use only known codes for replies.
  const answers = !!w.fingerprint;
  if (answers && exit === 10)
    return { ...unknown, delivery, reason: 'The key was sent and roost did not see it land. Look at the pane' };
  if (delivery !== 'none') return { ...unknown, delivery };
  const refusals: Record<number, string> = {
    3: 'a dialog is open',
    6: 'someone has text in this agent’s input box',
    9: 'a new turn has started',
    10: 'the agent left',
    11: 'this pane has another conversation now',
  };
  const dialogs: Record<number, string> = {
    6: 'Already answered, or no longer open',
    7: 'The agent now asks something else',
    8: 'Answer this in its pane',
    9: 'Answer this in its pane',
  };
  let reason = 'Nothing was sent';
  if (sends) reason = 'Not sent: ' + (refusals[exit] ?? 'roost refused the reply');
  if (answers) reason = dialogs[exit] ?? 'Answer refused';
  return { state: 'failed', reason, exit, delivery };
}

export async function runVerb(
  w: Write,
  session: string,
  card: Card,
  env: NodeJS.ProcessEnv,
  beforeRelease: (pid: number) => void,
): Promise<Result> {
  const found = roostTarget(env);
  if (!found.ok) return { state: 'failed', delivery: 'none', reason: 'No roost server configured' };
  const args = command(w, session, card);
  // exec can report E2BIG for a single field or the combined environment.
  // A refusal here is known to have delivered nothing.
  if (args.some((arg) => Buffer.byteLength(arg) > 65536 || arg.includes('\0'))) {
    return { state: 'failed', delivery: 'none', reason: 'Not sent: invalid argument' };
  }
  const timeoutMs = args[0] === 'send' ? 150000 : args[0] === 'answer' ? 100000 : 60000;
  const child = await runChild(found.target.roost, args, { env, timeoutMs, beforeRelease });
  return result(w, child);
}
