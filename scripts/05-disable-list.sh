#!/usr/bin/env bash
# Disable one batch of a model's tested list (five packages at most), then check that each is off.
# Usage: 05-disable-list.sh <tv> <list-file>
#   The file uses the devices/<device>/debloat-disable.txt format: one package a line, # comments.
#   onboard.sh splits the model's list into batches of five and runs this for each with YES=1, then
#   verify-device.sh after each batch.
# Refuses the whole batch, before anything changes, if it has more than five packages, any package
# protected.sh guards (input, remote, keyboard, Wi-Fi, update and the rest) or a package that isn't
# installed, and the stock Home or setup wizard (04-disable-stock-launcher.sh's job). Disables with pm disable-user, never uninstall.
# Undo: adb shell pm enable --user 0 <package>, for each line of the batch.
# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"
# shellcheck source=protected.sh
. "$(dirname "$0")/protected.sh"
LIST=${2:?usage: $(basename "$0") <tv-ip[:port]> <list-file>}
[ -r "$LIST" ] || { echo "cannot read $LIST"; exit 2; }
mapfile -t PKGS < <(sed -E 's/[[:space:]]*#.*$//' "$LIST" | awk 'NF{print $1}' | awk '!seen[$0]++')
[ "${#PKGS[@]}" -gt 0 ] || { echo "$LIST has no packages: nothing to do."; exit 0; }
[ "${#PKGS[@]}" -le 5 ] || { echo "Refused: ${#PKGS[@]} packages in one batch, five at most. Nothing changed."; exit 1; }

refuse=0
for p in "${PKGS[@]}"; do
  if why=$(protected_why "$p"); then echo "Refused: $p is protected ($why)."; refuse=1; fi
  case $p in *tvlauncher*|*launcherx*|*tv.launcher*|*setupwraith*|*setupwizard*)
    echo "Refused: $p is the stock Home or setup wizard; 04-disable-stock-launcher.sh handles those."; refuse=1 ;; esac
done
[ "$refuse" = 0 ] || { echo "Nothing changed. Take the protected package out and decide it with the owner."; exit 1; }

need_tv "$1"
INSTALLED=$(A pm list packages | sed 's/^package://')
for p in "${PKGS[@]}"; do
  printf '%s\n' "$INSTALLED" | grep -qFx "$p" || { echo "Refused: $p is not installed on this TV."; refuse=1; }
done
[ "$refuse" = 0 ] || { echo "Nothing changed. Check the list belongs to this model."; exit 1; }

confirm "disable (not uninstall) ${PKGS[*]}. Undo: adb shell pm enable --user 0 <package> for each"
for p in "${PKGS[@]}"; do echo "$p: $(A pm disable-user --user 0 "$p" | tail -1)"; done
DISABLED=$(A pm list packages -d | sed 's/^package://')
failed=""
for p in "${PKGS[@]}"; do printf '%s\n' "$DISABLED" | grep -qFx "$p" || failed="$failed $p"; done
echo "Undo this batch:"
for p in "${PKGS[@]}"; do echo "  adb -s $TV shell pm enable --user 0 $p"; done
if [ -n "$failed" ]; then echo "FAIL: still enabled:$failed"; exit 1; fi
echo "All ${#PKGS[@]} disabled. Check Home, inputs, the remote, Wi-Fi and playback before the next batch."
