/**
 * A feed the test writes line by line, for the browser tests of the page's
 * feed client (card spec, section 10, "When the stream drops").
 *
 * The page posts to the feed action; the test routes that request here
 * (`page.route(...).continue({ url })`), and this answers it the way the
 * action does: NDJSON in litro's framing, each value one feed line as a JSON
 * string (server/board/feed.ts). The stream stays open until the test ends
 * it, so a rule like "a seq that skips a number" is tested on its own, not
 * mixed up with the connection closing.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStreamEncoder } from '@beatzball/litro/stream';

export class PlantedStream {
  private readonly encoder = createStreamEncoder();
  /** Resolves when the browser closes this stream, or the test ends it. */
  readonly closed: Promise<void>;
  private isClosed = false;

  constructor(private readonly res: ServerResponse) {
    this.closed = new Promise((resolve) =>
      res.once('close', () => {
        this.isClosed = true;
        resolve();
      }),
    );
  }

  get open(): boolean {
    return !this.isClosed;
  }

  /** One feed line: an object is written as JSON; a string goes as it is. */
  send(line: object | string): void {
    const text = typeof line === 'string' ? line : JSON.stringify(line);
    this.res.write(this.encoder.value(text));
  }

  end(): void {
    this.res.end();
  }
}

export class PlantedFeed {
  private server: Server | null = null;
  readonly streams: PlantedStream[] = [];
  private waiters: Array<() => void> = [];

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      res.flushHeaders();
      this.streams.push(new PlantedStream(res));
      for (const wake of this.waiters.splice(0)) wake();
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/feed`;
  }

  /** The nth stream the page opened (from 1), once it is open. */
  async stream(n: number, limitMs = 10_000): Promise<PlantedStream> {
    const deadline = Date.now() + limitMs;
    while (this.streams.length < n) {
      if (Date.now() > deadline) throw new Error(`the page opened ${this.streams.length} feed streams, not ${n}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 200);
      });
    }
    return this.streams[n - 1];
  }

  async stop(): Promise<void> {
    for (const s of this.streams) if (s.open) s.end();
    const server = this.server;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }
}
