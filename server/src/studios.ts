import { PLANS, type PlanId, type StudioInfo, dawById } from "@syncdaw/shared";
import { Router } from "express";
import { z } from "zod";
import { access, audit, record } from "./access";
import { requirePrincipal, requireUser } from "./auth";
import type { Ctx } from "./context";
import { randomToken, seal, sha256, unseal } from "./crypto";
import type { Queryable, Row } from "./db";
import { ApiError, badRequest, conflict, notFound, planLimit } from "./errors";
import { body, handler, limiter, param } from "./http";

export const studioInfo = (s: Row, forSession?: string): StudioInfo => ({
  id: s.id,
  dawId: s.daw_id,
  // A studio open in another session looks "off" from here.
  state: forSession && s.session_id !== forSession ? "off" : s.state,
  detail: forSession && s.session_id !== forSession ? null : s.detail,
  sessionId: s.session_id,
  startedAt: s.started_at?.toISOString() ?? null,
});

const RUNNING = ["starting", "ready", "stopping"];
const thisMonth = () => new Date().toISOString().slice(0, 7);

export async function studioSecondsUsed(q: Queryable, userId: string): Promise<number> {
  const { rows } = await q.query("SELECT seconds FROM studio_usage WHERE user_id = $1 AND period = $2", [userId, thisMonth()]);
  return rows[0]?.seconds ?? 0;
}

function announce(ctx: Ctx, sessionId: string | null) {
  if (sessionId) ctx.realtime.changed(sessionId, "studio");
}

// ── Starting ──────────────────────────────────────────────────────────────

export async function startStudio(ctx: Ctx, sessionId: string, actorId: string, moveHere: boolean) {
  const provider = ctx.studios;
  if (!provider) throw badRequest("studios_off", "Cloud studios aren't turned on.");
  const token = randomToken();
  const begin = await ctx.db.tx(async (q) => {
    const s = (await q.query("SELECT s.*, u.plan, u.id AS owner FROM sessions s JOIN users u ON u.id = s.owner_id WHERE s.id = $1", [sessionId])).rows[0]!;
    if (s.host !== "cloud") throw badRequest("own_computer", "This session is hosted from someone's own computer.");
    const daw = dawById(s.daw_id)!;
    const plan = PLANS[s.plan as PlanId];
    if (!daw.cloudOs || !plan.limits.studioOs.includes(daw.cloudOs)) throw planLimit(`The owner's ${plan.name} plan doesn't include ${daw.name} in the cloud.`);
    if ((await studioSecondsUsed(q, s.owner)) >= plan.limits.studioSeconds) throw planLimit(`This month's ${plan.limits.studioSeconds / 3600} studio hours are used up. They reset on the 1st.`);

    // One transaction at a time decides who gets a machine, so the spending cap can't be raced past.
    await q.query("SELECT pg_advisory_xact_lock(hashtext('syncdaw-studio-start'))");
    await q.query("INSERT INTO studios (owner_id, daw_id) VALUES ($1,$2) ON CONFLICT (owner_id, daw_id) WHERE deleted_at IS NULL DO NOTHING", [s.owner, daw.id]);
    const st = (await q.query("SELECT * FROM studios WHERE owner_id = $1 AND daw_id = $2 AND deleted_at IS NULL FOR UPDATE", [s.owner, daw.id])).rows[0]!;

    if (st.state === "stopping") throw conflict("stopping", "The studio is still shutting down. Try again in a minute.");
    if (RUNNING.includes(st.state)) {
      if (st.session_id === sessionId) return null;
      const other = st.session_id && (await q.query("SELECT name FROM sessions WHERE id = $1", [st.session_id])).rows[0];
      if (actorId !== s.owner || (other && !moveHere))
        throw conflict("studio_busy", actorId === s.owner ? `Your ${daw.name} studio is open in ${other.name}. Move it here?` : `The owner's ${daw.name} studio is open in another session.`, { canMove: actorId === s.owner });
      await q.query("UPDATE studios SET session_id = $2, active_at = now() WHERE id = $1", [st.id, sessionId]);
      return { moved: true as const, studioId: st.id as string, from: st.session_id as string | null };
    }

    const n = (await q.query("SELECT count(*) AS n FROM studios WHERE deleted_at IS NULL AND state = ANY($1)", [RUNNING])).rows[0]!.n;
    if (n >= ctx.config.STUDIO_MAX_RUNNING) throw new ApiError(503, "studios_full", "Every cloud studio is in use right now. Try again in a few minutes, or host from your own computer.");
    await q.query("UPDATE studios SET state = 'starting', detail = NULL, session_id = $2, token_hash = $3, provisioned = true, active_at = now(), agent_seen_at = NULL, started_at = NULL, metered_at = NULL, state_at = now() WHERE id = $1", [st.id, sessionId, sha256(token)]);
    await record(q, sessionId, actorId, "studio.started", { daw: daw.id });
    return { moved: false as const, studioId: st.id as string, dawId: daw.id, os: daw.cloudOs };
  });

  if (!begin) return;
  if (begin.moved) {
    ctx.realtime.toStudio(begin.studioId, "open", { sessionId });
    announce(ctx, begin.from);
    announce(ctx, sessionId);
    return;
  }
  announce(ctx, sessionId);
  // Making a machine takes a minute or two, so the request returns now and the room is told when it's ready.
  void provider.start({ studioId: begin.studioId, dawId: begin.dawId, os: begin.os, token, serverUrl: ctx.config.PUBLIC_URL }).catch(async (err) => {
    ctx.log.error({ err, studioId: begin.studioId }, "studio failed to start");
    await failStudio(ctx, begin.studioId, "The studio couldn't start. Try again in a few minutes.");
  });
}

/** Called when the studio's own app has connected and is streaming. */
export async function studioReady(ctx: Ctx, studioId: string) {
  const s = await ctx.db.one("UPDATE studios SET state = 'ready', detail = NULL, state_at = now(), started_at = now(), metered_at = now(), agent_seen_at = now(), active_at = now() WHERE id = $1 AND state = 'starting' RETURNING session_id", [studioId]);
  if (s) announce(ctx, s.session_id);
}

export async function studioAlive(ctx: Ctx, studioId: string, active: boolean) {
  await ctx.db.query("UPDATE studios SET agent_seen_at = now(), active_at = CASE WHEN $2 THEN now() ELSE active_at END WHERE id = $1", [studioId, active]);
}

/** Someone opened the session, so don't put its studio to sleep under them. */
export async function touchStudio(ctx: Ctx, sessionId: string) {
  await ctx.db.query("UPDATE studios SET active_at = now() WHERE session_id = $1 AND deleted_at IS NULL", [sessionId]);
}

// ── Stopping ──────────────────────────────────────────────────────────────

/** Adds the time since the last reading to the owner's month. */
async function meter(q: Queryable, studioId: string) {
  const { rows } = await q.query(
    `WITH before AS (SELECT id, owner_id, metered_at FROM studios WHERE id = $1 AND metered_at IS NOT NULL FOR UPDATE),
          moved AS (UPDATE studios s SET metered_at = now() FROM before WHERE s.id = before.id)
     SELECT owner_id, ceil(extract(epoch FROM now() - metered_at))::int AS secs FROM before`,
    [studioId],
  );
  const r = rows[0];
  if (r?.owner_id && r.secs > 0)
    await q.query("INSERT INTO studio_usage (user_id, period, seconds) VALUES ($1,$2,$3) ON CONFLICT (user_id, period) DO UPDATE SET seconds = studio_usage.seconds + $3", [r.owner_id, thisMonth(), r.secs]);
}

/** Asks the studio to save its files, then shuts the machine down. */
export async function stopStudio(ctx: Ctx, studioId: string, detail: string | null, actorId: string | null = null) {
  const s = await ctx.db.tx(async (q) => {
    await meter(q, studioId);
    const { rows } = await q.query("UPDATE studios SET state = 'stopping', detail = $2, state_at = now(), metered_at = NULL WHERE id = $1 AND state IN ('starting','ready') RETURNING session_id", [studioId, detail]);
    if (rows[0]?.session_id) await record(q, rows[0].session_id, actorId, "studio.stopped", { detail });
    return rows[0];
  });
  if (!s) return;
  announce(ctx, s.session_id);
  ctx.realtime.toStudio(studioId, "save-and-stop", {});
  // Give the studio time to upload the last changes. The disk is kept, so a slow upload is finished next time.
  setTimeout(() => void finishStop(ctx, studioId).catch((err) => ctx.log.error({ err, studioId }, "stop failed")), ctx.config.NODE_ENV === "test" ? 50 : 45_000).unref();
}

export async function finishStop(ctx: Ctx, studioId: string) {
  const s = await ctx.db.one("SELECT state FROM studios WHERE id = $1", [studioId]);
  if (s?.state !== "stopping") return;
  await ctx.studios!.stop(studioId);
  const done = await ctx.db.one("UPDATE studios SET state = 'off', token_hash = NULL, started_at = NULL, state_at = now() WHERE id = $1 AND state = 'stopping' RETURNING session_id", [studioId]);
  if (done) announce(ctx, done.session_id);
}

export async function failStudio(ctx: Ctx, studioId: string, detail: string) {
  const s = await ctx.db.tx(async (q) => {
    await meter(q, studioId);
    return (await q.query("UPDATE studios SET state = 'failed', detail = $2, token_hash = NULL, metered_at = NULL, started_at = NULL, state_at = now() WHERE id = $1 AND state IN ('starting','ready') RETURNING session_id", [studioId, detail])).rows[0];
  });
  if (!s) return;
  announce(ctx, s.session_id);
  await ctx.studios!.stop(studioId).catch((err) => ctx.log.error({ err, studioId }, "could not stop failed studio"));
}

export async function destroyStudio(ctx: Ctx, studioId: string) {
  await ctx.studios?.destroy(studioId);
  await ctx.db.query("UPDATE studios SET deleted_at = now(), state = 'off', token_hash = NULL, session_id = NULL WHERE id = $1", [studioId]);
}

// ── The minute-by-minute checks ───────────────────────────────────────────

export async function tendStudios(ctx: Ctx) {
  const idle = ctx.config.STUDIO_IDLE_MINUTES;
  const { rows } = await ctx.db.query(
    `SELECT s.*, u.plan, u.suspended_at,
            extract(epoch FROM now() - s.state_at) / 60 AS state_min,
            extract(epoch FROM now() - s.agent_seen_at) / 60 AS seen_min,
            extract(epoch FROM now() - s.active_at) / 60 AS idle_min
       FROM studios s LEFT JOIN users u ON u.id = s.owner_id
      WHERE s.deleted_at IS NULL AND s.state <> 'off'`,
  );
  for (const s of rows) {
    try {
      if (s.state === "stopping" && s.state_min > 1) await finishStop(ctx, s.id);
      else if (s.state === "starting" && s.state_min > 12) await failStudio(ctx, s.id, "The studio took too long to start. Try again.");
      else if (s.state === "ready") {
        if (s.seen_min > 3) await failStudio(ctx, s.id, "We lost contact with the studio, so it was stopped. Your files up to the last save are safe.");
        else if (!s.owner_id || s.suspended_at || !s.session_id) await stopStudio(ctx, s.id, null);
        else {
          await meter(ctx.db, s.id);
          const left = PLANS[s.plan as PlanId].limits.studioSeconds - (await studioSecondsUsed(ctx.db, s.owner_id));
          if (left <= 0) await stopStudio(ctx, s.id, "This month's studio hours are used up.");
          else if (s.idle_min > idle) await stopStudio(ctx, s.id, `Stopped after ${idle} quiet minutes.`);
          else if (s.idle_min > idle - 2) ctx.realtime.toSession(s.session_id, "notice", { kind: "idle", minutes: 2 });
          else if (left <= 600) ctx.realtime.toSession(s.session_id, "notice", { kind: "hours", minutes: Math.ceil(left / 60) });
        }
      }
    } catch (err) {
      ctx.log.error({ err, studioId: s.id }, "tending studio failed");
    }
  }
}

/** Stops machines nobody is using and removes disks nobody will come back to. */
export async function sweepStudios(ctx: Ctx) {
  if (!ctx.studios) return;
  const running = await ctx.studios.running();
  if (running.length) {
    const { rows } = await ctx.db.query("SELECT id FROM studios WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND (state IN ('starting','ready','stopping') OR state_at > now() - interval '5 minutes')", [running]);
    const wanted = new Set(rows.map((r) => r.id));
    for (const id of running.filter((id) => !wanted.has(id))) {
      ctx.log.warn({ studioId: id }, "stopping a stray studio machine");
      await ctx.studios.stop(id).catch((err) => ctx.log.error({ err, studioId: id }, "could not stop stray studio"));
    }
  }
  const { rows: unused } = await ctx.db.query(
    `SELECT s.id FROM studios s LEFT JOIN users u ON u.id = s.owner_id
      WHERE s.deleted_at IS NULL AND s.provisioned AND s.state IN ('off','failed')
        AND (s.owner_id IS NULL OR s.state_at < now() - CASE WHEN u.plan = 'free' THEN interval '14 days' ELSE interval '90 days' END)`,
  );
  for (const { id } of unused) await destroyStudio(ctx, id).catch((err) => ctx.log.error({ err, studioId: id }, "could not remove unused studio"));
}

// ── Routes ────────────────────────────────────────────────────────────────

export function studioRoutes(ctx: Ctx): Router {
  const r = Router();
  const { db } = ctx;

  r.post("/sessions/:id/studio/start", limiter(ctx, 10), handler(async (req, res) => {
    const id = param(req, "id");
    const { move } = body(req, z.object({ move: z.boolean().default(false) }));
    const user = requireUser(req);
    await access(db, id, requirePrincipal(req), "editor");
    await startStudio(ctx, id, user.id, move);
    res.status(202).json({ ok: true });
  }));

  r.post("/sessions/:id/studio/stop", limiter(ctx, 10), handler(async (req, res) => {
    const id = param(req, "id");
    const user = requireUser(req);
    await access(db, id, requirePrincipal(req), "editor");
    const s = await db.one("SELECT id FROM studios WHERE session_id = $1 AND deleted_at IS NULL", [id]);
    if (s) await stopStudio(ctx, s.id, null, user.id);
    res.status(202).json({ ok: true });
  }));

  r.get("/studios", handler(async (req, res) => {
    const { rows } = await db.query("SELECT * FROM studios WHERE owner_id = $1 AND deleted_at IS NULL AND provisioned ORDER BY created_at", [requireUser(req).id]);
    res.json(rows.map((s) => ({ ...studioInfo(s), lastUsedAt: s.state_at })));
  }));

  /** Wipes the machine, for a fresh start. Session files are kept: they live in the session, not on the machine. */
  r.delete("/studios/:id", limiter(ctx, 10), handler(async (req, res) => {
    const user = requireUser(req);
    const s = await db.one("SELECT * FROM studios WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL", [param(req, "id"), user.id]);
    if (!s) throw notFound("We couldn't find that studio.");
    if (RUNNING.includes(s.state)) throw conflict("running", "Stop the studio before resetting it.");
    await destroyStudio(ctx, s.id);
    await audit(db, user.id, "studio.reset", s.id);
    res.json({ ok: true });
  }));

  // ── The artist's own license keys. Only they can ever read them back. ───

  r.get("/licenses", handler(async (req, res) => {
    const { rows } = await db.query("SELECT daw_id, updated_at FROM licenses WHERE user_id = $1", [requireUser(req).id]);
    res.json(rows.map((l) => ({ dawId: l.daw_id, updatedAt: l.updated_at })));
  }));

  r.put("/licenses/:dawId", handler(async (req, res) => {
    const user = requireUser(req);
    const daw = dawById(String(req.params.dawId));
    if (!daw) throw notFound("We don't know that DAW.");
    const { key } = body(req, z.object({ key: z.string().trim().min(1, "Paste your license key.").max(4000) }));
    await db.query("INSERT INTO licenses (user_id, daw_id, secret) VALUES ($1,$2,$3) ON CONFLICT (user_id, daw_id) DO UPDATE SET secret = $3, updated_at = now()", [user.id, daw.id, seal(ctx.config.APP_SECRET, `${user.id}:${daw.id}`, key)]);
    res.json({ ok: true });
  }));

  r.get("/licenses/:dawId", limiter(ctx, 20), handler(async (req, res) => {
    const user = requireUser(req);
    const l = await db.one("SELECT secret FROM licenses WHERE user_id = $1 AND daw_id = $2", [user.id, String(req.params.dawId)]);
    if (!l) throw notFound("You haven't saved a license for this DAW.");
    res.json({ key: unseal(ctx.config.APP_SECRET, `${user.id}:${req.params.dawId}`, l.secret) });
  }));

  r.delete("/licenses/:dawId", handler(async (req, res) => {
    await db.query("DELETE FROM licenses WHERE user_id = $1 AND daw_id = $2", [requireUser(req).id, String(req.params.dawId)]);
    res.json({ ok: true });
  }));

  return r;
}
