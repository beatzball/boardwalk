import { isAbsolute } from 'node:path';
import type { Card, CardPullRequest, CardReview, Warning } from '../../board/card.js';
import { runChild } from '../fleet/run.js';
import { gitRead } from './project.js';

const MINUTE = 60_000;
type Pulls = Map<string, CardPullRequest>;
type Checkout = Omit<CardReview, 'pr' | 'at'> & { branch: string | null; repo: string; github: string | null };

function githubRepo(url: string): string | null {
  // Only the validated owner and repository leave this function. Never give
  // gh the URL, its credentials, or a chance to discover other remotes.
  const match = /^(?:https?:\/\/(?:[^/\s]*@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)\/?$/i.exec(url);
  const name = match?.[1]?.replace(/\.git$/i, '').toLowerCase();
  return name && !name.split('/').some(part => part === '.' || part === '..') ? name : null;
}

export class GitReader {
  private defaults = new Map<string, Promise<string | null>>();

  retain(repos: Set<string>) {
    for (const repo of this.defaults.keys()) if (!repos.has(repo)) this.defaults.delete(repo);
  }
  constructor(private env: NodeJS.ProcessEnv = process.env) {}

  private async read(dir: string, args: string[]) {
    const result = await gitRead(dir, args, this.env);
    if (result.outcome !== 'ok') throw new Error('Git read failed');
    return result.stdout;
  }

  private async defaultBranch(dir: string) {
    const prefix = 'refs/remotes/origin/';
    const refs = await this.read(dir, ['for-each-ref', '--format=%(refname) %(symref)', prefix]);
    const names = new Map(refs.trimEnd().split('\n').map(line => line.split(' ', 2) as [string, string]));
    return [names.get(prefix + 'HEAD'), prefix + 'main', prefix + 'master']
      .find(ref => ref?.startsWith(prefix) && names.has(ref)) ?? null;
  }

  async checkout(dir: string): Promise<Checkout> {
    const repo = (await this.read(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trimEnd();
    if (!isAbsolute(repo)) throw new Error('Unknown repository');
    let base = this.defaults.get(repo);
    if (!base) {
      base = this.defaultBranch(dir);
      this.defaults.set(repo, base);
      base.catch(() => this.defaults.delete(repo));
    }
    const ref = await base;
    // Even status can invoke a clean filter named by .gitattributes.
    // Mask every configured driver before inspecting working files.
    const config = await this.read(dir, ['config', '--null', '--list']);
    const overrides: string[] = [];
    let github: string | null = null;
    for (const entry of config.split('\0')) {
      const split = entry.indexOf('\n');
      const key = split < 0 ? entry : entry.slice(0, split);
      if (key === 'remote.origin.url' && split >= 0) github = githubRepo(entry.slice(split + 1));
      if (/^filter\..+\.(clean|process|required)$/s.test(key)) {
        if (key.includes('=')) throw new Error('Invalid filter name');
        overrides.push('-c', key + (key.endsWith('.required') ? '=false' : '='));
      }
    }
    const status = await this.read(dir, [...overrides, 'status', '--porcelain=v2', '--branch',
      '--no-ahead-behind', '--untracked-files=no', '--ignore-submodules=all', '--no-renames']);
    const head = /^# branch\.head (.+)$/m.exec(status)?.[1];
    const branch = head && head !== '(detached)' ? head : null;
    const unborn = status.includes('# branch.oid (initial)');
    const stat = await this.read(dir, [...overrides, 'diff', '--shortstat', '--no-ext-diff',
      '--no-textconv', '--no-renames', '--ignore-submodules=all', ...(unborn ? ['--cached'] : ['HEAD']), '--']);
    let ahead = null;
    let behind = null;
    if (ref && !unborn) {
      const counts = await this.read(dir, ['rev-list', '--left-right', '--count', ref + '...HEAD', '--']);
      const match = /^(\d+)\s+(\d+)$/.exec(counts.trim());
      if (!match) throw new Error('Invalid revision counts');
      behind = Number(match[1]);
      ahead = Number(match[2]);
    }
    return {
      repo, github, branch, ahead, behind, dirty: /^[12u] /m.test(status),
      added: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0),
      removed: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0),
    };
  }
}

function checks(rows: Array<{ conclusion?: string; state?: string }>): CardPullRequest['checks'] {
  if (!rows.length) return null;
  const states = rows.map(row => row.conclusion || row.state || '');
  if (states.some(s => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(s))) return 'fail';
  return states.every(s => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(s)) ? 'pass' : 'pending';
}

export async function pulls(repo: string, env = process.env, timeoutMs = 15_000): Promise<Pulls | Warning | null> {
  const result = await runChild('gh', ['pr', 'list', '--repo', 'github.com/' + repo, '--state', 'open',
    '--json', 'number,headRefName,isDraft,statusCheckRollup', '--limit', '100'], {
    env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_HOST: 'github.com', GH_PAGER: 'cat' },
    timeoutMs,
  });
  if (result.outcome === 'not-found') return { code: 'gh-missing', text: 'Install gh to see pull requests.' };
  if (result.code === 4 || (result.outcome === 'exit' && /gh auth login|not logged in|authentication required|bad credentials/i.test(result.stderr))) {
    return { code: 'gh-signed-out', text: 'Sign in to gh to see pull requests.' };
  }
  if (result.outcome !== 'ok') return null;
  try {
    const rows = JSON.parse(result.stdout);
    if (!Array.isArray(rows)) return null;
    const out: Pulls = new Map();
    for (const row of rows) {
      if (!Number.isSafeInteger(row.number) || typeof row.headRefName !== 'string' ||
          typeof row.isDraft !== 'boolean' || !Array.isArray(row.statusCheckRollup ?? [])) return null;
      out.set(row.headRefName, { number: row.number, draft: row.isDraft, checks: checks(row.statusCheckRollup ?? []) });
    }
    return out;
  } catch {
    return null;
  }
}

export function grouped(card: Card): Card {
  const r = card.review;
  if (!r || card.column !== 'done' || card.group === 'ended') return card;
  return { ...card, group: r.pr ? 'landing' : r.dirty || r.ahead ? 'review' : 'done' };
}

interface Directory {
  tried: number;
  pending?: Promise<void>;
  queuedEnd?: boolean;
  failed?: boolean;
  last?: Checkout & { at: number };
}

interface Repository {
  tried: number;
  pending?: Promise<void>;
  last?: Pulls;
  at?: number;
  warning?: Warning;
}

/** One cache for the fleet. Publishing a result may immediately ask for it again. */
export class Reviews {
  private dirs = new Map<string, Directory>();
  private repos = new Map<string, Repository>();
  private timer?: ReturnType<typeof setTimeout>;
  private due = Infinity;
  private stopped = false;

  constructor(private now: () => number, private changed: () => void,
    private git = new GitReader(), private list = pulls) {}

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  // A fleet can cycle through many short-lived checkouts. Forget their
  // cached cards and warnings when their last pane disappears.
  retain(paths: Set<string>) {
    const live = new Set<string>();
    const common = new Set<string>();
    for (const [dir, entry] of this.dirs) {
      if (!paths.has(dir) && !entry.pending) this.dirs.delete(dir);
      else if (entry.last) {
        common.add(entry.last.repo);
        if (entry.last.github) live.add(entry.last.github);
      }
    }
    if (![...this.dirs.values()].some(entry => entry.pending)) this.git.retain(common);
    for (const [name, repo] of this.repos) {
      if (!live.has(name)) repo.warning = undefined;
      if (!live.has(name) && !repo.pending && this.now() - repo.tried >= 2 * MINUTE) this.repos.delete(name);
    }
  }

  warnings(): Warning[] {
    for (const repo of this.repos.values()) if (repo.warning) return [repo.warning];
    return [];
  }

  private schedule(at: number) {
    if (at >= this.due || this.stopped) return;
    clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(() => {
      this.due = Infinity;
      this.changed();
    }, Math.max(0, at - this.now()));
    this.timer.unref?.();
  }

  read(dir: string, ended = false): Directory {
    const now = this.now();
    const entry: Directory = this.dirs.get(dir) ?? { tried: -Infinity };
    this.dirs.set(dir, entry);
    if (this.stopped) return entry;
    if (entry.pending) {
      // A turn can finish while status is already reading the old index.
      if (ended) entry.queuedEnd = true;
    } else if (ended || now - entry.tried >= MINUTE) {
      entry.tried = now;
      entry.pending = this.git.checkout(dir).then(value => {
        entry.failed = false;
        entry.last = { ...value, at: this.now() };
        if (value.github && !this.stopped) this.refreshPulls(value.github, ended);
      }).catch(() => {
        // Keep the timestamp and values, but a removed directory no
        // longer proves that its last origin is still this pane's origin.
        entry.failed = true;
      }).finally(() => {
        entry.pending = undefined;
        if (entry.queuedEnd) {
          entry.queuedEnd = false;
          this.read(dir, true);
        }
        this.changed();
      });
    } else if (!entry.failed && entry.last?.github) {
      this.refreshPulls(entry.last.github, false);
    }
    if (entry.tried + MINUTE > now) this.schedule(entry.tried + MINUTE);
    return entry;
  }

  async detail(dir: string) {
    const entry = this.read(dir);
    await entry.pending;
    if (entry.last?.github) await this.repos.get(entry.last.github)?.pending;
  }

  private refreshPulls(name: string, ended: boolean) {
    const repo: Repository = this.repos.get(name) ?? { tried: -Infinity };
    if (repo.pending || this.stopped) return;
    if (this.now() - repo.tried < (ended ? MINUTE : 2 * MINUTE)) {
      this.schedule(repo.tried + 2 * MINUTE);
      return;
    }
    this.repos.set(name, repo);
    repo.tried = this.now();
    this.schedule(repo.tried + 2 * MINUTE);
    repo.pending = this.list(name).then(value => {
      if (value instanceof Map) {
        repo.last = value;
        repo.at = this.now();
        repo.warning = undefined;
      } else if (value) {
        repo.warning = value;
        repo.last = undefined;
        repo.at = undefined;
      }
    }).finally(() => {
      repo.pending = undefined;
      this.changed();
    });
  }

  apply(card: Card, dir: string): Card {
    const git = this.dirs.get(dir)?.last;
    if (!git) return card;
    const repo = git.github ? this.repos.get(git.github) : undefined;
    const { added, removed, dirty, ahead, behind } = git;
    const pr = git.branch ? repo?.last?.get(git.branch) ?? null : null;
    const at = Math.floor(Math.min(git.at, repo?.at ?? git.at) / 1000);
    const branch = this.now() - git.at < MINUTE ? git.branch : card.branch;
    return grouped({ ...card, branch, review: { added, removed, dirty, ahead, behind, pr, at } });
  }
}
