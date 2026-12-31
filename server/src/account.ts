import { type Me, PLANS, type PlanId, TRACK_COLORS, isPlanId } from "@syncdaw/shared";
import { type Request, Router } from "express";
import { z } from "zod";
import { audit, storageUsed } from "./access";
import { type User, requireUser } from "./auth";
import type { Ctx } from "./context";
import { ApiError, badRequest, forbidden, notFound } from "./errors";
import { body, handler, limiter, param } from "./http";
import { destroyStudio, stopStudio, studioSecondsUsed } from "./studios";

/** Queues every blob the person's sessions own, then removes the account. */
export async function deleteAccount(ctx: Ctx, userId: string) {
  const u = await ctx.db.one("SELECT stripe_subscription_id FROM users WHERE id = $1", [userId]);
  if (!u) return;
  // Stop charging first. If that fails, keep the account so the person can try again.
  if (u.stripe_subscription_id && ctx.billing)
    await ctx.billing.subscriptions.cancel(u.stripe_subscription_id).catch((err: { code?: string }) => {
      if (err.code !== "resource_missing") throw err;
    });
  const sessions = await ctx.db.query("SELECT id FROM sessions WHERE owner_id = $1", [userId]);
  await ctx.db.tx(async (q) => {
    await q.query(
      `INSERT INTO blob_deletions (blob_key)
         SELECT DISTINCT v.blob_key FROM file_versions v JOIN files f ON f.id = v.file_id JOIN sessions s ON s.id = f.session_id WHERE s.owner_id = $1
         UNION SELECT up.blob_key FROM uploads up JOIN sessions s ON s.id = up.session_id WHERE s.owner_id = $1
       ON CONFLICT DO NOTHING`,
      [userId],
    );
    // Studios outlive the account row just long enough for the sweep to remove their machines.
    await q.query("DELETE FROM users WHERE id = $1", [userId]);
    await audit(q, userId, "account.delete", userId);
  });
  for (const s of sessions.rows) ctx.realtime.closeSession(s.id);
  ctx.realtime.disconnectUser(userId);
  const { rows } = await ctx.db.query("SELECT id FROM studios WHERE owner_id IS NULL AND deleted_at IS NULL", []);
  for (const s of rows) void destroyStudio(ctx, s.id).catch((err) => ctx.log.error({ err, studioId: s.id }, "studio removal will be retried by the sweep"));
}

export function accountRoutes(ctx: Ctx): Router {
  const r = Router();
  const { db } = ctx;

  r.get("/me", handler(async (req, res) => {
    const u = requireUser(req);
    const [seconds, storageBytes, counts] = await Promise.all([
      studioSecondsUsed(db, u.id),
      storageUsed(db, u.id),
      db.one("SELECT (SELECT count(*) FROM sessions WHERE owner_id = $1 AND deleted_at IS NULL) AS sessions, EXISTS (SELECT 1 FROM passkeys WHERE user_id = $1) AS passkey", [u.id]),
    ]);
    const me: Me = { id: u.id, email: u.email, name: u.name, color: u.color, plan: u.plan, isAdmin: u.isAdmin, hasPasskey: counts!.passkey, usage: { studioSeconds: seconds, storageBytes, sessions: counts!.sessions } };
    res.json(me);
  }));

  r.patch("/me", handler(async (req, res) => {
    const u = requireUser(req);
    const input = body(req, z.object({ name: z.string().trim().min(1, "Enter a name.").max(60).optional(), color: z.enum(TRACK_COLORS).optional() }));
    await db.query("UPDATE users SET name = coalesce($2, name), color = coalesce($3, color) WHERE id = $1", [u.id, input.name ?? null, input.color ?? null]);
    res.json({ ok: true });
  }));

  r.get("/me/logins", handler(async (req, res) => {
    const u = requireUser(req);
    const { rows } = await db.query("SELECT id, user_agent, last_used_at FROM logins WHERE user_id = $1 AND expires_at > now() ORDER BY last_used_at DESC", [u.id]);
    const current = req.principal?.kind === "user" ? req.principal.loginId : null;
    res.json(rows.map((l) => ({ id: l.id, userAgent: l.user_agent, lastUsedAt: l.last_used_at, current: l.id === current })));
  }));

  r.delete("/me/logins/:id", handler(async (req, res) => {
    const id = param(req, "id");
    const gone = await db.one("DELETE FROM logins WHERE id = $1 AND user_id = $2 RETURNING id", [id, requireUser(req).id]);
    if (gone) ctx.realtime.disconnectLogin(id);
    res.json({ ok: true });
  }));

  r.delete("/me/passkeys", handler(async (req, res) => {
    await db.query("DELETE FROM passkeys WHERE user_id = $1", [requireUser(req).id]);
    res.json({ ok: true });
  }));

  /** Everything we hold about a person, except file contents, which they can download from each session. */
  r.get("/me/export", limiter(ctx, 5), handler(async (req, res) => {
    const u = requireUser(req);
    const q = async (sql: string) => (await db.query(sql, [u.id])).rows;
    res.setHeader("Content-Disposition", 'attachment; filename="syncdaw-data.json"');
    res.json({
      account: (await q("SELECT id, email, name, color, plan, created_at FROM users WHERE id = $1"))[0],
      sessions: await q("SELECT s.id, s.name, s.daw_id, s.host, m.role, s.created_at FROM sessions s JOIN session_members m ON m.session_id = s.id WHERE m.user_id = $1 AND s.deleted_at IS NULL"),
      files: await q("SELECT f.session_id, f.path, v.number, v.size, v.created_at, v.note FROM file_versions v JOIN files f ON f.id = v.file_id WHERE v.created_by = $1"),
      messages: await q("SELECT session_id, body, created_at FROM messages WHERE user_id = $1"),
      studioTime: await q("SELECT period, seconds FROM studio_usage WHERE user_id = $1"),
    });
  }));

  r.delete("/me", limiter(ctx, 5), handler(async (req, res) => {
    const u = requireUser(req);
    const { email } = body(req, z.object({ email: z.string() }));
    if (email.trim().toLowerCase() !== u.email.toLowerCase()) throw badRequest("confirm", "Type your email address exactly to confirm.");
    await deleteAccount(ctx, u.id);
    res.json({ ok: true });
  }));

  // ── Admin ───────────────────────────────────────────────────────────────

  const admin = (req: Request): User => {
    const u = requireUser(req);
    if (!u.isAdmin) throw forbidden();
    return u;
  };

  r.get("/admin/overview", handler(async (req, res) => {
    admin(req);
    const totals = await db.one(
      `SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM users WHERE plan <> 'free') AS paying,
              (SELECT count(*) FROM users WHERE created_at > now() - interval '7 days') AS new_users,
              (SELECT count(*) FROM sessions WHERE deleted_at IS NULL) AS sessions,
              (SELECT coalesce(sum(size),0)::bigint FROM file_versions) AS storage_bytes,
              (SELECT coalesce(sum(seconds),0)::bigint FROM studio_usage WHERE period = to_char(now() AT TIME ZONE 'utc','YYYY-MM')) AS studio_seconds`,
    );
    const { rows } = await db.query(
      `SELECT st.id, st.daw_id, st.state, st.detail, st.started_at, st.state_at, u.email, s.name AS session FROM studios st LEFT JOIN users u ON u.id = st.owner_id LEFT JOIN sessions s ON s.id = st.session_id
        WHERE st.deleted_at IS NULL AND st.state <> 'off' ORDER BY st.state_at DESC`,
    );
    res.json({ totals, studios: rows, maxRunning: ctx.config.STUDIO_MAX_RUNNING });
  }));

  r.get("/admin/users", handler(async (req, res) => {
    admin(req);
    const search = `%${String(req.query.q ?? "").replace(/[\\%_]/g, "\\$&")}%`;
    const { rows } = await db.query("SELECT id, email, name, plan, suspended_at, created_at, stripe_subscription_id IS NOT NULL AS paying FROM users WHERE email ILIKE $1 OR name ILIKE $1 ORDER BY created_at DESC LIMIT 100", [search]);
    res.json(rows);
  }));

  r.patch("/admin/users/:id", handler(async (req, res) => {
    const a = admin(req);
    const id = param(req, "id");
    const input = body(req, z.object({ suspended: z.boolean().optional(), plan: z.custom<PlanId>(isPlanId, "Pick a plan.").optional() }));
    const u = await db.one("SELECT * FROM users WHERE id = $1", [id]);
    if (!u) throw notFound("We couldn't find that person.");
    if (input.suspended !== undefined) {
      if (id === a.id) throw badRequest("self", "You can't suspend yourself.");
      await db.query("UPDATE users SET suspended_at = CASE WHEN $2 THEN now() END WHERE id = $1", [id, input.suspended]);
      if (input.suspended) {
        await db.query("DELETE FROM logins WHERE user_id = $1", [id]);
        ctx.realtime.disconnectUser(id);
      }
    }
    if (input.plan) {
      if (u.stripe_subscription_id) throw new ApiError(409, "paying", "This person pays through Stripe. Change their plan there.");
      await db.query("UPDATE users SET plan = $2 WHERE id = $1", [id, input.plan]);
    }
    await audit(db, a.id, "admin.user", id, input);
    res.json({ ok: true, limits: PLANS[(input.plan ?? u.plan) as PlanId].limits });
  }));

  r.post("/admin/studios/:id/stop", handler(async (req, res) => {
    const a = admin(req);
    const id = param(req, "id");
    await stopStudio(ctx, id, "Stopped by support.", a.id);
    await audit(db, a.id, "admin.studio.stop", id);
    res.json({ ok: true });
  }));

  return r;
}
