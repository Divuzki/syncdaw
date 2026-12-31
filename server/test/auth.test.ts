import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type App, URL_, start } from "./harness";

let app: App;
beforeAll(async () => void (app = await start()));
afterAll(() => app.stop());

describe("email sign-in", () => {
  it("creates an account and keeps the person signed in", async () => {
    const p = await app.signUp("Ada@Example.com");
    const me = await p.call("GET", "/me");
    expect(me.body).toMatchObject({ email: "ada@example.com", plan: "free", isAdmin: false, usage: { studioSeconds: 0, storageBytes: 0, sessions: 0 } });
  });
  it("sets a cookie scripts can't read", async () => {
    await app.raw("POST", "/api/auth/email/start", { email: "c@example.com" });
    const code = app.mails.at(-1)!.text.match(/\d{6}/)![0];
    const res = await app.raw("POST", "/api/auth/email/verify", { email: "c@example.com", code });
    expect(res.headers.getSetCookie()[0]).toMatch(/HttpOnly.*SameSite=Lax/i);
    // …and a code works once.
    expect((await app.raw("POST", "/api/auth/email/verify", { email: "c@example.com", code })).status).toBe(400);
  });
  it("stops accepting guesses after five, even the right code", async () => {
    const email = "guess@example.com";
    await app.raw("POST", "/api/auth/email/start", { email });
    const code = app.mails.at(-1)!.text.match(/\d{6}/)![0];
    const wrong = code === "000000" ? "111111" : "000000";
    await Promise.all(Array.from({ length: 5 }, () => app.raw("POST", "/api/auth/email/verify", { email, code: wrong })));
    expect((await app.raw("POST", "/api/auth/email/verify", { email, code })).status).toBe(400);
  });
  it("limits how many codes one address can be sent", async () => {
    const email = "flood@example.com";
    for (let i = 0; i < 6; i++) expect((await app.raw("POST", "/api/auth/email/start", { email })).status).toBe(200);
    expect((await app.raw("POST", "/api/auth/email/start", { email })).status).toBe(429);
  });
});

describe("requests", () => {
  it("need a login", async () => {
    for (const path of ["/me", "/sessions", "/daws", "/studios", "/licenses"]) expect((await app.raw("GET", `/api${path}`)).status).toBe(401);
  });
  it("are refused from other sites", async () => {
    const p = await app.signUp("csrf@example.com");
    const res = await app.raw("POST", "/api/sessions", { name: "x", dawId: "lmms", host: "own" }, { cookie: p.cookie, origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });
  it("end when the person signs out", async () => {
    const p = await app.signUp("out@example.com");
    await p.call("POST", "/auth/logout", {});
    expect((await p.call("GET", "/me")).status).toBe(401);
  });
  it("carry security headers", async () => {
    const { headers } = await app.raw("GET", "/api/info");
    expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("desktop sign-in", () => {
  it("swaps a browser approval for a login, once, and only for the app that asked", async () => {
    const p = await app.signUp("desk@example.com");
    const verifier = "v".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const approve = async () => (await p.call("POST", "/auth/desktop/authorize", { challenge })).body.code;

    const stolen = await approve();
    expect((await app.raw("POST", "/api/auth/desktop/exchange", { code: stolen, verifier: "x".repeat(43) })).status).toBe(400);
    expect((await app.raw("POST", "/api/auth/desktop/exchange", { code: stolen, verifier })).status).toBe(400);

    const ok = await app.raw("POST", "/api/auth/desktop/exchange", { code: await approve(), verifier });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.getSetCookie()[0]!.split(";")[0]!;
    expect((await app.raw("GET", "/api/me", undefined, { cookie, origin: URL_ })).body.email).toBe("desk@example.com");
  });
});

describe("accounts", () => {
  it("can be exported and deleted, taking the sessions with them", async () => {
    const p = await app.signUp("bye@example.com");
    const { body: s } = await p.call("POST", "/sessions", { name: "Last one", dawId: "lmms", host: "own" });
    await app.save(p, s.id, "a.mmp", "music", 0);
    expect((await p.call("GET", "/me/export")).body.files).toHaveLength(1);
    expect((await p.call("DELETE", "/me", { email: "wrong@example.com" })).status).toBe(400);
    expect((await p.call("DELETE", "/me", { email: "bye@example.com" })).status).toBe(200);
    expect((await p.call("GET", "/me")).status).toBe(401);
    expect((await app.ctx.db.query("SELECT 1 FROM sessions WHERE id = $1", [s.id])).rowCount).toBe(0);
    expect((await app.ctx.db.query("SELECT 1 FROM blob_deletions WHERE blob_key LIKE $1", [`${s.id}/%`])).rowCount).toBe(1);
  });
  it("can be suspended by an admin, and only an admin", async () => {
    const boss = await app.signUp("boss@example.com");
    const p = await app.signUp("trouble@example.com");
    expect((await p.call("GET", "/admin/users")).status).toBe(403);
    expect((await p.call("PATCH", `/admin/users/${p.id}`, { plan: "studio" })).status).toBe(403);
    expect((await boss.call("PATCH", `/admin/users/${p.id}`, { suspended: true })).status).toBe(200);
    expect((await p.call("GET", "/me")).status).toBe(401);
  });
  it("keep license keys encrypted and private", async () => {
    const p = await app.signUp("lic@example.com");
    const other = await app.signUp("lic2@example.com");
    await p.call("PUT", "/licenses/reaper", { key: "SECRET-KEY-123" });
    expect((await p.call("GET", "/licenses/reaper")).body.key).toBe("SECRET-KEY-123");
    expect((await other.call("GET", "/licenses/reaper")).status).toBe(404);
    const { rows } = await app.ctx.db.query("SELECT secret FROM licenses");
    expect(rows[0]!.secret.toString("latin1")).not.toContain("SECRET-KEY");
  });
});
