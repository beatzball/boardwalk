/**
 * Card objects written by hand, for tests of everything that renders cards
 * (card spec, section 10). Every field present, every unknown `null`, as the
 * spec says a card always is; a test names only the fields it is about.
 */
import type { Card } from '../../board/card.js';

let next = 0;

export function card(fields: Partial<Card> = {}): Card {
  const n = next++;
  const key = fields.key ?? `p-tst-${String(n).padStart(3, '0')}-a`;
  return {
    key,
    pinned: false,
    dialog: null,
    actions: {},
    queue: { count: 0, held: null },
    problem: null,
    session: null,
    origin: 'roost',
    pane: { roostId: key, id: `%${n}`, session: 'work', window: 0, index: n },
    name: `agent-${n}`,
    harness: 'claude',
    dir: '~/src/example',
    project: 'example',
    branch: null,
    column: 'idle',
    group: null,
    chip: 'idle',
    reason: null,
    since: null,
    turn: null,
    prompt: null,
    reply: null,
    context: null,
    subagents: null,
    background: null,
    review: null,
    unread: false,
    notes: [],
    order: ['work', 0, n],
    ...fields,
  };
}

/** Three cards, one each in ATTENTION, WORKING and DONE. */
export function threeCards(): Card[] {
  return [
    card({
      key: 'p-blk-000-a',
      name: 'blocked-agent',
      column: 'attention',
      chip: 'needs-you',
      reason: 'Bash: rm -rf build/',
      order: ['work', 0, 0],
    }),
    card({ key: 'p-wrk-000-a', name: 'working-agent', column: 'working', chip: 'working', order: ['work', 0, 1] }),
    card({
      key: 'p-don-000-a',
      name: 'done-agent',
      column: 'done',
      group: 'done',
      chip: 'done',
      order: ['work', 0, 2],
    }),
  ];
}
