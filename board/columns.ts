/**
 * Which column each card is drawn in, and in what order (card spec,
 * section 7). The server decides `column` and `group`; this only sorts
 * cards into them, so the server and the page draw the same board.
 */
import { COLUMNS, GROUPS, type Card, type Column, type Group } from './card.js';

const KNOWN_COLUMNS: ReadonlySet<string> = new Set(COLUMNS);
const KNOWN_GROUPS: ReadonlySet<string> = new Set(GROUPS);

/**
 * roost's own layout order: tmux session name, then window, then pane.
 * Sessions outside roost come after every roost pane; the server puts their
 * start time in `order`, so the same rule sorts them. The key breaks a tie,
 * so two renders of one board always agree.
 */
export function compareCards(a: Card, b: Card): number {
  if (a.origin !== b.origin) return a.origin === 'outside' ? 1 : -1;
  const [as, aw, ap] = a.order;
  const [bs, bw, bp] = b.order;
  if (as !== bs) return as < bs ? -1 : 1;
  if (aw !== bw) return aw - bw;
  if (ap !== bp) return ap - bp;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * A column the page does not know is drawn as IDLE rather than dropped: a
 * card the board cannot place must still be on the board.
 */
function columnOf(card: Card): Column {
  return KNOWN_COLUMNS.has(card.column) ? card.column : 'idle';
}

/** Every card in its column, sorted. Every column is present, empty or not. */
export function arrange(cards: Iterable<Card>): Map<Column, Card[]> {
  const out = new Map<Column, Card[]>(COLUMNS.map((c) => [c, []]));
  for (const card of cards) out.get(columnOf(card))!.push(card);
  for (const list of out.values()) list.sort(compareCards);
  return out;
}

/**
 * The columns the board draws. PINNED is a Phase 2 write, so it is drawn
 * only when a card is in it (spec section 7: "always empty and is not drawn").
 * Every other column is drawn even when empty, so the board keeps its shape.
 */
export function drawnColumns(arranged: Map<Column, Card[]>): Column[] {
  return COLUMNS.filter((c) => c !== 'pinned' || (arranged.get(c)?.length ?? 0) > 0);
}

export interface GroupOfCards {
  group: Group;
  cards: Card[];
}

/** DONE's groups in order, each with its cards. An empty group is left out. */
export function doneGroups(cards: Card[]): GroupOfCards[] {
  const by = new Map<Group, Card[]>(GROUPS.map((g) => [g, []]));
  for (const card of cards) {
    const group = card.group !== null && KNOWN_GROUPS.has(card.group) ? card.group : 'done';
    by.get(group)!.push(card);
  }
  return GROUPS.map((group) => ({ group, cards: by.get(group)! })).filter((g) => g.cards.length > 0);
}
