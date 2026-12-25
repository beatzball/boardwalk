/**
 * The words the board shows for each card field, including what it shows
 * when a field is unknown (card spec, section 5, "shows when unknown").
 *
 * Pure functions of a card and a clock, so the server's render and the
 * page's render say the same thing, and each rule is a unit test
 * (test/board-display.test.ts).
 */
import type { Card, CardContext, CardReview, Chip, Column, Group } from './card.js';

export const COLUMN_LABEL: Record<Column, string> = {
  attention: 'Attention',
  pinned: 'Pinned',
  idle: 'Idle',
  waiting: 'Waiting',
  working: 'Working',
  done: 'Done',
};

/** What an empty column says. It tells you the state, not that a list is empty. */
export const COLUMN_EMPTY: Record<Column, string> = {
  attention: 'Nobody needs you.',
  pinned: 'Nothing pinned.',
  idle: 'No idle agents.',
  waiting: 'No questions waiting.',
  working: 'Nothing running.',
  done: 'Nothing finished lately.',
};

export const GROUP_LABEL: Record<Group, string> = {
  landing: 'Landing',
  review: 'Ready for review',
  done: 'Done',
  ended: 'Ended unexpectedly',
};

/** The board's line under its name: how many agents, and how many need you (issue #81: and how many of those the filter hides). */
export function summaryText(total: number, needYou: number, hiddenNeedYou = 0, readFiltered = false): string {
  let text = total === 1 ? '1 agent' : `${total} agents`;
  if (needYou) text += `, ${needYou} ${needYou === 1 ? 'needs' : 'need'} you`;
  if (readFiltered && hiddenNeedYou) {
    return text + (hiddenNeedYou === needYou ? ', hidden by filters' : `, ${hiddenNeedYou} of them hidden by filters`);
  }
  if (hiddenNeedYou) {
    text +=
      hiddenNeedYou === needYou
        ? needYou === 1
          ? ', in a hidden session'
          : ', all in hidden sessions'
        : `, ${hiddenNeedYou} of them in ${hiddenNeedYou === 1 ? 'a hidden session' : 'hidden sessions'}`;
  }
  return text;
}

/** What the session filter shows, in words (issue #81). */
export function showingText(sessions: number, ofSessions: number, agents: number, ofAgents: number, readFiltered = false): string {
  // Clicks can no longer show no session (issue #102), but a selection can
  // still name only sessions with no agent now: one whose agents all
  // closed, or a bookmark's that is gone. Say so plainly, not "Showing 0 of 2".
  if (!readFiltered && sessions === 0 && agents === 0) {
    return `Showing no sessions. ${ofAgents === 1 ? 'The 1 agent is' : `All ${ofAgents} agents are`} hidden.`;
  }
  return `Showing ${sessions} of ${ofSessions} ${ofSessions === 1 ? 'session' : 'sessions'}, ${agents} of ${ofAgents} ${ofAgents === 1 ? 'agent' : 'agents'}`;
}

/** A column's line about the cards it holds in hidden sessions. */
export function hiddenText(n: number, readFiltered = false): string {
  if (readFiltered) return `${n} more hidden by filters`;
  return n === 1 ? '1 more in a hidden session' : `${n} more in hidden sessions`;
}

export const CHIP_LABEL: Record<Chip, string> = {
  'needs-you': 'needs you',
  failed: 'failed',
  working: 'working',
  background: 'background',
  waiting: 'waiting',
  done: 'done',
  idle: 'idle',
  interrupted: 'interrupted',
  unknown: 'unknown',
  outside: 'outside',
};

/** The line a session outside roost carries (spec section 2). */
export const OUTSIDE_LINE = 'not in a roost pane: the board cannot reach it';

const HARNESS_NAME: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'opencode',
  copilot: 'Copilot CLI',
  pi: 'pi',
};

export function harnessText(harness: string | null): string {
  if (harness === null || harness === '') return 'unknown harness';
  return HARNESS_NAME[harness] ?? harness;
}

export function dirText(dir: string | null): string {
  return dir ?? 'directory unknown';
}

export function projectText(project: string | null): string {
  return project ?? 'no project';
}

/** The name, or the pane's `%N` when the source gave an empty one. */
export function nameText(card: Card): string {
  return card.name || card.pane?.id || card.key;
}

/** The harnesses whose transcript the board reads (spec section 5). */
const READS_TRANSCRIPT: ReadonlySet<string> = new Set(['claude', 'codex']);

/**
 * The last prompt, or why there is none. For a harness the board reads no
 * transcript for, the prompt is not recorded anywhere the board can see;
 * for one it reads, there has been no prompt yet.
 */
export function promptText(card: Card): string {
  if (card.prompt) return card.prompt.text;
  const h = card.harness;
  if (h === null || READS_TRANSCRIPT.has(h)) return 'no prompt yet';
  if (h === 'pi') return 'not read in Phase 1';
  return `not recorded by ${h}`;
}

export function replyText(card: Card): string {
  return card.reply ? card.reply.text : 'no reply recorded';
}

/** Stands in for a code span while the marks around it are read; tmux and agents never write these. */
const CODE_OPEN = '\uE000';
const CODE_CLOSE = '\uE001';

/**
 * A line of Markdown as plain words: the marks around bold, italic and code
 * (`**`, `__`, `*`, `_`, backticks) go, and the words stay (#77). A mark
 * that opens nothing stays as written, so `a * b` and `snake_case` are left
 * alone, and nothing inside a code span is read as a mark: `` `ls *.ts` ``
 * keeps its `*`. Only for display; the stored line keeps its marks.
 *
 * The whole line is read at once, so bold around a code span, as in
 * `` **Q1 · What about `npm test`** ``, loses its marks too: each code span
 * is set aside as a placeholder, the marks are read, and the code's text is
 * put back.
 */
export function plainMarks(line: string): string {
  // A line that already holds a placeholder character is left as written:
  // it could not be told apart from the code spans set aside.
  if (line.includes(CODE_OPEN) || line.includes(CODE_CLOSE)) return line;
  const code: string[] = [];
  const marked = line.replace(/`([^`]+)`/g, (_, text: string) => `${CODE_OPEN}${code.push(text) - 1}${CODE_CLOSE}`);
  return marked
    .replace(/\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*/g, '$1')
    .replace(/(^|\W)__(?=[^\s_])(.+?)(?<=[^\s_])__(?=\W|$)/g, '$1$2')
    .replace(/(?<!\*)\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?!\*)/g, '$1')
    .replace(/(^|\W)_(?=[^\s_])(.+?)(?<=[^\s_])_(?=\W|$)/g, '$1$2')
    .replace(new RegExp(`${CODE_OPEN}(\\d+)${CODE_CLOSE}`, 'g'), (_, i: string) => code[Number(i)]!);
}

/**
 * The reason line. A card that needs you or failed always says why, and
 * when no source could tell, it says that instead (spec section 5, "blocked
 * on" and "error reason").
 *
 * A WAITING card's reason is the question line from the end of its reply
 * (truth table row 11), Markdown and all, so it is shown without the marks
 * (#77). Every other reason is shown exactly as given: a dialog's command
 * such as `rm *.log` must reach the person who answers it unchanged.
 */
export function reasonText(card: Card): string | null {
  if (card.reason) return card.chip === 'waiting' ? plainMarks(card.reason) : card.reason;
  if (card.chip === 'needs-you') return 'a dialog roost could not name';
  if (card.chip === 'failed') return 'failed, no reason recorded';
  return null;
}

/** How long ago an epoch-seconds time was, at `nowMs`. */
export function ageText(atSeconds: number, nowMs: number): string {
  const seconds = Math.floor(nowMs / 1000 - atSeconds);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function two(n: number): string {
  return String(n).padStart(2, '0');
}

/** A time of day, `11:07:42`, in this machine's time zone. */
export function clockText(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** A token count, short: `812`, `4.2k`, `45k`, `1.2M`. */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export interface ContextView {
  /** `45k of 200k`, or `45k` when the window is not known. */
  text: string;
  /** 0 to 1, or null: then the page draws the count with no bar. */
  fraction: number | null;
}

export function contextView(context: CardContext | null): ContextView | null {
  if (!context) return null;
  if (context.window === null || context.window <= 0) {
    return { text: `${tokensText(context.used)} tokens`, fraction: null };
  }
  return {
    text: `${tokensText(context.used)} of ${tokensText(context.window)}`,
    fraction: Math.min(1, Math.max(0, context.used / context.window)),
  };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function subagentsText(n: number | null): string | null {
  return n !== null && n > 0 ? plural(n, 'subagent', 'subagents') : null;
}

export function backgroundText(bg: number | 'held' | null): string | null {
  if (bg === null) return null;
  if (bg === 'held') return 'background work';
  return plural(bg, 'background task', 'background tasks');
}

export interface ReviewView {
  /** `+42 −18`, or null when there is no change. */
  size: string | null;
  /** The tree has changes that are not committed. */
  dirty: boolean;
  /** `↑3`, `↑3 ↓1`, or null. */
  aheadBehind: string | null;
  /** `#12`, with whether it is a draft. */
  pr: { text: string; draft: boolean; checks: 'pass' | 'fail' | 'pending' | null } | null;
}

/** The review state as the card draws it (spec section 6). */
export function reviewView(review: CardReview | null): ReviewView | null {
  if (!review) return null;
  const size = review.added > 0 || review.removed > 0 ? `+${review.added} −${review.removed}` : null;
  const parts: string[] = [];
  if (review.ahead !== null && review.ahead > 0) parts.push(`↑${review.ahead}`);
  if (review.behind !== null && review.behind > 0) parts.push(`↓${review.behind}`);
  const pr = review.pr ? { text: `#${review.pr.number}`, draft: review.pr.draft, checks: review.pr.checks } : null;
  if (!size && !review.dirty && parts.length === 0 && !pr) return null;
  return { size, dirty: review.dirty, aheadBehind: parts.length ? parts.join(' ') : null, pr };
}

/** What a check state says, in words, for a screen reader and a tooltip. */
export const CHECKS_TEXT = { pass: 'checks pass', fail: 'checks fail', pending: 'checks running' } as const;
