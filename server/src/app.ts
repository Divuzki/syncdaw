import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ServerInfo } from "@syncdaw/shared";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { accountRoutes } from "./account";
import { authRoutes, identify } from "./auth";
import { billingRoutes, stripeWebhook } from "./billing";
import type { Ctx } from "./context";
import { ApiError, forbidden } from "./errors";
import { fileRoutes } from "./files";
import { limiter } from "./http";
import { sessionRoutes } from "./sessions";
import { studioRoutes } from "./studios";

export function createApp(ctx: Ctx) {
  const { config } = ctx;
  const app = express();
  app.disable("x-powered-by");
  // Container Apps adds exactly one proxy hop, so only the last X-Forwarded-For entry is trusted.
  app.set("trust proxy", config.isProd ? 1 : false);

  const storage = config.STORAGE_ACCOUNT_URL ?? config.STORAGE_CONNECTION_STRING?.match(/BlobEndpoint=([^;]+)/)?.[1];
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:", "blob:"],
          mediaSrc: ["'self'", "blob:", "mediastream:"],
          connectSrc: ["'self'", config.PUBLIC_URL.replace(/^http/, "ws"), ...(storage ? [new URL(storage).origin] : [])],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: config.secureCookies ? [] : null,
        },
      },
      hsts: config.secureCookies ? { maxAge: 31_536_000, includeSubDomains: false } : false,
      crossOriginOpenerPolicy: { policy: "same-origin" },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader("Permissions-Policy", "microphone=(self), display-capture=(self), camera=(), geolocation=()");
    next();
  });

  app.get("/healthz", (_req, res) => void res.json({ ok: true }));
  app.get("/readyz", (_req, res) => {
    ctx.db.query("SELECT 1").then(
      () => res.json({ ok: true }),
      () => res.status(503).json({ ok: false }),
    );
  });

  app.use(
    pinoHttp({
      logger: ctx.log,
      autoLogging: { ignore: (req) => !req.url?.startsWith("/api") },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info"),
      serializers: {
        // Invite links and OAuth codes are secrets; keep them out of the logs.
        req: (r) => ({ id: r.id, method: r.method, url: String(r.url).split("?")[0]!.replace(/(\/invites\/)[^/]+/, "$1…") }),
        res: (r) => ({ statusCode: r.statusCode }),
      },
    }),
  );
  app.use(stripeWebhook(ctx));
  app.use(express.json({ limit: "256kb" }));

  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Browsers send Origin on every write. A write from another site is refused, whatever cookie it carries.
  api.use((req, _res, next) => {
    const origin = req.get("origin");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && origin && origin !== config.PUBLIC_URL) return next(forbidden("That request came from another site."));
    next();
  });
  api.use((req, res, next) => void identify(ctx)(req, res, next).catch(next));
  api.use(limiter(ctx, 600));
  api.get("/info", (_req, res) => {
    const info: ServerInfo = { google: !!config.GOOGLE_CLIENT_ID, billing: !!ctx.billing, studios: !!ctx.studios, downloadUrl: config.DOWNLOAD_URL ?? null, supportEmail: config.SUPPORT_EMAIL ?? null, termsUrl: config.TERMS_URL ?? null, privacyUrl: config.PRIVACY_URL ?? null };
    res.json(info);
  });
  api.use("/auth", authRoutes(ctx));
  api.use(accountRoutes(ctx), sessionRoutes(ctx), fileRoutes(ctx), studioRoutes(ctx), billingRoutes(ctx));
  api.use((_req, _res, next) => next(new ApiError(404, "not_found", "We couldn't find that.")));
  app.use("/api", api);

  if (config.DOWNLOADS_DIR) app.use("/downloads", express.static(config.DOWNLOADS_DIR, { index: false }));
  if (config.WEB_DIR && existsSync(join(config.WEB_DIR, "index.html"))) {
    app.use("/assets", express.static(join(config.WEB_DIR, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
    app.use(express.static(config.WEB_DIR, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(join(config.WEB_DIR!, "index.html"));
    });
  }

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) return void res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) (req.log ?? ctx.log).error({ err }, "request failed");
    res.status(status).json({ error: status === 500 ? "Something went wrong on our side. Try again in a moment." : "We couldn't read that request.", code: status === 500 ? "server_error" : "bad_request" });
  };
  app.use(onError);
  return app;
}
