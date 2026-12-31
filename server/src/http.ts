import type { NextFunction, Request, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { z } from "zod";
import type { Ctx } from "./context";
import { ApiError, badRequest } from "./errors";

export const handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

export function body<S extends z.ZodType>(req: Request, schema: S): z.infer<S> {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest("invalid", parsed.error.issues[0]?.message ?? "Some details are missing.");
  return parsed.data;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Reads an id from the URL. A malformed id is "not found", not a database error. */
export function param(req: Request, name: string): string {
  const v = req.params[name];
  if (!isUuid(v)) throw new ApiError(404, "not_found", "We couldn't find that.");
  return v;
}

/** Per person when signed in, otherwise per address. Counts are per replica. */
export const limiter = (ctx: Ctx, perMinute: number, burst = perMinute) =>
  rateLimit({
    windowMs: 60_000,
    limit: ctx.config.NODE_ENV === "test" ? 10_000 : Math.max(perMinute, burst),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => (req.principal?.kind === "user" ? req.principal.user.id : req.principal?.kind === "studio" ? req.principal.studioId : ipKeyGenerator(req.ip ?? "")),
    handler: (_req, _res, next) => next(new ApiError(429, "slow_down", "That's a lot of requests. Wait a minute, then try again.")),
  });
