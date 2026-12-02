/**
 * Small text rules shared by both harnesses' readers.
 */

/** The card spec's limits (section 5): a prompt's first 200 characters, a reply's last 400. */
export const PROMPT_CHARS = 200;
export const REPLY_CHARS = 400;
/** The conversation view cuts one message at this many characters. */
export const MESSAGE_CHARS = 100_000;

/** Epoch seconds from an ISO time, or null. Seconds, as roost's `since` is. */
export function epochSeconds(iso: unknown): number | null {
  if (typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The first `n` UTF-16 units of `s`, never ending half-way through a character. */
export function firstChars(s: string, n: number): string {
  if (s.length <= n) return s;
  const end = isHighSurrogate(s.charCodeAt(n - 1)) ? n - 1 : n;
  return s.slice(0, end);
}

/** The last `n` UTF-16 units of `s`, never starting half-way through a character. */
export function lastChars(s: string, n: number): string {
  if (s.length <= n) return s;
  const start = s.length - n;
  return s.slice(isLowSurrogate(s.charCodeAt(start)) ? start + 1 : start);
}

const isBlank = (line: string) => line.trim() === '';
const isSpace = (ch: string) => ch.trim() === '';

/** A list item: after any indent, `- `, `* `, or a number and `. `. */
function isListItem(line: string): boolean {
  let i = 0;
  while (i < line.length && isSpace(line[i]!)) i++;
  if ((line[i] === '-' || line[i] === '*') && line[i + 1] === ' ') return true;
  let j = i;
  while (j < line.length && line[j]! >= '0' && line[j]! <= '9') j++;
  return j > i && line[j] === '.' && line[j + 1] === ' ';
}

/**
 * The line without a note in round brackets at its end, which may be
 * followed by spaces, `*` or `_`. A line whose brackets do not balance has
 * no note. One backward scan.
 */
function dropNote(line: string): string {
  let end = line.length;
  while (end > 0 && (isSpace(line[end - 1]!) || line[end - 1] === '*' || line[end - 1] === '_')) end--;
  if (line[end - 1] !== ')') return line;
  let depth = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (line[i] === ')') depth++;
    else if (line[i] === '(' && --depth === 0) return line.slice(0, i);
  }
  return line;
}

/** The marks the question test strips from the end of a line, besides spaces. */
const QUESTION_SUFFIX = new Set(['*', '_', ')', '`']);

/** Does the line end with `?`, once trailing spaces and the marks are stripped? */
function endsWithQuestionMark(line: string): boolean {
  let end = line.length;
  while (end > 0) {
    const ch = line[end - 1]!;
    if (!QUESTION_SUFFIX.has(ch) && !isSpace(ch)) break;
    end--;
  }
  return end > 0 && line[end - 1] === '?';
}

/**
 * The closing line of a peck: the fixed line the peck skill (airig 0.13.0,
 * `skills/peck/SKILL.md`, "A round") tells an agent to end a round of
 * questions with. The skill wraps it over two lines of a quote; agents write
 * it on one line (docs/findings.md, "Transcripts").
 */
export const PECK_CLOSING_LINE = 'Reply `defaults` to take every recommendation, or answer only the ones you want to change.';

/**
 * Is the line the peck's closing line? The fixed text exactly, with only
 * spaces around it and at most one `>` before it, since the skill shows the
 * line as a quote and 2 of the 21 pecks measured kept the quote. Any other
 * wording is not a peck: the rule matches the skill's line, not a pattern.
 */
function isPeckClosingLine(line: string): boolean {
  let start = 0;
  while (start < line.length && isSpace(line[start]!)) start++;
  if (line[start] === '>') {
    start++;
    while (start < line.length && isSpace(line[start]!)) start++;
  }
  let end = line.length;
  while (end > start && isSpace(line[end - 1]!)) end--;
  return end - start === PECK_CLOSING_LINE.length && line.startsWith(PECK_CLOSING_LINE, start);
}

/** The line that opens a peck's first question: after any indent, `**Q1` and then no digit, as in `**Q1 · <short title>**`. */
function isFirstPeckQuestion(line: string): boolean {
  let i = 0;
  while (i < line.length && isSpace(line[i]!)) i++;
  if (!line.startsWith('**Q1', i)) return false;
  const next = line[i + 4];
  return next === undefined || !(next >= '0' && next <= '9');
}

/**
 * The first question of the peck whose closing line starts after `end`: the
 * nearest line above it that opens `**Q1`, trimmed. Null when there is none,
 * as when the questions came in an earlier message.
 */
function firstPeckQuestion(text: string, end: number): string | null {
  while (end >= 0) {
    const nl = end === 0 ? -1 : text.lastIndexOf('\n', end - 1);
    const line = text.slice(nl + 1, end);
    end = nl;
    if (isFirstPeckQuestion(line)) return line.trim();
  }
  return null;
}

/**
 * The card spec's question test (section 7; changed 2026-12-02, #28 and
 * #73). Two rules. Returns the line the card shows, or null.
 *
 * The question mark rule (#28), in order: drop blank lines at the end; while
 * the last lines are list items, drop them; drop a note in round brackets at
 * the end of the last line, and the line too if nothing else is on it; then
 * the last line that is not blank, with trailing spaces and `*`, `_`, `)` and
 * `` ` `` removed, must end with `?`. The card shows that line.
 *
 * The peck rule (#73), checked first, on the last line that is not blank:
 * when it is the peck's closing line (`PECK_CLOSING_LINE`), the reply ends on
 * a question. The card shows the peck's first question, the nearest `**Q1`
 * line above, or the closing line, without its quote mark, when there is
 * none.
 *
 * Linear time: it reads the lines backwards once (the peck rule reads on from
 * where it stopped, never back over a line) and uses no regular expression,
 * so a long run of spaces, marks, brackets or list items in a reply cannot
 * stall the board. Measured in docs/findings.md.
 */
export function questionLine(text: string): string | null {
  let step: 'peck' | 'list' | 'note' | 'last' = 'peck';
  let end = text.length;
  while (end >= 0) {
    const nl = end === 0 ? -1 : text.lastIndexOf('\n', end - 1);
    let line = text.slice(nl + 1, end);
    end = nl;
    if (isBlank(line)) continue;
    if (step === 'peck') {
      // The closing line has no `?`, so the question mark rule never finds a peck.
      if (isPeckClosingLine(line)) return firstPeckQuestion(text, end) ?? PECK_CLOSING_LINE;
      step = 'list';
    }
    if (step === 'list') {
      if (isListItem(line)) continue;
      step = 'note';
    }
    if (step === 'note') {
      step = 'last';
      line = dropNote(line);
      if (isBlank(line)) continue;
    }
    return endsWithQuestionMark(line) ? line.trimEnd() : null;
  }
  return null;
}

/** Does the reply end on a question, or on a peck (card spec, section 7)? */
export function endsOnQuestion(text: string): boolean {
  return questionLine(text) !== null;
}
