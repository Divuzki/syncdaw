import { ROLE_RANK, type Role } from "@syncdaw/shared";
import type { Principal } from "./auth";
import type { Queryable, Row } from "./db";
import { forbidden, notFound } from "./errors";

/**
 * The one place that decides whether someone may touch a session.
 * Non-members get "not found", so session ids reveal nothing.
 */
export async function access(q: Queryable, sessionId: string, who: Principal, need: Role): Promise<{ session: Row; role: Role; userId: string | null }> {
  if (who.kind === "studio") {
    // A studio acts as an editor, and only in the session it's open in right now.
    if (who.sessionId !== sessionId || ROLE_RANK[need] > ROLE_RANK.editor) throw notFound("We couldn't find that session.");
    const { rows } = await q.query("SELECT * FROM sessions WHERE id = $1 AND deleted_at IS NULL", [sessionId]);
    if (!rows[0]) throw notFound("We couldn't find that session.");
    return { session: rows[0], role: "editor", userId: null };
  }
  const { rows } = await q.query(
    "SELECT s.*, m.role, m.color FROM sessions s JOIN session_members m ON m.session_id = s.id AND m.user_id = $2 WHERE s.id = $1 AND s.deleted_at IS NULL",
    [sessionId, who.user.id],
  );
  const session = rows[0];
  if (!session) throw notFound("We couldn't find that session.");
  if (ROLE_RANK[session.role as Role] < ROLE_RANK[need])
    throw forbidden(need === "owner" ? "Only the session's owner can do that." : "You're a listener in this session. Ask the owner to make you an editor.");
  return { session, role: session.role, userId: who.user.id };
}

export async function record(q: Queryable, sessionId: string, userId: string | null, type: string, data: Record<string, unknown> = {}) {
  await q.query("INSERT INTO activity (session_id, user_id, type, data) VALUES ($1,$2,$3,$4)", [sessionId, userId, type, JSON.stringify(data)]);
  await q.query("UPDATE sessions SET updated_at = now() WHERE id = $1", [sessionId]);
}

export const audit = (q: Queryable, actorId: string | null, action: string, target: string | null, data: Record<string, unknown> = {}) =>
  q.query("INSERT INTO audit_log (actor_id, action, target, data) VALUES ($1,$2,$3,$4)", [actorId, action, target, JSON.stringify(data)]);

/** Bytes held by an artist: every version of every file in the sessions they own. */
export async function storageUsed(q: Queryable, ownerId: string): Promise<number> {
  const { rows } = await q.query(
    `SELECT coalesce(sum(size),0)::bigint AS n FROM (
       SELECT DISTINCT ON (v.blob_key) v.size FROM file_versions v JOIN files f ON f.id = v.file_id JOIN sessions s ON s.id = f.session_id WHERE s.owner_id = $1) x`,
    [ownerId],
  );
  return rows[0]!.n;
}
