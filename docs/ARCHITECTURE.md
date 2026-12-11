# Marmota TV architecture

Marmota runs as a small Node.js service on rooted webOS. CleanYourTV remains responsible for launcher, debloat and mount customizations. No cloud service is required.

| Component | Responsibility |
|---|---|
| `server/tvweb.js` | Collects read-only procfs and Luna telemetry, caches results, serves HTTP and bridges MQTT. |
| `server/luminance.js` | Parses the 32 luminance bins and calculates signal APL. |
| `server/power-model.js` | Estimates active power only when enabled and when a validated profile matches fresh telemetry. It does not measure electricity. |
| `server/assets/ui.html` | Serves the local browser dashboard, with no CDN dependencies. |
| `server/tvwebctl`, `server/50-tvweb.sh` | Own process lifecycle and optional webOS Homebrew startup, under the separate Marmota namespace. |

HTTP and MQTT share telemetry collection. The HTTP dashboard is local to the TV service; Home Assistant discovers sensors through an optional broker and owns durable history. Discovery configs are retained, but energy samples are not. Unavailable inputs do not become zero watts.

The default dashboard mode is read-only. Panel and host controls have separate gates; startup does not restore legacy host mounts, remove screensaver mounts, or replay service stops. See [Security](SECURITY.md), [Compatibility](COMPATIBILITY.md), and [Energy model](ENERGY-MODEL.md) for boundaries. [Implementation notes](IMPLEMENTATION.md) retain inherited platform details; [Testing](TESTING.md) separates automated checks from hardware acceptance.
