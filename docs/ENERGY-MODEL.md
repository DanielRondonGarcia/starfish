# Signal APL and energy estimation

`/api/stats` and MQTT telemetry include `video_luminance` with the 32
`bins`, raw `aplPct`, and `sampledAtMs` (Unix time in milliseconds). The
value is null when disabled with `features.videoLuminance: false`, the
histogram is unreadable or malformed, or `tvpower` is not reporting `Active`.
The runtime reads `y0` from `/proc/lg/pe/histo0` directly and caches samples for
five seconds. Identical samples remain valid: paused video or a static scene
can look identical from one read to the next. Conversely, a valid histogram
alone does not prove the video pipeline is currently updating.

## Calculation

For bin `i` (0–31) and count `n[i]`, raw signal APL is
`100 × Σ((i + 0.5) × n[i]) / (32 × Σ(n[i]))`. The midpoint convention
puts the first and last single-bin samples at 1.5625% and 98.4375%.
The supplied fixture yields 56.31%. A second read-only capture from the C5
had 172800 counts and yields 36.89%; `hdr-hist0` had only its header.

## Interpretation

This percentage describes the observed video code distribution, not OLED
light output or watts. SDR limited- versus full-range remapping cannot be
inferred from one white frame; compare known black and white patterns at both
range settings before adopting a normalization. HDMI and native playback,
paused video, blank or UI-only screens, HDR and Dolby Vision remain to be
compared under controlled inputs. No HDR-specific histogram or normalization
is selected automatically.

## Experimental power estimate

The HTTP `/api/stats` field `energy_estimate` is `null` by default. It is
also `null` without an exact matching profile, a known active and visible
panel, complete picture inputs, or a recent signal APL sample. This is
not an electrical measurement. No estimate is made for standby, screen-off
audio or the screen saver. The estimator reads the existing `tvpower`
result and APL telemetry; it does not poll for another visibility reading.

The dashboard's **System → Energy Monitoring** group uses the existing stats
refresh. It shows power state, raw signal APL, and a 32-bin histogram (dark to
bright, with bar heights relative to the busiest bin). A fresh estimate adds
modeled watts, the active profile, normalized APL, and its experimental or
declared external-meter calibration label. Missing, stale, or failed readings
are cleared rather than shown as zero. The dashboard keeps no energy history;
Home Assistant can integrate the estimated watts as described below. To
activate the estimate, keep signal APL telemetry enabled and configure a
matching profile.

### Dashboard and file configuration

In **System → Energy Monitoring → Energy model settings**, each profile is
a row of labelled fields; no JSON is typed in the dashboard. **Add profile for
the current picture mode** creates a row for the picture mode, dynamic range
and energy saving the TV reports at that moment, using uncalibrated starting
values (55 W base, up to 100 W more, exponent 1). If a profile already covers
that combination, the existing row is highlighted instead. A dynamic range the
dashboard does not recognise cannot be added automatically. Rows are edited or
removed individually; the API accepts the same structure shown under
`profiles` below. **Enable experimental power estimate** is an explicit
opt-in; profiles can be saved while it is off.
**Save for next restart** updates only `energy` in the existing server config.
It does not restart the server or change live estimates. Saved settings that
differ from startup settings are marked as pending restart. Signal APL
telemetry must remain enabled; its switch and update intervals are not part
of this editor.

`GET /api/energy-settings` returns only the projected `energy` section,
`writable`, and `pendingRestart` (plus `ok`). It follows the dashboard's API
access rules. `POST /api/energy-settings` takes the `energy` object itself:
a boolean `enabled` and a `profiles` array. Saving requires `allowControl`
and a valid configured token; `allowAdmin` is not needed, because estimating
watts changes no TV hardware state. Requests must be JSON (at most
16 KiB), with a same-origin `Origin` if one is sent. Unrecognized fields
are not returned or saved. A missing, unreadable, or invalid configuration
must be repaired outside the editor before it can be saved.

The `energy` section can also be set directly in the server's JSON config
(for example, the file passed to `node server/tvweb.js --config /path/to/config.json`).
File changes likewise take effect on restart.

Illustrative coefficients only, not calibrated for any TV and not shipped
as an active profile:

```json
{
  "energy": {
    "enabled": true,
    "profiles": [
      {
        "mode": "cinema",
        "dynamicRange": "sdr",
        "energySaving": "off",
        "baseW": 20,
        "gainW": 80,
        "gamma": 2,
        "aplMinPct": 0,
        "aplMaxPct": 100,
        "calibration": "experimental"
      }
    ]
  }
}
```

Opt-in requires the JSON boolean `true` and 1–16 profiles; a disabled
configuration can retain up to 16 valid profiles or use an empty array.
Each profile must specify a unique, case-sensitive tuple of raw webOS picture mode,
dynamic range (`sdr`, `hdr` or `dolbyHdr`), and energy-saving value. Mode
and saving tokens use 1–64 ASCII letters, digits, underscores or hyphens.
There are no wildcard profiles or inferred defaults. Invalid or duplicate
profiles disable estimation. `baseW` must be positive, `gainW` nonnegative,
their sum at most 1000 W, and `gamma` in [0.1, 5]. Endpoints are required
numbers satisfying `0 <= aplMinPct < aplMaxPct <= 100`.

The model is `baseW + gainW × normalizedApl^gamma × (backlight / 100)`.
Backlight is the reported configured OLED brightness setting (0–100), not
measured light. APL is the raw 32-bin signal histogram average in percent.
`normalizedApl` is `(aplPct - aplMinPct) / (aplMaxPct - aplMinPct)` clamped
to [0, 1]. The full domain uses 0 and 100; a fitted limited domain states
its endpoints explicitly. Values outside a limited domain are clipped,
not evidence that the fit extrapolates.

The result contains `kind: "experimental_power_estimate"`, `watts`,
`normalizedApl`, the matching `profile` tuple, and the APL sample's Unix
timestamp in milliseconds (`sampledAtMs`). The APL sample must be less than
five seconds old; the timestamp does not indicate when the picture settings
were read or any electrical sample was taken. `calibration` is
`"experimental"` unless the profile explicitly sets `"external-meter"`;
the result then says `"declared_external_meter"`. The service cannot
verify the declaration and never reports meter readings.

### Home Assistant via MQTT

MQTT Discovery adds **Signal APL** (%) to the existing TV device while
`features.videoLuminance` is enabled. **Normalized APL** (%) and **Estimated
Power** (W) also require a valid opt-in `energy` configuration. Restarting
with estimation off or invalid removes the two model entities; disabling
signal collection removes all three. Missing samples or a nonmatching
picture profile make the affected sensors unavailable without removing them.

The bridge sends non-retained JSON to `<topicPrefix>/energy` at the existing
`mqtt.telemetryIntervalMs` cadence, using the same collection as ordinary
telemetry. The `/telemetry` payload is unchanged. Energy values must be
less than five seconds old at publication. Unavailable fields are `null`,
not zero. Each sensor requires both an online bridge and a numeric sample;
Home Assistant also expires the value after the interval rounded up to
seconds plus five seconds (using the supported 1–600 second range).
Estimated Power exposes the profile, calibration and sample timestamp as
attributes; declared external-meter calibration is still an estimate.

For an experimental kWh history, a Home Assistant **Integral** helper can
use **Estimated Power** as its source, with the `k` metric prefix and an
hours time unit. The helper integrates modeled watts, not measured draw.
Missing samples and MQTT outages are gaps in observation, not periods of
zero consumption.

### External meter calibration

A plug-in wattmeter measuring the TV alone can supply reference readings.
For a single picture mode, range and energy-saving setting, record
time-aligned meter watts, signal APL and configured brightness across
several APL levels and brightness settings. Keep the input path, audio
load, and ambient conditions stable; leave the TV's protections enabled
and avoid prolonged static bright patterns. Use brief, repeatable test
windows that account for meter averaging. Fit the base, gain and exponent
to part of those observations, then check residuals on separate content.
Record the TV, firmware, input, fit domain and held-out errors alongside
the coefficients. A dark active test is not standby or screen-off draw.
SDR, HDR and Dolby Vision, or different saving settings, require separate
fits rather than reuse of a nearby profile.

This empirical formula is not physically validated. Signal APL discards
colour and spatial information. HDR tone mapping, automatic brightness
limiting (ABL), logo dimming, ambient-light adjustments, thermal state,
audio and system tasks can change draw at the same modeled inputs. There
is no established quantitative ABL input for a correction here, and the
APL timestamp cannot establish when the underlying frame reached the
panel. The model is not suitable for billing, accurate cumulative energy,
or inferring consumption in an untested mode.
