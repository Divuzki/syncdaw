import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

// bigint columns hold byte counts and seconds, which fit comfortably in a JS number.
pg.types.setTypeParser(20, Number);

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<pg.QueryResult<T>>;
}

export class Db implements Queryable {
  readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 15, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
    // An idle connection dropping (a failover, for example) must not crash the process.
    this.pool.on("error", () => {});
  }
  query<T extends Row = Row>(sql: string, params: unknown[] = []) {
    return this.pool.query<T>(sql, params as any[]);
  }
  async one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.query<T>(sql, params)).rows[0];
  }
  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client as unknown as Queryable);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  /** Runs `fn` on one replica at a time. Returns false when another replica holds the lock. */
  async exclusive(name: string, fn: () => Promise<void>): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [name]);
      if (!rows[0].ok) return false;
      try {
        await fn();
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [name]);
      }
      return true;
    } finally {
      client.release();
    }
  }
  close() {
    return this.pool.end();
  }
}

export async function migrate(db: Db, dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  const client = await db.pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('syncdaw-migrate'))");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query("BEGIN");
      try {
        await client.query(await readFile(join(dir, f), "utf8"));
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${f} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(f);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('syncdaw-migrate'))").catch(() => {});
    client.release();
  }
  return applied;
}
