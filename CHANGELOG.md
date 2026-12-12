# Changelog

## 0.37.0-rc.2 (pre-release)

- Add TruMotion and Super Resolution controls for the active picture profile. Leave Game mode and unreadable settings untouched.
- Add a built-in experimental energy profile and a form for configuring custom profiles.

## 0.37.0-rc.1 (pre-release)

First pre-release of Marmota TV. Not yet installed or accepted on a TV; see [Compatibility](docs/COMPATIBILITY.md) and [Testing](docs/TESTING.md).

- Isolate the webOS service under `/var/lib/marmota-tv`, with a separate boot hook and default port 8090. Startup leaves existing host and screensaver mounts and third-party services alone.
- Default to read-only monitoring, require authorization for controls, and remove Telnet installation fallback.
- Distinguish audio-only screen off from standby and remove the misleading AVS current reading.
- Report signal APL and add opt-in experimental power estimates with explicit profile and calibration labels.
- Discover power, luminance and diagnostics under the existing Home Assistant device. Invalidate stale readings before marking a reconnected bridge online.
- Add live Energy Monitoring to the dashboard without storing history on the TV; one opt-in switch selects a built-in, uncalibrated profile and no coefficients are shown. The profile editor requires the ordinary control access; it does not restart the service on save and is pending independent review.
- Add a single offline regression command and a separate hardware acceptance checklist.
