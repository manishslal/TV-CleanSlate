# shellcheck shell=bash
# Packages that are never disabled on any TV. Sourced by verify-device.sh (fails if one is off) and
# 05-disable-list.sh (refuses a batch that names one). Usage: . "$(dirname "$0")/protected.sh"
#   is_protected <package>    returns 0 if the package is protected.
#   protected_why <package>   the same, and prints the rule that matched (for messages).
#
# Sources: guides/safety.md rule 4 and AGENTS.md (input, remote, keyboard, Wi-Fi, HDMI and update
# packages), Rule 5 of guides/debloat-android-google-tv.md and guides/debloat-fire-tv.md, and the
# Hisense notes in devices/profiles.json. Keep this list in step with those.
#
# The patterns are substrings, as the guides write them, and some are broad on purpose: `ime` also
# matches names with "time" or "prime" in them. A false match only blocks a disable, which the owner
# can still do by hand after looking; a missed input method or remote service can leave the TV with
# no way to type or control it. Don't narrow a pattern to let a package through: decide that package
# with the owner instead.
#
# The stock Home screen and the setup wizard are not here, although the debloat guides list the
# launcher: 04-disable-stock-launcher.sh disables them on purpose, with its own Wi-Fi check and undo,
# and verify-device.sh must not fail a TV set up that way. 05-disable-list.sh refuses them separately.

# "substring|why", matched against the lower-cased package name.
PROTECTED_PATTERNS=(
  "hotkey|the remote's Home and Input keys"
  "keydispatch|the remote's Home and Input keys"
  "globalkeyoverlay|the remote's Home and Input keys"
  "hdmi|HDMI and CEC input switching"
  "cec|HDMI and CEC input switching"
  "routing|HDMI and CEC input switching"
  "input|inputs and input switching"
  "source|input sources"
  "tv.remote.service|remote pairing"
  "btservice|remote pairing"
  "bluetooth|remote pairing"
  "autopair|remote pairing"
  "controllermanager|remote and controller pairing (Fire OS)"
  "keyboard|the on-screen keyboard"
  "ime|the on-screen keyboard (input methods)"
  "wifi|Wi-Fi"
  "wlan|Wi-Fi"
  "networkstack|networking"
  "update|system updates"
  ".ota|system updates"
  "drm|streaming DRM (HD and 4K)"
  "widevine|streaming DRM (HD and 4K)"
  "securemedia|streaming DRM (HD and 4K)"
  "playready|streaming DRM (HD and 4K)"
  "firebat|Prime Video's engine (Fire OS)"
  "avod|Prime Video (Fire OS)"
  "ssdpservice|casting discovery (Fire OS)"
  "dial|casting (DIAL)"
  "smartsense|Hisense system service (a related set sent the TV to Android Recovery)"
  "aiot|Hisense system service (a related set sent the TV to Android Recovery)"
)
# Exact names, "package|why".
PROTECTED_NAMES=(
  "com.google.android.gms|Play Services"
  "com.google.android.gsf|Play Services"
  "com.android.vending|the Play Store"
  "com.android.shell|this ADB connection"
  "com.google.android.permissioncontroller|permission and role management"
  "com.android.systemui|the system UI"
  "com.amazon.tv.settings|Fire OS Settings"
  "io.manish.home|this project's Home"
)

protected_why() {
  local pkg rule
  pkg=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  for rule in "${PROTECTED_NAMES[@]}"; do
    if [ "$pkg" = "${rule%%|*}" ]; then echo "${rule#*|}: named"; return 0; fi
  done
  for rule in "${PROTECTED_PATTERNS[@]}"; do
    case $pkg in *"${rule%%|*}"*) echo "${rule#*|}: matches *${rule%%|*}*"; return 0 ;; esac
  done
  return 1
}
is_protected() { protected_why "$1" >/dev/null; }
