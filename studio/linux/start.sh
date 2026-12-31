#!/usr/bin/env bash
# Runs inside the studio: a virtual screen and sound card, the DAW, and the app that streams them.
set -uo pipefail
export HOME="${HOME:-/home/studio}" DISPLAY=:0
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/syncdaw-run-$(id -u)}"
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/SyncDAW/Session"
chmod 700 "$XDG_RUNTIME_DIR"
rm -f /tmp/.X0-lock /tmp/.X11-unix/X0

# Starting settings for the DAW, never replacing anything the artist has changed.
[ -d /opt/syncdaw/defaults ] && cp -R --update=none /opt/syncdaw/defaults/. "$HOME/"

keep() { # keep <name> <command...>: run it again whenever it stops
  local name="$1"; shift
  while :; do "$@"; echo "[$name] stopped, starting again"; sleep 1; done &
}

Xvfb :0 -screen 0 1920x1080x24 -nolisten tcp -noreset &
for _ in $(seq 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
hsetroot -solid '#26333f' || true
eval "$(dbus-launch --sh-syntax)" || true

# Match the stream's sample rate, so the mix isn't resampled on its way out.
mkdir -p "$HOME/.config/pulse"
printf 'default-sample-rate = 48000\nalternate-sample-rate = 44100\ndefault-fragments = 4\ndefault-fragment-size-msec = 5\n' > "$HOME/.config/pulse/daemon.conf"

# Everything the DAW plays goes to "studio", and its monitor is offered back as the default input.
pulseaudio --daemonize=no --exit-idle-time=-1 --disallow-exit --log-level=error -n \
  -L "module-native-protocol-unix" \
  -L "module-null-sink sink_name=studio rate=48000 channels=2 sink_properties=device.description=Studio" \
  -L "module-remap-source master=studio.monitor source_name=studio_out source_properties=device.description=StudioOut" \
  -L "module-always-sink" &
for _ in $(seq 50); do pactl info >/dev/null 2>&1 && break; sleep 0.1; done
pactl set-default-sink studio
pactl set-default-source studio_out

keep window-manager openbox --config-file /opt/syncdaw/openbox.xml
cd "$HOME/SyncDAW/Session" || exit 1
read -r -a DAW < /opt/syncdaw/daw-command
keep daw "${DAW[@]}"

cd /opt/syncdaw/agent || exit 1
FLAGS=(--studio-agent --disable-gpu --autoplay-policy=no-user-gesture-required --enable-features=WebRtcHideLocalIpsWithMdns:disabled)
# Containers already isolate the studio and don't allow the nested sandbox.
[ -n "${SYNCDAW_URL:-}" ] && FLAGS+=(--no-sandbox)
keep agent ./node_modules/electron/dist/electron . "${FLAGS[@]}"
wait
