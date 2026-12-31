import { type PlanId, type PlanPrice, isPlanId } from "@syncdaw/shared";
import express, { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { requireUser } from "./auth";
import type { Ctx } from "./context";
import { badRequest } from "./errors";
import { body, handler, limiter } from "./http";

export type Billing = Pick<Stripe, "checkout" | "billingPortal" | "prices" | "subscriptions" | "customers" | "webhooks">;

/** Prices are found by these names, so nobody has to copy price ids around. */
export const lookupKey = (plan: PlanId, interval: "month" | "year") => `syncdaw_${plan}_${interval}`;
const planFromKey = (key: string | null | undefined): PlanId | null => {
  const plan = key?.match(/^syncdaw_(\w+)_(month|year)$/)?.[1];
  return isPlanId(plan) ? plan : null;
};
const PAID = ["creator", "studio"] as const;

export function billingRoutes(ctx: Ctx): Router {
  const r = Router();
  const { db, config } = ctx;
  const stripe = () => {
    if (!ctx.billing) throw badRequest("billing_off", "Paid plans aren't available yet.");
    return ctx.billing;
  };

  let cache: { at: number; prices: Array<PlanPrice & { id: string }> } | undefined;
  async function prices() {
    if (cache && Date.now() - cache.at < 10 * 60_000) return cache.prices;
    const keys = PAID.flatMap((p) => [lookupKey(p, "month"), lookupKey(p, "year")]);
    const list = await stripe().prices.list({ lookup_keys: keys, active: true, limit: 10 });
    const out = list.data.flatMap((p) => {
      const plan = planFromKey(p.lookup_key);
      return plan && p.unit_amount !== null && p.recurring ? [{ id: p.id, plan, amount: p.unit_amount, currency: p.currency, interval: p.recurring.interval as "month" | "year" }] : [];
    });
    cache = { at: Date.now(), prices: out };
    return out;
  }

  r.get("/billing/prices", handler(async (_req, res) => {
    res.json(ctx.billing ? (await prices()).map(({ id: _id, ...p }) => p) : []);
  }));

  r.post("/billing/checkout", limiter(ctx, 10), handler(async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ plan: z.enum(PAID), interval: z.enum(["month", "year"]) }));
    const row = await db.one("SELECT stripe_customer_id, stripe_subscription_id FROM users WHERE id = $1", [user.id]);
    // Someone already paying changes plan in the portal; a second checkout would bill them twice.
    if (row!.stripe_subscription_id) return res.json({ url: await portal(row!.stripe_customer_id) });
    const price = (await prices()).find((p) => p.plan === input.plan && p.interval === input.interval);
    if (!price) throw badRequest("no_price", "That plan isn't available right now.");
    let customer = row!.stripe_customer_id as string | null;
    if (!customer) {
      customer = (await stripe().customers.create({ email: user.email, name: user.name, metadata: { userId: user.id } }, { idempotencyKey: `customer-${user.id}` })).id;
      await db.query("UPDATE users SET stripe_customer_id = $2 WHERE id = $1", [user.id, customer]);
    }
    const session = await stripe().checkout.sessions.create({
      mode: "subscription",
      customer,
      line_items: [{ price: price.id, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: user.id,
      subscription_data: { metadata: { userId: user.id } },
      success_url: `${config.PUBLIC_URL}/plans?done=1`,
      cancel_url: `${config.PUBLIC_URL}/plans`,
    });
    res.json({ url: session.url });
  }));

  const portal = async (customer: string) => (await stripe().billingPortal.sessions.create({ customer, return_url: `${config.PUBLIC_URL}/plans` })).url;

  r.post("/billing/portal", limiter(ctx, 10), handler(async (req, res) => {
    const user = requireUser(req);
    if (!user.stripe_customer_id) throw badRequest("no_customer", "You don't have a paid plan yet.");
    res.json({ url: await portal(user.stripe_customer_id) });
  }));

  return r;
}

/** Mounted before the JSON parser: Stripe signs the raw bytes. */
export function stripeWebhook(ctx: Ctx): Router {
  const r = Router();
  r.post("/api/billing/webhook", express.raw({ type: "*/*", limit: "1mb" }), handler(async (req, res) => {
    if (!ctx.billing) return res.status(404).end();
    let event: Stripe.Event;
    try {
      event = await ctx.billing.webhooks.constructEventAsync(req.body, req.get("stripe-signature") ?? "", ctx.config.STRIPE_WEBHOOK_SECRET!);
    } catch {
      return res.status(400).json({ error: "bad signature" });
    }
    if (event.type.startsWith("customer.subscription.")) await syncSubscription(ctx, (event.data.object as Stripe.Subscription).id);
    else if (event.type === "checkout.session.completed") {
      const sub = (event.data.object as Stripe.Checkout.Session).subscription;
      if (sub) await syncSubscription(ctx, typeof sub === "string" ? sub : sub.id);
    }
    res.json({ received: true });
  }));
  return r;
}

/**
 * Reads the subscription as it is now, not as the event described it. Stripe can
 * deliver events late, twice or out of order; this gives the right answer every time.
 */
export async function syncSubscription(ctx: Ctx, subscriptionId: string) {
  const sub = await ctx.billing!.subscriptions.retrieve(subscriptionId);
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const live = ["active", "trialing", "past_due"].includes(sub.status);
  const plan = live ? planFromKey(sub.items.data[0]?.price.lookup_key) : null;
  if (live && !plan) {
    ctx.log.error({ subscriptionId }, "subscription has a price SyncDAW doesn't recognise");
    return;
  }
  if (plan) await ctx.db.query("UPDATE users SET plan = $2, stripe_subscription_id = $3 WHERE stripe_customer_id = $1", [customer, plan, sub.id]);
  // Only end the plan if this is the subscription it came from.
  else await ctx.db.query("UPDATE users SET plan = 'free', stripe_subscription_id = NULL WHERE stripe_customer_id = $1 AND (stripe_subscription_id = $2 OR stripe_subscription_id IS NULL)", [customer, sub.id]);
}
