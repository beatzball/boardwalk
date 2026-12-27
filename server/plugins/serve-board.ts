/**
 * Starts the board's model of the fleet (server/board/fleet-source.ts), makes
 * it the card source the live feed reads, and hands board/page-board.ts and
 * board/page-detail.ts loaders that read it, so the page modules never import
 * server code (they are bundled for the browser too).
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
import { setDetailLoader } from '../../board/page-detail.js';
import { setGraphLoader } from '../../graph/page-data.js';
import { detailDeps } from '../board/detail-deps.js';
import { readCardDetail } from '../board/detail.js';
import { startDriver } from '../drive/driver.js';
import { boardStore } from './request-gate.js';
import { createFleetSource } from '../board/fleet-source.js';
import { cardSource, MODEL, setCardSource } from '../board/source.js';
import { sessionOf } from '../gate/gate.js';
import { GraphSource, setGraphSource } from '../graph/source.js';

export default function serveBoard(nitroApp: NitroApp) {
  const fleet = createFleetSource({ marks: boardStore });
  setCardSource(fleet);
  startDriver((key, own) => fleet.writeCard(key, own), () => fleet.refreshWrites(), () => fleet.readForWrite());
  fleet.start();
  const graph = new GraphSource(fleet, () => fleet.graphBoot());
  setGraphSource(graph);
  setGraphLoader(async (event) => {
    await graph.ready();
    return graph.snapshot({ session: sessionOf(event) ?? null });
  });
  nitroApp.hooks.hook('close', () => {
    graph.stop();
    fleet.stop();
  });

  setBoardLoader(async (event) => {
    const source = cardSource();
    await source.ready();
    const { cards, warnings } = source.snapshot({ session: sessionOf(event) ?? null });
    return { model: MODEL, at: Date.now(), cards, warnings };
  });

  // The card detail (issue #8): the same model, and the page's first paint
  // is the conversation, never a spinner.
  setDetailLoader(async (_event, key) => {
    const source = cardSource();
    await source.ready();
    return readCardDetail(source, key, MODEL, detailDeps());
  });
}
