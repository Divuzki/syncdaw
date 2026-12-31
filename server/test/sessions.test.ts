import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanUp } from "../src/jobs";
import { type App, type Person, start } from "./harness";

let app: App;
let owner: Person, editor: Person, viewer: Person, stranger: Person;
let id: string;
beforeAll(async () => {
  app = await start();
  [owner, editor, viewer, stranger] = await Promise.all(["owner", "editor", "viewer", "stranger"].map((n) => app.signUp(`${n}@example.com`))) as [Person, Person, Person, Person];
  id = (await owner.call("POST", "/sessions", { name: "Night drive", dawId: "lmms", host: "cloud" })).body.id;
  expect((await app.invite(owner, id, editor, "editor")).status).toBe(200);
  expect((await app.invite(owner, id, viewer, "viewer")).status).toBe(200);
});
afterAll(() => app.stop());

describe("who can do what", () => {
  it("hides sessions from strangers on every route", async () => {
    for (const [m, p, b] of [
      ["GET", "", undefined], ["GET", "/files", undefined], ["GET", "/messages", undefined], ["GET", "/activity", undefined], ["GET", "/snapshots", undefined], ["GET", "/invites", undefined],
      ["PATCH", "", { name: "mine" }], ["DELETE", "", undefined], ["POST", "/messages", { body: "hi" }], ["POST", "/snapshots", { name: "x" }], ["POST", "/invites", { role: "editor" }],
      ["POST", "/uploads", { path: "a.wav", size: 1, sha256: "0".repeat(64), baseVersion: 0 }], ["POST", "/studio/start", {}], ["POST", "/studio/stop", {}],
    ] as const)
      expect([p, (await stranger.call(m, `/sessions/${id}${p}`, b)).status]).toEqual([p, 404]);
  });
  it("lets listeners look and chat but not change anything", async () => {
    expect((await viewer.call("GET", `/sessions/${id}/files`)).status).toBe(200);
    expect((await viewer.call("POST", `/sessions/${id}/messages`, { body: "love it" })).status).toBe(201);
    expect((await app.save(viewer, id, "x.wav", "x", 0)).status).toBe(403);
    expect((await viewer.call("POST", `/sessions/${id}/studio/start`, {})).status).toBe(403);
    expect((await viewer.call("POST", `/sessions/${id}/snapshots`, { name: "x" })).status).toBe(403);
  });
  it("keeps people management for the owner", async () => {
    expect((await editor.call("PATCH", `/sessions/${id}/members/${viewer.id}`, { role: "editor" })).status).toBe(403);
    expect((await editor.call("DELETE", `/sessions/${id}/members/${viewer.id}`)).status).toBe(403);
    expect((await owner.call("DELETE", `/sessions/${id}/members/${owner.id}`)).status).toBe(400);
  });
  it("treats malformed ids as not found", async () => {
    expect((await owner.call("GET", "/sessions/nope")).status).toBe(404);
    expect((await owner.call("GET", "/sessions/1%27%20OR%201=1")).status).toBe(404);
  });
});

describe("invites", () => {
  it("stop working when turned off", async () => {
    const { body } = await owner.call("POST", `/sessions/${id}/invites`, { role: "viewer" });
    const token = body.url.split("/").pop();
    expect((await stranger.call("GET", `/invites/${token}`)).body.name).toBe("Night drive");
    const [inv] = (await owner.call("GET", `/sessions/${id}/invites`)).body;
    await owner.call("DELETE", `/sessions/${id}/invites/${inv.id}`);
    expect((await stranger.call("POST", `/invites/${token}/accept`, {})).status).toBe(404);
  });
  it("respect the owner's plan, even when two people join at once", async () => {
    const s = (await owner.call("POST", "/sessions", { name: "Small room", dawId: "lmms", host: "own" })).body.id;
    const { body } = await owner.call("POST", `/sessions/${s}/invites`, { role: "editor" });
    const token = body.url.split("/").pop();
    const results = await Promise.all([editor, viewer, stranger].map((p) => p.call("POST", `/invites/${token}/accept`, {})));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 409]);
  });
  it("give everyone in a session a different color", async () => {
    await app.ctx.db.query("UPDATE users SET color = '#2C7BD1'");
    const s = (await owner.call("POST", "/sessions", { name: "Colors", dawId: "lmms", host: "own" })).body.id;
    await app.invite(owner, s, editor, "editor");
    await app.invite(owner, s, viewer, "viewer");
    const { members } = (await owner.call("GET", `/sessions/${s}`)).body;
    expect(new Set(members.map((m: any) => m.color)).size).toBe(3);
  });
  it("can be sent by email", async () => {
    await owner.call("POST", `/sessions/${id}/invites`, { role: "viewer", email: "friend@example.com" });
    expect(app.mails.at(-1)).toMatchObject({ to: "friend@example.com", subject: expect.stringContaining("Night drive") });
  });
});

describe("plan limits", () => {
  it("count sessions correctly when requests race", async () => {
    const p = await app.signUp("racer@example.com");
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => p.call("POST", "/sessions", { name: `S${i}`, dawId: "lmms", host: "own" })));
    expect(all.filter((r) => r.status === 201)).toHaveLength(3);
    expect(all.filter((r) => r.status === 402)).toHaveLength(3);
  });
  it("keep Windows DAWs in the cloud for paid plans, and Logic on a Mac", async () => {
    const p = await app.signUp("daws@example.com");
    expect((await p.call("POST", "/sessions", { name: "A", dawId: "fl-studio", host: "cloud" })).status).toBe(402);
    const logic = await p.call("POST", "/sessions", { name: "B", dawId: "logic-pro", host: "cloud" });
    expect(logic.status).toBe(400);
    expect(logic.body.error).toContain("Mac");
    expect((await p.call("POST", "/sessions", { name: "B", dawId: "logic-pro", host: "own" })).status).toBe(201);
    await app.ctx.db.query("UPDATE users SET plan = 'creator' WHERE id = $1", [p.id]);
    expect((await p.call("POST", "/sessions", { name: "A", dawId: "fl-studio", host: "cloud" })).status).toBe(201);
  });
  it("cap storage, counting uploads still in flight", async () => {
    const p = await app.signUp("hoarder@example.com");
    const s = (await p.call("POST", "/sessions", { name: "Big", dawId: "lmms", host: "own" })).body.id;
    const gb = 1024 ** 3;
    const up = (n: number) => p.call("POST", `/sessions/${s}/uploads`, { path: `${n}.wav`, size: 1.5 * gb, sha256: String(n).repeat(64), baseVersion: 0 });
    expect((await up(1)).status).toBe(200);
    expect((await up(2)).status).toBe(402);
  });
});

describe("files", () => {
  const list = async (who = owner) => (await who.call("GET", `/sessions/${id}/files`)).body;
  const read = async (versionId: string) => (await fetch((await owner.call("GET", `/sessions/${id}/versions/${versionId}/url`)).body.url)).text();

  it("keep every version, and bring old ones back", async () => {
    expect((await app.save(owner, id, "Song.mmp", "one", 0)).status).toBe(200);
    expect((await app.save(editor, id, "Song.mmp", "two", 1, { note: "New bass" })).status).toBe(200);
    const [f] = await list();
    expect(f).toMatchObject({ path: "Song.mmp", version: 2, updatedBy: editor.id });
    expect(await read(f.versionId)).toBe("two");
    const versions = (await owner.call("GET", `/sessions/${id}/files/${f.id}/versions`)).body;
    expect(versions.map((v: any) => [v.number, v.note])).toEqual([[2, "New bass"], [1, null]]);
    await owner.call("POST", `/sessions/${id}/files/${f.id}/restore`, { versionId: versions[1].id });
    const [now] = await list();
    expect(now.version).toBe(3);
    expect(await read(now.versionId)).toBe("one");
  });
  it("never lets a stale save overwrite a newer one", async () => {
    const [f] = await list();
    const late = await app.save(editor, id, "Song.mmp", "from an old copy", f.version - 1);
    expect(late).toMatchObject({ status: 409, body: { code: "newer_version", current: f.version } });
    const race = await Promise.all([app.save(owner, id, "Song.mmp", "left", f.version), app.save(editor, id, "Song.mmp", "right", f.version)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  it("treat Song.mmp and song.MMP as one file", async () => {
    expect((await app.save(owner, id, "song.MMP", "case", 0)).body.code).toBe("newer_version");
  });
  it("refuse unsafe names and unfinished uploads", async () => {
    expect((await app.save(owner, id, "../../etc/passwd", "x", 0)).status).toBe(400);
    const begin = await owner.call("POST", `/sessions/${id}/uploads`, { path: "half.wav", size: 10, sha256: "a".repeat(64), baseVersion: 0 });
    expect((await owner.call("POST", `/sessions/${id}/uploads/${begin.body.uploadId}/complete`, {})).body.code).toBe("incomplete");
    expect((await editor.call("POST", `/sessions/${id}/uploads/${begin.body.uploadId}/complete`, {})).status).toBe(404);
  });
  it("can be held by one person at a time", async () => {
    const [f] = await list();
    expect((await editor.call("PUT", `/sessions/${id}/files/${f.id}/lock`)).status).toBe(200);
    expect((await owner.call("PUT", `/sessions/${id}/files/${f.id}/lock`)).status).toBe(409);
    expect((await app.save(owner, id, "Song.mmp", "sneaky", f.version)).body.code).toBe("locked");
    expect((await app.save(editor, id, "Song.mmp", "held", f.version)).status).toBe(200);
    await owner.call("DELETE", `/sessions/${id}/files/${f.id}/lock`);
    expect((await list())[0].lockedBy).toBeNull();
  });
  it("don't leak between sessions through matching content", async () => {
    await app.save(owner, id, "secret.wav", "secret stems", 0);
    const mine = (await stranger.call("POST", "/sessions", { name: "Probe", dawId: "lmms", host: "own" })).body.id;
    const { createHash } = await import("node:crypto");
    const probe = await stranger.call("POST", `/sessions/${mine}/uploads`, { path: "x.wav", size: 12, sha256: createHash("sha256").update("secret stems").digest("hex"), baseVersion: 0 });
    expect(probe.body.done).toBe(false);
  });
  it("go back together to a snapshot, without losing what came after", async () => {
    const names = async () => (await list()).map((f: any) => f.path);
    await owner.call("POST", `/sessions/${id}/snapshots`, { name: "Demo v1" });
    const before = await list();
    await app.save(owner, id, "Later.wav", "later", 0);
    await app.save(owner, id, "Song.mmp", "changed after", before.find((f: any) => f.path === "Song.mmp").version);
    const [snap] = (await owner.call("GET", `/sessions/${id}/snapshots`)).body;
    expect((await owner.call("POST", `/sessions/${id}/snapshots/${snap.id}/restore`, {})).status).toBe(200);
    expect(await names()).toEqual(before.map((f: any) => f.path));
    expect((await list()).map((f: any) => f.sha256)).toEqual(before.map((f: any) => f.sha256));
    const [auto] = (await owner.call("GET", `/sessions/${id}/snapshots`)).body;
    expect(auto.name).toContain("Before going back");
    await owner.call("POST", `/sessions/${id}/snapshots/${auto.id}/restore`, {});
    expect(await names()).toContain("Later.wav");
  });
  it("leave storage 30 days after their session is deleted, and not before", async () => {
    const s = (await stranger.call("POST", "/sessions", { name: "Gone", dawId: "lmms", host: "own" })).body.id;
    await app.save(stranger, s, "a.wav", "bytes to remove", 0);
    const { rows } = await app.ctx.db.query("SELECT v.blob_key FROM file_versions v JOIN files f ON f.id = v.file_id WHERE f.session_id = $1", [s]);
    await stranger.call("DELETE", `/sessions/${s}`);
    await cleanUp(app.ctx);
    expect(await app.ctx.storage.size(rows[0]!.blob_key)).toBe(15);
    await app.ctx.db.query("UPDATE sessions SET deleted_at = now() - interval '31 days' WHERE id = $1", [s]);
    await cleanUp(app.ctx);
    expect(await app.ctx.storage.size(rows[0]!.blob_key)).toBeNull();
  });
});
