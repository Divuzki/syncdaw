import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sweepStudios, tendStudios } from "../src/studios";
import { type App, type Person, ask, join, next, start, until } from "./harness";

let app: App;
let owner: Person, editor: Person, viewer: Person;
let id: string;
beforeAll(async () => {
  app = await start({ STUDIO_MAX_RUNNING: "2", TURN_URLS: "turn:turn.test:3478?transport=udp", TURN_SECRET: "s" });
  owner = await app.signUp("o@example.com");
  editor = await app.signUp("e@example.com");
  viewer = await app.signUp("v@example.com");
  id = (await owner.call("POST", "/sessions", { name: "Live", dawId: "lmms", host: "cloud" })).body.id;
  await app.invite(owner, id, editor, "editor");
  await app.invite(owner, id, viewer, "viewer");
});
afterAll(() => app.stop());

const studioRow = async (sessionId = id) => (await app.ctx.db.query("SELECT * FROM studios WHERE session_id = $1", [sessionId])).rows[0]!;
const refused = (opts: Parameters<App["connect"]>[0]) => new Promise((resolve) => app.connect(opts).on("connect_error", resolve).on("connect", () => resolve("connected")));

describe("being in a session together", () => {
  it("needs a login, from our own site", async () => {
    expect(await refused({})).toBeInstanceOf(Error);
    expect(await refused({ cookie: owner.cookie, origin: "https://evil.example" })).toBeInstanceOf(Error);
  });
  it("shows who is here and carries chat, cursors and signals", async () => {
    const a = app.connect({ cookie: owner.cookie });
    const b = app.connect({ cookie: editor.cookie });
    const me = await join(a, id);
    expect(me.iceServers[1]).toMatchObject({ username: expect.stringMatching(/^\d+:/), credential: expect.any(String) });
    const arrived = next(a, "joined");
    const them = await join(b, id);
    expect((await arrived).userId).toBe(editor.id);
    expect(them.participants.map((p) => p.userId)).toEqual([owner.id]);

    const chat = next(b, "chat");
    await owner.call("POST", `/sessions/${id}/messages`, { body: "hello" });
    expect((await chat).body).toBe("hello");

    const cursor = next(a, "cursor");
    b.emit("cursor", { x: 0.25, y: 0.5 });
    expect(await cursor).toEqual({ id: them.self.id, x: 0.25, y: 0.5 });

    const signal = next(b, "signal");
    a.emit("signal", { to: them.self.id, data: { sdp: "x" } });
    expect(await signal).toMatchObject({ from: { id: me.self.id, role: "owner" }, data: { sdp: "x" } });

    const gone = next(a, "left");
    b.disconnect();
    expect((await gone).id).toBe(them.self.id);
    a.disconnect();
  });
  it("won't carry signals to people in other sessions", async () => {
    const outsider = await app.signUp("outside@example.com");
    const other = (await outsider.call("POST", "/sessions", { name: "Else", dawId: "lmms", host: "own" })).body.id;
    const a = app.connect({ cookie: owner.cookie });
    const x = app.connect({ cookie: outsider.cookie });
    const inside = await join(a, id);
    expect((await ask(x, "join", { sessionId: id })).ok).toBe(false);
    await join(x, other);
    const leaked = next(a, "signal", () => true, 400);
    x.emit("signal", { to: inside.self.id, data: "hi" });
    await expect(leaked).rejects.toThrow("no signal");
    a.disconnect();
    x.disconnect();
  });
  it("changes roles and removes people straight away", async () => {
    const a = app.connect({ cookie: owner.cookie });
    const v = app.connect({ cookie: viewer.cookie });
    await join(a, id);
    await join(v, id);
    expect((await ask(v, "hosting", { on: true })).ok).toBe(false);
    const promoted = next(a, "participant", (p: any) => p.role === "editor");
    await owner.call("PATCH", `/sessions/${id}/members/${viewer.id}`, { role: "editor" });
    expect((await promoted).userId).toBe(viewer.id);
    const out = next(v, "removed");
    await owner.call("DELETE", `/sessions/${id}/members/${viewer.id}`);
    await out;
    expect((await viewer.call("GET", `/sessions/${id}`)).status).toBe(404);
    a.disconnect();
  });
});

describe("cloud studios", () => {
  it("start, stream, save as an editor, meter time, and stop", async () => {
    const o = app.connect({ cookie: owner.cookie });
    await join(o, id);
    expect((await editor.call("POST", `/sessions/${id}/studio/start`, {})).status).toBe(202);
    await until("machine", () => app.fake.machines.size === 1);
    const [machine] = [...app.fake.machines.values()];
    expect((await owner.call("GET", `/sessions/${id}`)).body.studio.state).toBe("starting");

    const st = app.connect({ studioToken: machine!.token });
    expect((await ask(st, "studio:info")).data).toEqual({ sessionId: id, dawId: "lmms" });
    const ready = next(o, "changed", (c: any) => c.topic === "studio");
    await join(st, id);
    expect((await ask(st, "hosting", { on: true })).ok).toBe(true);
    await ready;
    expect((await owner.call("GET", `/sessions/${id}`)).body.studio.state).toBe("ready");

    // The machine saves on behalf of whoever is at the controls, but only real editors.
    const asStudio = { call: (m: string, p: string, b?: unknown) => app.raw(m, `/api${p}`, b, { authorization: `Bearer ${machine!.token}` }) };
    expect((await app.save(asStudio, id, "Beat.mmp", "v1", 0, { actorId: editor.id })).status).toBe(200);
    expect((await app.save(asStudio, id, "Beat.mmp", "v2", 1, { actorId: viewer.id })).status).toBe(200);
    const versions = await owner.call("GET", `/sessions/${id}/files`);
    expect(versions.body[0]).toMatchObject({ version: 2, updatedBy: null });
    expect((await asStudio.call("GET", "/me")).status).toBe(401);
    expect((await asStudio.call("DELETE", `/sessions/${id}`)).status).toBe(404);

    await app.ctx.db.query("UPDATE studios SET metered_at = now() - interval '90 seconds', agent_seen_at = now(), active_at = now()");
    await tendStudios(app.ctx);
    expect((await owner.call("GET", "/me")).body.usage.studioSeconds).toBeGreaterThanOrEqual(90);
    expect((await editor.call("GET", "/me")).body.usage.studioSeconds).toBe(0);

    const saving = next(st, "save-and-stop");
    await owner.call("POST", `/sessions/${id}/studio/stop`, {});
    await saving;
    st.emit("studio:saved");
    await until("off", async () => (await studioRow()).state === "off");
    expect(app.fake.machines.size).toBe(0);
    expect((await asStudio.call("GET", `/sessions/${id}/files`)).status).toBe(401);
    o.disconnect();
  });

  it("keep one machine per DAW and move it between the owner's sessions", async () => {
    const second = (await owner.call("POST", "/sessions", { name: "Second", dawId: "lmms", host: "cloud" })).body.id;
    await owner.call("POST", `/sessions/${id}/studio/start`, {});
    await until("machine", () => app.fake.machines.size === 1);
    const busy = await owner.call("POST", `/sessions/${second}/studio/start`, {});
    expect(busy).toMatchObject({ status: 409, body: { code: "studio_busy", canMove: true } });
    const st = app.connect({ studioToken: [...app.fake.machines.values()][0]!.token });
    await join(st, id);
    const open = next(st, "open");
    expect((await owner.call("POST", `/sessions/${second}/studio/start`, { move: true })).status).toBe(202);
    expect((await open).sessionId).toBe(second);
    expect((await ask(st, "join", { sessionId: id })).ok).toBe(false);
    expect((await ask(st, "join", { sessionId: second })).ok).toBe(true);
    expect((await owner.call("GET", `/sessions/${id}`)).body.studio.state).toBe("off");
    await owner.call("POST", `/sessions/${second}/studio/stop`, {});
    await until("off", async () => (await studioRow(second)).state === "off");
  });

  it("stop when quiet, out of contact, or out of hours", async () => {
    const run = async (sql: string, expected: string, detail: RegExp) => {
      expect((await owner.call("POST", `/sessions/${id}/studio/start`, {})).status).toBe(202);
      await until("machine", () => app.fake.machines.size === 1);
      await app.ctx.db.query(`UPDATE studios SET state = 'ready', metered_at = now(), agent_seen_at = now(), active_at = now() WHERE session_id = $1`, [id]);
      await app.ctx.db.query(`UPDATE studios SET ${sql} WHERE session_id = $1`, [id]);
      await tendStudios(app.ctx);
      await until(expected, async () => (await studioRow()).state === expected);
      expect((await studioRow()).detail).toMatch(detail);
      await until("no machines", () => app.fake.machines.size === 0);
    };
    await run("active_at = now() - interval '16 minutes'", "off", /quiet/);
    await run("agent_seen_at = now() - interval '4 minutes'", "failed", /lost contact/);
    await run("metered_at = now() - interval '3 hours'", "off", /hours are used up/);
    expect((await owner.call("POST", `/sessions/${id}/studio/start`, {})).status).toBe(402);
    await app.ctx.db.query("DELETE FROM studio_usage");
  });

  it("tell people when a machine can't start", async () => {
    app.fake.fail = true;
    await owner.call("POST", `/sessions/${id}/studio/start`, {});
    await until("failed", async () => (await studioRow()).state === "failed");
    app.fake.fail = false;
    expect((await owner.call("GET", `/sessions/${id}`)).body.studio.detail).toMatch(/couldn't start/);
  });

  it("never run more machines than the spending cap", async () => {
    const people = await Promise.all([1, 2, 3, 4].map((n) => app.signUp(`cap${n}@example.com`)));
    const sessions = await Promise.all(people.map(async (p) => (await p.call("POST", "/sessions", { name: "Cap", dawId: "lmms", host: "cloud" })).body.id));
    const out = await Promise.all(people.map((p, i) => p.call("POST", `/sessions/${sessions[i]}/studio/start`, {})));
    expect(out.map((r) => r.status).sort()).toEqual([202, 202, 503, 503]);
  });

  it("are swept up when nothing should be running", async () => {
    app.fake.machines.set("00000000-0000-4000-8000-000000000000", {} as never);
    await sweepStudios(app.ctx);
    expect(app.fake.machines.has("00000000-0000-4000-8000-000000000000")).toBe(false);
    expect(app.fake.machines.size).toBe(2);
  });
});
