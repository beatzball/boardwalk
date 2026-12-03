import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { sampleGraph } from './graph-sample.js';

/** A local fixture stream stays open so the live-update banner cannot freeze the sample's motion. */
export async function sampleStream(page: Page) {
  const listeners = new Set<ServerResponse>();
  let snapshot = sampleGraph(Date.now());
  const send = (response: ServerResponse) => response.write(`data: ${JSON.stringify(snapshot)}\n\n`);
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    listeners.add(response);
    response.on('close', () => listeners.delete(response));
    send(response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  await page.route('**/api/graph', (route) => route.continue({ url: `http://127.0.0.1:${port}/sample` }));
  return {
    refresh(at = Date.now()) {
      snapshot = sampleGraph(at);
      for (const listener of listeners) send(listener);
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
