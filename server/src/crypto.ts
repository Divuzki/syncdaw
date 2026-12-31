import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
export const sha256url = (v: string) => createHash("sha256").update(v).digest("base64url");
export const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const derive = (secret: string, purpose: string) => Buffer.from(hkdfSync("sha256", secret, "syncdaw", purpose, 32));

/** Six-digit codes are guessable offline from a plain hash, so they're keyed. */
export const hashCode = (secret: string, email: string, code: string) =>
  createHmac("sha256", derive(secret, "email-code")).update(`${email}:${code}`).digest("hex");

export function seal(secret: string, context: string, plain: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", derive(secret, "vault"), iv);
  c.setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function unseal(secret: string, context: string, sealed: Buffer): string {
  const d = createDecipheriv("aes-256-gcm", derive(secret, "vault"), sealed.subarray(0, 12));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString("utf8");
}

/** Time-limited TURN login, in the format coturn's `use-auth-secret` expects. */
export function turnCredentials(secret: string, user: string, ttlSeconds = 12 * 3600) {
  const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${user}`;
  return { username, credential: createHmac("sha1", secret).update(username).digest("base64") };
}
