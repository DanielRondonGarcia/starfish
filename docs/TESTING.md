# Testing Marmota TV

Run the offline regression suite from the repository root:

```sh
bash scripts/test-local.sh
```

The workstation needs Node.js 20 or newer, Bash, and Python 3 (`PYTHON` can select the executable). Python and Bash are not additional runtime dependencies on the TV. The suite installs nothing and does not contact the TV or an external broker. `node --check` checks syntax on the workstation; it does not certify Node 0.12 compatibility.

| Check | Evidence |
|---|---|
| Luminance and power model | Anonymized C5 histogram and synthetic boundary cases; no electrical measurements. |
| HTTP and dashboard | Mocked Luna/procfs inputs and dashboard renderer tests; no visual browser check. |
| MQTT | Loopback broker fixtures for Discovery, expiry, reconnect and shutdown; no real Home Assistant or successful TLS handshake. |
| Installer | Mocked SSH/SCP for port and transfer failures; no actual installation or rollback. |

The separate `scripts/check-entities.py` expects a running TV server and is not part of this suite. Prior hardware observations and the temporary on-device baseline are in [Compatibility](COMPATIBILITY.md).

## Hardware acceptance (explicit authorization required)

- Verify paths, persistence and recovery using only the Marmota namespace. Confirm CleanYourTV retains launcher, inputs, hosts and existing mounts before and after the boot test.
- Check native and HDMI sources in SDR, HDR and Dolby Vision. Record paused video, screen-off audio, saver and standby separately; repeat with known patterns before claiming normalization.
- Check MQTT discovery, unavailability on suspend or loss, reconnect and TLS against the real broker and Home Assistant. Verify that a missing watt sample is not recorded as zero.
- Check the dashboard in desktop and mobile browsers. For any calibrated profile, record external meter readings and held-out errors separately from the estimate.
