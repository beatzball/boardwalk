import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GitReader, Reviews, pulls } from '../server/board/review.js';
import { gitRead } from '../server/board/project.js';
import * as child from '../server/fleet/run.js';
import { card } from './lib/cards.js';

let root: string;
let dir: string;
let env: NodeJS.ProcessEnv;
let reader: GitReader;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'review-'));
  dir = join(root, 'checkout');
  env = { PATH: root + ':' + process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  reader = new GitReader(env);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]) {
  execFileSync('git', ['-C', dir, ...args], { env, stdio: 'pipe' });
}

function init() {
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 'Fixture';
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 'fixture@example.invalid';
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'topic', dir], { env });
  writeFileSync(join(dir, 'one'), 'first\n');
  git('add', 'one');
  git('commit', '-qm', 'first');
}

it('reads clean and modified files, no default, detached HEAD and lost directories', async () => {
  init();
  await expect(reader.checkout(dir)).resolves.toMatchObject({ branch: 'topic', dirty: false, ahead: null, behind: null });
  git('switch', '--detach', '-q');
  writeFileSync(join(dir, 'one'), 'second\nthird\n');
  await expect(reader.checkout(dir)).resolves.toMatchObject({ branch: null, dirty: true, added: 2, removed: 1 });
  await expect(reader.checkout(root)).rejects.toThrow();
  rmSync(dir, { recursive: true });
  await expect(reader.checkout(dir)).rejects.toThrow();
});

it('counts a staged move as a change with no lines rewritten', async () => {
  init();
  git('mv', 'one', 'renamed');
  await expect(reader.checkout(dir)).resolves.toMatchObject({ dirty: true, added: 0, removed: 0 });
});

it('shares the default across worktrees and counts against origin, including behind', async () => {
  init();
  const other = join(root, 'other');
  git('worktree', 'add', '-q', '-b', 'other', other);
  git('commit', '--allow-empty', '-qm', 'second');
  git('update-ref', 'refs/remotes/origin/master', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD^');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  git('commit', '--allow-empty', '-qm', 'third');
  git('remote', 'add', 'origin', 'https://private-value@github.com/team/demo.git');
  const first = await reader.checkout(dir);
  expect(first).toMatchObject({ ahead: 1, behind: 0, github: 'team/demo' });
  await expect(reader.checkout(other)).resolves.toMatchObject({ repo: first.repo, branch: 'other', ahead: 0, behind: 1 });
  git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  expect((await reader.checkout(dir)).github).toBe('team/demo');
  git('remote', 'set-url', 'origin', 'https://github.com.invalid/team/demo');
  expect((await reader.checkout(dir)).github).toBeNull();
});

it('never starts checkout programs or refreshes the index', async () => {
  init();
  const marker = join(root, 'ran');
  const program = join(root, 'unsafe');
  writeFileSync(program, '#!/bin/sh\ntouch "' + marker + '"\n');
  chmodSync(program, 0o755);
  writeFileSync(join(dir, '.gitattributes'), 'one filter=unsafe diff=unsafe\n');
  writeFileSync(join(dir, 'one'), 'edited\n');
  for (const key of ['core.fsmonitor', 'filter.unsafe.clean', 'filter.unsafe.process',
    'diff.external', 'diff.unsafe.textconv', 'diff.unsafe.command', 'core.pager']) git('config', key, program);
  const index = join(dir, '.git', 'index');
  const old = statSync(index).mtimeMs;
  expect((await reader.checkout(dir)).dirty).toBe(true);
  expect(statSync(index).mtimeMs).toBe(old);
  expect(existsSync(marker)).toBe(false);
});

function fake(script: string) {
  const path = join(root, 'gh');
  writeFileSync(path, '#!/bin/sh\n[ "$GH_PROMPT_DISABLED" = 1 ] || exit 1\n' + script);
  chmodSync(path, 0o755);
}

it('reads only the stand-in, matches drafts and open checks, and fails closed', async () => {
  const read = () => pulls('team/demo', env);
  await expect(pulls('team/demo', { PATH: root })).resolves.toMatchObject({ code: 'gh-missing' });
  fake('exit 4');
  await expect(read()).resolves.toMatchObject({ code: 'gh-signed-out' });
  fake('echo invalid');
  expect(await read()).toBeNull();
  fake('exec sleep 3');
  expect(await pulls('team/demo', env, 80)).toBeNull();
  fake("echo '[]'");
  expect(await read()).toEqual(new Map());
  const rows = [['SUCCESS', 'SKIPPED', 'NEUTRAL'], ['PENDING', 'FAILURE'], ['QUEUED'], []]
    .map((statuses, i) => ({ number: i + 1, isDraft: i === 0, headRefName: 'b' + i,
      statusCheckRollup: statuses.map(conclusion => ({ conclusion })) }));
  const fork = { ...rows[0], number: 42, isCrossRepository: true };
  const sameRepo = rows.map(row => ({ ...row, isCrossRepository: false }));
  fake("echo '" + JSON.stringify([...sameRepo, fork, { ...fork, headRefName: 'main' }]) + "'");
  const result = await read();
  if (!(result instanceof Map)) throw new Error('Expected pulls');
  expect([...result.values()].map(pr => pr.checks)).toEqual(['pass', 'fail', 'pending', null]);
  expect(result.get('b0')?.draft).toBe(true);
  expect(result.get('b1')?.draft).toBe(false);
});

it('shares concurrent reads, refreshes each minute, and keeps the age after failures', async () => {
  vi.useFakeTimers();
  const git = new GitReader(env);
  const checkout = vi.spyOn(git, 'checkout').mockResolvedValue({
    repo: 'common', branch: 'topic', github: 'team/demo', dirty: false, added: 0, removed: 0, ahead: 1, behind: 0,
  });
  const list = vi.fn(async () => new Map([['topic', { number: 1, draft: true, checks: null }]]));
  const reviews = new Reviews(Date.now, () => {}, git, list);
  const first = reviews.read(dir);
  expect(reviews.read(dir)).toBe(first);
  await first.pending;
  await reviews.read('other').pending;
  expect(checkout).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(1);
  const c = card({ column: 'done', group: 'done' });
  expect(reviews.apply(c, dir).group).toBe('landing');
  await vi.advanceTimersByTimeAsync(60_000);
  await reviews.read(dir).pending;
  expect(list).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  await reviews.read(dir).pending;
  expect(list).toHaveBeenCalledTimes(2);
  const before = reviews.apply(c, dir);
  checkout.mockRejectedValueOnce(new Error());
  await reviews.read(dir, true).pending;
  expect(reviews.apply(c, dir).review).toEqual(before.review);
  expect(checkout).toHaveBeenCalledTimes(5);
  expect(reviews.apply(c, dir).branch).toBe('topic');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reviews.apply({ ...c, branch: 'recorded' }, dir).branch).toBe('recorded');
  reviews.stop();
});

it('shares four process slots even with more directories waiting', async () => {
  let running = 0;
  let peak = 0;
  const run = vi.spyOn(child, 'runChild').mockImplementation(async (_, args, options) => {
    expect(args).toContain('--no-optional-locks');
    expect(options.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(options.timeoutMs).toBe(5000);
    running++;
    peak = Math.max(peak, running);
    await new Promise(resolve => setImmediate(resolve));
    running--;
    return { outcome: 'ok', code: 0, stdout: '', stderr: '' };
  });
  await Promise.all(Array.from({ length: 14 }, (_, i) => gitRead(join(root, String(i)), ['status'], env)));
  expect(run).toHaveBeenCalledTimes(14);
  expect(peak).toBe(4);
});

it('refreshes pulls at a turn end after one minute and keeps the last good checks on bad JSON', async () => {
  vi.useFakeTimers();
  vi.spyOn(reader, 'checkout').mockResolvedValue({
    repo: 'common', branch: 'topic', github: 'team/demo', dirty: false, added: 0, removed: 0, ahead: 0, behind: 0,
  });
  const list = vi.fn<typeof pulls>()
    .mockResolvedValueOnce(new Map([['topic', { number: 8, draft: false, checks: 'pass' }]]))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ code: 'gh-missing', text: 'Install gh.' });
  const reviews = new Reviews(Date.now, () => {}, reader, list);
  const c = card({ column: 'done', group: 'done' });
  await reviews.read(dir).pending;
  const previous = reviews.apply(c, dir).review;
  await reviews.read(dir, true).pending;
  expect(list).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  await reviews.read(dir, true).pending;
  expect(list).toHaveBeenCalledTimes(2);
  expect(reviews.apply(c, dir).review).toEqual(previous);
  await vi.advanceTimersByTimeAsync(60_000);
  await reviews.read(dir, true).pending;
  expect(reviews.warnings()).toEqual([{ code: 'gh-missing', text: 'Install gh.' }]);
  expect(reviews.apply(c, dir).group).toBe('done');
  reviews.stop();
});
