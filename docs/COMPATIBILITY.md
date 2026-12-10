# LG OLED C5 / webOS 26 compatibility

| Capability | Evidence | Runtime policy |
|---|---|---|
| Runtime | `/usr/bin/node` v20.12.2 on aarch64, SDK 11.2.0 | ES5 syntax is checked locally; execution on Node 0.12 is not verified. |
| Audio-only (`Screen Off`) | Owner confirmed the TV was running with the panel blanked. Luna reported both `Screen Off` and `isOledScreenVisible: {"status":true}`. | Report system on and screen off. The visibility response is not a substitute for a known power state. |
| Missing or unrecognized power state | Local HTTP fixture for a failed Luna reply | Report unknown system and screen state. MQTT does not publish a new switch state on unknown; expiry of a previously retained state remains pending. |
| AVS | CPU 71 mA and core 177 mA fields stayed unchanged under varying CPU load. | Expose only labeled parameters in `avs`. Do not sum them or use them for energy estimates. |
| Picture settings | `com.webos.service.settings` and `com.webos.settingsservice` both answered `getSystemSettings` on the set; `energySaving: "auto"` was present | The primary service is read first; `com.webos.settingsservice` is queried only when the primary reply carries no settings, and a reply with `returnValue: false` is not trusted. Covered by a local fixture, not yet exercised on the TV. |
| Panel usage | Raw counter from `panelcontroller/getPanelUsageTime`; unit unverified | No new conversion to hours is validated for this model. |

The server changes have not run on the target TV. Picture-service fallback,
visibility semantics across states, CPU/RSS measurement and separate Marmota
installation paths remain pending. No changes to the TV are required to run
`node tests/http.test.js` on a workstation.
