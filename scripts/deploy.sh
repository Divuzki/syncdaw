#!/usr/bin/env bash
# Puts SyncDAW on Azure, or updates it. Safe to run as often as you like.
#
#   cp infra/settings.example.env infra/settings.env   # then fill it in
#   ./scripts/deploy.sh
#
# Works in Azure Cloud Shell (https://shell.azure.com) with nothing to install.
set -euo pipefail
cd "$(dirname "$0")/.."
SETTINGS="${SETTINGS:-infra/settings.env}"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

command -v az >/dev/null || fail "Install the Azure CLI first (https://aka.ms/azure-cli), or run this in https://shell.azure.com"
az account show >/dev/null 2>&1 || fail "Sign in first: az login"
[ -f "$SETTINGS" ] || fail "Copy infra/settings.example.env to $SETTINGS and fill it in."
case "$SETTINGS" in /*) ;; *) SETTINGS="./$SETTINGS" ;; esac
set -a
# shellcheck disable=SC1090
. "$SETTINGS"
set +a
: "${LOCATION:?Set LOCATION in $SETTINGS}" "${ADMIN_EMAILS:?Set ADMIN_EMAILS in $SETTINGS}"
NAME="${NAME:-syncdaw}"; RG="rg-$NAME"; APP="app-$NAME"
SUB_NAME="$(az account show --query name -o tsv)"
say "Deploying \"$NAME\" to $LOCATION in the subscription \"$SUB_NAME\""

say "1/6  Getting your subscription ready"
for p in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.Communication Microsoft.Compute Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights Microsoft.Storage Microsoft.ManagedIdentity; do
  [ "$(az provider show -n "$p" --query registrationState -o tsv 2>/dev/null)" = Registered ] || { echo "  turning on $p"; az provider register -n "$p" --wait -o none; }
done

# Passwords are made once. After that they're read back from the running app, so losing
# your settings file never locks you out or makes saved license keys unreadable.
exists() { az containerapp show -g "$RG" -n "$APP" -o none 2>/dev/null; }
live() { az containerapp secret show -g "$RG" -n "$APP" --secret-name "$1" --query value -o tsv; }
random() { openssl rand -hex "$1"; }
CURRENT_IMAGE=""; WEBHOOK=""; CERT=""
if exists; then
  APP_SECRET="$(live app-secret)"; TURN_SECRET="$(live turn-secret)"
  DB_PASSWORD="$(live database-url | sed -E 's#^postgres://syncdaw:([^@]+)@.*#\1#')"
  [ -n "$APP_SECRET" ] && [ -n "$TURN_SECRET" ] && [ -n "$DB_PASSWORD" ] || fail "Couldn't read the current passwords from the running app. Nothing was changed."
  CURRENT_IMAGE="$(az containerapp show -g "$RG" -n "$APP" --query 'properties.template.containers[0].image' -o tsv)"
  [[ "$CURRENT_IMAGE" == mcr.microsoft.com/* ]] && CURRENT_IMAGE=""
  WEBHOOK="$(live stripe-webhook-secret 2>/dev/null || true)"
  CERT="$(az containerapp show -g "$RG" -n "$APP" --query "properties.configuration.ingress.customDomains[?name=='${DOMAIN:-}'].certificateId | [0]" -o tsv)"
elif az group show -n "$RG" -o none 2>/dev/null && [ -n "$(az postgres flexible-server list -g "$RG" --query '[0].name' -o tsv 2>/dev/null)" ]; then
  # An earlier run stopped partway. No data exists yet without the app, so new passwords are fine.
  echo "  picking up an unfinished deployment"
fi
APP_SECRET="${APP_SECRET:-$(random 32)}"; TURN_SECRET="${TURN_SECRET:-$(random 24)}"; DB_PASSWORD="${DB_PASSWORD:-Aa1$(random 20)}"

PARAMS="$(mktemp)"; chmod 600 "$PARAMS"; trap 'rm -f "$PARAMS"' EXIT
apply() { # apply <image> <certificate id>
  # Secrets go through a private file, so they never show up in the process list or shell history.
  IMAGE="$1" CERT_ID="$2" WEBHOOK="$WEBHOOK" APP_SECRET="$APP_SECRET" TURN_SECRET="$TURN_SECRET" DB_PASSWORD="$DB_PASSWORD" RELAY_PASSWORD="Aa1!$(random 16)" python3 - "$PARAMS" <<'PY'
import json, os, sys
e = lambda k, d="": os.environ.get(k, d) or d
v = dict(name=e("NAME", "syncdaw"), location=e("LOCATION"), image=e("IMAGE"), dbPassword=e("DB_PASSWORD"), appSecret=e("APP_SECRET"), turnSecret=e("TURN_SECRET"),
  relayPassword=e("RELAY_PASSWORD"), customDomain=e("DOMAIN"), certificateId=e("CERT_ID"), adminEmails=e("ADMIN_EMAILS"), supportEmail=e("SUPPORT_EMAIL"), termsUrl=e("TERMS_URL"),
  privacyUrl=e("PRIVACY_URL"), downloadUrl=e("DOWNLOAD_URL"), emailFrom=e("EMAIL_FROM"), googleClientId=e("GOOGLE_CLIENT_ID"), googleClientSecret=e("GOOGLE_CLIENT_SECRET"),
  stripeSecretKey=e("STRIPE_SECRET_KEY"), stripeWebhookSecret=e("WEBHOOK"), alertEmail=e("ALERT_EMAIL"), includedLicenseDaws=e("INCLUDED_LICENSE_DAWS"),
  studioMaxRunning=int(e("STUDIO_MAX_RUNNING", "5")), studioHibernate=e("STUDIO_HIBERNATE", "false") == "true", minReplicas=int(e("MIN_REPLICAS", "1")),
  dbSku=e("DB_SKU", "Standard_B1ms"), dbHighAvailability=e("DB_HIGH_AVAILABILITY", "false") == "true")
json.dump({"$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#", "contentVersion": "1.0.0.0", "parameters": {k: {"value": x} for k, x in v.items()}}, open(sys.argv[1], "w"))
PY
  az deployment sub create -n "syncdaw-$NAME" -l "$LOCATION" -f infra/main.bicep -p "@$PARAMS" -o none
}
export NAME LOCATION
out() { az deployment sub show -n "syncdaw-$NAME" --query "properties.outputs.$1.value" -o tsv; }

say "2/6  Creating the database, storage, email and network (about 15 minutes the first time)"
apply "$CURRENT_IMAGE" "$CERT"
REGISTRY="$(out registry)"

say "3/6  Building SyncDAW"
TAG="$(git rev-parse --short HEAD 2>/dev/null || echo build)-$(date -u +%Y%m%d%H%M%S)"
if ! az acr build -r "$REGISTRY" -t "syncdaw:$TAG" -f Dockerfile . -o none; then
  # New and free-trial subscriptions often can't build in the cloud yet.
  command -v docker >/dev/null && docker info >/dev/null 2>&1 || fail "Azure wouldn't build the image, which is common on free trials. Upgrade to pay-as-you-go, or run this on a computer with Docker."
  echo "  building on this computer instead"
  az acr login -n "$REGISTRY" -o none
  docker build --platform linux/amd64 -t "$REGISTRY.azurecr.io/syncdaw:$TAG" .
  docker push "$REGISTRY.azurecr.io/syncdaw:$TAG"
fi
IMAGE="$REGISTRY.azurecr.io/syncdaw:$TAG"

say "4/6  Starting the new version"
apply "$IMAGE" "$CERT"
URL="$(out url)"

if [ -n "${DOMAIN:-}" ] && [ -z "$CERT" ]; then
  say "Connecting $DOMAIN"
  HOST="$(out defaultHostname)"; VERIFY="$(out domainVerificationId)"
  if az containerapp hostname add -g "$RG" -n "$APP" --hostname "$DOMAIN" -o none 2>/dev/null &&
     az containerapp hostname bind -g "$RG" -n "$APP" --hostname "$DOMAIN" --environment "$(out environmentName)" --validation-method CNAME -o none; then
    CERT="$(az containerapp show -g "$RG" -n "$APP" --query "properties.configuration.ingress.customDomains[?name=='$DOMAIN'].certificateId | [0]" -o tsv)"
    apply "$IMAGE" "$CERT"; URL="$(out url)"
  else
    echo "  Make these two DNS records, wait a few minutes, then run this again:"
    echo "    CNAME  $DOMAIN         ->  $HOST"
    echo "    TXT    asuid.$DOMAIN   ->  $VERIFY"
  fi
fi

say "5/6  Payments"
if [ -z "${STRIPE_SECRET_KEY:-}" ]; then echo "  Skipped. Add STRIPE_SECRET_KEY to $SETTINGS to sell paid plans."
elif [ -n "$WEBHOOK" ] && [ "$(az containerapp show -g "$RG" -n "$APP" --query 'tags.billingUrl' -o tsv)" = "$URL" ]; then echo "  Already set up. To change prices, see docs/OPERATIONS.md."
else
  [ -d node_modules/stripe ] || npm ci --no-audit --no-fund --ignore-scripts --silent
  WEBHOOK="$(PUBLIC_URL="$URL" npx tsx server/scripts/stripe-setup.ts)"
  [[ "$WEBHOOK" == whsec_* ]] || fail "Stripe setup didn't finish."
  apply "$IMAGE" "$CERT"
  az tag update --resource-id "$(az containerapp show -g "$RG" -n "$APP" --query id -o tsv)" --operation merge --tags billingUrl="$URL" -o none
fi

say "6/6  Checking it works"
for i in $(seq 30); do
  curl -fsS -m 10 "$URL/readyz" >/dev/null 2>&1 && break
  [ "$i" = 30 ] && fail "$URL isn't answering yet. See what it says: az containerapp logs show -g $RG -n $APP --tail 50"
  sleep 5
done
say "SyncDAW is running at $URL"
[ -n "$(az sig image-definition list -g "$RG-studios" -r "$(out gallery)" --query '[0].name' -o tsv 2>/dev/null)" ] || echo "Next, make your first cloud studio: ./scripts/build-studio.sh lmms"
