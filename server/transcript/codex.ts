/**
 * Codex: a card's summary from a session's rollout file,
 * `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, and its name
 * from `$CODEX_HOME/session_index.jsonl`.
 *
 * Every rule below is measured on codex-cli 0.171.0 and recorded in
 * docs/findings.md, "Transcripts: Codex", with how it was measured. Each line
 * of a rollout is `{timestamp, type, payload}`.
 */
import { basename, dirname, join } from 'node:path';
import { unknownSummary } from './claude.js';
import { firstLine, linesBackward, openTranscript, parseLine, TAIL_STEP } from './tail.js';
import { epochSeconds, firstChars, lastChars, PROMPT_CHARS, questionLine, REPLY_CHARS } from './text.js';
import type { PendingTool, Question, TranscriptSummary } from './types.js';

type Rec = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const obj = (v: unknown): Rec | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null;
const objs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(obj).filter((x): x is Rec => x !== null) : []);

/** The text parts of a Codex item's `content`, joined. */
function itemText(content: unknown): string {
  return objs(content)
    .map((c) => str(c.text))
    .filter((t): t is string => t !== null)
    .join('\n');
}

/** The questions of Codex's question tool (`request_user_input*`), from its arguments. */
function questionsOf(args: unknown): Question[] | null {
  let parsed: unknown = args;
  if (typeof args === 'string') {
    try {
      parsed = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const qs = objs(obj(parsed)?.questions);
  if (qs.length === 0) return null;
  return qs.map((q) => ({
    text: str(q.title) ?? str(q.question) ?? '',
    header: null,
    multiSelect: false,
    options: (Array.isArray(q.options) ? q.options : []).map((o) => str(o) ?? str(obj(o)?.label) ?? ''),
  }));
}

/** What one rollout line is, for the card and the conversation view. */
export type CodexRecord =
  | { kind: 'turn-started'; turnId: string | null; window: number | null; at: number | null }
  | { kind: 'turn-complete'; at: number | null }
  | { kind: 'turn-aborted'; reason: string | null; at: number | null }
  | { kind: 'prompt'; text: string; at: number | null }
  | { kind: 'agent-message'; text: string; phase: string | null; at: number | null }
  | { kind: 'tokens'; used: number; window: number | null }
  | { kind: 'turn-context'; cwd: string | null; model: string | null }
  | { kind: 'tool-call'; tool: PendingTool }
  | { kind: 'tool-output'; callId: string };

/** Read one rollout line. Rules: docs/findings.md, "Transcripts: Codex". */
export function classifyCodex(r: Rec): CodexRecord | null {
  const p = obj(r.payload);
  if (!p) return null;
  const at = epochSeconds(r.timestamp);
  if (r.type === 'turn_context') return { kind: 'turn-context', cwd: str(p.cwd), model: str(p.model) };
  if (r.type === 'response_item') {
    if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const name = str(p.name) ?? '';
      return {
        kind: 'tool-call',
        tool: {
          id: str(p.call_id) ?? '',
          name,
          questions: name.startsWith('request_user_input') ? questionsOf(p.arguments ?? p.input) : null,
        },
      };
    }
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      return { kind: 'tool-output', callId: str(p.call_id) ?? '' };
    }
    return null;
  }
  if (r.type !== 'event_msg') return null;
  switch (p.type) {
    case 'task_started':
      return {
        kind: 'turn-started',
        turnId: str(p.turn_id),
        window: typeof p.model_context_window === 'number' ? p.model_context_window : null,
        at,
      };
    case 'task_complete':
      return { kind: 'turn-complete', at };
    case 'turn_aborted':
      return { kind: 'turn-aborted', reason: str(p.reason), at };
    case 'token_count': {
      const info = obj(p.info);
      const last = obj(info?.last_token_usage);
      if (!last || typeof last.total_tokens !== 'number') return null;
      return {
        kind: 'tokens',
        used: last.total_tokens,
        window: typeof info?.model_context_window === 'number' ? info.model_context_window : null,
      };
    }
    case 'item_completed': {
      const item = obj(p.item);
      // The prompt as Codex took it. The context Codex adds to a turn
      // (`<environment_context>`, instructions) is a `response_item`, never
      // a `UserMessage` item.
      if (item?.type === 'UserMessage') return { kind: 'prompt', text: itemText(item.content), at };
      if (item?.type === 'AgentMessage') {
        return { kind: 'agent-message', text: itemText(item.content), phase: str(item.phase), at };
      }
      return null;
    }
    default:
      return null;
  }
}

/** Builds a summary from rollout lines fed newest first. Pure. */
export class CodexSummary {
  private s = unknownSummary('codex', null);
  private decided = false;
  /** A `task_started` has been read: what comes after belongs to earlier turns. */
  private turnStartSeen = false;
  private replyInLastTurn = false;
  private replyFull: string | null = null;
  private outputs = new Set<string>();
  private pendingNewestFirst: PendingTool[] = [];
  private windowFromTurn: number | null = null;

  get done(): boolean {
    return (
      this.decided &&
      this.turnStartSeen &&
      this.s.prompt !== null &&
      this.s.reply !== null &&
      this.s.context !== null &&
      this.s.model !== null
    );
  }

  push(r: Rec): void {
    const c = classifyCodex(r);
    if (!c) return;
    const s = this.s;
    switch (c.kind) {
      case 'turn-context':
        s.dir ??= c.cwd || null;
        s.model ??= c.model || null;
        return;
      case 'tokens':
        s.context ??= { used: c.used, window: c.window };
        return;
      case 'tool-output':
        if (!this.turnStartSeen) this.outputs.add(c.callId);
        this.decide('running', null);
        return;
      case 'tool-call':
        if (!this.turnStartSeen && !this.outputs.has(c.tool.id)) this.pendingNewestFirst.push(c.tool);
        this.decide('running', null);
        return;
      case 'prompt':
        // A prompt typed while a turn runs is a second `UserMessage` in that
        // turn; the newest one is the last prompt either way.
        s.prompt ??= { text: firstChars(c.text.trim(), PROMPT_CHARS), at: c.at };
        this.decide('running', c.at);
        return;
      case 'agent-message':
        if (s.reply === null && c.text) {
          this.replyFull = c.text;
          this.replyInLastTurn = !this.turnStartSeen;
          s.reply = { text: lastChars(c.text, REPLY_CHARS), at: c.at, final: false };
        }
        this.decide('running', c.at);
        return;
      case 'turn-started':
        this.windowFromTurn ??= c.window;
        this.decide('running', c.at);
        this.turnStartSeen = true;
        return;
      case 'turn-complete':
        this.decide('over', c.at);
        return;
      case 'turn-aborted':
        // Measured only with reason "interrupted": Esc in the TUI.
        this.decide(c.reason === 'interrupted' ? 'interrupted' : null, c.at);
        return;
    }
  }

  private decide(turn: TranscriptSummary['turn'], at: number | null): void {
    if (this.decided) return;
    this.decided = true;
    this.s.turn = turn;
    this.s.turnAt = at;
  }

  /** Fields from outside the rollout's tail: the first line, the file name, the index. */
  setHead(meta: Rec | null, sessionId: string | null, title: string | null): void {
    const s = this.s;
    s.sessionId = sessionId ?? str(meta?.id);
    s.version = str(meta?.cli_version);
    s.dir ??= str(meta?.cwd) || null;
    const source = meta?.source;
    // `source` is a string ("cli", "exec"), or an object keyed by its kind
    // for a session codex started itself (`{"subagent": …}`).
    s.source = str(source) ?? (obj(source) ? (Object.keys(source as Rec)[0] ?? null) : null);
    s.title = title;
  }

  finish(): TranscriptSummary {
    const s = this.s;
    if (s.context && s.context.window === null) s.context.window = this.windowFromTurn;
    if (s.reply) {
      s.reply.final = s.turn === 'over' && this.replyInLastTurn;
      const question = s.reply.final && this.replyFull !== null ? questionLine(this.replyFull) : null;
      if (question !== null) s.question = lastChars(question, REPLY_CHARS);
    }
    s.pending = s.turn === null ? null : s.turn === 'running' ? [...this.pendingNewestFirst].reverse() : [];
    return s;
  }
}

/** The session id in a rollout's file name, `rollout-<time>-<uuid>.jsonl`. */
export function rolloutSessionId(path: string): string | null {
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(basename(path))?.[1] ?? null;
}

/** `$CODEX_HOME` for a rollout at `$CODEX_HOME/sessions/YYYY/MM/DD/<file>`, or null. */
export function codexHomeOf(path: string): string | null {
  const day = dirname(path);
  const parts = day.split(/[\\/]/);
  if (parts.length < 5 || parts.at(-4) !== 'sessions') return null;
  if (!/^\d{4}$/.test(parts.at(-3)!) || !/^\d{2}$/.test(parts.at(-2)!) || !/^\d{2}$/.test(parts.at(-1)!)) return null;
  return dirname(dirname(dirname(dirname(day))));
}

/**
 * A thread's name from `session_index.jsonl`: one line per name given,
 * `{id, thread_name, updated_at}`, appended in time order, so the newest line
 * for an id wins. Read from the end. Never throws.
 */
export async function codexThreadName(indexPath: string, sessionId: string): Promise<string | null> {
  const opened = await openTranscript(indexPath);
  if (!opened.ok) return null;
  try {
    for await (const line of linesBackward(opened.fh, opened.size)) {
      if (!line.bytes.includes(sessionId)) continue;
      const r = parseLine(line.bytes);
      if (r && r.id === sessionId) return str(r.thread_name) || null;
    }
    return null;
  } catch {
    return null;
  } finally {
    await opened.fh.close().catch(() => {});
  }
}

export interface CodexOptions {
  /** `$CODEX_HOME`, when the rollout is not under `$CODEX_HOME/sessions/YYYY/MM/DD/`. */
  codexHome?: string;
}

/**
 * The summary of a Codex rollout. Reads the first line (the session's
 * `session_meta`, under 32 KiB in every rollout measured) and then backwards
 * from the end, as summariseClaude does. Never throws.
 */
export async function summariseCodex(path: string, opts: CodexOptions = {}): Promise<TranscriptSummary> {
  const opened = await openTranscript(path);
  if (!opened.ok) return unknownSummary('codex', opened.problem);
  const { fh, size } = opened;
  try {
    const b = new CodexSummary();
    for await (const line of linesBackward(fh, size)) {
      if (size - line.start > TAIL_STEP && b.done) break;
      const r = parseLine(line.bytes);
      if (r) b.push(r);
    }
    const head = await firstLine(fh, size);
    const first = head ? parseLine(head) : null;
    const meta = first?.type === 'session_meta' ? obj(first.payload) : null;
    const sessionId = rolloutSessionId(path) ?? str(meta?.id);
    const home = opts.codexHome ?? codexHomeOf(path);
    const title = home && sessionId ? await codexThreadName(join(home, 'session_index.jsonl'), sessionId) : null;
    b.setHead(meta, sessionId, title);
    return b.finish();
  } catch {
    return unknownSummary('codex', 'unreadable');
  } finally {
    await fh.close().catch(() => {});
  }
}
