/**
 * Claude Code: a card's summary from the tail of a session's `.jsonl`.
 *
 * Every rule below is measured on Claude Code 2.1.332 to 2.1.334 and recorded
 * in docs/findings.md, "Transcripts: Claude Code", with how it was measured.
 * The rules read records by their fields, never by guessing at text, except
 * where the harness itself marks a record only by its text (an interrupt, a
 * `!` command); those are listed there too.
 */
import { contextWindow } from './models.js';
import { linesBackward, openTranscript, parseLine, TAIL_STEP } from './tail.js';
import { epochSeconds, firstChars, lastChars, PROMPT_CHARS, questionLine, REPLY_CHARS } from './text.js';
import type { ApiError, PendingTool, Question, TranscriptSummary } from './types.js';

type Rec = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Rec | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null;
const objs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(obj).filter((x): x is Rec => x !== null) : []);

/** A summary with every field unknown. */
export function unknownSummary(
  harness: TranscriptSummary['harness'],
  problem: TranscriptSummary['problem'],
): TranscriptSummary {
  return {
    harness,
    problem,
    version: null,
    sessionId: null,
    title: null,
    dir: null,
    branch: null,
    model: null,
    prompt: null,
    reply: null,
    question: null,
    turn: null,
    turnAt: null,
    pending: null,
    context: null,
    queued: null,
    apiError: null,
    source: null,
  };
}

/** The content blocks of a message; a string content is one text block. */
function contentBlocks(content: unknown): Rec[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : objs(content);
}

/** The text of a user record's content: its text blocks, joined. */
function userText(content: unknown): string {
  return contentBlocks(content)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

/** A slash command as the person typed it, from the tags Claude Code records it with. */
function slashCommand(text: string): string | null {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
  const cmd = name.startsWith('/') ? name : `/${name}`;
  return args ? `${cmd} ${args}` : cmd;
}

/** A prompt's text as the card shows it. */
function promptText(content: unknown): string {
  const text = userText(content).trim();
  if (text.startsWith('<command-name>') || text.startsWith('<command-message>')) {
    return slashCommand(text) ?? text;
  }
  if (text) return text;
  return contentBlocks(content).some((b) => b.type === 'image') ? '[image]' : '';
}

/** The questions of a question tool's input, if it has the measured shape. */
function questionsOf(input: unknown): Question[] | null {
  const qs = objs(obj(input)?.questions);
  if (qs.length === 0) return null;
  return qs.map((q) => ({
    text: str(q.question) ?? '',
    header: str(q.header),
    multiSelect: q.multiSelect === true,
    options: objs(q.options).map((o) => str(o.label) ?? ''),
  }));
}

/**
 * What one transcript record is, for the card and the conversation view.
 * Records that are neither (metadata, attachments, a subagent's sidechain)
 * are null.
 */
export type ClaudeRecord =
  /** A prompt a person or `roost send` gave; `midTurn` when taken while a turn ran. */
  | { kind: 'prompt'; text: string; at: number | null; midTurn: boolean }
  /** A turn the harness started itself, such as a task notification. */
  | { kind: 'harness-turn'; at: number | null }
  | { kind: 'tool-result'; ids: string[]; at: number | null }
  /** Claude Code's own record that a person stopped the turn. */
  | { kind: 'interrupt'; at: number | null }
  | { kind: 'shell-input'; command: string; at: number | null }
  | { kind: 'shell-output'; output: string }
  | {
      kind: 'assistant';
      id: string;
      stop: string | null;
      text: string;
      tools: PendingTool[];
      model: string | null;
      requestedModel: string | null;
      usage: Rec | null;
      at: number | null;
    }
  | { kind: 'api-error'; error: ApiError; stop: string | null }
  /** Any other record of the conversation that decides nothing: a local command, meta, a harness note. */
  | { kind: 'other' };

/** Read one record. Rules: docs/findings.md, "Transcripts: Claude Code". */
export function classifyClaude(r: Rec): ClaudeRecord | null {
  if (r.isSidechain === true) return null;
  const at = epochSeconds(r.timestamp);

  if (r.type === 'attachment') {
    // A prompt typed while a turn ran, and taken into that turn: Claude Code
    // writes it as a `queued_command` attachment, not a user record.
    const a = obj(r.attachment);
    if (a?.type !== 'queued_command') return null;
    if (a.commandMode === 'prompt' && obj(a.origin)?.kind === 'human') {
      return { kind: 'prompt', text: promptText(a.prompt), at, midTurn: true };
    }
    return { kind: 'other' };
  }

  if (r.type === 'user') {
    const msg = obj(r.message);
    const content = msg?.content;
    const blocks = contentBlocks(content);
    const results = blocks.filter((b) => b.type === 'tool_result');
    if (results.length > 0 || r.toolUseResult !== undefined) {
      return { kind: 'tool-result', ids: results.map((b) => str(b.tool_use_id) ?? '').filter(Boolean), at };
    }
    if (r.isMeta === true || r.isCompactSummary === true) return { kind: 'other' };
    const origin = obj(r.origin);
    const text = userText(content);
    if (!origin && text.startsWith('[Request interrupted')) return { kind: 'interrupt', at };
    if (text.startsWith('<bash-input>')) {
      const command = /<bash-input>([\s\S]*?)<\/bash-input>/.exec(text)?.[1] ?? '';
      return { kind: 'shell-input', command, at };
    }
    if (text.startsWith('<bash-stdout>') || text.startsWith('<bash-stderr>')) {
      const out = /<bash-stdout>([\s\S]*?)<\/bash-stdout>/.exec(text)?.[1] ?? '';
      const err = /<bash-stderr>([\s\S]*?)<\/bash-stderr>/.exec(text)?.[1] ?? '';
      return { kind: 'shell-output', output: [out, err].filter(Boolean).join('\n') };
    }
    // `origin.kind` is "human" for a typed, queued or accepted prompt
    // (`roost send` types it). `promptSource` "sdk" is the prompt of a
    // `claude -p` run, which carries no origin.
    if (origin?.kind === 'human' || r.promptSource === 'sdk') {
      return { kind: 'prompt', text: promptText(content), at, midTurn: false };
    }
    // Any other origin is the harness's own, such as a task notification:
    // a turn, but not a prompt.
    if (origin) return { kind: 'harness-turn', at };
    // No origin: a local slash command and its output, which start no turn.
    return { kind: 'other' };
  }

  if (r.type === 'assistant') {
    const msg = obj(r.message);
    if (!msg) return null;
    const stop = str(msg.stop_reason);
    const blocks = contentBlocks(msg.content);
    if (r.isApiErrorMessage === true) {
      const kind = str(r.error) ?? str(r.apiError) ?? 'unknown';
      const detail = str(r.apiError);
      const text = userText(msg.content);
      return {
        kind: 'api-error',
        stop,
        error: {
          kind,
          detail: detail && detail !== kind ? detail : null,
          text: text ? firstChars((text.split('\n')[0] ?? '').trim(), PROMPT_CHARS) : null,
          at,
        },
      };
    }
    // A reply Claude Code writes itself, such as "No response requested."
    // after an interrupt. Not the model's words, and it decides nothing.
    if (msg.model === '<synthetic>') return { kind: 'other' };
    const text = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n\n');
    const tools = blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => {
        const name = str(b.name) ?? '';
        return {
          id: str(b.id) ?? '',
          name,
          questions: name === 'AskUserQuestion' ? questionsOf(b.input) : null,
        };
      });
    return {
      kind: 'assistant',
      // Claude Code writes each content block of one message as its own
      // record; they share `message.id`.
      id: str(msg.id) ?? str(r.uuid) ?? '',
      stop,
      text,
      tools,
      model: str(msg.model),
      requestedModel: str(r.requestedModel),
      usage: obj(msg.usage),
      at,
    };
  }

  return null;
}

/**
 * Builds a summary from records fed newest first. Pure: the file reading is
 * in summariseClaude.
 */
export class ClaudeSummary {
  private s = unknownSummary('claude', null);
  private decided = false;
  private resultIds = new Set<string>();
  private toolPhase: 'results' | 'gathering' | 'closed' = 'results';
  private toolMsg: string | null = null;
  private pendingNewestFirst: PendingTool[] = [];
  private decidingMsg: string | null = null;
  private replyMsg: string | null = null;
  private replyParts: string[] = [];
  private replyAt: number | null = null;
  private replyClosed = false;
  private queueNewestFirst: Rec[] = [];

  /** True once the fields that may need a long read back are all found. */
  get done(): boolean {
    return (
      this.decided &&
      this.toolPhase === 'closed' &&
      this.s.prompt !== null &&
      this.replyClosed &&
      this.s.context !== null
    );
  }

  push(r: Rec): void {
    const s = this.s;
    s.version ??= str(r.version);
    s.sessionId ??= str(r.sessionId);
    s.dir ??= str(r.cwd) || null;
    s.branch ??= str(r.gitBranch) || null;
    // `/rename` writes `custom-title`. Claude Code appends it again with its
    // other session records, so the newest one is near the end of the file.
    if (r.type === 'custom-title') s.title ??= str(r.customTitle) || null;
    if (r.type === 'queue-operation') this.queueNewestFirst.push(r);

    const c = classifyClaude(r);
    if (!c || c.kind === 'other' || c.kind === 'shell-input' || c.kind === 'shell-output') return;

    if (!this.decided) this.decide(c);

    this.gatherTools(c);

    if (c.kind === 'prompt') s.prompt ??= { text: firstChars(c.text, PROMPT_CHARS), at: c.at };

    if (c.kind === 'assistant') {
      if (s.context === null && c.usage) {
        const u = c.usage;
        s.context = {
          used:
            num(u.input_tokens) +
            num(u.cache_creation_input_tokens) +
            num(u.cache_read_input_tokens) +
            num(u.output_tokens),
          // `requestedModel` carries the `[1m]` suffix; `model` is the full
          // name when `requestedModel` is a short alias.
          window: contextWindow(c.requestedModel) ?? contextWindow(c.model),
        };
        s.model = c.model;
      }
      if (!this.replyClosed) {
        if (this.replyMsg === null && c.text) {
          this.replyMsg = c.id;
          this.replyAt = c.at;
        }
        if (this.replyMsg !== null) {
          if (c.id === this.replyMsg) {
            if (c.text) this.replyParts.unshift(c.text);
            return;
          }
          this.replyClosed = true;
        }
      }
      return;
    }
    if (this.replyMsg !== null) this.replyClosed = true;
  }

  /**
   * The tool calls the turn waits on: the newest assistant message's calls,
   * less those a newer record holds a result for. Records come newest first,
   * so results are seen before their calls.
   */
  private gatherTools(c: Exclude<ClaudeRecord, { kind: 'other' | 'shell-input' | 'shell-output' }>): void {
    if (this.toolPhase === 'closed') return;
    // Not a turn boundary: a prompt taken into the running turn, or an API
    // error the turn went past (docs/findings.md). A call made before either
    // may still wait, so the scan goes on past them.
    if ((c.kind === 'prompt' && c.midTurn) || (c.kind === 'api-error' && c.stop === 'tool_use')) return;
    if (this.toolPhase === 'gathering') {
      if (c.kind === 'assistant' && c.id === this.toolMsg) this.addTools(c.tools);
      else this.toolPhase = 'closed';
      return;
    }
    if (c.kind === 'tool-result') {
      c.ids.forEach((id) => this.resultIds.add(id));
    } else if (c.kind === 'assistant' && c.stop === 'tool_use') {
      this.toolPhase = 'gathering';
      this.toolMsg = c.id;
      this.addTools(c.tools);
    } else {
      // A turn boundary: a prompt that starts a turn, a harness turn, an
      // interrupt, an error that ended the turn, or a finished reply. It comes
      // after any call that is still open: there is none.
      this.toolPhase = 'closed';
    }
  }

  private addTools(tools: PendingTool[]): void {
    for (const t of [...tools].reverse()) if (!this.resultIds.has(t.id)) this.pendingNewestFirst.push(t);
  }

  /** The newest record that can decide the turn's state decides it. */
  private decide(c: Exclude<ClaudeRecord, { kind: 'other' | 'shell-input' | 'shell-output' }>): void {
    const s = this.s;
    this.decided = true;
    switch (c.kind) {
      case 'prompt':
      case 'harness-turn':
      case 'tool-result':
        s.turn = 'running';
        s.turnAt = c.at;
        return;
      case 'interrupt':
        s.turn = 'interrupted';
        s.turnAt = c.at;
        return;
      case 'api-error':
        // An API error that stops on a tool call is one the turn went past:
        // the tool's result follows it (measured, docs/findings.md).
        s.turn = c.stop === 'tool_use' ? 'running' : 'error';
        s.turnAt = c.error.at;
        if (s.turn === 'error') s.apiError = c.error;
        return;
      case 'assistant':
        s.turnAt = c.at;
        this.decidingMsg = c.id;
        if (c.stop === 'end_turn') s.turn = 'over';
        else if (c.stop === 'tool_use') s.turn = 'running';
        // No other stop reason was seen on a reply of the model's own
        // (docs/findings.md): say unknown, not a guess.
        else s.turn = null;
        return;
    }
  }

  finish(): TranscriptSummary {
    const s = this.s;
    if (this.replyMsg !== null) {
      const text = this.replyParts.join('\n\n');
      s.reply = {
        text: lastChars(text, REPLY_CHARS),
        at: this.replyAt,
        final: s.turn === 'over' && this.replyMsg === this.decidingMsg,
      };
      const question = s.reply.final ? questionLine(text) : null;
      if (question !== null) s.question = lastChars(question, REPLY_CHARS);
    }
    s.pending = s.turn === null ? null : s.turn === 'running' ? [...this.pendingNewestFirst].reverse() : [];
    s.queued = queuedPrompts([...this.queueNewestFirst].reverse());
    return s;
  }
}

/**
 * The prompts still waiting in Claude Code's input queue, from its
 * `queue-operation` records, oldest first. `enqueue` adds one; `dequeue`
 * takes the oldest (it names none); `remove` takes the one whose text it
 * names (`absorbed_mid_turn`: taken into the running turn); `popAll` takes
 * them all back into the input box. Task notifications queue the same way and
 * are not prompts.
 */
export function queuedPrompts(opsOldestFirst: Rec[]): string[] {
  const q: string[] = [];
  for (const op of opsOldestFirst) {
    const content = str(op.content) ?? '';
    switch (op.operation) {
      case 'enqueue':
        q.push(content);
        break;
      case 'dequeue':
        q.shift();
        break;
      case 'remove': {
        const i = q.indexOf(content);
        if (i >= 0) q.splice(i, 1);
        break;
      }
      case 'popAll':
        q.length = 0;
        break;
    }
  }
  return q
    .filter((t) => t.trim() !== '' && !t.trimStart().startsWith('<task-notification>'))
    .map((t) => firstChars(t, PROMPT_CHARS));
}

/** Lines past the first step that cannot change a summary are not parsed. */
const FAR_NEEDLES = ['"type":"user"', '"type":"assistant"', '"queued_command"', '"queue-operation"'];

/**
 * The summary of a Claude Code transcript. Reads backwards from the end:
 * always the first step (256 KiB, which holds the session records Claude
 * Code appends again near the end), then only as far as the prompt, the
 * reply, the context and the turn's state need, and never past the 16 MiB
 * cap. Never throws.
 */
export async function summariseClaude(path: string): Promise<TranscriptSummary> {
  const opened = await openTranscript(path);
  if (!opened.ok) return unknownSummary('claude', opened.problem);
  const { fh, size } = opened;
  try {
    const b = new ClaudeSummary();
    for await (const line of linesBackward(fh, size)) {
      const far = size - line.start > TAIL_STEP;
      if (far) {
        if (b.done) break;
        if (!FAR_NEEDLES.some((n) => line.bytes.includes(n))) continue;
      }
      const r = parseLine(line.bytes);
      if (r) b.push(r);
    }
    return b.finish();
  } catch {
    return unknownSummary('claude', 'unreadable');
  } finally {
    await fh.close().catch(() => {});
  }
}
