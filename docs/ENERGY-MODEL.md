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
is selected automatically. No power model or watt sensor is enabled by this
phase; any later estimates must be distinguished from an external meter.
