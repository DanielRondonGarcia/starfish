# Installation

Marmota TV installs into its own directory on a rooted webOS TV and does not replace Starfish, Glasshouse or CleanYourTV. Every command below runs from a workstation with key-based SSH access to the TV. Nothing is installed until one of these commands is run.

## Quick path

1. Check the TV is reachable: `ssh root@<tv-host> true`.
2. Install: `./server/deploy.sh <tv-host>`; add `--persist` to start Marmota at boot.
3. Open `http://<tv-host>:8090/`.

The installer copies only to `/var/lib/marmota-tv` and `init.d/55-marmota-tv`. Before copying it checks that the dashboard port is free and backs up an existing install. If SSH or the backup fails, nothing is replaced.

## Managing it

```sh
ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl status      # server and watchdog state
ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl backup      # keep runtime, config and boot hook
ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl diagnose    # version, state, log tail; no secrets
```

| Action | Command |
|---|---|
| Start, stop, restart | `tvwebctl start`, `tvwebctl stop`, `tvwebctl restart` |
| Update | `./server/deploy.sh <tv-host>` (backs up first) |
| Roll back | `ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl rollback` |
| Uninstall, keep settings | `ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl uninstall` |
| Uninstall, remove everything | `ssh root@<tv-host> /var/lib/marmota-tv/tvwebctl uninstall --purge` |

`rollback` restores the newest of the last two backups and restarts. `uninstall` removes the runtime and boot hook; add `--purge` to also remove `config.json` and the backups.

## Release archive

`bash scripts/build-release.sh <version> <output-dir>` packs the tracked release files into `marmota-tv-<version>.tar.gz` and its `.sha256`. The same commit gives the same bytes. The archive is a source of the files to deploy; it contains no binary and runs nothing on its own.

## Next step

Configuration, access levels and the MQTT broker are described in the [README](../README.md#3-home-assistant--mqtt-optional) and [Security](SECURITY.md) documents.
