import { z } from "zod";

const optional = z.string().trim().transform((v) => v || undefined).optional();
const list = z.string().default("").transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(3001),
  LOG_LEVEL: z.string().default("info"),
  /** The address people open in a browser. Sign-in, invites and cookies depend on it. */
  PUBLIC_URL: z.url().transform((u) => u.replace(/\/+$/, "")),
  DATABASE_URL: z.string().min(1),
  /** At least 32 random characters. Encrypts saved license keys and signs short codes. */
  APP_SECRET: z.string().min(32),
  WEB_DIR: optional,
  DOWNLOADS_DIR: optional,

  STORAGE_ACCOUNT_URL: optional,
  STORAGE_CONNECTION_STRING: optional,
  STORAGE_CONTAINER: z.string().default("projects"),

  EMAIL_ENDPOINT: optional,
  EMAIL_CONNECTION_STRING: optional,
  EMAIL_FROM: optional,

  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,

  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,

  TURN_URLS: list,
  TURN_SECRET: optional,

  STUDIO_PROVIDER: z.enum(["none", "azure", "docker"]).default("none"),
  STUDIO_IDLE_MINUTES: z.coerce.number().default(15),
  /** A spending cap: no more than this many cloud studios run at once, across everyone. */
  STUDIO_MAX_RUNNING: z.coerce.number().default(10),
  STUDIO_HIBERNATE: z.stringbool().default(false),
  /** DAWs whose vendor has agreed in writing to a license being part of a paid plan. */
  INCLUDED_LICENSE_DAWS: list,
  AZURE_SUBSCRIPTION_ID: optional,
  AZURE_LOCATION: optional,
  STUDIO_RESOURCE_GROUP: optional,
  STUDIO_SUBNET_ID: optional,
  STUDIO_GALLERY: optional,
  STUDIO_VM_SIZE_LINUX: z.string().default("Standard_D4as_v5"),
  STUDIO_VM_SIZE_WINDOWS: z.string().default("Standard_D4as_v5"),
  STUDIO_DOCKER_IMAGE_PREFIX: z.string().default("syncdaw-studio-"),
  STUDIO_DOCKER_SERVER_URL: optional,

  ADMIN_EMAILS: list,
  SUPPORT_EMAIL: optional,
  DOWNLOAD_URL: optional,
  TERMS_URL: optional,
  PRIVACY_URL: optional,
  APPLICATIONINSIGHTS_CONNECTION_STRING: optional,
});

export type Config = z.infer<typeof Env> & { isProd: boolean; secureCookies: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Some settings are missing or wrong:\n${lines.join("\n")}`);
  }
  const c = parsed.data;
  const problems: string[] = [];
  const needs = (cond: unknown, msg: string) => cond || problems.push(msg);
  needs(c.STORAGE_ACCOUNT_URL || c.STORAGE_CONNECTION_STRING, "Set STORAGE_ACCOUNT_URL (Azure) or STORAGE_CONNECTION_STRING (local).");
  needs(!!c.GOOGLE_CLIENT_ID === !!c.GOOGLE_CLIENT_SECRET, "Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither.");
  needs(!!c.STRIPE_SECRET_KEY === !!c.STRIPE_WEBHOOK_SECRET, "Set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or neither.");
  if (c.NODE_ENV === "production") {
    needs(c.PUBLIC_URL.startsWith("https://"), "PUBLIC_URL must start with https:// in production.");
    needs((c.EMAIL_ENDPOINT || c.EMAIL_CONNECTION_STRING) && c.EMAIL_FROM, "Set EMAIL_ENDPOINT and EMAIL_FROM so people can get sign-in codes.");
  }
  if (c.STUDIO_PROVIDER === "azure")
    for (const k of ["AZURE_SUBSCRIPTION_ID", "AZURE_LOCATION", "STUDIO_RESOURCE_GROUP", "STUDIO_SUBNET_ID", "STUDIO_GALLERY"] as const)
      needs(c[k], `Set ${k} to run cloud studios on Azure.`);
  if (problems.length) throw new Error(`Some settings are missing or wrong:\n  ${problems.join("\n  ")}`);
  return { ...c, ADMIN_EMAILS: c.ADMIN_EMAILS.map((e) => e.toLowerCase()), isProd: c.NODE_ENV === "production", secureCookies: c.PUBLIC_URL.startsWith("https://") };
}
