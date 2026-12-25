/**
 * The project a card is filed under (card spec, section 5): the folder name of
 * the repository's main checkout, so every worktree of one repository shares
 * one name. git is asked once per directory, and only `rev-parse`, which
 * reads: it takes no lock, runs no hook and fetches nothing.
 */
import { basename, dirname, isAbsolute } from 'node:path';
import { runChild } from '../fleet/run.js';

/** Section 3's limit for a git call. */
export const GIT_TIMEOUT_MS = 5_000;
/** At most this many git processes at once (section 9). */
const AT_ONCE = 4;

// Project discovery and review reads spend the same four slots.
let active = 0;
const waiting: Array<() => void> = [];

export async function gitRead(dir: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  if (active >= AT_ONCE) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    return await runChild('git', [
      '--no-optional-locks', '--no-pager', '-C', dir,
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.untrackedCache=false', '-c', 'core.preloadIndex=false',
      '-c', 'diff.autoRefreshIndex=false', '-c', 'maintenance.auto=false',
      '-c', 'core.pager=cat', '-c', 'log.showSignature=false', ...args,
    ], {
      env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' },
      timeoutMs: GIT_TIMEOUT_MS,
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** The main checkout's folder name for `dir`, or `null` when it is not in a repository or git failed. */
export async function gitProject(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const r = await gitRead(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], env);
  if (r.outcome !== 'ok') return null;
  const common = r.stdout.trim();
  if (!isAbsolute(common)) return null;
  // `<checkout>/.git` for a checkout and every worktree of it; the
  // repository folder itself when it is bare.
  const name = basename(common) === '.git' ? basename(dirname(common)) : basename(common).replace(/\.git$/, '');
  return name || null;
}

/**
 * Project names, each asked for once. `of()` answers from what is known and
 * never waits: a directory git has not answered for yet reads `null`, and
 * `changed` is called when an answer arrives, so the card can be sent again.
 */
export class ProjectNames {
  private known = new Map<string, string | null>();
  private queue: string[] = [];
  private running = 0;

  constructor(
    private readonly ask: (dir: string) => Promise<string | null>,
    private readonly changed: () => void,
  ) {}

  of(dir: string | null): string | null {
    if (!dir || !isAbsolute(dir)) return null;
    if (this.known.has(dir)) return this.known.get(dir) ?? null;
    this.known.set(dir, null);
    this.queue.push(dir);
    this.pump();
    return null;
  }

  private pump(): void {
    while (this.running < AT_ONCE && this.queue.length > 0) {
      const dir = this.queue.shift()!;
      this.running += 1;
      this.ask(dir)
        .then(
          (name) => {
            this.known.set(dir, name);
            if (name !== null) this.changed();
          },
          () => undefined,
        )
        .finally(() => {
          this.running -= 1;
          this.pump();
        });
    }
  }
}
