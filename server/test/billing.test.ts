import Stripe from "stripe";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Billing } from "../src/billing";
import { type App, type Person, start } from "./harness";

const secret = "whsec_test";
const real = new Stripe("sk_test_x");
const subs = new Map<string, { status: string; key: string; customer: string }>();
const created: any[] = [];
const cancelled: string[] = [];
const stripe = {
  webhooks: real.webhooks,
  prices: { list: async () => ({ data: [{ id: "price_c", lookup_key: "syncdaw_creator_month", unit_amount: 2400, currency: "usd", recurring: { interval: "month" } }, { id: "price_x", lookup_key: "other", unit_amount: 1, currency: "usd", recurring: { interval: "month" } }] }) },
  customers: { create: async () => ({ id: "cus_1" }) },
  checkout: { sessions: { create: async (p: unknown) => (created.push(p), { url: "https://checkout.test" }) } },
  billingPortal: { sessions: { create: async () => ({ url: "https://portal.test" }) } },
  subscriptions: {
    retrieve: async (id: string) => ({ id, status: subs.get(id)!.status, customer: subs.get(id)!.customer, items: { data: [{ price: { lookup_key: subs.get(id)!.key } }] } }),
    cancel: async (id: string) => void cancelled.push(id),
  },
} as unknown as Billing;

let app: App;
let p: Person;
beforeAll(async () => {
  app = await start({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: secret }, { billing: stripe });
  p = await app.signUp("pay@example.com");
});
afterAll(() => app.stop());

const event = async (type: string, id: string, signWith = secret) => {
  const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: "event", type, data: { object: { id, subscription: id } } });
  const header = await real.webhooks.generateTestHeaderStringAsync({ payload, secret: signWith });
  return (await fetch(`${app.base}/api/billing/webhook`, { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload })).status;
};
const plan = async () => (await p.call("GET", "/me")).body.plan;

it("shows only our own prices", async () => {
  expect((await p.call("GET", "/billing/prices")).body).toEqual([{ plan: "creator", amount: 2400, currency: "usd", interval: "month" }]);
});
it("sends people to checkout, and doesn't change their plan until Stripe says they paid", async () => {
  expect((await p.call("POST", "/billing/checkout", { plan: "creator", interval: "month" })).body.url).toBe("https://checkout.test");
  expect(created[0]).toMatchObject({ mode: "subscription", customer: "cus_1", line_items: [{ price: "price_c" }] });
  expect(await plan()).toBe("free");
});
it("ignores events that aren't really from Stripe", async () => {
  subs.set("sub_1", { status: "active", key: "syncdaw_creator_month", customer: "cus_1" });
  expect(await event("customer.subscription.created", "sub_1", "whsec_wrong")).toBe(400);
  expect(await plan()).toBe("free");
});
it("follows the subscription, whatever order events arrive in", async () => {
  expect(await event("checkout.session.completed", "sub_1")).toBe(200);
  expect(await plan()).toBe("creator");
  expect((await p.call("POST", "/billing/checkout", { plan: "studio", interval: "month" })).body.url).toBe("https://portal.test");
  subs.set("sub_1", { status: "canceled", key: "syncdaw_creator_month", customer: "cus_1" });
  await event("customer.subscription.deleted", "sub_1");
  await event("customer.subscription.created", "sub_1");
  expect(await plan()).toBe("free");
});
it("isn't ended by an old subscription after a new one starts", async () => {
  subs.set("sub_2", { status: "active", key: "syncdaw_studio_month", customer: "cus_1" });
  await event("customer.subscription.updated", "sub_2");
  await event("customer.subscription.deleted", "sub_1");
  expect(await plan()).toBe("studio");
});
it("stops charging when the account is deleted", async () => {
  await p.call("DELETE", "/me", { email: "pay@example.com" });
  expect(cancelled).toEqual(["sub_2"]);
});
