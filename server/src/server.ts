import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import pino, { type Logger } from "pino";
import Stripe from "stripe";
import { createApp } from "./app";
import type { Config } from "./config";
import type { Ctx } from "./context";
import { Db, migrate } from "./db";
import { startJobs } from "./jobs";
import { createMailer } from "./mail";
import { AzureStudios } from "./providers/azure";
import { DockerStudios } from "./providers/docker";
import { createRealtime, useSharedAdapter } from "./realtime";
import { BlobStorage } from "./storage";

const migrations = fileURLToPath(new URL("../migrations", import.meta.url));

export async function createServerFrom(config: Config, overrides: Partial<Ctx> = {}) {
  const log: Logger = overrides.log ?? pino({ level: config.LOG_LEVEL, redact: ["req.headers", "*.token", "*.password"] });
  const db = overrides.db ?? new Db(config.DATABASE_URL);
  const applied = await migrate(db, migrations);
  if (applied.length) log.info({ applied }, "database updated");

  const http = createServer();
  // Real-time needs the context and the context needs real-time, so the first reaches for the second when it's used.
  const holder: { ctx?: Ctx } = {};
  const { io, realtime } = createRealtime(() => holder.ctx!, http);
  const ctx: Ctx = (holder.ctx = {
    config,
    db,
    log,
    mail: createMailer(config, log),
    storage: new BlobStorage(config),
    studios: config.STUDIO_PROVIDER === "azure" ? new AzureStudios(config, log) : config.STUDIO_PROVIDER === "docker" ? new DockerStudios(config) : null,
    billing: config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null,
    realtime,
    ...overrides,
  });
  useSharedAdapter(io, ctx);
  await ctx.storage.init();
  http.on("request", createApp(ctx));

  let stopJobs = () => {};
  return {
    ctx,
    http,
    io,
    async listen(port = config.PORT) {
      await new Promise<void>((resolve, reject) => http.once("error", reject).listen(port, resolve));
      stopJobs = startJobs(ctx);
      return (http.address() as { port: number }).port;
    },
    async close() {
      stopJobs();
      await io.close();
      await db.close();
    },
  };
}
