// fake-agent.mjs AGENT_DIR: a stand-in agent that runs in a pane of a
// throwaway roost server and does what its command file says.
//
// test/lib/roost-server.ts starts it (spawnAgent) and drives it (FakeAgent).
// It reads AGENT_DIR/config.json once, writes its pid to AGENT_DIR/pid, then
// runs each new line of AGENT_DIR/commands in order and appends one JSON line
// per command to AGENT_DIR/done: {"n":1,"ok":true}, or "ok":false with
// "error". A test waits for that line, so no step waits on a pause.
//
// It reports to roost the way an agent does: through the public verbs
// (`roost state`, `roost identify`, `roost reply`, `roost ask`), and, for what only a
// harness hook can say (a dialog, background work, an API error), through
// roost's own hook script with a Claude Code shaped payload from
// test/fixtures/hooks. It runs inside the pane, so roost's check that a
// report comes from the pane's own processes passes for real.
//
// Commands, one per line:
//
//   identify                     roost identify with the config's session id,
//                                directory, harness and transcript
//   working|idle|blocked|done|error
//                                roost state STATE; fails unless roost says the
//                                badge landed (`recorded` in its --json answer)
//   ask                          mark a turn as waiting through roost ask
//   send JSON                   send [target, from, prompt] inside this pane
//   reply TEXT                   roost reply, TEXT on stdin. TEXT that starts
//                                with `"` is a JSON string (for newlines)
//   hook STATE FLAG FIXTURE [JSON]
//                                roost's hook script, STATE FLAG, with the
//                                payload test/fixtures/hooks/FIXTURE; JSON's
//                                keys replace the payload's
//   transcript FIXTURE           append test/fixtures/transcripts/FIXTURE to
//                                the transcript
//   foreground SECONDS           run a shell command for SECONDS in the
//                                foreground of the pane's terminal, as a
//                                harness runs a tool call, and go on reading
//                                commands meanwhile: tmux names the pane after
//                                that shell while this agent is alive
//   die                          exit; the shell under the agent keeps the pane
//   exit [0|1]                   close the pane, optionally with a native status
//
// In FIXTURE files, {{session_id}}, {{cwd}}, {{transcript}} and {{now}} (an
// ISO time) are filled in, JSON-escaped.
//
// With `processName` in its config, the agent's process shows to `ps` under
// that name (`claude`), as a real harness's does, so the board's process
// check (server/fleet/processes.ts) finds a harness alive in the pane. Without
// it the process is `node`, which is no harness.
//
// It never outlives its run: it exits when its pane's shell goes (its parent
// changes), when AGENT_DIR is removed, on SIGHUP or SIGTERM, and after an
// hour in any case.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) {
  process.stderr.write('usage: fake-agent.mjs AGENT_DIR\n');
  process.exit(2);
}
const config = JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8'));
// Before anything else, so no read of the process table sees `node` after
// the agent has started. On macOS `ps` shows argv[0], which this rewrites;
// on Linux Node also sets the process's name, which `ps` shows.
if (config.processName) process.title = config.processName;
const commandsFile = path.join(dir, 'commands');
const doneFile = path.join(dir, 'done');
const parent = process.ppid;
const started = Date.now();
const LIFETIME_MS = 60 * 60 * 1000;

for (const sig of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
const pidFile = path.join(dir, 'pid');
writeFileSync(pidFile, String(process.pid));
// Gone with the process, so nothing that cleans up later signals this pid
// after the system has handed it to some other program.
process.on('exit', () => rmSync(pidFile, { force: true }));
process.stdout.write(`fake agent ${path.basename(dir)}: session ${config.sessionId}\n`);

function fill(text) {
  const values = {
    session_id: config.sessionId,
    cwd: config.cwd,
    transcript: config.transcript,
    now: new Date().toISOString(),
  };
  return text.replace(/\{\{(session_id|cwd|transcript|now)\}\}/g, (_, k) => JSON.stringify(values[k]).slice(1, -1));
}

function sh(file, args, input) {
  return execFileSync(file, args, {
    input: input ?? '',
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function setState(state) {
  const out = sh(config.roost, ['state', state, '--json']);
  const answer = JSON.parse(out);
  if (!answer.recorded) throw new Error(`roost did not record ${state}: ${out.trim()}`);
}

function text(rest) {
  return rest.startsWith('"') ? JSON.parse(rest) : rest;
}

const verbs = {
  identify() {
    sh(config.roost, [
      'identify',
      '--session', config.sessionId,
      '--cwd', config.cwd,
      '--harness', config.harness,
      '--transcript', config.transcript,
    ]);
  },
  working: () => setState('working'),
  ask: () => sh(config.roost, ['ask']),
  idle: () => setState('idle'),
  blocked: () => setState('blocked'),
  done: () => setState('done'),
  error: () => setState('error'),
  send(rest) {
    const [target, from, prompt] = JSON.parse(rest);
    sh(config.roost, ['send', '--from', from, target, prompt]);
  },
  reply(rest) {
    sh(config.roost, ['reply'], text(rest));
  },
  hook(rest) {
    const m = /^(\S+) (\S+) (\S+)(?: (.*))?$/.exec(rest);
    if (!m) throw new Error('usage: hook STATE FLAG FIXTURE [JSON]');
    const [, state, flag, fixture, extra] = m;
    const payload = JSON.parse(fill(readFileSync(path.join(config.fixtures, 'hooks', fixture), 'utf8')));
    if (extra) Object.assign(payload, JSON.parse(extra));
    sh(config.agentState, [state, flag], JSON.stringify(payload));
  },
  transcript(rest) {
    const body = fill(readFileSync(path.join(config.fixtures, 'transcripts', rest), 'utf8'));
    appendFileSync(config.transcript, body.endsWith('\n') ? body : `${body}\n`);
  },
  foreground(rest) {
    if (!/^[1-9][0-9]{0,3}$/.test(rest)) throw new Error('usage: foreground SECONDS');
    // An agent that reads the terminal would be stopped (SIGTTIN) while the
    // shell holds it, so the two do not mix.
    if (config.acceptPrompts) throw new Error('foreground cannot run in an agent that accepts prompts');
    // `set -m` runs the inner shell as its own process group and hands it the
    // terminal, so tmux names the pane after it: `sh`, as it names a shell
    // that Codex runs a tool call in. The outer shell gives the terminal back
    // to this agent's group when the command ends. The trailing `:` keeps a
    // shell from replacing itself with its last command. Not waited for: the
    // agent goes on reading commands, as a harness goes on running. It needs
    // the terminal on its own descriptors, so stdio is inherited.
    const child = spawn('/bin/sh', ['-c', 'set -m; /bin/sh -c "sleep $1; :"; :', 'foreground', rest], {
      stdio: 'inherit',
    });
    child.on('error', () => undefined);
  },
};

let ran = 0;
let carry = '';
let offset = 0;

function ack(n, ok, error) {
  appendFileSync(doneFile, `${JSON.stringify(ok ? { n, ok } : { n, ok, error: String(error).slice(0, 2000) })}\n`);
}

function step() {
  if (process.ppid !== parent || !existsSync(dir) || Date.now() - started > LIFETIME_MS) process.exit(0);
  const all = readFileSync(commandsFile);
  if (all.length > offset) {
    carry += all.subarray(offset).toString('utf8');
    offset = all.length;
  }
  let nl;
  while ((nl = carry.indexOf('\n')) >= 0) {
    const line = carry.slice(0, nl);
    carry = carry.slice(nl + 1);
    if (!line.trim()) continue;
    ran += 1;
    const sp = line.indexOf(' ');
    const verb = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : line.slice(sp + 1);
    if (verb === 'die' || verb === 'exit') {
      ack(ran, true);
      process.exit(verb === 'die' || rest === '0' ? 0 : rest === '1' ? 1 : 99);
    }
    try {
      if (!(verb in verbs)) throw new Error(`unknown command: ${verb}`);
      verbs[verb](rest);
      ack(ran, true);
    } catch (err) {
      const e = /** @type {{stderr?: string, message?: string}} */ (err);
      ack(ran, false, `${e.message ?? err}${e.stderr ? `\n${e.stderr}` : ''}`);
    }
  }
}

if (config.acceptPrompts) {
  // The throwaway pane has a terminal. Only a submitted line can start
  // this agent, so the send tests exercise the real roost delivery path.
  process.stdin.setEncoding('utf8');
  let input = '';
  process.stdin.on('data', (chunk) => {
    const submitted = (input + chunk).split(/[\r\n]/);
    input = submitted.pop();
    if (submitted.some((line) => line.replace(/\x1b\[20[01]~/g, '').trim())) setState('working');
  });
}

setInterval(step, 25);
