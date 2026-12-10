#!/bin/sh
# webosbrew boot hook: start the tvweb monitor server.
# Install to /var/lib/webosbrew/init.d/55-marmota-tv (chmod +x).
# Note: BusyBox run-parts ignores filenames containing a dot (.),
# so this hook must not have a .sh extension in init.d.
# Remove /var/lib/webosbrew/init.d/55-marmota-tv to uninstall.
# Nothing on the read-only rootfs is touched.
#
# Deliberately defensive: never block boot, never respawn-loop. If the
# server is missing or node is gone, this exits quietly.

[ -x /usr/bin/node ] || exit 0
[ -f /var/lib/marmota-tv/tvweb.js ] || exit 0
APP_PATH=/var/lib/marmota-tv/tvweb.js

export PATH=/bin:/sbin:/usr/bin:/usr/sbin:$PATH

# Hold down the LG daemons switched off in the dashboard. Done in the delayed
# block below, after upstart has had its go at starting them.

ulimit -c 0 2>/dev/null

# /etc/hosts is not touched here: the server remounts its ad-block only when
# features.hostsAdblock is still enabled, since another tool may own it.

# Detach fully so upstart/webosbrew startup is never held up by this.
# Prefer tvwebctl: it starts the watchdog alongside the server. The direct
# line stays as a fallback for installs that predate that script.
(
  sleep 20   # let the TV finish booting before adding load
  # Only our own path: a Starfish or Glasshouse install may run the same file name from /var/lib/tvweb.
  /usr/bin/pkill -9 -f "$APP_PATH" 2>/dev/null || true
  sleep 1
  if [ -f /var/lib/marmota-tv/services_stopped ]; then
    while read -r job; do
      [ -n "$job" ] && /sbin/initctl stop "$job" >/dev/null 2>&1
    done < /var/lib/marmota-tv/services_stopped
  fi

  if [ -x /var/lib/marmota-tv/tvwebctl ]; then
    /var/lib/marmota-tv/tvwebctl start
  else
    setsid /usr/bin/node /var/lib/marmota-tv/tvweb.js \
      > /var/lib/marmota-tv/tvweb.log 2>&1 &
  fi
) &

exit 0
