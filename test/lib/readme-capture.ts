import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base } from '@playwright/test';
import { startBoard, type StartedBoard } from '../browser/fixtures.js';
import { startRoostServer, type RoostServer } from './roost-server.js';

export const scratch = process.env.BOARDWALK_SCRATCH!;
export const output = process.env.BOARDWALK_CAPTURE_DIR!;
export const themes = ['dark', 'light'] as const;

export const test = base.extend<object, { roost: RoostServer; board: StartedBoard }>({
  roost: [async ({}, use) => {
    const roost = await startRoostServer();
    try {
      await use(roost);
    } finally {
      await roost.stop();
    }
  }, { scope: 'worker' }],
  board: [async ({ roost }, use) => {
    const directory = mkdtempSync(join(scratch, 'capture-'));
    execFileSync('git', ['-C', directory, 'init', '--quiet'], { env: roost.env });
    cpSync(join(process.env.BOARDWALK_CAPTURE_ROOT!, 'dist'), join(directory, 'dist'), { recursive: true });
    // Every session in a recording belongs to the throwaway server.
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
    const board = await startBoard(roost, { ...roost.env, PATH: `${bin}:${roost.env.PATH}` }, directory);
    try {
      await use(board);
    } finally {
      await board.stop();
    }
  }, { scope: 'worker' }],
});

export function encodeWebp(fileName: string, directory: string, frames: string[]) {
  mkdirSync(output, { recursive: true });
  const file = join(output, fileName);
  for (const quality of [76, 60, 45, 34]) {
    execFileSync('img2webp', ['-loop', '0', '-lossy', '-q', String(quality), '-m', '4',
      ...frames, '-o', file], { cwd: directory, stdio: 'inherit' });
    if (statSync(file).size < 3_000_000) return;
  }
  throw new Error(`${fileName} exceeds 3 MB`);
}
