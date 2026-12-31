/**
 * Creates SyncDAW's plans and webhook in your Stripe account.
 * Run it again to change a price: existing subscribers keep theirs, new ones get the new price.
 *
 *   STRIPE_SECRET_KEY=sk_... PUBLIC_URL=https://... npm run stripe:setup -w server
 */
import { PLANS } from "@syncdaw/shared";
import Stripe from "stripe";
import { lookupKey } from "../src/billing";

const key = process.env.STRIPE_SECRET_KEY;
const url = process.env.PUBLIC_URL?.replace(/\/+$/, "");
if (!key || !url) {
  console.error("Set STRIPE_SECRET_KEY and PUBLIC_URL first.");
  process.exit(1);
}
const currency = (process.env.PRICE_CURRENCY ?? "usd").toLowerCase();
const cents = (name: string, fallback: number) => Math.round(Number(process.env[name] ?? fallback) * 100);
const amounts = {
  creator: { month: cents("PRICE_CREATOR_MONTH", 24), year: cents("PRICE_CREATOR_YEAR", 240) },
  studio: { month: cents("PRICE_STUDIO_MONTH", 79), year: cents("PRICE_STUDIO_YEAR", 790) },
};
const stripe = new Stripe(key);

for (const plan of ["creator", "studio"] as const) {
  const id = `syncdaw_${plan}`;
  const details = { name: `SyncDAW ${PLANS[plan].name}`, description: PLANS[plan].pitch };
  await stripe.products.update(id, details).catch(() => stripe.products.create({ id, ...details }));
  for (const interval of ["month", "year"] as const) {
    const lookup_key = lookupKey(plan, interval);
    const have = (await stripe.prices.list({ lookup_keys: [lookup_key], active: true })).data[0];
    const unit_amount = amounts[plan][interval];
    if (have?.unit_amount === unit_amount && have.currency === currency) {
      console.error(`${lookup_key}: unchanged`);
      continue;
    }
    await stripe.prices.create({ product: id, currency, unit_amount, recurring: { interval }, lookup_key, transfer_lookup_key: true });
    console.error(`${lookup_key}: ${unit_amount / 100} ${currency.toUpperCase()}`);
  }
}

const portal = (await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 })).data[0];
if (!portal) await stripe.billingPortal.configurations.create({ features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, subscription_cancel: { enabled: true, mode: "at_period_end" } } });

const endpoint = `${url}/api/billing/webhook`;
const enabled_events: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"];
const old = (await stripe.webhookEndpoints.list({ limit: 100 })).data.find((w) => w.url === endpoint);
// Stripe shows a webhook's signing secret only once, so a fresh one is made each time.
const hook = await stripe.webhookEndpoints.create({ url: endpoint, enabled_events });
if (old) await stripe.webhookEndpoints.del(old.id);
// Only the secret goes to stdout, so scripts/deploy.sh can store it without it ever being shown.
console.log(hook.secret);
