#!/bin/bash
#
# Push tvweb to the TV and (re)start it.
#
# SSH with key-based login only. There is deliberately no telnet path: a root
# telnet on the network is a bigger exposure than anything this installs.
#
# Usage: ./deploy.sh [tv-host] [--persist]
#   --persist  also install the boot hook so it survives a reboot
#
# An existing install is backed up on the TV first (tvwebctl backup); restore
# it with tvwebctl rollback.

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

# Shell scripts are streamed through tr instead of copied: a checkout on
# Windows can give them CRLF endings, which the TV's shell cannot parse.
put_script() {
  tr -d '\r' < "$1" | ssh "${SSH_OPTS[@]}" "root@$TV" "cat > '$2'"
}

# Copy required modules before replacing the entrypoint that loads it.
FILES="luminance.js power-model.js assets/ui.html assets/fonts/Outfit.ttf assets/fonts/Manrope.ttf \
assets/fonts/OFL-Outfit.txt assets/fonts/OFL-Manrope.txt tvweb.js"

# ---------------------------------------------------------------- ssh path
deploy_ssh() {
  echo "deploying to $TV over ssh ..."
  # Back up an existing install before replacing anything. The installed
  # tvwebctl may predate the backup command, so only a known failure aborts.
  if ! ssh "${SSH_OPTS[@]}" "root@$TV" '
    ctl=/var/lib/marmota-tv/tvwebctl
    [ -f /var/lib/marmota-tv/tvweb.js ] || exit 0
    if [ -x "$ctl" ] && grep -q "^  backup)" "$ctl"; then exec "$ctl" backup; fi
    echo "installed tvwebctl has no backup command; refusing to update without a backup" >&2
    exit 3'; then
    echo "backup failed; nothing was replaced." >&2
    exit 1
  fi
  ssh "${SSH_OPTS[@]}" "root@$TV" 'mkdir -p /var/lib/marmota-tv/assets/fonts'
  for f in $FILES; do
    scp "${SSH_OPTS[@]}" -q "$DIR/$f" "root@$TV:/var/lib/marmota-tv/$f"
  done
  if [ "$CONFIG_SOURCE" = new ] && [ -n "$CONFIG_FILE" ]; then
    echo "initializing config from $(basename "$CONFIG_FILE") ..."
    # Do not replace a config created between preflight and deployment.
    ssh "${SSH_OPTS[@]}" "root@$TV" 'umask 077; set -C; cat > /var/lib/marmota-tv/config.json' < "$CONFIG_FILE"
  fi

  if [ -n "$PERSIST" ]; then
    ssh "${SSH_OPTS[@]}" "root@$TV" 'mkdir -p /var/lib/webosbrew/init.d'
    # run-parts ignores filenames containing a dot, so the hook must not end .sh
    put_script "$DIR/50-tvweb.sh" /var/lib/webosbrew/init.d/55-marmota-tv
    ssh "${SSH_OPTS[@]}" "root@$TV" 'chmod +x /var/lib/webosbrew/init.d/55-marmota-tv'
    echo "boot hook installed"
  fi

  # Restart via the on-TV control script. Doing this inline over ssh does not
  # work: any pkill pattern matching tvweb.js also matches the remote shell,
  # whose argv contains that path, so it kills itself first.
  put_script "$DIR/tvwebctl" /var/lib/marmota-tv/tvwebctl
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
# Match the config the service will actually keep. Only the proposed port or
# disabled-dashboard sentinel is sent; credentials in local JSON stay local
# until the existing, explicit configuration-copy step.
CONFIG_FILE=""
if [ -f "$DIR/config.$TV.json" ]; then
  CONFIG_FILE="$DIR/config.$TV.json"
elif [ -f "$DIR/config.json" ]; then
  CONFIG_FILE="$DIR/config.json"
fi
preflight() {
  ssh "${SSH_OPTS[@]}" "root@$TV" "/usr/bin/node - $1" < "$DIR/check-install.js"
}
result=$(preflight detect)
if [ "$result" = missing ]; then
  proposed_port=8090
  if [ -n "$CONFIG_FILE" ]; then
    proposed_port=$(node "$DIR/check-install.js" --settings "$CONFIG_FILE")
  fi
  if [[ ! $proposed_port =~ ^[0-9]{1,5}$ ]]; then
    echo 'Invalid proposed dashboard port; nothing was changed.' >&2
    exit 1
  fi
  result=$(preflight "$proposed_port")
fi
if [[ ! $result =~ ^(existing|new)\ ([0-9]{1,5})$ ]]; then
  echo 'Could not establish dashboard port; nothing was changed.' >&2
  exit 1
fi
CONFIG_SOURCE=${BASH_REMATCH[1]}
WEB_PORT=${BASH_REMATCH[2]}

deploy_ssh

echo
echo "verifying ..."
if [ "$WEB_PORT" = 0 ]; then
  echo "dashboard disabled in config (web.enabled=false) - mqtt bridge only."
else
  verify_port=${PORT:-$WEB_PORT}
  curl -s --max-time 8 "http://$TV:$verify_port/api/caps" || echo "(no response yet - give it a moment)"
  echo
  echo "open  http://$TV:$verify_port/"
fi
