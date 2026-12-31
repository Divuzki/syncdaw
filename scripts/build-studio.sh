#!/usr/bin/env bash
# Makes the machine image for one DAW. Artists can pick the DAW as soon as this finishes.
#
#   ./scripts/build-studio.sh lmms
#   ./scripts/build-studio.sh ardour
#   INSTALLER_URL=https://...exe AUDIO_DRIVER_URL=https://...zip ./scripts/build-studio.sh fl-studio
#
# Run it again to update an image. Studios that already exist keep their machine until it's reset.
set -euo pipefail
cd "$(dirname "$0")/.."
DAW="${1:?Which DAW? For example: ./scripts/build-studio.sh lmms}"
NAME="${NAME:-$(sed -n 's/^NAME=//p' infra/settings.env 2>/dev/null | head -1 || true)}"; NAME="${NAME:-syncdaw}"
fail() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
out() { az deployment sub show -n "syncdaw-$NAME" --query "properties.outputs.$1.value" -o tsv; }

case "$DAW" in
  lmms|ardour|reaper|bitwig-studio) OS=Linux; BASE="Canonical:ubuntu-24_04-lts:server:latest"; DISK=64 ;;
  fl-studio|ableton-live|studio-one|cubase|pro-tools) OS=Windows; BASE="MicrosoftWindowsServer:WindowsServer:2022-datacenter-azure-edition:latest"; DISK=128
    : "${INSTALLER_URL:?Set INSTALLER_URL to a direct link to the installer}" "${AUDIO_DRIVER_URL:?Set AUDIO_DRIVER_URL to a signed virtual audio driver. See docs/STUDIOS.md}" ;;
  logic-pro|garageband) fail "$DAW only runs on a Mac, so it can't be a cloud studio. Artists host it from their own Mac with the desktop app." ;;
  *) fail "SyncDAW doesn't know a DAW called \"$DAW\". They're listed in shared/src/daws.ts." ;;
esac
case "$DAW" in reaper|bitwig-studio|fl-studio|ableton-live|studio-one|cubase|pro-tools)
  if [ "${I_HAVE_PERMISSION:-}" != yes ]; then
    echo "$DAW is commercial software. Most licenses forbid renting, hosting or copying it without the maker's"
    echo "written agreement, even when each artist has their own license. Read docs/STUDIOS.md, \"Licenses\"."
    read -r -p "Do you have the right to offer $DAW on your machines? Type yes: " ok; [ "$ok" = yes ] || fail "Stopped. Nothing was created."
  fi ;;
esac

URL="$(out url)" || fail "Deploy SyncDAW first: ./scripts/deploy.sh"
RG="$(out studioResourceGroup)"; GALLERY="$(out gallery)"; SUBNET="$(out buildSubnetId)"
LOCATION="$(az group show -n "$RG" --query location -o tsv)"
VM="build-$DAW-$(date +%s | tail -c 6)"; VM="${VM:0:40}"
clean() { say "Removing the build machine"; az vm delete -g "$RG" -n "$VM" --yes --force-deletion true -o none 2>/dev/null || true; az network public-ip delete -g "$RG" -n "$VM-ip" -o none 2>/dev/null || true; }
trap clean EXIT

say "1/4  Starting a clean $OS machine"
AUTH=(); [ $OS = Linux ] && AUTH=(--authentication-type password)
az vm create -g "$RG" -n "$VM" -l "$LOCATION" --image "$BASE" --size "${BUILD_SIZE:-Standard_D4as_v5}" --os-disk-size-gb "$DISK" --subnet "$SUBNET" --nsg "" \
  --public-ip-address "$VM-ip" --public-ip-sku Standard --security-type TrustedLaunch --enable-secure-boot true --enable-vtpm true \
  --os-disk-delete-option Delete --nic-delete-option Delete --computer-name studio --admin-username builder --admin-password "Aa1!$(openssl rand -hex 16)" \
  "${AUTH[@]}" -o none

say "2/4  Installing $DAW (10 to 30 minutes)"
if [ $OS = Linux ]; then
  CMD=RunShellScript
  SCRIPT="set -e; mkdir -p /tmp/setup; curl -fsSL '$URL/downloads/studio-linux.tgz' | tar -xz -C /tmp/setup; INSTALLER_URL='${INSTALLER_URL:-}' bash /tmp/setup/setup.sh '$DAW' '$URL/downloads/studio-agent.tgz' > /tmp/setup.log 2>&1 || { tail -40 /tmp/setup.log; exit 1; }; rm -rf /tmp/setup; test -x /opt/syncdaw/start.sh && echo STUDIO-OK"
else
  CMD=RunPowerShellScript
  SCRIPT="\$ErrorActionPreference='Stop'; Invoke-WebRequest -UseBasicParsing '$URL/downloads/studio-windows.ps1' -OutFile C:\\setup.ps1; & C:\\setup.ps1 -Daw '$DAW' -AgentUrl '$URL/downloads/studio-agent.tgz' -InstallerUrl '$INSTALLER_URL' -AudioDriverUrl '$AUDIO_DRIVER_URL'"
fi
LOG="$(az vm run-command invoke -g "$RG" -n "$VM" --command-id "$CMD" --scripts "$SCRIPT" --query 'value[].message' -o tsv)"
grep -q STUDIO-OK <<<"$LOG" || { echo "$LOG" | tail -50; fail "The install didn't finish. The log is above."; }

say "3/4  Saving the image"
az vm deallocate -g "$RG" -n "$VM" -o none
az sig image-definition show -g "$RG" -r "$GALLERY" -i "$DAW" -o none 2>/dev/null ||
  az sig image-definition create -g "$RG" -r "$GALLERY" -i "$DAW" --publisher syncdaw --offer studio --sku "$DAW" --os-type $OS --os-state Specialized --hyper-v-generation V2 --features "SecurityType=TrustedLaunch IsHibernateSupported=True" -o none
VERSION="$(date -u +%Y.%-m%d.%-H%M%S)"
az sig image-version create -g "$RG" -r "$GALLERY" -i "$DAW" -e "$VERSION" --virtual-machine "$(az vm show -g "$RG" -n "$VM" --query id -o tsv)" --target-regions "$LOCATION=1=standard_zrs" -o none

say "4/4  Tidying up old versions"
az sig image-version list -g "$RG" -r "$GALLERY" -i "$DAW" --query 'sort_by([], &publishingProfile.publishedDate)[].name' -o tsv | head -n -2 | while read -r v; do az sig image-version delete -g "$RG" -r "$GALLERY" -i "$DAW" -e "$v" -o none; done
say "$DAW is ready. It appears under \"New session\" within five minutes."
