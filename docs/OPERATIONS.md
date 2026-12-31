# Running it day to day

**Update:** `git pull && ./scripts/deploy.sh`. The new version must pass its health check before it takes over. With `MIN_REPLICAS=2`, people reconnect in a second or two and studios keep running.

**Change a price:** edit `infra/settings.env`, then
```bash
set -a; . infra/settings.env; set +a
PUBLIC_URL=https://your-address npm run stripe:setup -w server
```
It prints a new webhook secret, because Stripe won't show the old one. Store it with
`az containerapp secret set -g rg-syncdaw -n app-syncdaw --secrets stripe-webhook-secret=whsec_…`, then restart the app. People already subscribed keep their price.

**The Admin page** (for `ADMIN_EMAILS`) shows running studios, usage and people. You can stop a studio, change someone's plan or suspend them.

## When something's wrong

| What you see | What to do |
|---|---|
| The site is down | `az containerapp logs show -g rg-syncdaw -n app-syncdaw --tail 100`. If a new version caused it, go back: `git checkout <last good commit> && ./scripts/deploy.sh` |
| Sign-in codes don't arrive | You've probably hit Azure's limit. See "Send email from your own domain" in DEPLOY.md |
| "Every cloud studio is in use" | Raise `STUDIO_MAX_RUNNING`, and check your vCPU quota |
| Studios fail to start | Search the logs for `studio failed to start`. It's usually quota, or the region being out of that machine size. Set `studioSizeLinux` or `studioSizeWindows` in `infra/main.bicep` |
| Studio starts but nothing appears | The machine is up but its app isn't. Azure portal, the studio's VM, **Run command**: `journalctl -u syncdaw-studio -n 100` |
| Someone sees "Reconnecting to the studio" | Their network blocks live connections and the relay isn't helping. Check that `vm-syncdaw-relay` is running |

## Backups

- **Database:** Azure keeps 14 days. Restore to a new server with `az postgres flexible-server restore`, then point the `database-url` secret at it.
- **Files:** deleted files can be recovered for 14 days. Deleted sessions are kept for 30 days: `UPDATE sessions SET deleted_at = NULL WHERE id = '…'`.
- **Practise a restore** before you have paying customers.

## Growing

- More people: raise `maxReplicas` in `infra/main.bicep`. Copies share work through Postgres.
- Busier database: set `DB_SKU=Standard_D2ds_v5` in `infra/settings.env`. Add `DB_HIGH_AVAILABILITY=true` for a standby.
- More live calls through the relay: use a bigger machine for `vm-syncdaw-relay`.
