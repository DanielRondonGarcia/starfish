# LG OLED C5 / webOS 26 compatibility

| Capability | Evidence | Runtime policy |
|---|---|---|
| Runtime | `/usr/bin/node` v20.12.2 reports `process.arch: arm` on the aarch64 kernel, SDK 11.2.0 | The 32-bit Node build ran the HTTP API on firmware 43.22.04. ES5 syntax is checked locally; execution on Node 0.12 is not verified. |
| Audio-only (`Screen Off`) | Owner confirmed the TV was running with the panel blanked. Luna reported both `Screen Off` and `isOledScreenVisible: {"status":true}`. | Report system on and screen off. The visibility response is not a substitute for a known power state. |
| Missing or unrecognized power state | Local HTTP fixture for a failed Luna reply | Report unknown system and screen state. MQTT does not publish a new switch state on unknown; expiry of a previously retained state remains pending. |
| AVS | CPU 71 mA and core 177 mA fields stayed unchanged under varying CPU load. | Expose only labeled parameters in `avs`. Do not sum them or use them for energy estimates. |
| Picture settings | `com.webos.service.settings` and `com.webos.settingsservice` both answered `getSystemSettings` on the set; `energySaving: "auto"` was present | The primary service is read first; `com.webos.settingsservice` is queried only when the primary reply carries no settings, and a reply with `returnValue: false` is not trusted. Covered by a local fixture, not yet exercised on the TV. |
| Panel usage | `panelcontroller/getPanelUsageTime` advanced 9296 → 9303 over about 64 minutes, then 9303 → 9305 over exactly 1500 s of uptime (6115 → 7615 s) | Both observations support the existing ten-minute conversion on this set (9305 ≈ 1551 h); the samples do not establish which screen states count toward usage. The raw value is reported as `oled.panel_usage_raw`. |

## CleanYourTV coexistence

Read-only SSH inventory found CleanYourTV's boot hooks, a tmpfs mount at
`/etc/hosts`, and no Marmota or Starfish install directories. No listener was
observed on TCP 8090. The installer has a local simulated-transport preflight
suite (`bash tests/deploy-preflight.test.sh`). The boot-hook and launcher
coexistence have not been exercised by installing on the set.

## On-device resource baseline

The server from `b3da5b4` ran from stdin on `127.0.0.1:18090`, without a
persistent install, dashboard assets, MQTT, controls or heartbeat writes. Server
source SHA-256: `dd831368c9a28c179e8786e139b142aaf4ba5c94da45008f3f9c1423b95df0cd`.

| Window | Requests | Average Node CPU (% of one core) | End RSS (MiB) | Sampled peak RSS (MiB) |
|---|---:|---:|---:|---:|
| 12 s without requests | 0 | 0.623 | 19.42 | 21.04 |
| 23 s polling | 10 × `/api/stats` | 1.548 | 24.29 | 24.29 |

The run reported `Active`, OLED detected, picture settings available and
panel usage counter 9303. CPU excludes `luna-send` children and does not
compare against upstream Starfish. This run did not exercise the dashboard,
MQTT, the alternate picture settings service, the installer, or long-running
behavior. Local HTTP regression suite: `node tests/http.test.js`.
