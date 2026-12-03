/**
 * A throwaway roost server, and fake agents in its panes, for the integration
 * and browser suites.
 *
 * The shape is roost's own tests/lib.sh and tests/test-install.sh (AGENTS.md
 * section 6): one fresh temp directory per server, every home a harness or
 * roost reads pointed into it, and the server on a `-S` socket under it whose
 * path ends in `/roost`. roost's state hook acts only on a socket that ends in
 * `/roost` (its scripts/lib/roost-socket.sh), so a server on any other path
 * would take no badge at all.
 *
 * Three rules this file keeps, and why:
 *
 * - **The environment is built, not inherited.** Tests often run from inside a
 *   roost pane, and that pane's `TMUX` names the live `-L roost` server, whose
 *   socket path also ends in `/roost`. A `roost state` that inherited it would
 *   badge a real agent's pane. So children get an allowlist (sandboxEnv), and
 *   `TMUX`, `TMUX_PANE`, `ZDOTDIR` and every real home are never in it.
 * - **The server is torn down by its own socket and no other.** `stop()` runs
 *   `tmux -S <this socket> kill-server`. There is no bare `tmux` anywhere.
 * - **A killed test still cleans up.** A reaper (reaper.sh), started in its
 *   own session so a Ctrl-C to the test's terminal does not reach it, watches
 *   the test process. When that process dies by any means, SIGKILL included,
 *   the reaper kills the server by its socket, every process the run recorded,
 *   and removes the directory. test/integration/teardown.test.ts proves it.
 *
 * Every suite that uses this runs under scripts/with-canary, and
 * startRoostServer refuses to start without it: the canary is what notices a
 * write that got past the rules above.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alive, waitFor } from './wait.js';

const LIB = path.dirname(fileURLToPath(import.meta.url));
/** test/fixtures: transcripts and hook payloads the fake agent reads. */
export const FIXTURES = path.resolve(LIB, '../fixtures');
const FAKE_AGENT = path.join(LIB, 'fake-agent.mjs');
const REAPER = path.join(LIB, 'reaper.sh');

/** The fields of one pane in `roost status --json` that the tests read. */
export interface StatusPane {
  roost_id: string | null;
  id: string;
  name: string | null;
  command: string;
  state: string | null;
  since: number | null;
  session_id: string | null;
  cwd: string | null;
  harness: string | null;
  transcript: string | null;
  subagents: number | null;
  background: number | null;
  dialog: { fingerprint: string; harness: string; kind: string; options: number; answered: unknown } | null;
  [key: string]: unknown;
}

export interface Status {
  running: boolean;
  socket: string;
  socket_kind: 'name' | 'path';
  sessions: { name: string; windows: number; attached_clients: number }[];
  panes: StatusPane[];
}

/** One line of `roost events`. */
export interface RoostEvent {
  ts: number;
  server: string;
  pane: string;
  session_id: string | null;
  event: 'state' | 'blocked_on' | 'closed' | string;
  from: string | null;
  to: string | null;
  turn: number | null;
  reason: string;
  exit_status?: number | null;
  exit_signal?: string | null;
  cursor: string;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The run's token. scripts/with-canary sets it once per run and searches the
 * real roost records and harness homes for it afterwards, so it goes into
 * every name this harness makes: the temp directory (and so the socket path)
 * and every session id.
 */
export function runToken(): string {
  const t = process.env.BOARDWALK_RUN_TOKEN;
  if (t && /^[0-9a-f]{12}$/.test(t)) return t;
  return randomBytes(6).toString('hex');
}

/**
 * Where roost is: BOARDWALK_TEST_ROOST_HOME (CI and the container set it to
 * the clone at the pinned commit, scripts/fetch-roost), else ROOST_HOME (set
 * in every roost pane), else the `roost` on PATH.
 */
export function findRoostHome(): string {
  const candidates: string[] = [];
  for (const v of [process.env.BOARDWALK_TEST_ROOST_HOME, process.env.ROOST_HOME]) if (v) candidates.push(v);
  const which = spawnSync('/bin/sh', ['-c', 'command -v roost'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) {
    candidates.push(path.resolve(path.dirname(realpathSync(which.stdout.trim())), '..'));
  }
  for (const home of candidates) {
    if (
      existsSync(path.join(home, 'bin/roost')) &&
      existsSync(path.join(home, 'tmux/roost.conf')) &&
      existsSync(path.join(home, 'scripts/roost-agent-state'))
    ) {
      return realpathSync(home);
    }
  }
  throw new Error(
    'No roost found for the tests. Set BOARDWALK_TEST_ROOST_HOME to a roost checkout ' +
      '(scripts/fetch-roost makes one at the pinned commit), or put roost on PATH. Tried: ' +
      (candidates.join(', ') || 'nothing'),
  );
}

/**
 * Refuse to run outside scripts/with-canary. Without it, a test that writes
 * to its HOME writes to the real one and nothing would ever say so.
 */
export function requireCanary(): void {
  if (!process.env.BOARDWALK_CANARY) {
    throw new Error(
      'This suite starts roost servers and must run under scripts/with-canary, which checks ' +
        'afterwards that nothing reached the real home: `npm run test:integration` or `npm run test:browser`.',
    );
  }
}

/** Quote one word for /bin/sh. */
export function shq(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Run a program with a timeout. Never throws: the caller reads `code`. */
export function run(
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number; cwd?: string },
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { env: opts.env, cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
        resolve({ code, stdout, stderr: err && !stderr ? String(err.message) : stderr });
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

/**
 * The environment every child of a throwaway server gets: the server itself,
 * its panes, `roost`, and the board. Built from an allowlist (see the file
 * comment). The variable list is issue #3's, which is roost's own sandbox
 * list (tests/lib.sh) plus the pane records and the socket.
 */
function sandboxEnv(dir: string, roostHome: string, socket: string): NodeJS.ProcessEnv {
  const keep = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'CI', 'BOARDWALK_RUN_TOKEN', 'BOARDWALK_CANARY'];
  const env: NodeJS.ProcessEnv = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  Object.assign(env, {
    // roost's own bin first, so a `roost` inside a pane is this roost.
    PATH: `${roostHome}/bin:${process.env.PATH ?? '/usr/bin:/bin'}`,
    // Panes start /bin/sh and never a login shell: a login shell sources rc
    // files, and every helper they run shows as the pane's command for a
    // moment (roost's tests/lib.sh measured it flaking a test).
    SHELL: '/bin/sh',
    HOME: `${dir}/home`,
    XDG_CONFIG_HOME: `${dir}/config`,
    XDG_STATE_HOME: `${dir}/state`,
    XDG_DATA_HOME: `${dir}/data`,
    XDG_CACHE_HOME: `${dir}/cache`,
    // A `tmux -L NAME` anyone runs by mistake lands here, not beside the
    // live agents in the real /tmp/tmux-<uid>/.
    TMUX_TMPDIR: `${dir}/tmux`,
    // Pane records ON, in the sandbox: the board reads `roost read --json`
    // and `roost events`, and both need them.
    ROOST_RECORD_DIR: `${dir}/records`,
    // No saved shapes. roost's tests turn them off the same way; nothing the
    // board reads comes from them.
    ROOST_SHAPE_DIR: '',
    CLAUDE_CONFIG_DIR: `${dir}/claude`,
    CLAUDE_SETTINGS: `${dir}/claude/settings.json`,
    CODEX_HOME: `${dir}/codex`,
    COPILOT_HOME: `${dir}/copilot`,
    PI_CODING_AGENT_DIR: `${dir}/pi/agent`,
    OPENCODE_CONFIG_DIR: `${dir}/opencode`,
    // The board's own state (its sessions and audit log, board.db), where
    // roost puts an extension's. Without it the board writes data/ in the
    // checkout. The board makes the folder, 0700.
    ROOST_EXT_STATE: `${dir}/ext-state`,
    // What roost gives an extension that declares `needs: ["fleet"]`, so the
    // board started with this environment reaches this server and no other.
    ROOST_HOME: roostHome,
    ROOST_SOCKET: socket,
    ROOST_SOCKET_FLAG: '-S',
  });
  return env;
}

export interface SpawnAgentOptions {
  /** Let roost launch the process directly so tmux can report its exit status. */
  captureExit?: boolean;
  /** Consume submitted terminal prompts and start a turn. */
  acceptPrompts?: boolean;
  /** The window name, and the agent's folder name. Letters, digits, `-`. */
  name: string;
  /** Override the displayed window name while keeping a filesystem-safe agent folder. */
  windowName?: string;
  /** Put the working directory inside the server's fake home so the board shows a tilde path. */
  workFromHome?: boolean;
  /** What `roost identify` says. Default `claude`. */
  harness?: string;
  /** Default: a fresh UUID-shaped id that carries the run token. */
  sessionId?: string;
  /** Run `roost identify` before anything else. Default true. */
  identify?: boolean;
  /**
   * The tmux session to start the agent in, made if it is not there yet.
   * Letters, digits, `-`. Default: the session tmux picks, `main` until a
   * test makes another.
   */
  tmuxSession?: string;
  /**
   * The name the agent's process shows to `ps`, as a real harness's does
   * (`claude`). Default: none, so it shows as `node`, which the board's
   * process check (truth table row 2) does not count as a harness.
   */
  processName?: string;
}

let agentCount = 0;

export class RoostServer {
  private stopped = false;

  constructor(
    /** The run's temp directory; everything of this server is under it. */
    readonly dir: string,
    /** `<dir>/roost`. */
    readonly socket: string,
    readonly roostHome: string,
    /** The environment for `roost` and for the board (see sandboxEnv). */
    readonly env: NodeJS.ProcessEnv,
    readonly token: string,
    private readonly reaperPid: number,
  ) {}

  /** `tmux -S <this socket> ...`, and only this socket. */
  tmux(args: string[]): Promise<RunResult> {
    return run('tmux', ['-S', this.socket, ...args], { env: this.env });
  }

  async tmuxSupportsExitStatus(): Promise<boolean> {
    const result = await this.tmux(['display-message', '-p', '#{version}']);
    const version = /(\d+)\.(\d+)/.exec(result.stdout);
    if (result.code !== 0 || !version) throw new Error(`Could not read the test server's tmux version: ${result.stderr || result.stdout}`);
    const [, major, minor] = version;
    return Number(major) > 3 || (Number(major) === 3 && Number(minor) >= 6);
  }

  /** `<roost>/bin/roost ...` against this server. */
  roost(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    return run(path.join(this.roostHome, 'bin/roost'), args, { env: this.env, ...opts });
  }

  async status(): Promise<Status> {
    const r = await this.roost(['status', '--json']);
    if (r.code !== 0) throw new Error(`roost status --json exited ${r.code}: ${r.stderr}`);
    return JSON.parse(r.stdout) as Status;
  }

  /** One pane from `status --json` by `%N`, or undefined when it is gone. */
  async pane(id: string): Promise<StatusPane | undefined> {
    return (await this.status()).panes.find((p) => p.id === id);
  }

  /** Every line of `roost events`, or one pane's. */
  async events(pane?: string): Promise<RoostEvent[]> {
    const r = await this.roost(pane ? ['events', '--pane', pane] : ['events']);
    if (r.code !== 0) throw new Error(`roost events exited ${r.code}: ${r.stderr}`);
    return r.stdout
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as RoostEvent);
  }

  /**
   * Record a process this run started outside tmux (the board, say), so the
   * reaper kills it if the test dies. `group` kills its whole process group,
   * which is right for anything started with `detached: true`.
   */
  track(pid: number, { group = false }: { group?: boolean } = {}): void {
    writeFileSync(path.join(this.dir, 'pids', String(pid)), group ? 'group' : 'pid');
  }

  /**
   * Forget a tracked process once it has ended, so neither stop() nor the
   * reaper signals its pid after the system has given it to someone else.
   * (Each fake agent does the same for itself: it deletes its pid file as it
   * exits.)
   */
  untrack(pid: number): void {
    rmSync(path.join(this.dir, 'pids', String(pid)), { force: true });
  }

  /** Start a fake agent in a new window. Resolves once it has identified. */
  async spawnAgent(opts: SpawnAgentOptions): Promise<FakeAgent> {
    if (!/^[A-Za-z0-9-]{1,40}$/.test(opts.name)) throw new Error(`bad agent name: ${opts.name}`);
    if (opts.processName !== undefined && !/^[A-Za-z0-9.-]{1,15}$/.test(opts.processName)) {
      throw new Error(`bad process name: ${opts.processName}`);
    }
    agentCount += 1;
    const harness = opts.harness ?? 'claude';
    // UUID-shaped, as Claude Code's are, with the run token as its last
    // group, so scripts/with-canary can find it anywhere it leaked to.
    const sessionId = opts.sessionId ?? `${String(agentCount).padStart(8, '0')}-0000-4000-8000-${this.token}`;
    const agentDir = path.join(this.dir, 'agents', opts.name);
    if (existsSync(agentDir)) throw new Error(`an agent named ${opts.name} already exists on this server`);
    const workRoot = opts.workFromHome ? path.join(this.dir, 'home') : this.dir;
    const cwd = path.join(workRoot, 'work', opts.name);
    // Where Claude Code would keep it with CLAUDE_CONFIG_DIR set: one folder
    // per directory, named from the path with each `/` as `-`.
    const transcript = path.join(this.dir, 'claude/projects', cwd.replace(/[/.]/g, '-'), `${sessionId}.jsonl`);
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    mkdirSync(path.dirname(transcript), { recursive: true });
    writeFileSync(
      path.join(agentDir, 'config.json'),
      JSON.stringify({
        roost: path.join(this.roostHome, 'bin/roost'),
        agentState: path.join(this.roostHome, 'scripts/roost-agent-state'),
        fixtures: FIXTURES,
        sessionId,
        cwd,
        harness,
        transcript,
        acceptPrompts: opts.acceptPrompts,
        processName: opts.processName ?? null,
      }),
    );
    writeFileSync(path.join(agentDir, 'commands'), '');

    // `set -m` gives the agent its own process group in the foreground, so
    // tmux names the pane after it (`node`), not after the shell that started
    // it: tmux names a pane after the leader of the terminal's foreground
    // group. When the agent leaves, that shell takes the pane back, which is
    // what a died agent looks like (row 2 of the card spec's truth table). The
    // agent exits 99 to close the pane instead (row 1).
    const script = 'set -m; "$1" "$2" "$3"; [ "$?" = 99 ] && exit 0; ENV= exec /bin/sh';
    const cmd = ['exec /bin/sh -c', shq(script), 'fake-agent', process.execPath, FAKE_AGENT, agentDir].map((w, i) =>
      i < 2 ? w : shq(w),
    );
    const target: string[] = [];
    if (opts.tmuxSession !== undefined) {
      const name = opts.tmuxSession;
      if (!/^[A-Za-z0-9-]{1,40}$/.test(name)) throw new Error(`bad tmux session name: ${name}`);
      // `=` matches the name exactly, not as a prefix of another session's.
      if ((await this.tmux(['has-session', '-t', `=${name}`])).code !== 0) {
        const r = await this.tmux(['new-session', '-d', '-s', name, '-x', '200', '-y', '50', 'ENV= exec /bin/sh']);
        if (r.code !== 0) throw new Error(`new-session ${name} failed (${r.code}): ${r.stderr}`);
      }
      target.push('-t', `=${name}:`);
    }
    const made = opts.captureExit
      ? await this.roost(['spawn', '--json', '--cwd', cwd, opts.name, ...target, process.execPath, FAKE_AGENT, agentDir])
      : await this.tmux([
          'new-window', ...target, '-d', '-P', '-F', '#{pane_id}', '-n', opts.windowName ?? opts.name, '-c', cwd, cmd.join(' '),
        ]);
    if (made.code !== 0) throw new Error(`starting ${opts.name} failed (${made.code}): ${made.stderr}`);
    const pane = opts.captureExit ? JSON.parse(made.stdout).pane : made.stdout.trim();
    if (typeof pane !== 'string' || !/^%\d+$/.test(pane)) throw new Error(`no pane reported for ${opts.name}`);

    const agent = new FakeAgent(this, opts.name, agentDir, pane, sessionId, cwd, transcript, harness);
    await waitFor(() => existsSync(path.join(agentDir, 'pid')), { what: `the fake agent ${opts.name} to start` });
    if (opts.identify ?? true) {
      await agent.run('identify');
      await waitFor(async () => (await this.pane(pane))?.session_id === sessionId, {
        what: `roost to list ${opts.name} with its session id`,
      });
    }
    return agent;
  }

  /**
   * Tear the server down by its socket, end every process the run recorded,
   * and remove the directory. Safe to call twice.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const pids = recordedPids(this.dir);
    for (const { pid, group } of pids) signal(pid, group, 'SIGTERM');
    await this.tmux(['kill-server']);
    try {
      await waitFor(async () => (await this.tmux(['has-session'])).code !== 0, {
        what: 'the throwaway tmux server to stop',
        limitMs: 10_000,
      });
      await waitFor(() => pids.every(({ pid }) => !alive(pid)), {
        what: 'every process of the run to end',
        limitMs: 10_000,
      });
    } finally {
      for (const { pid, group } of pids) signal(pid, group, 'SIGKILL');
      rmSync(this.dir, { recursive: true, force: true });
      // The reaper exits by itself once the directory is gone; this only
      // saves it the wait.
      signal(this.reaperPid, false, 'SIGTERM');
    }
  }
}

/** Every pid the run recorded: the fake agents' and the tracked ones. */
function recordedPids(dir: string): { pid: number; group: boolean }[] {
  const out: { pid: number; group: boolean }[] = [];
  const read = (f: string) => {
    try {
      return readFileSync(f, 'utf8').trim();
    } catch {
      return '';
    }
  };
  for (const sub of ['agents', 'pids']) {
    let names: string[] = [];
    try {
      names = readdirSync(path.join(dir, sub)).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      if (sub === 'agents') {
        const pid = Number(read(path.join(dir, sub, n, 'pid')));
        if (pid > 1) out.push({ pid, group: false });
      } else {
        const pid = Number(n);
        if (pid > 1) out.push({ pid, group: read(path.join(dir, sub, n)) === 'group' });
      }
    }
  }
  return out;
}

function signal(pid: number, group: boolean, sig: NodeJS.Signals): void {
  try {
    process.kill(group ? -pid : pid, sig);
  } catch {
    // Already gone.
  }
}

/**
 * Start a throwaway roost server. The caller must `await server.stop()` in
 * an `afterAll` (or a Playwright fixture's teardown); the reaper covers a
 * test that dies before it gets there.
 */
export async function startRoostServer(): Promise<RoostServer> {
  requireCanary();
  const roostHome = findRoostHome();
  const token = runToken();
  // /tmp, not os.tmpdir(): a unix socket path has a limit of about 104 bytes
  // and macOS's os.tmpdir() is a long /var/folders path. realpath, because
  // macOS /tmp is a symlink and tmux, roost and ps all report the real path.
  const dir = realpathSync(mkdtempSync(`/tmp/bw-${token}-`));
  const socket = path.join(dir, 'roost');
  for (const sub of ['home', 'config', 'state', 'data', 'cache', 'tmux', 'records', 'claude', 'codex', 'copilot', 'pi/agent', 'opencode', 'agents', 'pids', 'work']) {
    mkdirSync(path.join(dir, sub), { recursive: true });
  }
  const env = sandboxEnv(dir, roostHome, socket);

  // The reaper starts before the server, so there is no moment when a server
  // exists and nothing would clean it up. `detached` puts it in a session of
  // its own: a Ctrl-C reaches the test's process group, not the reaper.
  const reaper = spawn('/bin/sh', [REAPER, dir, socket, String(process.pid)], {
    detached: true,
    stdio: 'ignore',
    env,
  });
  reaper.unref();
  if (!reaper.pid) throw new Error('could not start the reaper');

  const server = new RoostServer(dir, socket, roostHome, env, token, reaper.pid);
  try {
    // `-f /dev/null`, then roost's own config by hand: the shape of roost's
    // server_init (bin/roost) without the user's conf or the harness wiring,
    // which a test server has no use for. roost.conf is what runs `roost
    // events --reconcile` when a pane closes, so a `closed` line needs it.
    const steps: string[][] = [
      ['-f', '/dev/null', 'new-session', '-d', '-s', 'main', '-x', '200', '-y', '50', 'ENV= exec /bin/sh'],
      ['set-environment', '-g', 'ROOST_HOME', roostHome],
      ['set-option', '-g', '@roost-home', roostHome],
      ['set-environment', '-g', 'PATH', `${roostHome}/scripts:${env.PATH}`],
      ['source-file', path.join(roostHome, 'tmux/roost.conf')],
    ];
    for (const step of steps) {
      const r = await server.tmux(step);
      if (r.code !== 0) throw new Error(`tmux ${step.join(' ')} failed (${r.code}): ${r.stderr}`);
    }
    const st = await server.status();
    if (!st.running || st.socket !== socket || st.socket_kind !== 'path') {
      throw new Error(`roost does not see the throwaway server: ${JSON.stringify(st)}`);
    }
  } catch (err) {
    await server.stop();
    throw err;
  }
  return server;
}

/** One line of the fake agent's `done` file. */
interface Ack {
  n: number;
  ok: boolean;
  error?: string;
}

/**
 * A fake agent: test/lib/fake-agent.mjs in a pane, driven by a command file.
 * Each method appends one command, waits until the agent says it ran it, and
 * then waits until roost reports the change it causes.
 */
export class FakeAgent {
  private sent = 0;

  constructor(
    readonly server: RoostServer,
    readonly name: string,
    readonly dir: string,
    /** The pane's `%N`. */
    readonly pane: string,
    readonly sessionId: string,
    readonly cwd: string,
    readonly transcript: string,
    readonly harness: string,
  ) {}

  /**
   * Append commands to the command file, one at a time, each waiting for the
   * agent's acknowledgement. Throws when the agent reports a failure. The
   * verbs are listed at the top of fake-agent.mjs.
   */
  async run(...lines: string[]): Promise<void> {
    for (const line of lines) {
      if (/[\r\n]/.test(line)) throw new Error('one command per line: use a JSON string for text with newlines');
      appendFileSync(path.join(this.dir, 'commands'), `${line}\n`);
      this.sent += 1;
      const n = this.sent;
      const ack = await waitFor(() => this.ack(n), { what: `the fake agent ${this.name} to run "${line}"` });
      if (!ack.ok) throw new Error(`fake agent ${this.name}: "${line}" failed: ${ack.error}`);
    }
  }

  private ack(n: number): Ack | undefined {
    let text = '';
    try {
      text = readFileSync(path.join(this.dir, 'done'), 'utf8');
    } catch {
      return undefined;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const a = JSON.parse(line) as Ack;
      if (a.n === n) return a;
    }
    return undefined;
  }

  /** This agent's pane in `status --json`. */
  status(): Promise<StatusPane | undefined> {
    return this.server.pane(this.pane);
  }

  /** Wait until roost reports this pane in `state`. */
  async expectState(state: string | null): Promise<StatusPane> {
    return waitFor(
      async () => {
        const p = await this.status();
        return p && p.state === state ? p : undefined;
      },
      { what: `roost to report ${this.name} (${this.pane}) as ${state}` },
    );
  }

  /** A turn starts: the badge goes to `working`. */
  async working(): Promise<StatusPane> {
    await this.run('working');
    return this.expectState('working');
  }

  /** Nothing is happening: `idle`. */
  async idle(): Promise<StatusPane> {
    await this.run('idle');
    return this.expectState('idle');
  }

  /**
   * The turn ends: the reply is recorded with `roost reply`, then the badge
   * goes to `done`.
   */
  async done(reply?: string): Promise<StatusPane> {
    if (reply !== undefined) await this.run(`reply ${JSON.stringify(reply)}`);
    await this.run('done');
    return this.expectState('done');
  }

  /**
   * A permission dialog opens, through roost's Claude Code PermissionRequest
   * hook, so the pane carries a `dialog` and roost knows what it asks.
   * `blocked()` with no tool is a plain `roost state blocked`.
   */
  async blocked(tool?: string, input: Record<string, unknown> = {}): Promise<StatusPane> {
    if (tool === undefined) {
      await this.run('blocked');
    } else {
      await this.run(
        `hook blocked --permission-request-hook permission-request.json ${JSON.stringify({ tool_name: tool, tool_input: input })}`,
      );
    }
    return this.expectState('blocked');
  }

  /**
   * The turn ends with work still running in the background: roost's Stop
   * hook with `count` running tasks holds the pane at `working` and counts
   * them. The pane must be `working` first, as after a prompt.
   */
  async background(count: number, reply = 'Started the work in the background.'): Promise<StatusPane> {
    const tasks = Array.from({ length: count }, (_, i) => ({
      id: `b${String(i + 1).padStart(8, '0')}`,
      type: 'shell',
      status: 'running',
      description: `background task ${i + 1}`,
      command: 'sleep 600',
    }));
    await this.run(
      `hook done --stop-hook stop.json ${JSON.stringify({ last_assistant_message: reply, background_tasks: tasks })}`,
    );
    return waitFor(
      async () => {
        const p = await this.status();
        return p && p.state === 'working' && p.background === count ? p : undefined;
      },
      { what: `roost to hold ${this.name} with ${count} background task(s)` },
    );
  }

  /**
   * The turn fails. With a kind (`rate_limit`, `model_not_found`, ...) it
   * goes through roost's Claude Code StopFailure hook, which records why;
   * without one it is a plain `roost state error`.
   */
  async error(kind?: string): Promise<StatusPane> {
    if (kind === undefined) await this.run('error');
    else await this.run(`hook error --stop-failure-hook stop-failure.json ${JSON.stringify({ error: kind })}`);
    return this.expectState('error');
  }

  /** Append a fixture from test/fixtures/transcripts to this agent's transcript. */
  async transcriptAppend(fixture: string): Promise<void> {
    await this.run(`transcript ${fixture}`);
  }

  /**
   * The agent exits and the shell under it takes the pane back. The badge
   * stays as it was: a died agent (row 2 of the truth table).
   */
  async die(): Promise<StatusPane> {
    await this.run('die');
    return waitFor(
      async () => {
        const p = await this.status();
        return p && /^(sh|bash|dash|zsh|fish)$/.test(p.command) ? p : undefined;
      },
      { what: `a shell to take ${this.name}'s pane back` },
    );
  }

  /**
   * The agent runs a shell command in the foreground for `seconds`, as a
   * harness runs a tool call, and stays alive above it: tmux names the pane
   * after the shell, and the badge stays as it was. Resolves once
   * `status --json` shows the shell.
   */
  async foreground(seconds: number): Promise<StatusPane> {
    await this.run(`foreground ${seconds}`);
    return waitFor(
      async () => {
        const p = await this.status();
        return p && /^(sh|bash|dash|zsh|fish)$/.test(p.command) ? p : undefined;
      },
      { what: `a shell to run in the foreground of ${this.name}'s pane` },
    );
  }

  /** The agent exits and its pane closes: roost writes a `closed` line. */
  async close(status?: 0 | 1): Promise<RoostEvent> {
    await this.run(status === undefined ? 'exit' : `exit ${status}`);
    await waitFor(async () => (await this.status()) === undefined, { what: `${this.name}'s pane to close` });
    return this.expectClosed();
  }

  /** Wait for the close when a test closed the pane from outside the agent. */
  async expectClosed(): Promise<RoostEvent> {
    return waitFor(
      async () => (await this.server.events(this.pane)).find((e) => e.event === 'closed'),
      { what: `roost to log ${this.name}'s pane as closed` },
    );
  }
}
