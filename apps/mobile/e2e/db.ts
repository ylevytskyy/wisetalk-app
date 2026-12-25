import pg from 'pg';

const CLOSE_TIMEOUT_MS = 5_000;

/**
 * Mirrors `@wisetalk/server-kernel`'s `ClosingPool` for `apps/mobile` e2e specs (which are
 * `scope:client` and cannot import server libraries): waits for sockets to close on `end()` and
 * attaches an `'error'` listener so server-side connection drops do not become uncaught exceptions.
 */
class E2eClosingPool extends pg.Pool {
  override end(): Promise<void>;
  override end(callback: () => void): void;
  override end(callback?: () => void): Promise<void> | void {
    let remaining = this.totalCount;
    const closed = new Promise<void>((resolve) => {
      if (remaining === 0) return resolve();
      const finish = () => {
        clearTimeout(timer);
        this.off('remove', onRemove);
        resolve();
      };
      const onRemove = () => {
        remaining -= 1;
        if (remaining === 0) finish();
      };
      const timer = setTimeout(finish, CLOSE_TIMEOUT_MS);
      this.on('remove', onRemove);
    });
    const ended = super.end().then(() => closed);
    if (!callback) return ended;
    ended.then(callback, callback);
  }
}

export function createE2eAdminPool(connectionString: string | undefined): pg.Pool {
  const pool = new E2eClosingPool({ connectionString });
  pool.on('error', (err: Error & { code?: string }) => {
    console.error(`e2e admin pool idle client error: ${err.name}${err.code ? ` code=${err.code}` : ''}`);
  });
  return pool;
}
