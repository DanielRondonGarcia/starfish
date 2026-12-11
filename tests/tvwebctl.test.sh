#!/usr/bin/env bash
# Exercises backup, rollback, diagnose and uninstall against a scratch install.
# Process control is faked: start-stop-daemon and node are stubs on PATH.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

export MARMOTA_ROOT="$tmp/install" MARMOTA_RUN="$tmp/run" MARMOTA_HOOK="$tmp/init.d/55-marmota-tv"
mkdir -p "$tmp/bin" "$MARMOTA_RUN" "$tmp/init.d" "$MARMOTA_ROOT/assets"
printf '#!/bin/sh\nexit 0\n' > "$tmp/bin/start-stop-daemon"
printf '#!/bin/sh\necho v20.12.2\n' > "$tmp/bin/node"
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH" MARMOTA_NODE="$tmp/bin/node"

ctl="$MARMOTA_ROOT/tvwebctl"
cp "$root/server/tvwebctl" "$ctl"
install_version() {
  printf "var TVWEB_VERSION = '%s';\n" "$1" > "$MARMOTA_ROOT/tvweb.js"
  printf '%s\n' "$1" > "$MARMOTA_ROOT/luminance.js"
  printf '%s\n' "$1" > "$MARMOTA_ROOT/power-model.js"
  printf '%s\n' "$1" > "$MARMOTA_ROOT/assets/ui.html"
}
fail() { echo "FAIL: $*" >&2; exit 1; }
count_backups() { ls -1 "$MARMOTA_ROOT/backups" 2>/dev/null | grep -cE '^[0-9]+-[0-9]+$' || true; }

# Nothing installed: backup is a no-op, rollback refuses.
rm -rf "$MARMOTA_ROOT/assets"
out=$(sh "$ctl" backup)
[ "$out" = "nothing installed to back up" ] || fail "empty backup: $out"
if sh "$ctl" rollback 2>/dev/null; then fail "rollback without backup succeeded"; fi
mkdir -p "$MARMOTA_ROOT/assets"

# Backup captures runtime, config and hook.
install_version 1.0
printf '{"port":8090}\n' > "$MARMOTA_ROOT/config.json"
printf 'hook v1\n' > "$MARMOTA_HOOK"
sh "$ctl" backup >/dev/null
[ "$(count_backups)" = 1 ] || fail "first backup missing"
b=$(ls -1 "$MARMOTA_ROOT/backups")
grep -q "1.0" "$MARMOTA_ROOT/backups/$b/tvweb.js" || fail "runtime not backed up"
grep -q 8090 "$MARMOTA_ROOT/backups/$b/config.json" || fail "config not backed up"
grep -q 'hook v1' "$MARMOTA_ROOT/backups/$b/boot-hook" || fail "hook not backed up"

# Only KEEP=2 backups survive.
sleep 1; sh "$ctl" backup >/dev/null
sleep 1; sh "$ctl" backup >/dev/null
[ "$(count_backups)" = 2 ] || fail "retention: $(count_backups) backups"

# An update changes runtime and config; rollback restores both and the hook.
install_version 2.0
printf '{"port":9000}\n' > "$MARMOTA_ROOT/config.json"
printf 'hook v2\n' > "$MARMOTA_HOOK"
sh "$ctl" rollback >/dev/null
grep -q "1.0" "$MARMOTA_ROOT/tvweb.js" || fail "runtime not restored"
grep -q "1.0" "$MARMOTA_ROOT/assets/ui.html" || fail "assets not restored"
grep -q 8090 "$MARMOTA_ROOT/config.json" || fail "config not restored"
grep -q 'hook v1' "$MARMOTA_HOOK" || fail "hook not restored"

# Diagnose reports version and state without printing configuration values.
printf '{"mqtt":{"password":"s3cret-value"}}\n' > "$MARMOTA_ROOT/config.json"
out=$(sh "$ctl" diagnose)
grep -q 'version: 1.0' <<<"$out" || fail "diagnose version: $out"
grep -q 'backups: 2' <<<"$out" || fail "diagnose backups: $out"
if grep -q 's3cret-value' <<<"$out"; then fail "diagnose leaked config"; fi

# Uninstall keeps config and backups; --purge removes everything.
sh "$ctl" uninstall >/dev/null
[ ! -e "$MARMOTA_ROOT/tvweb.js" ] || fail "runtime left after uninstall"
[ ! -e "$MARMOTA_HOOK" ] || fail "hook left after uninstall"
[ -f "$MARMOTA_ROOT/config.json" ] || fail "config removed without --purge"
[ "$(count_backups)" = 2 ] || fail "backups removed without --purge"
cp "$root/server/tvwebctl" "$tmp/ctl"
sh "$tmp/ctl" uninstall --purge >/dev/null
[ ! -e "$MARMOTA_ROOT" ] || fail "purge left $MARMOTA_ROOT"

echo '6 tvwebctl lifecycle scenarios passed'
