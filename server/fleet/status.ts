/**
 * Read one `roost status --json` document: check its schema, keep every pane
 * whatever fields it carries, and decide which panes are cards.
 *
 * roost's rules for its JSON (driving-a-fleet.md, "The rules every document
 * follows"): `schema` first, every field always present, unknown values are
 * unknown and not errors, and a new field does not change `schema`. So this
 * reads `schema: 1` and nothing else, ignores a field it does not know, and
 * reads a field that is missing or of the wrong type as `null`. Only a
 * document that is not JSON, has another schema, or lacks `running` and
 * `panes` is refused.
 */
import type { Dialog, DialogAnswer, FleetPane, KnownState } from './types.js';

/** A pane of the document, before its options and its process check are joined in. */
export type StatusPane = Omit<FleetPane, 'options' | 'background' | 'agentsAlive'> & {
  /** `background` as `status --json` gives it: a count, or `null`. */
  statusBackground: number | null;
};

export type StatusDoc =
  | { ok: true; running: boolean; panes: StatusPane[]; skipped: number }
  | { ok: false; why: string };

const KNOWN: ReadonlySet<string> = new Set<KnownState>(['working', 'blocked', 'asking', 'done', 'idle', 'error']);

/** True for a state the board knows (spec section 7). Any other value is unknown, never an error. */
export function isKnownState(state: string | null | undefined): state is KnownState {
  return typeof state === 'string' && KNOWN.has(state);
}

/** Parse a `status --json` document. Never throws. */
export function parseStatus(text: string): StatusDoc {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, why: 'roost status --json printed something that is not JSON' };
  }
  if (!isObject(doc)) return { ok: false, why: 'roost status --json printed something that is not a document' };
  if (doc.schema !== 1) {
    return { ok: false, why: `roost status --json gave schema ${JSON.stringify(doc.schema ?? null)}; this board reads schema 1` };
  }
  if (typeof doc.running !== 'boolean' || !Array.isArray(doc.panes)) {
    return { ok: false, why: 'roost status --json gave no running flag or no pane list' };
  }
  const panes: StatusPane[] = [];
  let skipped = 0;
  for (const raw of doc.panes) {
    const pane = statusPane(raw);
    if (pane) panes.push(pane);
    else skipped += 1;
  }
  return { ok: true, running: doc.running, panes, skipped };
}

/**
 * One pane. A pane with no `%N` cannot be joined with its events or its
 * options, so it is skipped and counted; every other field may be missing.
 */
function statusPane(raw: unknown): StatusPane | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  if (!id || !/^%\d+$/.test(id)) return null;
  const command = str(raw.command) ?? '';
  return {
    roostId: str(raw.roost_id),
    id,
    session: str(raw.session) ?? '',
    windowId: str(raw.window_id),
    window: int(raw.window_index) ?? 0,
    index: int(raw.pane_index) ?? 0,
    windowName: str(raw.window_name),
    name: str(raw.name),
    command,
    shell: isShell(command),
    state: str(raw.state),
    since: int(raw.since),
    ...identity(raw),
    subagents: int(raw.subagents),
    statusBackground: int(raw.background),
    worktree: str(raw.worktree),
    branch: str(raw.branch),
    dialog: dialog(raw.dialog),
    was: str(raw.was),
    verified: typeof raw.verified === 'boolean' ? raw.verified : null,
    agentAlive: typeof raw.agent_alive === 'boolean' ? raw.agent_alive : null,
  };
}

/**
 * The four identity fields. roost has carried them in `status --json` since
 * 0.7.0 (roost#141), and the card spec is written against 0.15.0 (section 1),
 * so there is no other source for them and no transcript found by directory.
 * The manifest still accepts roost from 0.6.0, where the fields are absent:
 * there they read as `null`, the card shows "unknown", and nothing fails.
 * This is the whole of the fallback. When the manifest's floor reaches
 * 0.7.0, this can read the fields like any other.
 */
export function identity(raw: Record<string, unknown>): Pick<FleetPane, 'sessionId' | 'cwd' | 'harness' | 'transcript'> {
  return {
    sessionId: str(raw.session_id),
    cwd: str(raw.cwd),
    harness: str(raw.harness),
    transcript: str(raw.transcript),
  };
}

function dialog(raw: unknown): Dialog | null {
  if (!isObject(raw)) return null;
  return {
    fingerprint: str(raw.fingerprint),
    harness: str(raw.harness),
    kind: str(raw.kind),
    options: int(raw.options),
    answered: answered(raw.answered),
  };
}

function answered(raw: unknown): DialogAnswer | null {
  if (!isObject(raw)) return null;
  return { at: int(raw.at), action: str(raw.action), option: int(raw.option), by: str(raw.by) };
}

const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);

/** A shell, by tmux's pane command. A login shell's leading `-` is allowed. */
export function isShell(command: string): boolean {
  return SHELLS.has(command.replace(/^-/, ''));
}

const HARNESSES: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode', 'copilot', 'pi']);
/** tmux names a pane running Claude Code after its version (docs/findings.md). */
const VERSION_COMMAND = /^[0-9]+\.[0-9]+\.[0-9]+$/;
/** The states that keep a shell pane a card: the agent left, and its badge stayed (truth table row 2). */
const LEFT_BEHIND: ReadonlySet<string> = new Set(['working', 'blocked']);

/**
 * Whether a pane is a card (spec section 2). A shell is a card only while it
 * still carries a `working` or `blocked` badge: an agent left it without
 * saying so. A shell an agent left cleanly is not, though roost keeps that
 * agent's identity fields on it.
 */
export function isCardPane(p: Pick<FleetPane, 'command' | 'shell' | 'harness' | 'state'>): boolean {
  if (p.shell) return p.state !== null && LEFT_BEHIND.has(p.state);
  if (p.harness !== null || p.state !== null) return true;
  return HARNESSES.has(p.command) || VERSION_COMMAND.test(p.command);
}

/** roost's layout order (spec section 7): tmux session name, then window, then pane. */
export function layoutOrder(a: Pick<FleetPane, 'session' | 'window' | 'index'>, b: Pick<FleetPane, 'session' | 'window' | 'index'>): number {
  if (a.session !== b.session) return a.session < b.session ? -1 : 1;
  if (a.window !== b.window) return a.window - b.window;
  return a.index - b.index;
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

export function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}
