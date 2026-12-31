#!/usr/bin/env bash
# Turns a clean Ubuntu 24.04 or Debian machine into a SyncDAW studio.
# Used for both container images and Azure machine images, so they behave the same.
#
#   setup.sh <daw-id> <studio-agent.tgz path or URL>
set -euo pipefail
DAW="${1:?which DAW?}"
AGENT="${2:?where is studio-agent.tgz?}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
apt-get install -qy --no-install-recommends \
  ca-certificates curl xz-utils tar \
  xvfb openbox xdotool x11-utils x11-xserver-utils dbus-x11 fonts-dejavu-core fonts-noto-core hsetroot \
  pulseaudio pulseaudio-utils libpulse0 \
  libgtk-3-0 libnss3 libxss1 libgbm1 libxtst6 libxkbcommon0 libdrm2 libnotify4 libsecret-1-0
apt-get install -qy --no-install-recommends libasound2t64 2>/dev/null || apt-get install -qy --no-install-recommends libasound2

id studio >/dev/null 2>&1 || useradd --create-home --shell /bin/bash studio
install -d /opt/syncdaw

case "$DAW" in
  lmms)   apt-get install -qy --no-install-recommends lmms zynaddsubfx-data 2>/dev/null || apt-get install -qy --no-install-recommends lmms
          RUN="lmms" ;;
  ardour) apt-get install -qy --no-install-recommends ardour
          RUN="ardour" ;;
  reaper) # REAPER's license doesn't allow redistribution. Build this image only for your own use,
          # and have each artist activate their own license.
          FILE="$(curl -fsSL https://www.reaper.fm/download.php | grep -oE 'files/[^"]*linux_x86_64\.tar\.xz' | head -1)"
          curl -fsSL "https://www.reaper.fm/$FILE" | tar -xJ -C /tmp
          /tmp/reaper_linux_x86_64/install-reaper.sh --install /opt --quiet
          rm -rf /tmp/reaper_linux_x86_64
          RUN="/opt/REAPER/reaper" ;;
  bitwig-studio)
          : "${INSTALLER_URL:?Set INSTALLER_URL to the .deb from bitwig.com/download}"
          curl -fsSL "$INSTALLER_URL" -o /tmp/bitwig.deb
          apt-get install -qy /tmp/bitwig.deb && rm /tmp/bitwig.deb
          RUN="bitwig-studio" ;;
  *) echo "No Linux setup for '$DAW'" >&2; exit 1 ;;
esac

# Node is only needed to fetch the agent's packages.
if ! command -v npm >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -qy nodejs
fi
install -d /opt/syncdaw/agent
case "$AGENT" in http*) curl -fsSL "$AGENT" -o /tmp/agent.tgz ;; *) cp "$AGENT" /tmp/agent.tgz ;; esac
tar -xzf /tmp/agent.tgz -C /opt/syncdaw/agent && rm /tmp/agent.tgz
(cd /opt/syncdaw/agent && npm install --omit=dev --no-audit --no-fund --loglevel=error && node node_modules/electron/install.js)
# Electron's sandbox helper only works when root owns it.
chown root:root /opt/syncdaw/agent/node_modules/electron/dist/chrome-sandbox
chmod 4755 /opt/syncdaw/agent/node_modules/electron/dist/chrome-sandbox

install -m 755 "$HERE/start.sh" /opt/syncdaw/start.sh
install -m 644 "$HERE/openbox.xml" /opt/syncdaw/openbox.xml
echo "$RUN" > /opt/syncdaw/daw-command
echo "$DAW" > /opt/syncdaw/daw
if [ -d "$HERE/defaults/$DAW" ]; then install -d /opt/syncdaw/defaults && cp -r "$HERE/defaults/$DAW/." /opt/syncdaw/defaults/; fi

# On a real machine, systemd starts the studio at boot. Containers run start.sh directly.
if [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/syncdaw-studio.service <<UNIT
[Unit]
Description=SyncDAW studio
After=network-online.target
Wants=network-online.target
[Service]
User=studio
WorkingDirectory=/home/studio
ExecStart=/opt/syncdaw/start.sh
Restart=always
RestartSec=2
NoNewPrivileges=no
[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable syncdaw-studio.service
fi
apt-get clean
rm -rf /var/lib/apt/lists/*
