import type { Ctx } from "./context";
import { sweepStudios, tendStudios } from "./studios";

/** Removes what has expired. Safe to run at any time, on any replica. */
export async function cleanUp(ctx: Ctx) {
  const { db } = ctx;
  await db.query("DELETE FROM auth_flows WHERE expires_at < now()");
  await db.query("DELETE FROM email_codes WHERE created_at < now() - interval '1 day'");
  await db.query("DELETE FROM logins WHERE expires_at < now()");
  await db.query("WITH gone AS (DELETE FROM uploads WHERE expires_at < now() RETURNING blob_key) INSERT INTO blob_deletions (blob_key) SELECT blob_key FROM gone ON CONFLICT DO NOTHING");
  // Deleted sessions can be recovered by support for 30 days, then they're gone.
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO blob_deletions (blob_key) SELECT DISTINCT v.blob_key FROM file_versions v JOIN files f ON f.id = v.file_id JOIN sessions s ON s.id = f.session_id
        WHERE s.deleted_at < now() - interval '30 days' ON CONFLICT DO NOTHING`,
    );
    await q.query("DELETE FROM sessions WHERE deleted_at < now() - interval '30 days'");
  });
  const { rows } = await db.query("SELECT blob_key FROM blob_deletions WHERE after < now() LIMIT 500");
  for (const { blob_key } of rows) {
    const used = await db.one("SELECT 1 FROM file_versions WHERE blob_key = $1 UNION ALL SELECT 1 FROM uploads WHERE blob_key = $1 LIMIT 1", [blob_key]);
    if (!used) await ctx.storage.remove(blob_key);
    await db.query("DELETE FROM blob_deletions WHERE blob_key = $1", [blob_key]);
  }
}

export function startJobs(ctx: Ctx): () => void {
  const every = (name: string, ms: number, fn: () => Promise<void>) => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        await ctx.db.exclusive(`job:${name}`, fn);
      } catch (err) {
        ctx.log.error({ err, job: name }, "job failed");
      } finally {
        busy = false;
      }
    };
    return setInterval(() => void tick(), ms);
  };
  const timers = [every("tend-studios", 60_000, () => tendStudios(ctx)), every("sweep-studios", 10 * 60_000, () => sweepStudios(ctx)), every("clean-up", 15 * 60_000, () => cleanUp(ctx))];
  return () => timers.forEach(clearInterval);
}
