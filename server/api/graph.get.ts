import { defineEventHandler, setResponseHeaders } from 'h3';
import { BEAT_MS } from '../../board/card.js';
import { sessionOf } from '../gate/gate.js';
import { graphSource } from '../graph/source.js';

export default defineEventHandler(async (event) => {
  const source = graphSource();
  const viewer = { session: sessionOf(event) ?? null };
  await source.ready();
  const res = event.node.res;
  if (res.destroyed) return;

  setResponseHeaders(event, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  return new Promise<void>((resolve) => {
    let dirty = false;
    const send = () => {
      if (!dirty || res.destroyed || res.writableNeedDrain) return;
      dirty = false;
      res.write(`data: ${JSON.stringify(source.snapshot(viewer))}\n\n`);
    };
    const update = () => {
      // A slow connection needs the newest snapshot after it drains, not
      // every change that arrived while it was waiting.
      dirty = true;
      send();
    };

    const unsubscribe = source.subscribe(update);
    const beat = setInterval(update, BEAT_MS);
    res.on('drain', send);
    res.once('close', () => {
      res.off('drain', send);
      unsubscribe();
      clearInterval(beat);
      resolve();
    });
    update();
  });
});
