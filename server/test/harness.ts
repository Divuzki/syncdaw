import { createHash, randomBytes } from "node:crypto";
import type { JoinResult } from "@syncdaw/shared";
import pg from "pg";
import pino from "pino";
import { type Socket, io } from "socket.io-client";
import { loadConfig } from "../src/config";
import type { Ctx } from "../src/context";
import type { Mail } from "../src/mail";
import type { StudioMachine, StudioProvider } from "../src/providers/types";
import { createServerFrom } from "../src/server";
import { AZURITE_PORT } from "./setup";

const ADMIN_DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
export const URL_ = "http://app.test";
const KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

export class FakeStudios implements StudioProvider {
  machines = new Map<string, StudioMachine>();
  log: string[] = [];
  fail = false;
  daws = new Set(["lmms", "ardour", "reaper", "fl-studio"]);
  async installedDaws() {
    return this.daws;
  }
  async start(m: StudioMachine) {
    this.log.push(`start ${m.dawId}`);
    if (this.fail) throw new Error("no capacity");
    this.machines.set(m.studioId, m);
  }
  async stop(id: string) {
    this.log.push("stop");
    this.machines.delete(id);
  }
  async destroy(id: string) {
    this.log.push("destroy");
    this.machines.delete(id);
  }
  async running() {
    return [...this.machines.keys()];
  }
}

export interface Person {
  id: string;
  email: string;
  cookie: string;
  call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }>;
}

export async function start(env: Record<string, string> = {}, overrides: Partial<Ctx> = {}) {
  const name = `syncdaw_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client(ADMIN_DB);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const dbUrl = new URL(ADMIN_DB);
  dbUrl.pathname = `/${name}`;

  const mails: Mail[] = [];
  const studios = new FakeStudios();
  const config = loadConfig({
    NODE_ENV: "test",
    PUBLIC_URL: URL_,
    DATABASE_URL: dbUrl.href,
    APP_SECRET: "test-secret-test-secret-test-secret",
    STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=${KEY};BlobEndpoint=http://127.0.0.1:${AZURITE_PORT}/devstoreaccount1;`,
    STORAGE_CONTAINER: name.replaceAll("_", "-"),
    ADMIN_EMAILS: "boss@example.com",
    ...env,
  });
  const server = await createServerFrom(config, { log: pino({ level: process.env.LOG ?? "silent" }), mail: { send: async (m) => void mails.push(m) }, studios, ...overrides });
  const port = await server.listen(0);
  const base = `http://127.0.0.1:${port}`;

  async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, { method, redirect: "manual", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
  }
  const cookieOf = (h: Headers) => h.getSetCookie().find((c) => c.startsWith("syncdaw="))?.split(";")[0] ?? "";

  async function signUp(email: string): Promise<Person> {
    await raw("POST", "/api/auth/email/start", { email });
    const code = mails.findLast((m) => m.to === email.toLowerCase())!.text.match(/\d{6}/)![0];
    const res = await raw("POST", "/api/auth/email/verify", { email, code });
    const cookie = cookieOf(res.headers);
    const call = (method: string, path: string, body?: unknown) => raw(method, `/api${path}`, body, { cookie, origin: URL_ });
    return { id: (await call("GET", "/me")).body.id, email, cookie, call };
  }

  async function invite(owner: Person, sessionId: string, guest: Person, role: "editor" | "viewer") {
    const { body } = await owner.call("POST", `/sessions/${sessionId}/invites`, { role });
    return guest.call("POST", `/invites/${body.url.split("/").pop()}/accept`, {});
  }

  const save = async (who: { call: Person["call"] }, sessionId: string, path: string, content: string, baseVersion: number, extra = {}) => {
    const sha256 = createHash("sha256").update(content).digest("hex");
    const begin = await who.call("POST", `/sessions/${sessionId}/uploads`, { path, size: Buffer.byteLength(content), sha256, baseVersion, ...extra });
    if (begin.status !== 200 || begin.body.done) return begin;
    const put = await fetch(begin.body.url, { method: "PUT", headers: { "x-ms-blob-type": "BlockBlob" }, body: content });
    if (!put.ok) throw new Error(`blob upload ${put.status} ${await put.text()}`);
    return who.call("POST", `/sessions/${sessionId}/uploads/${begin.body.uploadId}/complete`, {});
  };

  const sockets: Socket[] = [];
  const connect = (opts: { cookie?: string; studioToken?: string; origin?: string }) => {
    const s = io(base, { transports: ["websocket"], forceNew: true, reconnection: false, auth: opts.studioToken ? { studioToken: opts.studioToken } : {}, extraHeaders: { ...(opts.cookie ? { cookie: opts.cookie } : {}), origin: opts.origin ?? URL_ } });
    sockets.push(s);
    return s;
  };

  return {
    ...server,
    base,
    mails,
    fake: studios,
    raw,
    signUp,
    invite,
    save,
    connect,
    async stop() {
      sockets.forEach((s) => s.disconnect());
      await server.close();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
export type App = Awaited<ReturnType<typeof start>>;

export const ask = <T = any>(s: Socket, event: string, data: unknown = {}) => s.timeout(4000).emitWithAck(event, data) as Promise<{ ok: boolean; data: T; error?: string; code?: string }>;
export const join = async (s: Socket, sessionId: string) => (await ask<JoinResult>(s, "join", { sessionId })).data;
export const next = <T = any>(s: Socket, event: string, where: (v: T) => boolean = () => true, ms = 4000) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => (s.off(event, on), reject(new Error(`no ${event} in ${ms} ms`))), ms);
    const on = (v: T) => {
      if (!where(v)) return;
      clearTimeout(t);
      s.off(event, on);
      resolve(v);
    };
    s.on(event, on);
  });
export const until = async (what: string, fn: () => Promise<unknown> | unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) if (await fn()) return;
  throw new Error(`timed out waiting for ${what}`);
};
