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

/**
 * The last line of a text that is not blank, with its trailing spaces removed.
 * Linear time: no regular expression, which a long run of spaces in a reply
 * would make quadratic.
 */
export function lastLine(text: string): string {
  const t = text.trimEnd();
  return t.slice(t.lastIndexOf('\n') + 1);
}

/** The marks the question test strips from the end of a line, besides spaces. */
const QUESTION_SUFFIX = new Set(['*', '_', ')', '`']);

/**
 * The card spec's question test (section 7): the reply ends on a question
 * when its last line that is not blank, with trailing spaces and `*`, `_`,
 * `)` and `` ` `` removed, ends with `?`. Measured on real replies in
 * docs/findings.md, "The question test". One backward scan, so a long run of
 * spaces or marks costs linear time.
 */
export function endsOnQuestion(text: string): boolean {
  const line = lastLine(text);
  let end = line.length;
  while (end > 0) {
    const ch = line[end - 1]!;
    if (!QUESTION_SUFFIX.has(ch) && ch.trim() !== '') break;
    end--;
  }
  return end > 0 && line[end - 1] === '?';
}
