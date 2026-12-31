/** Runs the whole product for browser tests: real database, real storage emulator, email kept in memory. */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import pino from "pino";
import { loadConfig } from "../server/src/config";
import type { Mail } from "../server/src/mail";
import { createServerFrom } from "../server/src/server";

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const admin = new pg.Client(adminUrl);
await admin.connect();
await admin.query("DROP DATABASE IF EXISTS syncdaw_e2e WITH (FORCE)");
await admin.query("CREATE DATABASE syncdaw_e2e");
await admin.end();
const url = new URL(adminUrl);
url.pathname = "/syncdaw_e2e";

const blobPort = await new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => resolve(port));
  });
});
const azurite = spawn(process.execPath, [createRequire(import.meta.url).resolve("azurite/dist/src/blob/main.js"), "--blobPort", String(blobPort), "--location", mkdtempSync(join(tmpdir(), "syncdaw-e2e-")), "--silent", "--skipApiVersionCheck", "--loose"], { stdio: "ignore" });
process.on("exit", () => azurite.kill());
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => process.exit(0));
const isUp = () =>
  new Promise<boolean>((resolve) => {
    const s = connect(blobPort, "127.0.0.1", () => (s.end(), resolve(true)));
    s.on("error", () => resolve(false));
  });
while (!(await isUp())) await new Promise((r) => setTimeout(r, 100));

const KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
const config = loadConfig({
  NODE_ENV: "test",
  PORT: "3100",
  PUBLIC_URL: "http://localhost:3100",
  DATABASE_URL: url.href,
  APP_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e",
  STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=${KEY};BlobEndpoint=http://127.0.0.1:${blobPort}/devstoreaccount1;`,
  WEB_DIR: resolve("web/dist"),
});
const mails: Mail[] = [];
const server = await createServerFrom(config, { log: pino({ level: "error" }), mail: { send: async (m) => void mails.push(m) } });
// Lets a test read its own email. Exists only in this file, never in the real server.
const handlers = server.http.listeners("request") as Array<(...a: unknown[]) => void>;
server.http.removeAllListeners("request");
server.http.on("request", (req, res) => {
  if (!req.url?.startsWith("/__mail?")) return handlers.forEach((h) => h(req, res));
  const to = new URL(req.url, "http://x").searchParams.get("to");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(mails.findLast((m) => m.to === to) ?? null));
});
await server.listen();
