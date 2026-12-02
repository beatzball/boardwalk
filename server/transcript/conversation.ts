/**
 * The conversation view: the messages a person sees, oldest first, the
 * newest page first, with a cursor to load the page before it.
 *
 * Shown: prompts (a prompt taken mid-turn too), the agent's words, API errors
 * written in place of a reply, and Claude Code's `!` commands with their
 * output. Not shown: tool calls and their results, thinking, a subagent's
 * sidechain, and the harness's own turns (task notifications, context it
 * adds, local slash commands). The records each rule reads are the ones the
 * summary reads (claude.ts, codex.ts), measured in docs/findings.md.
 */
import { classifyClaude } from './claude.js';
import { classifyCodex } from './codex.js';
import { linesBackward, openTranscript, parseLine, TAIL_CAP, type BackwardProgress } from './tail.js';
import { firstChars, MESSAGE_CHARS } from './text.js';
import type { ChatMessage, ConversationPage, TranscriptHarness } from './types.js';

type Rec = Record<string, unknown>;

/** What a line adds to the view. */
type Fragment =
  /** A message, or a part of one: parts with the same `key` are one message. */
  | { kind: 'message'; key: string; message: Omit<ChatMessage, 'id'> }
  /** A `!` command's output, which Claude Code writes after its command. */
  | { kind: 'shell-output'; output: string };

function claudeFragment(r: Rec, start: number): Fragment | null {
  const c = classifyClaude(r);
  if (!c) return null;
  switch (c.kind) {
    case 'prompt':
      return { kind: 'message', key: `u${start}`, message: { role: 'user', text: c.text, at: c.at, ...(c.midTurn ? { midTurn: true } : {}) } };
    case 'assistant':
      return c.text ? { kind: 'message', key: `a${c.id}`, message: { role: 'assistant', text: c.text, at: c.at } } : null;
    case 'api-error':
      return {
        kind: 'message',
        key: `e${start}`,
        message: { role: 'error', text: c.error.text ?? `API error (${c.error.kind})`, at: c.error.at },
      };
    case 'shell-input':
      return { kind: 'message', key: `s${start}`, message: { role: 'shell', text: c.command, at: c.at } };
    case 'shell-output':
      return { kind: 'shell-output', output: c.output };
    default:
      return null;
  }
}

function codexFragment(r: Rec, start: number): Fragment | null {
  const c = classifyCodex(r);
  if (!c) return null;
  if (c.kind === 'prompt') return { kind: 'message', key: `u${start}`, message: { role: 'user', text: c.text, at: c.at } };
  if (c.kind === 'agent-message' && c.text) {
    return { kind: 'message', key: `a${start}`, message: { role: 'assistant', text: c.text, at: c.at } };
  }
  return null;
}

/**
 * The message a record is part of, when a message can span several records:
 * a Claude Code reply, keyed as claudeFragment keys it.
 */
function partKey(harness: TranscriptHarness, r: Rec): string | null {
  if (harness !== 'claude' || r.type !== 'assistant' || r.isSidechain === true) return null;
  const id = (r.message as Rec | undefined)?.id;
  return typeof id === 'string' ? `a${id}` : null;
}

/** Lines no visible message can come from are not parsed. */
const NEEDLES: Record<TranscriptHarness, string[]> = {
  claude: ['"type":"user"', '"type":"assistant"', '"queued_command"'],
  codex: ['"UserMessage"', '"AgentMessage"'],
};

function cut(m: Omit<ChatMessage, 'id'>): Omit<ChatMessage, 'id'> {
  if (m.text.length <= MESSAGE_CHARS && (m.output ?? '').length <= MESSAGE_CHARS) return m;
  return {
    ...m,
    text: firstChars(m.text, MESSAGE_CHARS),
    ...(m.output !== undefined ? { output: firstChars(m.output, MESSAGE_CHARS) } : {}),
    truncated: true,
  };
}

export interface ConversationOptions {
  /** A page's `before`, to load the messages before it. Default: the end of the transcript. */
  before?: number;
  /** Messages per page. Default 100, at most 500. */
  limit?: number;
  /**
   * Bytes read for one page. A page that reaches it before `limit` messages
   * returns what it has, with a `before` to go on from. Default: 16 MiB.
   */
  cap?: number;
}

/** A page of the conversation view. Never throws. */
export async function readConversation(
  path: string,
  harness: TranscriptHarness,
  opts: ConversationOptions = {},
): Promise<ConversationPage> {
  const opened = await openTranscript(path);
  if (!opened.ok) return { messages: [], before: null, problem: opened.problem };
  const { fh, size } = opened;
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const before = Math.max(0, Math.min(opts.before ?? size, size));
  const fragment = harness === 'claude' ? claudeFragment : codexFragment;
  const needles = NEEDLES[harness];
  try {
    // Built newest first. `cursor` is where the next page starts: the first
    // line of the oldest message kept. Everything from it on is in this page.
    const newestFirst: { key: string; start: number; message: Omit<ChatMessage, 'id'> }[] = [];
    let cursor = before;
    // Everything from here on has been read: shown, or skipped as not visible.
    let consumed = before;
    let pendingOutput: { output: string; end: number } | null = null;
    let stopped = false;
    const softCap = opts.cap ?? TAIL_CAP;
    const progress: BackwardProgress = { reachedStart: false, oldest: before };
    // The read may go one cap further, only to finish the reply the page
    // ends on: Claude Code writes each block of a reply as its own line, and
    // a page must not end between them.
    for await (const line of linesBackward(fh, size, { before, cap: softCap + TAIL_CAP }, progress)) {
      const relevant = needles.some((n) => line.bytes.includes(n));
      const r = relevant ? parseLine(line.bytes) : null;
      if (before - line.start > softCap && consumed < before) {
        const newest = newestFirst.at(-1);
        if (!newest || !r || partKey(harness, r) !== newest.key) {
          stopped = true;
          break;
        }
      }
      consumed = line.start;
      const f = r ? fragment(r, line.start) : null;
      if (!f) continue;
      if (f.kind === 'shell-output') {
        pendingOutput = { output: f.output, end: line.start + line.bytes.length + 1 };
        continue;
      }
      const newest = newestFirst.at(-1);
      if (newest && newest.key === f.key) {
        // An earlier part of the same reply.
        newest.message.text = `${f.message.text}\n\n${newest.message.text}`;
        newest.start = line.start;
        cursor = line.start;
        continue;
      }
      if (newestFirst.length === limit) {
        stopped = true;
        break;
      }
      const message = { ...f.message };
      // Claude Code writes a command's output on the line right after the
      // command. An output with any other message between is not this one's.
      if (message.role === 'shell' && pendingOutput) message.output = pendingOutput.output;
      pendingOutput = null;
      newestFirst.push({ key: f.key, start: line.start, message });
      cursor = line.start;
    }
    const messages = newestFirst.reverse().map(({ start, message }) => ({ id: String(start), ...cut(message) }));
    let next: number | null;
    if (!stopped && progress.reachedStart) next = null;
    // An output still held lies before `cursor`, so the next page reads it again.
    else if (messages.length > 0) next = cursor;
    else if (pendingOutput) next = pendingOutput.end;
    // Nothing visible: go on from where the read stopped, so a caller never
    // asks for the same bytes twice. A line longer than the whole read is
    // skipped, which is the only way past it.
    else next = consumed < before ? consumed : Math.max(0, before - softCap - TAIL_CAP);
    return { messages, before: next === 0 ? null : next, problem: null };
  } catch {
    return { messages: [], before: null, problem: 'unreadable' };
  } finally {
    await fh.close().catch(() => {});
  }
}
