import "./telemetry";
import { loadConfig } from "./config";
import { createServerFrom } from "./server";

try {
  const config = loadConfig();
  const server = await createServerFrom(config);
  const port = await server.listen();
  server.ctx.log.info({ port, url: config.PUBLIC_URL, studios: config.STUDIO_PROVIDER, billing: !!server.ctx.billing }, "SyncDAW is running");

  let closing = false;
  const shutDown = (signal: string) => {
    if (closing) return;
    closing = true;
    server.ctx.log.info({ signal }, "shutting down");
    setTimeout(() => process.exit(1), 15_000).unref();
    server.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGTERM", () => shutDown("SIGTERM"));
  process.on("SIGINT", () => shutDown("SIGINT"));
  process.on("unhandledRejection", (err) => server.ctx.log.error({ err }, "unhandled rejection"));
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
