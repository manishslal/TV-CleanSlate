# Review of earlier debloat results

Decision: pending Manish.

`devices/profiles.json` keeps the debloat off, or in `review` mode, for the TCL, Hisense, onn and SHIELD profiles until this review is decided. `scripts/onboard.sh` stops after verifying on those profiles and debloats nothing. This page only gathers what the repository already records about each one. It draws no conclusions: the owner decides each model, then the model gets its own tested `devices/<device>/debloat-disable.txt`.

The approach under review is the disable-only debloat with state recorded before any change, credited to CleanYourTV in `CREDITS.md`.

## What the repository records

| Device | What was done | What the log says | Where |
|---|---|---|---|
| TCL C02_4K_US (Android TV 9) | Packages disabled with `pm disable-user`, and two removed for user 0 because TCL's `com.tcl.appstatecontroller` re-enabled them at boot | 15 disabled after a second reboot, Home in front | `devices/tcl-c02-4k-us/CHANGELOG.md` |
| Hisense SmartTV 4K (Android TV 12) | One debloat batch, rolled back | Disables and uninstalls did not survive a reboot, and the batch broke input switching. A related set sent the TV to Android Recovery | `devices/hisense-smarttv-4k/CHANGELOG.md` |
| onn 4K Plus (Google TV, Android 14) | Home installed with Home Guard | Nothing disabled or uninstalled | `devices/onn-4k-plus/CHANGELOG.md` |
| onn 4K Streaming Box (Google TV, Android 14) | Stock launcher and setup wizard disabled so Home is the real default | Reboot verified. The log also covers an earlier switch through another app that was undone | `devices/onn-4k-streaming-box/CHANGELOG.md` |
| NVIDIA SHIELD 2019 tube (Android TV 11) | Home installed | Four packages were already disabled before any change. Android keeps resolving Home to the stock launcher | `devices/nvidia-shield-tube/CHANGELOG.md` |

## What each decision needs

For each model, the owner decides one of these:

- **Debloat with a list:** write `devices/<device>/debloat-disable.txt` from that model's own log, never copied from another model, and set the profile's `debloat.mode` to `list`. `scripts/05-disable-list.sh` then runs it five at a time and refuses anything in `scripts/protected.sh`.
- **No debloat:** set `debloat.mode` to `none` with the reason, as Hisense has now.
- **Keep reviewing:** leave it in `review`.

Rules for every option: `guides/safety.md`, `guides/debloat-android-google-tv.md` and `AGENTS.md`.
