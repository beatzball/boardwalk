/**
 * Which harnesses are alive in each pane's process tree: the evidence row 2
 * of the truth table needs (card spec section 7; issue #93).
 *
 * tmux names a pane after the leader of its terminal's foreground process
 * group. A harness that runs a shell command in the foreground (Codex runs
 * each tool call as `/bin/zsh -lc …`), or a script that runs a harness, makes
 * tmux name a shell while the agent is alive and working. So a shell in the
 * pane does not prove the agent left. A harness process alive anywhere under
 * the pane's own process (`#{pane_pid}`) proves it did not.
 *
 * The whole table comes from one `ps -ww -A -o pid=,ppid=,comm=` per status
 * read, run beside it, never one per pane. `-A` and the fields are POSIX.
 * `-ww` is not, but macOS and procps both take it, and it matters: procps cuts
 * each line to `COLUMNS` when that is set, so a narrow terminal that started
 * the board could cut a harness's name short (on Ubuntu 24.04, `COLUMNS=8`
 * cut `sleep` to `slee`). A read: nothing here signals or changes a process.
 */

/** The `ps` arguments: every process, its parent, and its name, with no header and no width limit. */
export const PS_ARGS = ['-ww', '-A', '-o', 'pid=,ppid=,comm='];

/** The harnesses by the name their process runs under (spec section 2). */
const HARNESS_PROCESSES: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode', 'copilot', 'pi']);
/** Claude Code's native binary is named after its version, and so is its process (docs/findings.md). */
const VERSION_NAME = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** One `ps` read: each process's parent and children, and the harness it is, if any. */
export interface ProcessTable {
  children: Map<number, number[]>;
  /** Only the processes that are a harness, by pid. */
  harness: Map<number, string>;
  /** Every pid in the read. */
  pids: Set<number>;
}

/**
 * The harness a process is, by its name, or `null`. `comm` is a bare name on
 * Linux and the program's path on macOS, so only the part after the last `/`
 * counts. A login shell's leading `-` is dropped. A process that has exited
 * and not been reaped shows in brackets, as `(claude)`, and is not alive.
 */
export function harnessOfProcess(comm: string): string | null {
  const name = comm.trim().replace(/^.*\//, '').replace(/^-/, '');
  if (HARNESS_PROCESSES.has(name)) return name;
  if (VERSION_NAME.test(name)) return 'claude';
  return null;
}

/** Parse the output of `ps` with `PS_ARGS`. A line that does not parse is skipped. */
export function parsePs(stdout: string): ProcessTable {
  const children = new Map<number, number[]>();
  const harness = new Map<number, string>();
  const pids = new Set<number>();
  for (const line of stdout.split('\n')) {
    // The name is the rest of the line: a macOS path can hold spaces.
    const m = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid)) continue;
    pids.add(pid);
    const kids = children.get(ppid);
    if (kids) kids.push(pid);
    else children.set(ppid, [pid]);
    const h = harnessOfProcess(m[3]!);
    if (h) harness.set(pid, h);
  }
  return { children, harness, pids };
}

/**
 * The harnesses alive at `root` or anywhere below it, sorted, each once.
 * `null` when `root` is not in the table: the pane's process ended between
 * the tmux read and the `ps` read, and nothing can be said. Each pid is
 * visited once, so a damaged table cannot loop.
 */
export function harnessesUnder(table: ProcessTable, root: number): string[] | null {
  if (!table.pids.has(root)) return null;
  const found = new Set<string>();
  const seen = new Set<number>();
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const h = table.harness.get(pid);
    if (h) found.add(h);
    for (const kid of table.children.get(pid) ?? []) stack.push(kid);
  }
  return [...found].sort();
}
