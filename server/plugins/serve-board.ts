/**
 * Gives the home page its board: hands board/page-board.ts a loader that
 * reads the card source, so the page module never imports server code (it is
 * bundled for the browser too).
 *
 * The file name sorts after loopback-only.ts and request-gate.ts on purpose:
 * Nitro runs plugins in name order, and a server that is about to refuse its
 * host must not start reading the fleet first.
 */
import { setBoardLoader } from '../../board/page-board.js';
import { sessionOf } from '../gate/gate.js';
import { cardSource, MODEL } from '../board/source.js';

export default function serveBoard() {
  setBoardLoader(async (event) => {
    const source = cardSource();
    await source.ready();
    const { cards, warnings } = source.snapshot({ session: sessionOf(event) ?? null });
    return { model: MODEL, at: Date.now(), cards, warnings };
  });
}
