import {
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { TRACK_COLORS } from "@syncdaw/shared";
import { parseCookie, stringifySetCookie } from "cookie";
import { type NextFunction, type Request, type Response, Router } from "express";
import * as oidc from "openid-client";
import { z } from "zod";
import type { Ctx } from "./context";
import { hashCode, randomToken, safeEqual, sha256, sha256url, sixDigits } from "./crypto";
import type { Row } from "./db";
import { ApiError, badRequest } from "./errors";
import { body, handler, limiter } from "./http";

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
  plan: "free" | "creator" | "studio";
  stripe_customer_id: string | null;
  isAdmin: boolean;
}

/** Who is making a request: a person, or the machine running a cloud studio. */
export type Principal = { kind: "user"; user: User; loginId: string } | { kind: "studio"; studioId: string; ownerId: string; sessionId: string | null };

declare module "express-serve-static-core" {
  interface Request {
    principal?: Principal;
  }
}

const LOGIN_DAYS = 30;
const cookieName = (ctx: Ctx) => (ctx.config.secureCookies ? "__Host-syncdaw" : "syncdaw");

function setCookie(ctx: Ctx, res: Response, token: string | null) {
  res.append(
    "Set-Cookie",
    stringifySetCookie({
      name: cookieName(ctx),
      value: token ?? "",
      httpOnly: true,
      secure: ctx.config.secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: token ? LOGIN_DAYS * 86400 : 0,
    }),
  );
}

export const toUser = (ctx: Ctx, r: Row): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  color: r.color,
  plan: r.plan,
  stripe_customer_id: r.stripe_customer_id,
  isAdmin: ctx.config.ADMIN_EMAILS.includes(r.email.toLowerCase()),
});

async function createLogin(ctx: Ctx, req: Request, res: Response, userId: string) {
  const token = randomToken();
  await ctx.db.query("INSERT INTO logins (user_id, token_hash, user_agent, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))", [
    userId,
    sha256(token),
    (req.get("user-agent") ?? "").slice(0, 300),
    LOGIN_DAYS,
  ]);
  setCookie(ctx, res, token);
}

/** Resolves a cookie or a studio's bearer token. Shared by HTTP requests and sockets. */
export async function authenticate(ctx: Ctx, headers: { cookie?: string; authorization?: string }): Promise<Principal | null> {
  const bearer = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (bearer) {
    const s = await ctx.db.one(
      `SELECT s.id, s.owner_id, s.session_id FROM studios s JOIN users u ON u.id = s.owner_id
        WHERE s.token_hash = $1 AND s.deleted_at IS NULL AND s.state <> 'off' AND u.suspended_at IS NULL`,
      [sha256(bearer)],
    );
    return s ? { kind: "studio", studioId: s.id, ownerId: s.owner_id, sessionId: s.session_id } : null;
  }
  const token = headers.cookie && parseCookie(headers.cookie)[cookieName(ctx)];
  if (!token) return null;
  const r = await ctx.db.one(
    `SELECT u.*, l.id AS login_id, l.last_used_at < now() - interval '1 hour' AS stale FROM logins l JOIN users u ON u.id = l.user_id
      WHERE l.token_hash = $1 AND l.expires_at > now() AND u.suspended_at IS NULL`,
    [sha256(token)],
  );
  if (!r) return null;
  if (r.stale) await ctx.db.query("UPDATE logins SET last_used_at = now(), expires_at = now() + make_interval(days => $2) WHERE id = $1", [r.login_id, LOGIN_DAYS]);
  return { kind: "user", user: toUser(ctx, r), loginId: r.login_id };
}

export const identify = (ctx: Ctx) => async (req: Request, _res: Response, next: NextFunction) => {
  req.principal = (await authenticate(ctx, req.headers)) ?? undefined;
  next();
};

export function requireUser(req: Request): User {
  if (req.principal?.kind !== "user") throw new ApiError(401, "signed_out", "Sign in to continue.");
  return req.principal.user;
}
export function requirePrincipal(req: Request): Principal {
  if (!req.principal) throw new ApiError(401, "signed_out", "Sign in to continue.");
  return req.principal;
}

/** Finds or creates the account for an email address that has just been proven. */
async function accountFor(ctx: Ctx, email: string, name?: string, googleSub?: string): Promise<{ user: Row; isNew: boolean }> {
  const existing = googleSub
    ? await ctx.db.one("SELECT * FROM users WHERE google_sub = $1 OR lower(email) = lower($2) ORDER BY (google_sub = $1) DESC NULLS LAST LIMIT 1", [googleSub, email])
    : await ctx.db.one("SELECT * FROM users WHERE lower(email) = lower($1)", [email]);
  if (existing) {
    if (existing.suspended_at) throw new ApiError(403, "suspended", "This account is suspended. Contact support if you think that's a mistake.");
    if (googleSub && !existing.google_sub) await ctx.db.query("UPDATE users SET google_sub = $2 WHERE id = $1", [existing.id, googleSub]);
    return { user: existing, isNew: false };
  }
  const color = TRACK_COLORS[Math.floor(Math.random() * TRACK_COLORS.length)]!;
  const user = await ctx.db.one(
    `INSERT INTO users (email, name, color, google_sub) VALUES ($1,$2,$3,$4)
     ON CONFLICT (lower(email)) DO UPDATE SET email = users.email RETURNING *`,
    [email, (name || email.split("@")[0]!).slice(0, 60), color, googleSub ?? null],
  );
  return { user: user!, isNew: true };
}

async function startFlow(ctx: Ctx, kind: string, data: unknown, minutes: number, userId?: string, id = randomToken()) {
  await ctx.db.query("INSERT INTO auth_flows (id, kind, user_id, data, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))", [sha256(id), kind, userId ?? null, JSON.stringify(data), minutes]);
  return id;
}
/** Single use: reading a flow deletes it. */
async function takeFlow(ctx: Ctx, kind: string, id: string): Promise<{ user_id: string | null; data: any } | null> {
  const r = await ctx.db.one("DELETE FROM auth_flows WHERE id = $1 AND kind = $2 RETURNING user_id, data, expires_at > now() AS live", [sha256(id), kind]);
  return r?.live ? { user_id: r.user_id, data: r.data } : null;
}

const Email = z.email("Enter a valid email address.").max(254).transform((e) => e.toLowerCase());
const safeNext = (v: unknown) => (typeof v === "string" && /^\/(?![/\\])/.test(v) ? v : "/");

export function authRoutes(ctx: Ctx): Router {
  const r = Router();
  const origin = ctx.config.PUBLIC_URL;
  const rpID = new URL(origin).hostname;
  r.use(limiter(ctx, 60, 60));

  r.post("/email/start", handler(async (req, res) => {
    const { email } = body(req, z.object({ email: Email }));
    const recent = await ctx.db.one(
      `SELECT count(*) FILTER (WHERE email = $1) AS by_email, count(*) FILTER (WHERE ip = $2) AS by_ip
         FROM email_codes WHERE created_at > now() - interval '1 hour' AND (email = $1 OR ip = $2)`,
      [email, req.ip],
    );
    if (recent!.by_email >= 6 || recent!.by_ip >= 30) throw new ApiError(429, "too_many_codes", "You've asked for a lot of codes. Wait an hour, then try again.");
    const code = sixDigits();
    await ctx.db.query("UPDATE email_codes SET consumed_at = now() WHERE email = $1 AND consumed_at IS NULL", [email]);
    await ctx.db.query("INSERT INTO email_codes (email, ip, code_hash, expires_at) VALUES ($1,$2,$3, now() + interval '10 minutes')", [email, req.ip, hashCode(ctx.config.APP_SECRET, email, code)]);
    await ctx.mail.send({
      to: email,
      subject: `${code} is your SyncDAW code`,
      text: `Your sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
    });
    res.json({ ok: true });
  }));

  r.post("/email/verify", handler(async (req, res) => {
    const { email, code } = body(req, z.object({ email: Email, code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code.") }));
    // Count the attempt before checking it, so parallel guesses can't share one attempt.
    const row = await ctx.db.one(
      `UPDATE email_codes SET attempts = attempts + 1
        WHERE id = (SELECT id FROM email_codes WHERE email = $1 AND consumed_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1)
          AND attempts < 5 RETURNING id, code_hash`,
      [email],
    );
    if (!row || !safeEqual(row.code_hash, hashCode(ctx.config.APP_SECRET, email, code)))
      throw badRequest("wrong_code", "That code isn't right or has expired. Check it, or send a new one.");
    const used = await ctx.db.one("UPDATE email_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id", [row.id]);
    if (!used) throw badRequest("wrong_code", "That code has already been used. Send a new one.");
    const { user, isNew } = await accountFor(ctx, email);
    await createLogin(ctx, req, res, user.id);
    res.json({ isNew });
  }));

  r.post("/passkeys/register/start", handler(async (req, res) => {
    const user = requireUser(req);
    const have = (await ctx.db.query("SELECT id, transports FROM passkeys WHERE user_id = $1", [user.id])).rows;
    const options = await generateRegistrationOptions({
      rpName: "SyncDAW",
      rpID,
      userID: new TextEncoder().encode(user.id),
      userName: user.email,
      userDisplayName: user.name,
      excludeCredentials: have.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransport[] })),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    const flow = await startFlow(ctx, "passkey-register", { challenge: options.challenge }, 5, user.id);
    res.json({ flow, options });
  }));

  r.post("/passkeys/register/finish", handler(async (req, res) => {
    const user = requireUser(req);
    const { flow, response } = body(req, z.object({ flow: z.string(), response: z.any() }));
    const f = await takeFlow(ctx, "passkey-register", flow);
    if (!f || f.user_id !== user.id) throw badRequest("expired", "That took too long. Try adding the passkey again.");
    const result = await verifyRegistrationResponse({ response, expectedChallenge: f.data.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false }).catch(() => null);
    if (!result?.verified) throw badRequest("passkey_failed", "We couldn't verify that passkey. Try again.");
    const c = result.registrationInfo.credential;
    await ctx.db.query("INSERT INTO passkeys (id, user_id, public_key, counter, transports) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING", [c.id, user.id, Buffer.from(c.publicKey), c.counter, c.transports ?? []]);
    res.json({ ok: true });
  }));

  r.post("/passkeys/login/start", handler(async (_req, res) => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
    res.json({ flow: await startFlow(ctx, "passkey-login", { challenge: options.challenge }, 5), options });
  }));

  r.post("/passkeys/login/finish", handler(async (req, res) => {
    const { flow, response } = body(req, z.object({ flow: z.string(), response: z.any() }));
    const f = await takeFlow(ctx, "passkey-login", flow);
    if (!f) throw badRequest("expired", "That took too long. Try signing in again.");
    const key = await ctx.db.one("SELECT p.*, u.suspended_at FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = $1", [String(response?.id ?? "")]);
    const fail = badRequest("passkey_failed", "That passkey didn't work here. Sign in with your email instead.");
    if (!key || key.suspended_at) throw fail;
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: f.data.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter, transports: key.transports },
    }).catch(() => null);
    if (!result?.verified) throw fail;
    await ctx.db.query("UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1", [key.id, result.authenticationInfo.newCounter]);
    await createLogin(ctx, req, res, key.user_id);
    res.json({ ok: true });
  }));

  let google: Promise<oidc.Configuration> | undefined;
  const googleConfig = () => {
    if (!ctx.config.GOOGLE_CLIENT_ID) throw badRequest("google_off", "Google sign-in isn't set up.");
    google ??= oidc.discovery(new URL("https://accounts.google.com"), ctx.config.GOOGLE_CLIENT_ID, ctx.config.GOOGLE_CLIENT_SECRET).catch((err) => {
      google = undefined;
      throw err;
    });
    return google;
  };

  r.get("/google/start", handler(async (req, res) => {
    const config = await googleConfig();
    const verifier = oidc.randomPKCECodeVerifier();
    const nonce = oidc.randomNonce();
    const state = await startFlow(ctx, "google", { verifier, nonce, next: safeNext(req.query.next) }, 10);
    // Ties the sign-in to this browser, so a link prepared by someone else can't finish here.
    res.append("Set-Cookie", stringifySetCookie({ name: "syncdaw_oauth", value: state, httpOnly: true, secure: ctx.config.secureCookies, sameSite: "lax", path: "/api/auth/google", maxAge: 600 }));
    res.redirect(
      oidc.buildAuthorizationUrl(config, {
        redirect_uri: `${origin}/api/auth/google/callback`,
        scope: "openid email profile",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
        state,
        nonce,
      }).href,
    );
  }));

  r.get("/google/callback", handler(async (req, res) => {
    const back = (error: string) => res.redirect(`/signin?error=${error}`);
    const state = String(req.query.state ?? "");
    const cookie = parseCookie(req.headers.cookie ?? "").syncdaw_oauth ?? "";
    const f = state && safeEqual(cookie, state) ? await takeFlow(ctx, "google", state) : null;
    if (!f) return back("expired");
    try {
      const tokens = await oidc.authorizationCodeGrant(await googleConfig(), new URL(req.originalUrl, origin), { pkceCodeVerifier: f.data.verifier, expectedState: state, expectedNonce: f.data.nonce });
      const claims = tokens.claims()!;
      if (!claims.email || claims.email_verified !== true) return back("google_unverified");
      const { user } = await accountFor(ctx, String(claims.email).toLowerCase(), claims.name as string | undefined, claims.sub);
      await createLogin(ctx, req, res, user.id);
      res.redirect(safeNext(f.data.next));
    } catch (err) {
      if (err instanceof ApiError) return back(err.code);
      req.log.warn({ err }, "google sign-in failed");
      back("google_failed");
    }
  }));

  // The desktop app signs in through the browser: the browser authorises, the app swaps the code (PKCE).
  r.post("/desktop/authorize", handler(async (req, res) => {
    const user = requireUser(req);
    const { challenge } = body(req, z.object({ challenge: z.string().regex(/^[\w-]{43}$/) }));
    res.json({ code: await startFlow(ctx, "desktop", { challenge }, 2, user.id) });
  }));

  r.post("/desktop/exchange", handler(async (req, res) => {
    const { code, verifier } = body(req, z.object({ code: z.string().max(100), verifier: z.string().min(43).max(128) }));
    const f = await takeFlow(ctx, "desktop", code);
    if (!f?.user_id || !safeEqual(sha256url(verifier), f.data.challenge)) throw badRequest("expired", "That sign-in link has expired. Start again from the app.");
    await createLogin(ctx, req, res, f.user_id);
    res.json({ ok: true });
  }));

  r.post("/logout", handler(async (req, res) => {
    if (req.principal?.kind === "user") {
      await ctx.db.query("DELETE FROM logins WHERE id = $1", [req.principal.loginId]);
      ctx.realtime.disconnectLogin(req.principal.loginId);
    }
    setCookie(ctx, res, null);
    res.json({ ok: true });
  }));

  return r;
}
