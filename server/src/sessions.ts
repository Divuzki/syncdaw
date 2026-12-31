import { type DawOption, DAWS, PLANS, type SessionDetail, type SessionSummary, TRACK_COLORS, dawById, planForDaw } from "@syncdaw/shared";
import { Router } from "express";
import { z } from "zod";
import { access, audit, record } from "./access";
import { type User, requirePrincipal, requireUser } from "./auth";
import type { Ctx } from "./context";
import { randomToken, sha256 } from "./crypto";
import type { Queryable, Row } from "./db";
import { badRequest, conflict, notFound, planLimit } from "./errors";
import { body, handler, limiter, param } from "./http";
import { studioInfo } from "./studios";

const Name = z.string().trim().min(1, "Give the session a name.").max(80, "Keep the name under 80 characters.");

const SUMMARY = `
  SELECT s.*, me.role,
    (SELECT json_agg(json_build_object('userId', u.id, 'name', u.name, 'color', m.color, 'role', m.role) ORDER BY m.joined_at)
       FROM session_members m JOIN users u ON u.id = m.user_id WHERE m.session_id = s.id) AS members,
    (SELECT state FROM studios st WHERE st.session_id = s.id AND st.deleted_at IS NULL LIMIT 1) AS studio_state,
    (SELECT coalesce(json_agg(x ORDER BY x.at), '[]') FROM (
       SELECT v.created_by AS "userId", v.created_at AS at FROM file_versions v JOIN files f ON f.id = v.file_id
        WHERE f.session_id = s.id ORDER BY v.created_at DESC LIMIT 40) x) AS recent
  FROM sessions s JOIN session_members me ON me.session_id = s.id AND me.user_id = $1
  WHERE s.deleted_at IS NULL`;

const summary = (r: Row): SessionSummary => ({
  id: r.id,
  name: r.name,
  dawId: r.daw_id,
  host: r.host,
  role: r.role,
  ownerId: r.owner_id,
  updatedAt: r.updated_at.toISOString(),
  members: r.members ?? [],
  studioState: r.studio_state,
  recentVersions: r.recent,
});

export async function dawOptions(ctx: Ctx, user: User): Promise<DawOption[]> {
  const installed = ctx.studios ? await ctx.studios.installedDaws() : new Set<string>();
  const plan = PLANS[user.plan];
  return DAWS.map((d) => {
    const included = d.license === "open" || (plan.limits.includedLicenses && ctx.config.INCLUDED_LICENSE_DAWS.includes(d.id));
    const reason = !d.cloudOs ? "not_on_cloud" : !ctx.studios ? "studios_off" : !installed.has(d.id) ? "not_installed" : !plan.limits.studioOs.includes(d.cloudOs) ? "plan" : undefined;
    return { ...d, cloud: { available: !reason, reason, license: included ? "included" : "own" } };
  });
}

async function peopleLimit(q: Queryable, ownerId: string): Promise<number> {
  const { rows } = await q.query("SELECT plan FROM users WHERE id = $1", [ownerId]);
  return PLANS[(rows[0]?.plan ?? "free") as keyof typeof PLANS].limits.people;
}

export function sessionRoutes(ctx: Ctx): Router {
  const r = Router();
  const { db, realtime } = ctx;

  r.get("/daws", handler(async (req, res) => res.json(await dawOptions(ctx, requireUser(req)))));

  r.get("/sessions", handler(async (req, res) => {
    const { rows } = await db.query(`${SUMMARY} ORDER BY s.updated_at DESC LIMIT 600`, [requireUser(req).id]);
    res.json(rows.map(summary));
  }));

  r.post("/sessions", limiter(ctx, 20), handler(async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ name: Name, dawId: z.string(), host: z.enum(["cloud", "own"]) }));
    const daw = dawById(input.dawId);
    if (!daw) throw badRequest("unknown_daw", "Pick a DAW for this session.");
    let licenseMode: "included" | "own" = "own";
    if (input.host === "cloud") {
      const option = (await dawOptions(ctx, user)).find((d) => d.id === daw.id)!;
      if (option.cloud.reason === "plan") throw planLimit(`${daw.name} in the cloud needs the ${PLANS[planForDaw(daw)!].name} plan.`);
      if (!option.cloud.available) throw badRequest("not_available", daw.cloudNote ?? `${daw.name} isn't available in the cloud yet. You can host it from your own computer.`);
      licenseMode = option.cloud.license;
    }
    const id = await db.tx(async (q) => {
      // Locking the owner's row makes the limit hold when two requests arrive together.
      await q.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      const { rows } = await q.query("SELECT count(*) AS n FROM sessions WHERE owner_id = $1 AND deleted_at IS NULL", [user.id]);
      const max = PLANS[user.plan].limits.sessions;
      if (rows[0]!.n >= max) throw planLimit(`Your ${PLANS[user.plan].name} plan includes ${max} sessions. Delete one or move to a bigger plan.`);
      const s = await q.query("INSERT INTO sessions (owner_id, name, daw_id, host, license_mode) VALUES ($1,$2,$3,$4,$5) RETURNING id", [user.id, input.name, daw.id, input.host, licenseMode]);
      await q.query("INSERT INTO session_members (session_id, user_id, role, color) VALUES ($1,$2,'owner',$3)", [s.rows[0]!.id, user.id, user.color]);
      await record(q, s.rows[0]!.id, user.id, "session.created", { daw: daw.id });
      return s.rows[0]!.id as string;
    });
    res.status(201).json({ id });
  }));

  r.get("/sessions/:id", handler(async (req, res) => {
    const user = requireUser(req);
    const row = await db.one(`${SUMMARY} AND s.id = $2`, [user.id, param(req, "id")]);
    if (!row) throw notFound("We couldn't find that session.");
    const studio = await db.one("SELECT * FROM studios WHERE owner_id = $1 AND daw_id = $2 AND deleted_at IS NULL", [row.owner_id, row.daw_id]);
    const detail: SessionDetail = {
      ...summary(row),
      createdAt: row.created_at.toISOString(),
      licenseMode: row.license_mode,
      peopleLimit: await peopleLimit(db, row.owner_id),
      studio: row.host === "cloud" && studio ? studioInfo(studio, row.id) : null,
    };
    res.json(detail);
  }));

  r.patch("/sessions/:id", handler(async (req, res) => {
    const id = param(req, "id");
    const { name } = body(req, z.object({ name: Name }));
    const a = await access(db, id, requirePrincipal(req), "owner");
    await db.query("UPDATE sessions SET name = $2 WHERE id = $1", [id, name]);
    await record(db, id, a.userId, "session.renamed", { name });
    realtime.changed(id, "session");
    res.json({ ok: true });
  }));

  r.delete("/sessions/:id", handler(async (req, res) => {
    const id = param(req, "id");
    const a = await access(db, id, requirePrincipal(req), "owner");
    await db.query("UPDATE sessions SET deleted_at = now() WHERE id = $1", [id]);
    await db.query("UPDATE studios SET session_id = NULL WHERE session_id = $1", [id]);
    await audit(db, a.userId, "session.delete", id);
    realtime.closeSession(id);
    res.json({ ok: true });
  }));

  // ── People ──────────────────────────────────────────────────────────────

  r.patch("/sessions/:id/members/:userId", handler(async (req, res) => {
    const id = param(req, "id");
    const target = param(req, "userId");
    const { role } = body(req, z.object({ role: z.enum(["editor", "viewer"]) }));
    const a = await access(db, id, requirePrincipal(req), "owner");
    if (target === a.session.owner_id) throw badRequest("owner", "The owner's role can't change.");
    const done = await db.one("UPDATE session_members SET role = $3 WHERE session_id = $1 AND user_id = $2 RETURNING 1", [id, target, role]);
    if (!done) throw notFound("That person isn't in this session.");
    await record(db, id, a.userId, "member.role", { userId: target, role });
    await realtime.setRole(id, target, role);
    realtime.changed(id, "session");
    res.json({ ok: true });
  }));

  r.delete("/sessions/:id/members/:userId", handler(async (req, res) => {
    const id = param(req, "id");
    const target = param(req, "userId");
    const user = requireUser(req);
    const a = await access(db, id, requirePrincipal(req), target === user.id ? "viewer" : "owner");
    if (target === a.session.owner_id) throw badRequest("owner", "The owner can't leave. Delete the session instead.");
    await db.query("DELETE FROM session_members WHERE session_id = $1 AND user_id = $2", [id, target]);
    await db.query("UPDATE files SET locked_by = NULL, locked_at = NULL WHERE session_id = $1 AND locked_by = $2", [id, target]);
    await record(db, id, a.userId, target === user.id ? "member.left" : "member.removed", { userId: target });
    realtime.kick(id, target);
    realtime.changed(id, "session");
    res.json({ ok: true });
  }));

  r.get("/sessions/:id/invites", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "owner");
    const { rows } = await db.query("SELECT id, role, uses, expires_at FROM invites WHERE session_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC", [id]);
    res.json(rows.map((i) => ({ id: i.id, role: i.role, uses: i.uses, expiresAt: i.expires_at })));
  }));

  r.post("/sessions/:id/invites", limiter(ctx, 20), handler(async (req, res) => {
    const id = param(req, "id");
    const { role, email } = body(req, z.object({ role: z.enum(["editor", "viewer"]), email: z.email("Enter a valid email address.").optional() }));
    const user = requireUser(req);
    const { session } = await access(db, id, requirePrincipal(req), "owner");
    const token = randomToken(18);
    await db.query("INSERT INTO invites (session_id, token_hash, role, created_by, expires_at) VALUES ($1,$2,$3,$4, now() + interval '7 days')", [id, sha256(token), role, user.id]);
    const url = `${ctx.config.PUBLIC_URL}/join/${token}`;
    if (email)
      await ctx.mail.send({
        to: email,
        subject: `${user.name} invited you to ${session.name} on SyncDAW`,
        text: `${user.name} wants to make music with you in ${session.name}.\n\nJoin here: ${url}\n\nThe link works for 7 days.`,
      });
    res.status(201).json({ url });
  }));

  r.delete("/sessions/:id/invites/:inviteId", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "owner");
    await db.query("UPDATE invites SET revoked_at = now() WHERE id = $1 AND session_id = $2", [param(req, "inviteId"), id]);
    res.json({ ok: true });
  }));

  const findInvite = (q: Queryable, token: string) =>
    q.query(
      `SELECT i.*, s.name, s.daw_id, s.host, s.owner_id, u.name AS owner_name FROM invites i JOIN sessions s ON s.id = i.session_id JOIN users u ON u.id = s.owner_id
        WHERE i.token_hash = $1 AND i.revoked_at IS NULL AND i.expires_at > now() AND s.deleted_at IS NULL`,
      [sha256(token)],
    );
  const deadInvite = () => notFound("This invite has expired or was turned off. Ask for a new link.");

  r.get("/invites/:token", limiter(ctx, 30), handler(async (req, res) => {
    const inv = (await findInvite(db, String(req.params.token))).rows[0];
    if (!inv) throw deadInvite();
    res.json({ sessionId: inv.session_id, name: inv.name, dawId: inv.daw_id, role: inv.role, from: inv.owner_name });
  }));

  r.post("/invites/:token/accept", limiter(ctx, 30), handler(async (req, res) => {
    const user = requireUser(req);
    const sessionId = await db.tx(async (q) => {
      const inv = (await findInvite(q, String(req.params.token))).rows[0];
      if (!inv) throw deadInvite();
      await q.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [inv.session_id]);
      const members = (await q.query("SELECT user_id, color FROM session_members WHERE session_id = $1", [inv.session_id])).rows;
      if (members.some((m) => m.user_id === user.id)) return inv.session_id as string;
      if (members.length >= (await peopleLimit(q, inv.owner_id)))
        throw conflict("session_full", `This session is full. ${inv.owner_name} can make room or move to a bigger plan.`);
      const taken = new Set(members.map((m) => m.color));
      const color = taken.has(user.color) ? (TRACK_COLORS.find((c) => !taken.has(c)) ?? user.color) : user.color;
      await q.query("INSERT INTO session_members (session_id, user_id, role, color) VALUES ($1,$2,$3,$4)", [inv.session_id, user.id, inv.role, color]);
      await q.query("UPDATE invites SET uses = uses + 1 WHERE id = $1", [inv.id]);
      await record(q, inv.session_id, user.id, "member.joined", { role: inv.role });
      return inv.session_id as string;
    });
    realtime.changed(sessionId, "session");
    res.json({ sessionId });
  }));

  // ── Chat and activity ───────────────────────────────────────────────────

  const chatRow = (m: Row) => ({ id: m.id, sessionId: m.session_id, userId: m.user_id, name: m.name ?? "Former member", body: m.body, at: m.created_at.toISOString() });

  r.get("/sessions/:id/messages", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const before = z.iso.datetime().safeParse(req.query.before);
    const { rows } = await db.query(
      `SELECT m.*, u.name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.session_id = $1 AND ($2::timestamptz IS NULL OR m.created_at < $2) ORDER BY m.created_at DESC LIMIT 60`,
      [id, before.success ? before.data : null],
    );
    res.json(rows.reverse().map(chatRow));
  }));

  r.post("/sessions/:id/messages", limiter(ctx, 60), handler(async (req, res) => {
    const id = param(req, "id");
    const user = requireUser(req);
    const input = body(req, z.object({ body: z.string().trim().min(1, "Write something first.").max(4000, "Keep messages under 4,000 characters.") }));
    await access(db, id, requirePrincipal(req), "viewer");
    const m = await db.one("INSERT INTO messages (session_id, user_id, body) VALUES ($1,$2,$3) RETURNING *", [id, user.id, input.body]);
    const msg = chatRow({ ...m!, name: user.name });
    realtime.toSession(id, "chat", msg);
    res.status(201).json(msg);
  }));

  r.get("/sessions/:id/activity", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const { rows } = await db.query("SELECT * FROM activity WHERE session_id = $1 ORDER BY created_at DESC LIMIT 200", [id]);
    res.json(rows.map((a) => ({ id: a.id, type: a.type, userId: a.user_id, at: a.created_at, data: a.data })));
  }));

  return r;
}
