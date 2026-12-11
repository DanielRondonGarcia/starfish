#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

node -e 'if (+process.versions.node.split(".")[0] < 20) { console.error("Local tests require Node.js 20 or newer"); process.exit(1); }'

for file in server/tvweb.js server/luminance.js server/power-model.js server/check-install.js; do
  node --check "$file"
done
bash -n server/deploy.sh
sh -n server/50-tvweb.sh
sh -n server/tvwebctl

node tests/luminance.test.js
node tests/power-model.test.js
node tests/http.test.js
node --test tests/energy-dashboard.test.js tests/mqtt-energy.test.js tests/mqtt-lifecycle.test.js
bash tests/deploy-preflight.test.sh
python=${PYTHON:-}
if [[ -z $python ]]; then
  for candidate in python3 python; do
    if "$candidate" -c 'import sys; sys.exit(sys.version_info.major != 3)' >/dev/null 2>&1; then
      python=$candidate
      break
    fi
  done
fi
if [[ -z $python ]]; then
  echo 'Python 3 is required; set PYTHON to its executable.' >&2
  exit 1
fi
"$python" scripts/check-ui-ids.py
"$python" scripts/check-screensavers.py
printf '\nLocal regression checks passed. No TV or external broker was used.\n'
