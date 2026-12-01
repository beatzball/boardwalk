// board-build.mjs: what one full board build costs on a live roost server.
// Issue #10 item 1; the numbers are in docs/findings.md.
//
//   node scripts/measure/board-build.mjs [runs] [path/to/roost]
//
// Read-only. It runs `roost status --json`, one tmux `list-panes` on the
// socket status names (never a bare tmux), and reads the tail of every
// transcript status lists. It prints timings and counts only, never any text
// from a transcript.
//
// The transcript "summary" here is a stand-in for #5's: it reads backwards in
// 256 KiB steps until it holds the last prompt a person typed, and notes
// whether a reply and a usage record were seen on the way. That is the
// read-and-parse cost a real summary pays; #5's rules will differ in detail.
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const runs = Number(process.argv[2] || 10);
const roost = process.argv[3] || 'roost';
const CHUNK = 256 * 1024, CAP = 16 * 1024 * 1024;

const run = (cmd, args) => new Promise((res, rej) =>
  execFile(cmd, args, { maxBuffer: 64 << 20, timeout: 10000 }, (e, out) => e ? rej(e) : res(out)));

// Is this line a prompt a person typed? Claude Code: a user record whose content
// is text, not a tool result, not meta. Codex: an event_msg user_message.
function isPrompt(o) {
  if (o.type === 'event_msg') return o.payload?.type === 'user_message';
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return false;
  const c = o.message?.content;
  if (typeof c === 'string') return !c.startsWith('<');
  return Array.isArray(c) && c.some(b => b.type === 'text') && !c.some(b => b.type === 'tool_result');
}

// Read backwards in CHUNK steps until the last prompt is in the window.
// Returns bytes read and whether the prompt, a reply and a usage were found.
async function summarise(path) {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    let start = size, buf = Buffer.alloc(0), found = {};
    while (start > 0 && buf.length < CAP) {
      const n = Math.min(CHUNK, start); start -= n;
      const b = Buffer.alloc(n); await fh.read(b, 0, n, start);
      buf = Buffer.concat([b, buf]);
      const lines = buf.toString('utf8').split('\n');
      if (start > 0) lines.shift();            // first line may be cut
      found = {};
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        let o; try { o = JSON.parse(lines[i]); } catch { continue; }
        if (!found.reply && (o.type === 'assistant' || o.payload?.type === 'agent_message')) found.reply = true;
        if (!found.usage && (o.message?.usage || o.payload?.type === 'token_count')) found.usage = true;
        if (isPrompt(o)) { found.prompt = true; break; }
      }
      if (found.prompt) break;
    }
    return { bytes: size - start, size, ...found };
  } finally { await fh.close(); }
}

const ms = t => Math.round((performance.now() - t) * 10) / 10;
const stats = a => { const s = [...a].sort((x, y) => x - y); return { med: s[s.length >> 1], max: s.at(-1) }; };
const rows = { status: [], options: [], summSeq: [], summPar: [], total: [] };
let last;
for (let r = 0; r < runs; r++) {
  const t0 = performance.now();
  const d = JSON.parse(await run(roost, ['status', '--json']));
  rows.status.push(ms(t0));
  const flag = d.socket_kind === 'path' ? '-S' : '-L';
  const t1 = performance.now();
  // The pane options the card needs, for every pane in one call (spec §3).
  await run('tmux', [flag, d.socket, 'list-panes', '-a', '-F', '#{pane_id}\t#{@roost-blocked-on}\t#{@roost-error-reason}']);
  rows.options.push(ms(t1));
  const paths = d.panes.map(p => p.transcript).filter(Boolean);
  const t2 = performance.now();
  for (const p of paths) await summarise(p).catch(() => null);
  rows.summSeq.push(ms(t2));
  const t3 = performance.now();
  last = await Promise.all(paths.map(p => summarise(p).catch(() => null)));
  rows.summPar.push(ms(t3));
  rows.total.push(rows.status.at(-1) + rows.options.at(-1) + rows.summPar.at(-1));
  if (r === 0) console.log(`panes=${d.panes.length} transcripts=${paths.length}`);
}
for (const [k, v] of Object.entries(rows)) console.log(k.padEnd(8), JSON.stringify(stats(v)));
const ok = last.filter(Boolean);
const kb = ok.map(s => s.bytes / 1024).sort((a, b) => a - b);
console.log('tail KiB read per transcript: med', Math.round(kb[kb.length >> 1]), 'p90', Math.round(kb[Math.floor(kb.length * .9)]), 'max', Math.round(kb.at(-1)));
console.log('found prompt', ok.filter(s => s.prompt).length, 'reply', ok.filter(s => s.reply).length, 'usage', ok.filter(s => s.usage).length, 'of', ok.length);
