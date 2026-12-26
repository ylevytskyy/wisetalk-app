import net from 'node:net';

/** TCP proxy in front of a real server that a test can cut and restore, to play an outage on a fixed address. */
export interface CuttableProxy {
  readonly port: number;
  /** Drops every open connection and refuses new ones until `restore`. */
  cut(): void;
  /** Cuts, once, as soon as a client sends `text`: the request never reaches the server. Resolves when that happens. */
  cutWhenSent(text: string): Promise<void>;
  /** Keeps every connection open but passes nothing on: the server looks alive and never answers. */
  freeze(): void;
  restore(): Promise<void>;
  close(): Promise<void>;
}

export async function startCuttableProxy(target: { host: string; port: number }): Promise<CuttableProxy> {
  const sockets = new Set<net.Socket>();
  let frozen = false;
  let trap: { text: string; sprung: () => void } | undefined;
  const server = net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        sockets.delete(s);
        client.destroy();
        upstream.destroy();
      });
    }
    client.on('data', (chunk) => {
      if (frozen) return;
      if (trap !== undefined && chunk.includes(trap.text)) {
        const { sprung } = trap;
        trap = undefined;
        cut();
        sprung();
        return;
      }
      upstream.write(chunk);
    });
    upstream.pipe(client);
  });
  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  await listen(0);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('proxy has no port');

  function cut(): void {
    if (server.listening) server.close();
    for (const s of sockets) s.destroy();
  }

  return {
    port: address.port,
    cut,
    cutWhenSent: (text) =>
      new Promise((resolve) => {
        trap = { text, sprung: resolve };
      }),
    freeze() {
      frozen = true;
    },
    async restore() {
      frozen = false;
      if (!server.listening) await listen(address.port);
    },
    async close() {
      cut();
    },
  };
}
