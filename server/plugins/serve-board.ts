/**
 * Starts the board's model of the fleet (server/board/fleet-source.ts), makes
 * it the card source the live feed reads, and hands board/page-board.ts a
 * loader that reads it, so the page module never imports server code (it is
 * bundled for the browser too).
 *
 * The model starts with the server, not with the first request, so the first
 * page usually finds it built. A request that comes sooner waits for the
 * first build and then gets the real board, never a spinner (card spec,
 * section 9, "Targets").
 *
 * The file name sorts after loopback-only.ts and request-gate.ts on purpose:
 * Nitro runs plugins in name order, and a server that is about to refuse its
 * host must not start reading the fleet first.
 */
import type { NitroApp } from 'nitropack/types';
import { setBoardLoader } from '../../board/page-board.js';
import { createFleetSource } from '../board/fleet-source.js';
import { cardSource, MODEL, setCardSource } from '../board/source.js';
import { sessionOf } from '../gate/gate.js';

export default function serveBoard(nitroApp: NitroApp) {
  const fleet = createFleetSource();
  setCardSource(fleet);
  fleet.start();
  nitroApp.hooks.hook('close', () => fleet.stop());

  setBoardLoader(async (event) => {
    const source = cardSource();
    await source.ready();
    const { cards, warnings } = source.snapshot({ session: sessionOf(event) ?? null });
    return { model: MODEL, at: Date.now(), cards, warnings };
  });
}
