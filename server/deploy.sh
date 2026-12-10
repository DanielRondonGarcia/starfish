#!/bin/bash
#
# Push tvweb to the TV and (re)start it.
#
# SSH with key-based login only. There is deliberately no telnet path: a root
# telnet on the network is a bigger exposure than anything this installs.
#
# Usage: ./deploy.sh [tv-host] [--persist]
#   --persist  also install the boot hook so it survives a reboot

set -e

TV=""
PERSIST=""
for a in "$@"; do
  case "$a" in
    --persist) PERSIST=1 ;;
    -*)        echo "unknown option: $a" >&2; exit 2 ;;
    *)         TV="$a" ;;
  esac
done
TV="${TV:-192.168.1.134}"

DIR="$(cd "$(dirname "$0")" && pwd)"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=6 -o StrictHostKeyChecking=accept-new)

# ---------------------------------------------------------------- transport
use_ssh() {
  ssh "${SSH_OPTS[@]}" "root@$TV" true >/dev/null 2>&1
}

FILES="tvweb.js tvwebctl assets/ui.html assets/fonts/Outfit.ttf assets/fonts/Manrope.ttf \
assets/fonts/OFL-Outfit.txt assets/fonts/OFL-Manrope.txt"

# ---------------------------------------------------------------- ssh path
deploy_ssh() {
  echo "deploying to $TV over ssh ..."
  ssh "${SSH_OPTS[@]}" "root@$TV" 'mkdir -p /var/lib/marmota-tv/assets/fonts'
  for f in $FILES; do
    scp "${SSH_OPTS[@]}" -q "$DIR/$f" "root@$TV:/var/lib/marmota-tv/$f"
  done
  # Locate target-specific config (e.g. config.192.168.1.13.json) or fall back to config.json.
  # Only copy if the TV does not already have one: overwriting an existing
  # config wipes out that TV's unique device id and topic prefix.
  CONFIG_FILE=""
  if [ -f "$DIR/config.$TV.json" ]; then
    CONFIG_FILE="$DIR/config.$TV.json"
  elif [ -f "$DIR/config.json" ]; then
    CONFIG_FILE="$DIR/config.json"
  fi
  if [ -n "$CONFIG_FILE" ]; then
    if ! ssh "${SSH_OPTS[@]}" "root@$TV" '[ -f /var/lib/marmota-tv/config.json ]'; then
      echo "initializing config from $(basename "$CONFIG_FILE") ..."
      scp "${SSH_OPTS[@]}" -q "$CONFIG_FILE" "root@$TV:/var/lib/marmota-tv/config.json"
      ssh "${SSH_OPTS[@]}" "root@$TV" 'chmod 600 /var/lib/marmota-tv/config.json'
    fi
  fi

  if [ -n "$PERSIST" ]; then
    ssh "${SSH_OPTS[@]}" "root@$TV" 'mkdir -p /var/lib/webosbrew/init.d'
    # run-parts ignores filenames containing a dot, so the hook must not end .sh
    scp "${SSH_OPTS[@]}" -q "$DIR/50-tvweb.sh" "root@$TV:/var/lib/webosbrew/init.d/55-marmota-tv"
    ssh "${SSH_OPTS[@]}" "root@$TV" 'chmod +x /var/lib/webosbrew/init.d/55-marmota-tv'
    echo "boot hook installed"
  fi

  # Restart via the on-TV control script. Doing this inline over ssh does not
  # work: any pkill pattern matching tvweb.js also matches the remote shell,
  # whose argv contains that path, so it kills itself first.
  ssh "${SSH_OPTS[@]}" "root@$TV" '
    chmod +x /var/lib/marmota-tv/tvwebctl
    /var/lib/marmota-tv/tvwebctl restart
    sleep 4
    /var/lib/marmota-tv/tvwebctl status
    tail -6 /var/lib/marmota-tv/tvweb.log'
}

# ---------------------------------------------------------------- go
if ! use_ssh; then
  echo "ssh root@$TV with a key did not work; nothing was changed." >&2
  echo "Set up key-based SSH first - see docs/SECURITY.md." >&2
  exit 1
fi
deploy_ssh

echo
# With the dashboard switched off there is no HTTP endpoint to poll, so report
# the log instead of a false failure.
WEB_OFF=""
if [ -f "$DIR/config.json" ] && command -v python3 >/dev/null 2>&1; then
  WEB_OFF=$(python3 -c 'import json,sys
try:
    c = json.load(open(sys.argv[1]))
    print("1" if c.get("web", {}).get("enabled") is False else "")
except Exception:
    print("")' "$DIR/config.json" 2>/dev/null || true)
fi

echo "verifying ..."
if [ -n "$WEB_OFF" ]; then
  echo "dashboard disabled in config (web.enabled=false) - mqtt bridge only."
  if use_ssh; then
    ssh "${SSH_OPTS[@]}" "root@$TV" 'tail -4 /var/lib/marmota-tv/tvweb.log' 2>/dev/null
  fi
else
  curl -s --max-time 8 "http://$TV:${PORT:-8090}/api/caps" || echo "(no response yet - give it a moment)"
  echo
  echo "open  http://$TV:${PORT:-8090}/"
fi
