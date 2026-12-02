// transcripts.mjs: the record shapes the transcript summary relies on (issue #5).
// The numbers are in docs/findings.md, "Transcripts".
//
//   node scripts/measure/transcripts.mjs [files]
//
// Read-only. It reads the newest `files` (default 250) Claude Code transcripts
// under ~/.claude/projects and Codex rollouts under ~/.codex/sessions, the last
// 16 MiB of each. It prints counts, record types, key names and the values of
// enum-like fields only. It never prints text from a conversation: a value
// that is not a short identifier is printed as its type.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIMIT = Number(process.argv[2] || 250);
const TAIL = 16 * 1024 * 1024;

/** A value safe to print: a short identifier, or else its type. */
const ident = (v) =>
  typeof v === 'string' && v.length < 48 && /^[A-Za-z0-9_.:<>[\]-]+$/.test(v) ? v : v === undefined ? 'absent' : v === null ? 'null' : typeof v;

class Counter extends Map {
  add(key, n = 1) {
    this.set(key, (this.get(key) ?? 0) + n);
  }
  print(title) {
    console.log(`\n${title}`);
    for (const [k, n] of [...this].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${String(n).padStart(7)}  ${k}`);
  }
}

/** The newest `.jsonl` files under `root`, newest first. */
function newest(root, { depth = Infinity, minSize = 0 } = {}) {
  const out = [];
  const walk = (dir, d) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && d > 0 && e.name !== 'subagents') walk(p, d - 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const s = fs.statSync(p);
        if (s.size >= minSize) out.push({ p, m: s.mtimeMs, size: s.size });
      }
    }
  };
  walk(root, depth);
  return out.sort((a, b) => b.m - a.m).slice(0, LIMIT);
}

/** The records in the last 16 MiB of a file, oldest first, each with its distance from the end. */
function tailRecords({ p, size }) {
  const len = Math.min(size, TAIL);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(p, 'r');
  try {
    fs.readSync(fd, buf, 0, len, size - len);
  } finally {
    fs.closeSync(fd);
  }
  const recs = [];
  let start = len < size ? buf.indexOf(10) + 1 : 0;
  while (start < len) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = len;
    try {
      recs.push({ r: JSON.parse(buf.subarray(start, end).toString('utf8')), back: len - start });
    } catch {
      // A line cut by the write in progress.
    }
    start = end + 1;
  }
  return recs;
}

const percentile = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  const v = s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return v === undefined || v === Infinity ? 'none' : `${Math.round(v / 1024)}K`;
};

/** The question test as first written (card spec, section 7, until 2026-12-02): the last line only. */
const endsOnQuestionBefore = (t) => {
  const last = t.trimEnd();
  const line = last.slice(last.lastIndexOf('\n') + 1);
  let end = line.length;
  while (end > 0 && (line[end - 1].trim() === '' || '*_)`'.includes(line[end - 1]))) end--;
  return end > 0 && line[end - 1] === '?';
};

/**
 * The question test since 2026-12-02 (#28), as server/transcript/text.ts has
 * it: skip trailing list items, then a trailing note in round brackets, then
 * test the last line. Kept in step with that file by hand.
 */
const endsOnQuestion = (t) => {
  const lines = t.split('\n');
  let i = lines.length - 1;
  const blank = () => lines[i].trim() === '';
  const item = () => /^\s*(?:[-*] |\d+\. )/.test(lines[i]);
  while (i >= 0 && (blank() || item())) i--;
  if (i < 0) return false;
  let line = lines[i];
  let end = line.length;
  while (end > 0 && (line[end - 1].trim() === '' || '*_'.includes(line[end - 1]))) end--;
  if (line[end - 1] === ')') {
    for (let k = end - 1, depth = 0; k >= 0; k--) {
      if (line[k] === ')') depth++;
      else if (line[k] === '(' && --depth === 0) {
        line = line.slice(0, k);
        break;
      }
    }
  }
  if (line.trim() === '') {
    for (i--; i >= 0 && blank(); i--);
    if (i < 0) return false;
    line = lines[i];
  }
  return endsOnQuestionBefore(line);
};

/**
 * The peck rule since 2026-12-02 (#73), as server/transcript/text.ts has it:
 * the last line that is not blank is the peck skill's fixed closing line,
 * with at most one `>` before it. Kept in step with that file by hand.
 */
const PECK_CLOSING_LINE = 'Reply `defaults` to take every recommendation, or answer only the ones you want to change.';
const lastLine = (t) => {
  const last = t.trimEnd();
  return last.slice(last.lastIndexOf('\n') + 1).trim();
};
const endsOnPeck = (t) => {
  const line = lastLine(t);
  return line === PECK_CLOSING_LINE || (line[0] === '>' && line.slice(1).trim() === PECK_CLOSING_LINE);
};
/** A peck's first question, as the card shows it: a line that opens `**Q1` and then no digit. */
const hasFirstQuestion = (t) => t.split('\n').some((l) => /^\s*\*\*Q1(?!\d)/.test(l));

function claude() {
  const files = newest(path.join(os.homedir(), '.claude', 'projects'), { depth: 1 });
  console.log(`# Claude Code: ${files.length} newest transcripts`);
  const versions = new Counter();
  const kinds = new Counter();
  const errors = new Counter();
  const queue = new Counter();
  const turnEnds = new Counter();
  let usageMessages = 0;
  let usageDiffer = 0;
  let queueUnderflow = 0;
  let queueLeft = 0;
  let finished = 0;
  let question = 0;
  let questionBefore = 0;
  let nearMiss = 0;
  let peck = 0;
  let peckQuoted = 0;
  let peckNoQ1 = 0;
  let peckMissedBefore = 0;
  let defaultsElse = 0;
  for (const f of files) {
    const recs = tailRecords(f);
    const usageById = new Map();
    const fifo = [];
    let version = 'absent';
    for (const [i, { r }] of recs.entries()) {
      if (r.version) version = ident(r.version);
      if (r.isSidechain) continue;
      if (r.type === 'user') {
        const c = r.message?.content;
        const shape = typeof c === 'string' ? (c.startsWith('<') ? `string ${ident(c.match(/^<([a-z-]+)>/)?.[1])}` : 'string') : Array.isArray(c) ? `array ${c.map((b) => ident(b.type)).join('+')}` : ident(c);
        const flags = [r.isMeta && 'isMeta', r.isCompactSummary && 'isCompactSummary', 'interruptedMessageId' in r && 'interruptedMessageId', 'toolUseResult' in r && 'toolUseResult'].filter(Boolean);
        kinds.add(`user origin=${ident(r.origin?.kind)} source=${ident(r.promptSource)} ${shape} ${flags.join(',')}`);
      } else if (r.type === 'attachment' && r.attachment?.type === 'queued_command') {
        kinds.add(`attachment queued_command mode=${ident(r.attachment.commandMode)} origin=${ident(r.attachment.origin?.kind)} prompt=${typeof r.attachment.prompt}`);
      } else if (r.type === 'assistant') {
        const m = r.message ?? {};
        if (r.isApiErrorMessage) errors.add(`error=${ident(r.error)} apiError=${ident(r.apiError)} stop=${ident(m.stop_reason)} model=${ident(m.model)}`);
        if (m.id && m.usage && m.model !== '<synthetic>') {
          const u = JSON.stringify(m.usage);
          if (!usageById.has(m.id)) {
            usageById.set(m.id, u);
            usageMessages++;
          } else if (usageById.get(m.id) !== u) usageDiffer++;
        }
      } else if (r.type === 'queue-operation') {
        queue.add(`${ident(r.operation)}${r.reason ? ` reason=${ident(r.reason)}` : ''}`);
        if (r.operation === 'enqueue') fifo.push(r.content);
        else if (r.operation === 'dequeue') fifo.shift() === undefined && queueUnderflow++;
        else if (r.operation === 'popAll') fifo.length = 0;
        else if (r.operation === 'remove') {
          const at = fifo.indexOf(r.content);
          if (at >= 0) fifo.splice(at, 1);
        }
      } else if (r.type === 'system' && r.subtype === 'turn_duration') {
        // The three records before the end of a turn, and the question test on its reply.
        turnEnds.add(recs.slice(Math.max(0, i - 3), i).map(({ r: x }) => `${ident(x.type)}:${ident(x.subtype ?? x.message?.stop_reason)}`).join(' > '));
        for (let j = i - 1; j >= 0; j--) {
          const x = recs[j].r;
          if (x.type === 'user' && !x.isSidechain && !('toolUseResult' in x)) break;
          if (x.type !== 'assistant' || x.isSidechain || x.message?.model === '<synthetic>') continue;
          const text = (x.message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
          if (!text) continue;
          finished++;
          if (endsOnQuestionBefore(text)) questionBefore++;
          if (endsOnPeck(text)) {
            peck++;
            if (lastLine(text)[0] === '>') peckQuoted++;
            if (!hasFirstQuestion(text)) peckNoQ1++;
            // The question test before #73 is the question mark rule alone.
            if (!endsOnQuestion(text)) peckMissedBefore++;
          } else if (lastLine(text).includes('`defaults`')) defaultsElse++;
          if (endsOnQuestion(text)) question++;
          else if (!endsOnPeck(text) && /\?/.test(text.replace(/\s+$/, '').split('\n').slice(-3).join('\n'))) nearMiss++;
          break;
        }
      }
    }
    queueLeft += fifo.length;
    versions.add(version);
  }
  versions.print('newest version in each transcript');
  kinds.print('user records: origin, promptSource, content shape, flags');
  errors.print('API error records');
  queue.print('queue operations');
  console.log(`  as a FIFO: ${queueUnderflow} dequeues of an empty queue, ${queueLeft} left queued at the end`);
  turnEnds.print('the three records before turn_duration');
  console.log(`\nusage: ${usageMessages} messages with usage, ${usageDiffer} records whose usage differs from the first of its message`);
  console.log(`question test: ${finished} finished turns, ${question} end on a question by the question mark rule (${questionBefore} by the rule before #28), ${nearMiss} more have "?" in their last 3 lines`);
  console.log(`peck rule (#73): ${peck} end on the peck's closing line (${peckQuoted} as a quote, ${peckNoQ1} with no **Q1 line); the test before #73 missed ${peckMissedBefore} of them; ${defaultsElse} more end on another line that names \`defaults\``);

  // How far from the end each record a card needs lies, in transcripts over 1 MiB.
  const big = newest(path.join(os.homedir(), '.claude', 'projects'), { depth: 1, minSize: 1 << 20 }).slice(0, 120);
  const dist = { 'ai-title': [], 'last-prompt': [], 'typed prompt': [], cwd: [], usage: [] };
  for (const f of big) {
    const found = {};
    for (const { r, back } of tailRecords(f).reverse()) {
      const hit = (k) => !(k in found) && (found[k] = back);
      if (r.type === 'ai-title') hit('ai-title');
      if (r.type === 'last-prompt') hit('last-prompt');
      if (r.type === 'user' && !r.isSidechain && r.origin?.kind === 'human') hit('typed prompt');
      if (r.cwd) hit('cwd');
      if (r.type === 'assistant' && r.message?.usage) hit('usage');
      if (Object.keys(found).length === 5) break;
    }
    for (const k of Object.keys(dist)) dist[k].push(found[k] ?? Infinity);
  }
  console.log(`\ndistance from the end, ${big.length} transcripts over 1 MiB (within the last 16 MiB)`);
  for (const [k, xs] of Object.entries(dist)) {
    console.log(`  ${k.padEnd(13)} p50 ${percentile(xs, 0.5)}  p90 ${percentile(xs, 0.9)}  max ${percentile(xs, 0.999)}  not found ${xs.filter((x) => x === Infinity).length}`);
  }
}

function codex() {
  const home = path.join(os.homedir(), '.codex');
  const files = newest(path.join(home, 'sessions'));
  console.log(`\n# Codex: ${files.length} newest rollouts`);
  const versions = new Counter();
  const sources = new Counter();
  const order = new Counter();
  const aborted = new Counter();
  const triggers = new Counter();
  const windows = new Counter();
  const tools = new Counter();
  let steering = 0;
  let firstIsMeta = 0;
  for (const f of files) {
    const recs = tailRecords(f);
    const first = f.size <= TAIL ? recs[0]?.r : null;
    if (first?.type === 'session_meta') {
      firstIsMeta++;
      versions.add(ident(first.payload?.cli_version));
      const s = first.payload?.source;
      sources.add(typeof s === 'object' && s ? `object ${Object.keys(s).join(',')}` : ident(s));
    }
    let prompts = 0;
    let seq = [];
    for (const { r } of recs) {
      const p = r.payload ?? {};
      const kind = r.type === 'event_msg' ? (p.type === 'item_completed' ? `item:${ident(p.item?.type)}` : `event:${ident(p.type)}`) : `${ident(r.type)}:${ident(p.type)}`;
      if (p.type === 'task_started') {
        if (prompts > 1) steering++;
        prompts = 0;
        seq = [];
        triggers.add(ident(p.turn_attribution?.turn_trigger));
        windows.add(ident(String(p.model_context_window)));
      }
      if (p.type === 'item_completed' && p.item?.type === 'UserMessage') prompts++;
      if (p.type === 'turn_aborted') aborted.add(ident(p.reason));
      if (r.type === 'response_item' && /call$/.test(p.type ?? '')) tools.add(`${ident(p.type)} ${ident(p.name)}`);
      if (seq.length < 6 && seq.at(-1) !== kind) seq.push(kind);
      if (p.type === 'task_complete') order.add(seq.join(' > '));
    }
  }
  console.log(`session_meta is the first line in ${firstIsMeta} of the files read whole`);
  versions.print('cli_version');
  sources.print('source');
  triggers.print('turn_trigger');
  windows.print('model_context_window');
  aborted.print('turn_aborted reason');
  tools.print('tool calls');
  order.print('first records of each completed turn');
  console.log(`\nturns with more than one UserMessage: ${steering}`);

  const index = path.join(home, 'session_index.jsonl');
  if (fs.existsSync(index)) {
    const ids = new Counter();
    for (const l of fs.readFileSync(index, 'utf8').split('\n')) {
      try {
        ids.add(JSON.parse(l).id);
      } catch {
        // Blank or cut line.
      }
    }
    console.log(`session_index.jsonl: ${ids.size} ids, ${[...ids.values()].filter((n) => n > 1).length} written more than once`);
  }
}

claude();
codex();
