/**
 * Read a transcript from its end, one line at a time, without reading the
 * whole file.
 *
 * Transcripts only grow, and the board needs what is at their end. They are
 * also large: 125 MB was the largest on the live fleet when the board build
 * was measured (docs/findings.md). So every reader here starts at the end,
 * reads backwards in steps, and stops as soon as it has what it needs, or at
 * the cap the card spec sets for a transcript tail (16 MiB, section 3).
 */
import { open, type FileHandle } from 'node:fs/promises';
import type { TranscriptProblem } from './types.js';

/** One read. 256 KiB holds the end of a typical turn (docs/findings.md). */
export const TAIL_STEP = 256 * 1024;
/** The card spec's cap on a transcript tail (section 3). */
export const TAIL_CAP = 16 * 1024 * 1024;

const NEWLINE = 0x0a;

export interface Line {
  /** The byte offset of the line's first byte. */
  start: number;
  /** The line's bytes, without its newline. */
  bytes: Buffer;
}

export interface BackwardOptions {
  /** Read only what lies before this byte offset. Default: the end of the file. */
  before?: number;
  /** Read at most this many bytes. Default: TAIL_CAP. */
  cap?: number;
  /** Bytes per read. Default: TAIL_STEP. */
  step?: number;
}

/** Filled in as the reader runs, for a caller that needs to know where it stopped. */
export interface BackwardProgress {
  /** True once the reader has yielded the file's first line. */
  reachedStart: boolean;
  /** The offset of the oldest line yielded so far. */
  oldest: number;
}

/**
 * The lines of a file, newest first.
 *
 * Lines are split on the newline byte, never on decoded text: a newline byte
 * cannot occur inside a multi-byte UTF-8 character, so a step that ends in
 * the middle of one splits nothing. The text after the last newline is
 * yielded too, since a writer may not have added its newline yet; a caller
 * that cannot parse it skips it. A line cut by the cap is not yielded.
 */
export async function* linesBackward(
  fh: FileHandle,
  size: number,
  opts: BackwardOptions = {},
  progress: BackwardProgress = { reachedStart: false, oldest: size },
): AsyncGenerator<Line> {
  const end = Math.max(0, Math.min(opts.before ?? size, size));
  const floor = Math.max(0, end - (opts.cap ?? TAIL_CAP));
  const step = opts.step ?? TAIL_STEP;
  progress.oldest = end;
  let pos = end;
  // The bytes from `pos` up to the first newline after it: the end of a line
  // whose start is still unread.
  let carry: Buffer = Buffer.alloc(0);
  while (pos > floor) {
    const len = Math.min(step, pos - floor);
    const buf = Buffer.allocUnsafe(len + carry.length);
    const { bytesRead } = await fh.read(buf, 0, len, pos - len);
    // A short read means the file shrank under us. What was read before is
    // still good; nothing after it can be trusted.
    if (bytesRead < len) return;
    carry.copy(buf, len);
    pos -= len;
    let e = buf.length;
    while (e > 0) {
      const i = buf.lastIndexOf(NEWLINE, e - 1);
      if (i < 0) break;
      if (e > i + 1) {
        progress.oldest = pos + i + 1;
        yield { start: pos + i + 1, bytes: buf.subarray(i + 1, e) };
      }
      e = i;
    }
    carry = buf.subarray(0, e);
  }
  if (pos === 0) {
    if (carry.length > 0) {
      progress.oldest = 0;
      yield { start: 0, bytes: carry };
    }
    progress.reachedStart = true;
  }
}

/** The first line of a file, if it is no longer than `cap` bytes. */
export async function firstLine(fh: FileHandle, size: number, cap = 1024 * 1024): Promise<Buffer | null> {
  const len = Math.min(size, cap);
  const buf = Buffer.allocUnsafe(len);
  const { bytesRead } = await fh.read(buf, 0, len, 0);
  const i = buf.subarray(0, bytesRead).indexOf(NEWLINE);
  return i < 0 ? null : buf.subarray(0, i);
}

/** A parsed record, or null for a line that is not one JSON object. */
export function parseLine(bytes: Buffer): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(bytes.toString('utf8'));
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type Opened =
  | { ok: true; fh: FileHandle; size: number }
  | { ok: false; problem: TranscriptProblem };

/**
 * Open a transcript for reading, or say why it cannot be. Never throws: a
 * missing or unreadable transcript is a normal state for a card, not a fault.
 */
export async function openTranscript(path: string): Promise<Opened> {
  let fh: FileHandle;
  try {
    fh = await open(path, 'r');
  } catch (err) {
    return { ok: false, problem: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) {
      await fh.close();
      return { ok: false, problem: 'unreadable' };
    }
    if (st.size === 0) {
      await fh.close();
      return { ok: false, problem: 'empty' };
    }
    return { ok: true, fh, size: st.size };
  } catch {
    await fh.close().catch(() => {});
    return { ok: false, problem: 'unreadable' };
  }
}
