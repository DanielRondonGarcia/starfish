#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin" "$tmp/server"
cp "$root/server/deploy.sh" "$tmp/server/"
if [ -f "$root/server/check-install.js" ]; then cp "$root/server/check-install.js" "$tmp/server/"; fi
export TRACE="$tmp/trace" MOCK_FS="$tmp/mock-fs.js"
cat > "$MOCK_FS" <<'JS'
var fs = require('fs');
var read = fs.readFileSync;
fs.readFileSync = function (file) {
  if (file === '/var/lib/marmota-tv/config.json') {
    if (process.env.EXISTING) return process.env.EXISTING;
    var missing = new Error('fixture missing');
    missing.code = 'ENOENT';
    throw missing;
  }
  if (file === '/proc/net/tcp' || file === '/proc/net/tcp6') {
    var rows = '  sl  local_address rem_address st\n';
    if (process.env.BUSY_TABLE === file) {
      rows += '   0: 00000000:' + Number(process.env.BUSY_PORT).toString(16).toUpperCase() + ' 00000000:0000 0A\n';
    }
    return rows;
  }
  return read.apply(this, arguments);
};
JS
cat > "$tmp/bin/ssh" <<'SH'
#!/usr/bin/env bash
printf 'ssh:%s\n' "${!#}" >> "$TRACE"
case ${!#} in
  '/usr/bin/node - '*)
    if [ "${CHECK_FAIL:-0}" = 1 ]; then
      echo 'Mock transport failure' >&2
      exit 255
    fi
    cmd=${!#}; node -r "$MOCK_FS" - "${cmd##* }" ;;
  *'[ -f /var/lib/marmota-tv/config.json ]'*) [ -n "${EXISTING:-}" ] ;;
  *"cat > '"*) printf 'put:%s\n' "${!#}" >> "$TRACE" ;;
  *'refusing to update without a backup'*)
    printf 'ssh:backup\n' >> "$TRACE"
    if [ "${FAIL_BACKUP:-0}" = 1 ]; then echo 'mock: backup failed' >&2; exit 3; fi ;;
  *) exit 0 ;;
esac
SH
cat > "$tmp/bin/scp" <<'SH'
#!/usr/bin/env bash
printf 'scp:%s\n' "${!#}" >> "$TRACE"
src=${@: -2:1}
case ${!#} in
  *tvwebctl|*/55-marmota-tv)
    if [ -f "$src" ]; then echo "shell file sent by scp: ${!#}" >&2; exit 70; fi ;;
esac
case "${!#}" in
  */luminance.js)
    if [ "${FAIL_LUMINANCE:-0}" = 1 ]; then echo 'mock: luminance transfer failed' >&2; exit 71; fi ;;
  */power-model.js)
    if [ "${FAIL_POWER_MODEL:-0}" = 1 ]; then echo 'mock: power-model transfer failed' >&2; exit 72; fi ;;
esac
exit 0
SH
cat > "$tmp/bin/curl" <<'SH'
#!/usr/bin/env bash
printf 'curl:%s\n' "${!#}" >> "$TRACE"
SH
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH"
run() {
  : > "$TRACE"
  local rc=0
  bash "$tmp/server/deploy.sh" mock-tv --persist > "$tmp/stdout" 2> "$tmp/stderr" || rc=$?
  if [ "$rc" -ne "$1" ]; then
    printf 'expected exit %s, got %s\n' "$1" "$rc" >&2
    grep '^' "$tmp/stdout" "$tmp/stderr" "$TRACE" >&2 || :
    return 1
  fi
}

absent() {
  if grep -E "$1" "$TRACE"; then
    echo 'Unexpected transport action' >&2
    return 1
  fi
}

export BUSY_TABLE=/proc/net/tcp6 BUSY_PORT=8090 EXISTING=''
run 1
grep -Fx 'Dashboard port 8090 is already in use; nothing was changed.' "$tmp/stderr"
absent '^scp:|mkdir|chmod|tvwebctl restart'
printf '{"port":8100}\n' > "$tmp/server/config.mock-tv.json"
export BUSY_TABLE=/proc/net/tcp BUSY_PORT=8100
run 1
grep -Fx 'Dashboard port 8100 is already in use; nothing was changed.' "$tmp/stderr"
absent '^scp:|mkdir|chmod|tvwebctl restart'

export EXISTING='{"port":8101}' BUSY_PORT=8100
run 0
[ "$(head -n 2 "$TRACE" | tail -n 1)" = 'ssh:/usr/bin/node - detect' ]
grep -Fx 'curl:http://mock-tv:8101/api/caps' "$TRACE"
absent '^scp:.*config\.json'

export EXISTING='{"web":{"enabled":false},"port":8100}' BUSY_PORT=8100
run 0
absent '^curl:|^scp:.*config\.json'
export EXISTING='{"port":8101}' BUSY_TABLE=/proc/net/tcp BUSY_PORT=8100
printf '{broken\n' > "$tmp/server/config.mock-tv.json"
run 0
grep -Fx 'curl:http://mock-tv:8101/api/caps' "$TRACE"
absent 'config\.json'

export PORT=8188
run 0
grep -Fx 'curl:http://mock-tv:8188/api/caps' "$TRACE"
grep -Fx 'open  http://mock-tv:8188/' "$tmp/stdout"
grep -Fx 'verifying ...' "$tmp/stdout"
unset PORT
export BUSY_PORT=8101
run 1
grep -Fx 'Dashboard port 8101 is already in use; nothing was changed.' "$tmp/stderr"
absent '^scp:|mkdir|chmod|tvwebctl restart|^curl:'

export CHECK_FAIL=1
run 255
grep -Fx 'Mock transport failure' "$tmp/stderr"
absent '^scp:|mkdir|chmod|tvwebctl restart|^curl:'
unset CHECK_FAIL

printf '{"port":8100}\n' > "$tmp/server/config.mock-tv.json"
export EXISTING='' BUSY_PORT=8090
run 0
grep -Fx 'ssh:umask 077; set -C; cat > /var/lib/marmota-tv/config.json' "$TRACE"
grep -Fx 'curl:http://mock-tv:8100/api/caps' "$TRACE"
grep -Fx 'scp:root@mock-tv:/var/lib/marmota-tv/luminance.js' "$TRACE"
export FAIL_LUMINANCE=1
run 71
grep -Fx 'mock: luminance transfer failed' "$tmp/stderr"
absent '^scp:.*tvweb\.js$|tvwebctl restart|^curl:'
unset FAIL_LUMINANCE

export FAIL_POWER_MODEL=1
run 72
grep -Fx 'mock: power-model transfer failed' "$tmp/stderr"
absent '^scp:.*tvweb\.js$|tvwebctl restart|^curl:'
unset FAIL_POWER_MODEL

run 0
expected_order=$(printf '%s\n' \
  'scp:root@mock-tv:/var/lib/marmota-tv/power-model.js' \
  'scp:root@mock-tv:/var/lib/marmota-tv/tvweb.js')
[ "$(grep -E '^scp:.*(power-model|tvweb)\.js$' "$TRACE")" = "$expected_order" ]
unset FAIL_LUMINANCE FAIL_POWER_MODEL
export FAIL_BACKUP=1 EXISTING='{"port":8100}' BUSY_PORT=8090
run 1
grep -Fx 'backup failed; nothing was replaced.' "$tmp/stderr"
absent '^scp:|tvwebctl restart|^curl:'
unset FAIL_BACKUP
run 0
grep -qx 'ssh:backup' "$TRACE"
grep -qx "put:cat > '/var/lib/marmota-tv/tvwebctl'" "$TRACE"
grep -qx "put:cat > '/var/lib/webosbrew/init.d/55-marmota-tv'" "$TRACE"
[ "$(grep -nx 'ssh:backup' "$TRACE" | head -1 | cut -d: -f1)" -lt "$(grep -n '^scp:' "$TRACE" | head -1 | cut -d: -f1)" ]
printf '%s\n' '14 deploy preflight scenarios passed'
