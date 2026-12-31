# Put SyncDAW on Azure

One script does the work, and you can run it again at any time to update or change something.

## Accounts to make, and when

| When | Account | What for |
|---|---|---|
| **Now** | [Azure](https://azure.microsoft.com/free), pay-as-you-go | Everything runs here. Free trials often can't build images or start studio machines. |
| Before inviting the public | A domain name, from any registrar | Your own address, and email that doesn't land in spam |
| When you want to charge | [Stripe](https://stripe.com) | Paid plans |
| Optional | [Google Cloud](https://console.cloud.google.com) | "Continue with Google" |
| When you ship the desktop app | [Apple Developer](https://developer.apple.com) ($99 a year), and a Windows code-signing certificate | Without them, people see a warning when they open the app |

People can sign in with an email code or a passkey from day one, with no extra account.

## 1. Deploy

Open [Azure Cloud Shell](https://shell.azure.com) and choose Bash.

```bash
git clone https://github.com/divuzki/syncdaw && cd syncdaw
cp infra/settings.example.env infra/settings.env
code infra/settings.env
```

Set `LOCATION` (somewhere near your artists) and `ADMIN_EMAILS` (your email). Leave the rest for later. Then:

```bash
./scripts/deploy.sh
```

It finishes by printing your site's address. Open it and sign in with your admin email.

## 2. Make a cloud studio

Each DAW needs a machine image, built once:

```bash
./scripts/build-studio.sh lmms
./scripts/build-studio.sh ardour
```

New Azure accounts have a low limit on how many processors they can use. Each running studio uses 4. If a build says you're over quota, open **Quotas** in the Azure portal and ask for more *Standard Dasv5 Family vCPUs*: 20 lets 5 studios run at once.

LMMS and Ardour are free software, so you can offer them to everyone. **Read [STUDIOS.md](STUDIOS.md) before adding FL Studio, Ableton Live or any other commercial DAW.**

## 3. Use your own domain

Set `DOMAIN=app.example.com` in `infra/settings.env` and run `./scripts/deploy.sh`. It shows two DNS records to add at your registrar. Add them, wait a few minutes, and run it again. The certificate is free and renews itself.

Do this before people start adding passkeys: a passkey belongs to the address it was made on.

## 4. Send email from your own domain

Azure's built-in address only sends about 10 emails an hour, which is fine for testing and too few for a launch.

1. In the Azure portal, open the Email Communication Service named `mail-syncdaw-…`, choose **Provision domains**, then **Add domain, Custom domain**. Add the DNS records it shows.
2. Open the Communication Service `acs-syncdaw-…`, choose **Domains**, and connect your domain.
3. Set `EMAIL_FROM=hello@example.com` and run `./scripts/deploy.sh`.
4. Ask Azure support to raise your email limit before a big launch.

## 5. Take payments

1. In Stripe, copy your secret key (**Developers, API keys**). Use the test key first.
2. Put it in `STRIPE_SECRET_KEY`, and set your prices with the `PRICE_…` settings.
3. Run `./scripts/deploy.sh`. It creates the plans, the prices and the webhook.
4. Buy a plan with card `4242 4242 4242 4242` and check that your plan changes.
5. In Stripe, open **Settings, Billing, Customer portal** and turn on switching between the two SyncDAW plans.
6. Swap in the live key and deploy again.

What each plan includes is in [`shared/src/plans.ts`](../shared/src/plans.ts).

## 6. Continue with Google (optional)

In Google Cloud, create an **OAuth client ID** for a web application. Add `https://your-address/api/auth/google/callback` as a redirect URI. Put the ID and secret in `infra/settings.env` and deploy.

## Before you invite the public

- [ ] Your own domain, for the site and for email
- [ ] `ALERT_EMAIL` set, so Azure tells you if the site goes down
- [ ] `MIN_REPLICAS=2`, so updates and failures don't interrupt sessions
- [ ] `STUDIO_MAX_RUNNING` set to a number you can afford
- [ ] A budget alert in the Azure portal, under **Cost Management**
- [ ] Terms and a privacy policy, linked with `TERMS_URL` and `PRIVACY_URL`
- [ ] Written permission for every commercial DAW you offer
- [ ] A real session with a friend on a different network

## What it costs

From Azure's public prices for East US 2 in December 2026, in US dollars. Yours will vary.

**Always on, roughly $50 to $80 a month:** server $12 to $40, database $16, call relay $14, image storage $5, plus logs and files.

**Per studio:**

| | Linux | Windows |
|---|---|---|
| Each hour it runs | $0.18 | $0.36 |
| Its disk, each month it exists | $4.80 | $9.60 |

Studios stop by themselves after 15 quiet minutes. Unused ones are deleted after 14 days on the free plan and 90 on paid plans; session files are kept.

**Streaming:** Azure charges about $0.09 per GB sent. A mostly still DAW window used about 0.4 Mbps in our tests, or 0.2 GB per person per hour. A very busy screen can reach 8 Mbps, or 3.6 GB per person per hour.

**An example:** a Creator subscriber who uses all 20 hours in one Windows studio costs about $17 a month in Azure before streaming.

## Undo everything

```bash
az group delete -n rg-syncdaw-studios
az group delete -n rg-syncdaw
```

This deletes every account, session and file. There is no way back.
