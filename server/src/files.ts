import { randomUUID } from "node:crypto";
import { type FileInfo, PLANS, type PlanId, cleanPath, isIgnoredFile } from "@syncdaw/shared";
import { Router } from "express";
import { z } from "zod";
import { access, record, storageUsed } from "./access";
import { requirePrincipal } from "./auth";
import type { Ctx } from "./context";
import type { Queryable, Row } from "./db";
import { badRequest, conflict, notFound, planLimit } from "./errors";
import { body, handler, limiter, param } from "./http";

const MAX_FILE = 50 * 1024 ** 3;
const LOCK_HOURS = 12;

const FILES = `
  SELECT f.id, f.path, v.id AS version_id, v.number, v.size, v.sha256, v.created_at, v.created_by,
         CASE WHEN f.locked_at > now() - interval '${LOCK_HOURS} hours' THEN f.locked_by END AS locked_by
    FROM files f JOIN file_versions v ON v.id = f.current_version_id WHERE f.session_id = $1 AND f.deleted_at IS NULL`;

const fileInfo = (r: Row): FileInfo => ({
  id: r.id,
  path: r.path,
  version: r.number,
  versionId: r.version_id,
  size: r.size,
  sha256: r.sha256,
  updatedAt: r.created_at.toISOString(),
  updatedBy: r.created_by,
  lockedBy: r.locked_by,
});

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function fileRoutes(ctx: Ctx): Router {
  const r = Router();
  const { db, storage, realtime } = ctx;

  r.get("/sessions/:id/files", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const { rows } = await db.query(`${FILES} ORDER BY lower(f.path)`, [id]);
    res.json(rows.map(fileInfo));
  }));

  /** Adds a version inside a transaction, refusing if someone else saved first. */
  async function addVersion(q: Queryable, sessionId: string, u: { path: string; size: number; sha256: string; blobKey: string; base: number; userId: string | null; note: string | null }) {
    // The session row lock orders saves, so two people saving "v4" can't both win.
    await q.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
    const f = (
      await q.query(
        `SELECT f.*, coalesce(v.number, 0) AS number, v.sha256, f.locked_at > now() - interval '${LOCK_HOURS} hours' AS lock_live, lu.name AS locker
           FROM files f LEFT JOIN file_versions v ON v.id = f.current_version_id LEFT JOIN users lu ON lu.id = f.locked_by
          WHERE f.session_id = $1 AND lower(f.path) = lower($2)`,
        [sessionId, u.path],
      )
    ).rows[0];
    const current = f && !f.deleted_at ? (f.number as number) : 0;
    if (current && f!.sha256 === u.sha256) return null;
    if (current !== u.base) throw conflict("newer_version", `Someone saved ${basename(u.path)} before you. Get their version first, or save yours under a new name.`, { current });
    if (f && !f.deleted_at && f.locked_by && f.lock_live && u.userId && f.locked_by !== u.userId)
      throw conflict("locked", `${f.locker} is working on ${basename(u.path)}. Ask them to release it, or save yours under a new name.`);
    const fileId = f?.id ?? (await q.query("INSERT INTO files (session_id, path) VALUES ($1,$2) RETURNING id", [sessionId, u.path])).rows[0]!.id;
    const { rows } = await q.query(
      `INSERT INTO file_versions (file_id, number, size, sha256, blob_key, created_by, note)
       VALUES ($1, (SELECT coalesce(max(number),0)+1 FROM file_versions WHERE file_id = $1), $2,$3,$4,$5,$6) RETURNING id, number`,
      [fileId, u.size, u.sha256, u.blobKey, u.userId, u.note],
    );
    await q.query("UPDATE files SET current_version_id = $2, deleted_at = NULL, path = CASE WHEN deleted_at IS NULL THEN path ELSE $3 END WHERE id = $1", [fileId, rows[0]!.id, u.path]);
    await record(q, sessionId, u.userId, "file.saved", { path: u.path, version: rows[0]!.number, note: u.note });
    return fileId as string;
  }

  /**
   * Who a studio's save belongs to. The studio says who last touched the controls,
   * and we credit them only if they really are an editor in this session.
   */
  async function author(req: Parameters<typeof requirePrincipal>[0], sessionId: string, claimed?: string): Promise<string | null> {
    const p = requirePrincipal(req);
    if (p.kind === "user") return p.user.id;
    if (!claimed) return null;
    const m = await db.one("SELECT user_id FROM session_members WHERE session_id = $1 AND user_id = $2 AND role <> 'viewer'", [sessionId, claimed]);
    return m?.user_id ?? null;
  }

  r.post("/sessions/:id/uploads", limiter(ctx, 600), handler(async (req, res) => {
    const id = param(req, "id");
    const input = body(req, z.object({
      path: z.string(),
      size: z.number().int().min(0).max(MAX_FILE, "Files can be up to 50 GB."),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      baseVersion: z.number().int().min(0),
      note: z.string().trim().max(300).optional(),
      actorId: z.uuid().optional(),
    }));
    const { session } = await access(db, id, requirePrincipal(req), "editor");
    const path = cleanPath(input.path);
    if (!path) throw badRequest("bad_name", "That file name won't work on every computer. Rename it without special characters.");
    if (isIgnoredFile(path)) throw badRequest("ignored", "Temporary files aren't saved to the session.");
    const userId = await author(req, id, input.actorId);

    // Same bytes already in this session: reuse them. Never across sessions, or a hash alone would unlock a file.
    const same = await db.one("SELECT v.blob_key FROM file_versions v JOIN files f ON f.id = v.file_id WHERE f.session_id = $1 AND v.sha256 = $2 AND v.size = $3 LIMIT 1", [id, input.sha256, input.size]);
    if (same) {
      const fileId = await db.tx(async (q) => {
        const saved = await addVersion(q, id, { path, size: input.size, sha256: input.sha256, blobKey: same.blob_key, base: input.baseVersion, userId, note: input.note ?? null });
        await q.query("DELETE FROM blob_deletions WHERE blob_key = $1", [same.blob_key]);
        return saved;
      });
      if (fileId) realtime.changed(id, "files");
      return res.json({ done: true });
    }

    const owner = await db.one("SELECT plan FROM users WHERE id = $1", [session.owner_id]);
    const max = PLANS[owner!.plan as PlanId].limits.storageBytes;
    const pending = await db.one("SELECT coalesce(sum(u.size),0)::bigint AS n FROM uploads u JOIN sessions s ON s.id = u.session_id WHERE s.owner_id = $1 AND u.expires_at > now()", [session.owner_id]);
    if ((await storageUsed(db, session.owner_id)) + pending!.n + input.size > max)
      throw planLimit(`There isn't room for ${basename(path)}. This session's owner has used their plan's ${Math.round(max / 1024 ** 3)} GB.`);

    const blobKey = `${id}/${randomUUID()}`;
    const up = await db.one(
      `INSERT INTO uploads (session_id, user_id, path, size, sha256, blob_key, base_version, note, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + interval '12 hours') RETURNING id`,
      [id, userId, path, input.size, input.sha256, blobKey, input.baseVersion, input.note ?? null],
    );
    res.json({ done: false, uploadId: up!.id, url: await storage.uploadUrl(blobKey) });
  }));

  r.post("/sessions/:id/uploads/:uploadId/complete", limiter(ctx, 600), handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "editor");
    const up = await db.one("SELECT * FROM uploads WHERE id = $1 AND session_id = $2 AND expires_at > now()", [param(req, "uploadId"), id]);
    if (!up) throw notFound("That upload has expired. Start it again.");
    const p = requirePrincipal(req);
    if (p.kind === "user" && up.user_id !== p.user.id) throw notFound("That upload has expired. Start it again.");
    const size = await storage.size(up.blob_key);
    if (size !== up.size) throw badRequest("incomplete", "The upload didn't finish. Try it again.");
    try {
      await db.tx(async (q) => {
        const taken = await q.query("DELETE FROM uploads WHERE id = $1 RETURNING id", [up.id]);
        if (!taken.rowCount) throw notFound("That upload has already finished.");
        const saved = await addVersion(q, id, { path: up.path, size: up.size, sha256: up.sha256, blobKey: up.blob_key, base: up.base_version, userId: up.user_id, note: up.note });
        if (!saved) await q.query("INSERT INTO blob_deletions (blob_key) VALUES ($1) ON CONFLICT DO NOTHING", [up.blob_key]);
      });
    } catch (err) {
      if ((err as { code?: string }).code === "newer_version") {
        await db.query("DELETE FROM uploads WHERE id = $1", [up.id]);
        await db.query("INSERT INTO blob_deletions (blob_key) VALUES ($1) ON CONFLICT DO NOTHING", [up.blob_key]);
      }
      throw err;
    }
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  const findFile = async (sessionId: string, fileId: string) => {
    const f = await db.one("SELECT * FROM files WHERE id = $1 AND session_id = $2", [fileId, sessionId]);
    if (!f) throw notFound("That file isn't in this session any more.");
    return f;
  };

  r.get("/sessions/:id/files/:fileId/versions", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const f = await findFile(id, param(req, "fileId"));
    const { rows } = await db.query("SELECT * FROM file_versions WHERE file_id = $1 ORDER BY number DESC", [f.id]);
    res.json(rows.map((v) => ({ id: v.id, number: v.number, size: v.size, sha256: v.sha256, createdAt: v.created_at, createdBy: v.created_by, note: v.note })));
  }));

  r.get("/sessions/:id/versions/:versionId/url", limiter(ctx, 600), handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const v = await db.one("SELECT v.*, f.path FROM file_versions v JOIN files f ON f.id = v.file_id WHERE v.id = $1 AND f.session_id = $2", [param(req, "versionId"), id]);
    if (!v) throw notFound("We couldn't find that version.");
    res.json({ url: await storage.downloadUrl(v.blob_key, basename(v.path)), size: v.size, sha256: v.sha256 });
  }));

  /** Restoring adds a new version on top, so nothing in the history is ever lost. */
  r.post("/sessions/:id/files/:fileId/restore", handler(async (req, res) => {
    const id = param(req, "id");
    const { versionId } = body(req, z.object({ versionId: z.uuid() }));
    const { userId } = await access(db, id, requirePrincipal(req), "editor");
    const f = await findFile(id, param(req, "fileId"));
    await db.tx(async (q) => {
      const v = (await q.query("SELECT * FROM file_versions WHERE id = $1 AND file_id = $2", [versionId, f.id])).rows[0];
      if (!v) throw notFound("We couldn't find that version.");
      const cur = (await q.query("SELECT v.number FROM files f JOIN file_versions v ON v.id = f.current_version_id WHERE f.id = $1 AND f.deleted_at IS NULL", [f.id])).rows[0];
      await addVersion(q, id, { path: f.path, size: v.size, sha256: v.sha256, blobKey: v.blob_key, base: cur?.number ?? 0, userId, note: `Brought back version ${v.number}` });
    });
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  r.delete("/sessions/:id/files/:fileId", handler(async (req, res) => {
    const id = param(req, "id");
    const { userId } = await access(db, id, requirePrincipal(req), "editor");
    const base = req.query.baseVersion === undefined ? null : Number(req.query.baseVersion);
    await db.tx(async (q) => {
      await q.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [id]);
      const f = (await q.query("SELECT f.*, v.number FROM files f JOIN file_versions v ON v.id = f.current_version_id WHERE f.id = $1 AND f.session_id = $2 AND f.deleted_at IS NULL", [param(req, "fileId"), id])).rows[0];
      if (!f) return;
      if (base !== null && f.number !== base) throw conflict("newer_version", `Someone saved ${basename(f.path)} just now, so it wasn't deleted.`);
      if (f.locked_by && userId && f.locked_by !== userId && f.locked_at > new Date(Date.now() - LOCK_HOURS * 3600_000)) throw conflict("locked", `Someone is working on ${basename(f.path)}.`);
      await q.query("UPDATE files SET deleted_at = now(), locked_by = NULL, locked_at = NULL WHERE id = $1", [f.id]);
      await record(q, id, userId, "file.deleted", { path: f.path, fileId: f.id });
    });
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  r.put("/sessions/:id/files/:fileId/lock", handler(async (req, res) => {
    const id = param(req, "id");
    const { userId } = await access(db, id, requirePrincipal(req), "editor");
    if (!userId) throw badRequest("person_only", "Only people can hold a file.");
    const f = await findFile(id, param(req, "fileId"));
    const got = await db.one(
      `UPDATE files SET locked_by = $2, locked_at = now() WHERE id = $1 AND deleted_at IS NULL
         AND (locked_by IS NULL OR locked_by = $2 OR locked_at < now() - interval '${LOCK_HOURS} hours') RETURNING 1`,
      [f.id, userId],
    );
    if (!got) throw conflict("locked", `Someone else is already working on ${basename(f.path)}.`);
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  r.delete("/sessions/:id/files/:fileId/lock", handler(async (req, res) => {
    const id = param(req, "id");
    const { userId, role } = await access(db, id, requirePrincipal(req), "editor");
    await db.query("UPDATE files SET locked_by = NULL, locked_at = NULL WHERE id = $1 AND session_id = $2 AND ($3 OR locked_by = $4)", [param(req, "fileId"), id, role === "owner", userId]);
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  // ── Snapshots: the whole session at one moment, with a name ─────────────

  r.get("/sessions/:id/snapshots", handler(async (req, res) => {
    const id = param(req, "id");
    await access(db, id, requirePrincipal(req), "viewer");
    const { rows } = await db.query("SELECT s.*, (SELECT count(*) FROM snapshot_files WHERE snapshot_id = s.id) AS n FROM snapshots s WHERE session_id = $1 ORDER BY number DESC", [id]);
    res.json(rows.map((s) => ({ id: s.id, number: s.number, name: s.name, note: s.note, createdAt: s.created_at, createdBy: s.created_by, fileCount: s.n })));
  }));

  async function takeSnapshot(q: Queryable, sessionId: string, userId: string | null, name: string, note: string | null) {
    await q.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
    const s = (await q.query("INSERT INTO snapshots (session_id, number, name, note, created_by) VALUES ($1, (SELECT coalesce(max(number),0)+1 FROM snapshots WHERE session_id = $1), $2,$3,$4) RETURNING id, number", [sessionId, name, note, userId])).rows[0]!;
    const n = await q.query("INSERT INTO snapshot_files (snapshot_id, file_id, version_id) SELECT $1, id, current_version_id FROM files WHERE session_id = $2 AND deleted_at IS NULL AND current_version_id IS NOT NULL", [s.id, sessionId]);
    return { ...s, count: n.rowCount ?? 0 } as { id: string; number: number; count: number };
  }

  r.post("/sessions/:id/snapshots", limiter(ctx, 30), handler(async (req, res) => {
    const id = param(req, "id");
    const input = body(req, z.object({ name: z.string().trim().min(1, "Name this snapshot.").max(80), note: z.string().trim().max(500).optional() }));
    const { userId } = await access(db, id, requirePrincipal(req), "editor");
    const out = await db.tx(async (q) => {
      const s = await takeSnapshot(q, id, userId, input.name, input.note || null);
      if (!s.count) throw badRequest("empty", "There are no files to snapshot yet.");
      await record(q, id, userId, "snapshot.created", { name: input.name, number: s.number });
      return s;
    });
    realtime.changed(id, "files");
    res.status(201).json({ id: out.id });
  }));

  r.post("/sessions/:id/snapshots/:snapshotId/restore", limiter(ctx, 30), handler(async (req, res) => {
    const id = param(req, "id");
    const snapId = param(req, "snapshotId");
    const { userId } = await access(db, id, requirePrincipal(req), "editor");
    await db.tx(async (q) => {
      const snap = (await q.query("SELECT * FROM snapshots WHERE id = $1 AND session_id = $2", [snapId, id])).rows[0];
      if (!snap) throw notFound("We couldn't find that snapshot.");
      const held = (await q.query(`SELECT f.path, u.name FROM files f JOIN users u ON u.id = f.locked_by WHERE f.session_id = $1 AND f.deleted_at IS NULL AND f.locked_by <> $2 AND f.locked_at > now() - interval '${LOCK_HOURS} hours' LIMIT 1`, [id, userId])).rows[0];
      if (held) throw conflict("locked", `${held.name} is working on ${basename(held.path)}. Ask them to release it first.`);
      await takeSnapshot(q, id, userId, `Before going back to "${snap.name}"`.slice(0, 80), null);
      const want = (await q.query("SELECT f.id, f.path, f.deleted_at, sf.version_id, v.*, f.id AS file_id FROM snapshot_files sf JOIN files f ON f.id = sf.file_id JOIN file_versions v ON v.id = sf.version_id WHERE sf.snapshot_id = $1", [snapId])).rows;
      for (const w of want) {
        const cur = (await q.query("SELECT v.number FROM files f JOIN file_versions v ON v.id = f.current_version_id WHERE f.id = $1 AND f.deleted_at IS NULL", [w.file_id])).rows[0];
        await addVersion(q, id, { path: w.path, size: w.size, sha256: w.sha256, blobKey: w.blob_key, base: cur?.number ?? 0, userId, note: `From snapshot "${snap.name}"` });
      }
      await q.query("UPDATE files SET deleted_at = now(), locked_by = NULL WHERE session_id = $1 AND deleted_at IS NULL AND id <> ALL($2::uuid[])", [id, want.map((w) => w.file_id)]);
      await record(q, id, userId, "snapshot.restored", { name: snap.name, number: snap.number });
    });
    realtime.changed(id, "files");
    res.json({ ok: true });
  }));

  return r;
}
