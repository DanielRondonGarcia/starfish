# Marmota TV audit

Baseline: Starfish `e20d11f` (version 0.36.0), itself a fork of Glasshouse by
Rory Gallagher. Target set: LG OLED48C5PSA, webOS 26 ("Rockhopper release
11.2.0-3713"), aarch64, 4 cores, root over SSH, CleanYourTV, Homebrew
Channel, Entware and Tailscale installed.

Facts marked **observed** were read from the target set over SSH with
read-only commands. Facts marked **static** come from reading the code. Nothing
has been installed on the set.

## Structure

| Path | Role |
|---|---|
| `server/tvweb.js` | The whole runtime: HTTP dashboard and JSON API, Luna bridge, MQTT client (hand-written, MQTT 3.1.1), Home Assistant discovery, ad-block, privacy, OLED care. ~5300 lines, one file, no dependencies. |
| `server/assets/ui.html` | Single-page dashboard, served gzip-compressed. Fonts are local (OFL). No CDN. |
| `server/tvwebctl` | start/stop/restart/status and a heartbeat watchdog. |
| `server/50-tvweb.sh` | webosbrew `init.d` boot hook. |
| `server/deploy.sh` | Installer from a workstation (SSH, previously with a telnet fallback). |
| `tvmon.py`, `probe_defs.py`, `tvstats.sh` | Workstation-side terminal monitors over root telnet. |
| `scripts/check-*.py` | Consistency checks between UI ids, HA entities and screensavers. |

Starfish versus Glasshouse: Starfish is the Glasshouse dashboard and MQTT
bridge without the replacement home screen, debloat and custom screensavers,
which are exactly the parts that would compete with CleanYourTV. That makes
Starfish the right base. Glasshouse remains active upstream (issue #2018, a
preload-manager socket leak in standby, concerns its Home app, which Starfish
does not carry).

Licence: MIT, `Copyright (c) 2026 Rory Gallagher`. The notice is kept and a
Marmota TV line is added alongside it; fonts keep their OFL files.

## Observed on the target set

- `/usr/bin/node` is **v20.12.2**, not 0.12. The ES5 rule stays (it keeps
  older sets working and costs nothing), but Node 0.12 compatibility cannot be
  verified on this set. Node 20 prints a `url.parse()` deprecation warning;
  nothing else in the runtime is removed in Node 20.
- `luna-send` works from `execFile` without a shell (observed with node on the
  set). From a non-TTY SSH session the same command printed nothing; run
  through `/dev/null`-redirected stdin it answered normally.
- `/proc/lg/pm/status` reports `cpu_num: 4`, `load:` with one slot per core,
  then an AVS block: `coreavs_current(mA): 177`, `cpuavs_current(mA): 71`,
  voltage tables and `o22 CPU TEMP`. The AVS figures are table constants.
- `/proc/lg/pe/histo0` has two windows; window 0 was 640x720 with
  `pxl_cnt:460800` (the brief's sample was 960x1080, so the window size
  changes with the source). `y0`, `h0` and `s0` were populated, `cb/cr/g/b/r/v`
  were zero. `hdr-hist0` printed only its header with SDR content.
- In audio-only use, the owner confirmed that the TV remained on with the
  panel intentionally blanked. `getPowerState` returned `"Screen Off"` while
  `isOledScreenVisible` returned `{"status":true}`. The runtime preserves
  `systemOn: true` and `screenOn: false`; it does not infer panel light output
  from `status:true`. A failed power query leaves both values unknown.
- `getPanelUsageTime` went 9293 → 9296 over a few minutes of uptime; the unit
  is still unverified.
- `com.webos.service.settings` and `com.webos.settingsservice` both answer
  `getSystemSettings`; picture category includes `energySaving: "auto"`.
- `/etc/hosts` is a **tmpfs mount**, not a file: CleanYourTV owns it, and
  `init.d/30-disney-adblock` appends to it 90 s after boot.
- `init.d`: `10-cleanyourtv-home`, `15-cleanyourtv-debloat`,
  `20-disable-pointer`, `30-disney-adblock`, `90-root-password`. CleanYourTV
  also mounts its own page over `com.webos.app.screensaver` when its screen
  saver is enabled.
- Port 8080 is free. CleanYourTV's helper is a node process at
  `/media/developer/cleanyourtv/helper.js`.
- `ulimit -c` is 0 in the SSH shell; SAM-started processes are not covered by
  that, and the boot hook is not started from an SSH shell.

## Findings

Criticality: **C** critical, **H** high, **M** medium, **L** low.

| # | Sev | Finding | Evidence | Status |
|---|---|---|---|---|
| F1 | C | Defaults expose control to the whole LAN without authentication: `host 0.0.0.0`, `allowControl: true`, empty token. Anyone on the network can change volume, input, consent flags, ad-block, OLED protections and unlock the service menu. | `tvweb.js` CONFIG, `doControl` | Fixed: read-only by default; control requires a token. |
| F2 | C | `/etc/hosts` is bind-mounted over and **unmounted** by the ad-block toggle, and the boot hook and runtime re-mount it from a flag file without asking. On this set `umount /etc/hosts` would remove CleanYourTV's tmpfs and its blocking. | `setAdBlock`, `checkBootAdBlock`, `50-tvweb.sh` | Fixed: ad-block is off unless `features.hostsAdblock` is set; no automatic remount; manual changes refuse foreign, stacked, or unidentifiable mounts. |
| F3 | H | Service-menu unlock, GSR/TPC (ASBL) switches, screen shift, logo dimming and Pixel Refresher scheduling are reachable with plain `allowControl`, including over MQTT, where a bare `serviceMenuLock` payload means *unlock*. | `doControl`, MQTT `message` handler | Fixed: these are admin actions behind `allowAdmin` (off), and are refused over MQTT. |
| F4 | H | Token compared with `===` (timing leak) and only accepted in the query string, where it lands in browser history and proxy logs. | `authed()` | Fixed: constant-time compare; `X-Auth-Token` header accepted. |
| F5 | H | Telnet fallback in `deploy.sh`, and `tvmon.py`/`tvstats.sh` work only over root telnet. | `deploy.sh`, `tvmon.py` | Fixed: telnet paths removed. |
| F6 | M | Dashboard inserts server data into `innerHTML` and inline `onclick` without escaping: input names, picture-mode values, process names, error messages. Data comes from the set itself, so exploitation needs a crafted app or process name. | `ui.html` | Fixed: values escaped. |
| F7 | M | "SoC Current" (HA `device_class: current`) and the dashboard "Current" row present AVS table constants as live current draw. | `collectStats`, discovery `soc_current` | Phase 3: publish raw AVS parameters separately, remove the dashboard current reading and retire MQTT Discovery `soc_current`. |
| F8 | M | No `RLIMIT_CORE` limit; a crash would drop a 160-290 MB core in the install directory. `tvweb.restarts` grows without bound; the log is unbounded within a run. | `tvwebctl` | Fixed: `ulimit -c 0`, previous log kept, restarts file capped. |
| F9 | M | Reconnect is a fixed 5 s with no backoff; telemetry carries no `expire_after`, so Home Assistant keeps the last value forever after a silent drop. | `MiniMQTT`, discovery | Phase 7. |
| F10 | M | Install path `/var/lib/tvweb` and hook `50-tvweb` collide with an upstream Starfish/Glasshouse install. | `deploy.sh`, `50-tvweb.sh` | Fixed: installs to `/var/lib/marmota-tv`, hook `55-marmota-tv`, port 8090, and the boot hook only stops its own path. File names (`tvweb.js`, `tvwebctl`) are kept for upstream merges. |
| F11 | M | The startup screensaver cleanup unmounts anything mounted over `com.webos.app.screensaver`, which on this set is CleanYourTV's own screen saver. | `clearStagedScreensaver` | Fixed: startup no longer unmounts the screensaver or deletes its staging files. |
| F12 | L | `/api/caps`, `/api/stats`, `/api/privacy` and the rest disclose what is playing, advertising ID and agreements to anyone on the LAN when no token is set. | routes | Mitigated by documenting `host` and token; read-only mode keeps them readable by design. Phase 2 follow-up: optional `tokenForRead`. |
| F13 | L | Settings POST accepts a request without `Origin`; with a required token that is no longer exploitable cross-site. | `/api/settings` | Accepted. |
| F14 | L | Up to 19 cached Luna calls per cold stats collection; dashboard polls every 2 s while open. Children are bounded by caches, but every Luna call is a fork of `luna-send`. | `collectStats` | Phase 3: measure, consider one subscription for power state. |

No command injection was found: every child process uses `execFile` with
fixed binaries, the only shell call is a constant `sync; /sbin/reboot`, and
user input reaches Luna only as JSON argv. Asset serving rejects traversal.

## Plan

1. **Audit and baseline** (this document, black-box test harness).
2. **Security**: F1-F6, F8, F11.
3. **webOS 26**: `isOledScreenVisible` and power-state reconciliation,
   `energySaving`, AVS relabel (F7), install path and port (F10), measured
   CPU/RSS baseline on the set.
4. **CleanYourTV coexistence**: modular `features` block, every feature that
   touches system state off by default, conflict checks in the installer.
5. **APL**: in-process parser for `histo0` (`y0`, 32 bins), unit tests from
   the observed fixtures, stale/empty handling.
6. **Energy model**: configurable profile, disabled by default, explicit
   estimated/calibrated/measured labels.
7. **MQTT/HA**: new sensors, `expire_after`, backoff, availability on suspend.
8. **Dashboard**: Marmota TV identity, Energy Monitoring section.
9. **Tests and docs**: remaining documents from the brief.
10. **Release**: GitHub Actions, packaging, install/rollback scripts.

Phases 3-10 wait for the owner's review of phases 1-2.
