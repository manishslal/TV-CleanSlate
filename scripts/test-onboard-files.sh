#!/usr/bin/env bash
# Offline tests for protected.sh, 05-disable-list.sh and adb-closed.py. Nothing here talks to a TV:
# a stand-in adb on PATH keeps the package state in a temp folder.
# Usage: bash scripts/test-onboard-files.sh   (exits with the number of failed tests)
cd "$(dirname "$0")/.." || exit 1
fails=0
ok() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; fails=$((fails + 1)); }

T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/state"
# Stand-in adb. Knows connect, get-state and the pm commands the scripts use. State: one file per
# installed package under $FAKE_STATE/pkgs, with "disabled" in it once disabled. Every shell command
# is logged to $FAKE_STATE/log so a test can prove nothing was changed.
cat >"$T/bin/adb" <<'FAKE'
#!/usr/bin/env bash
S=$FAKE_STATE
case $1 in connect) echo "connected to $2"; exit 0 ;; -s) shift 2 ;; esac
case $1 in get-state) echo device; exit 0 ;; shell) shift ;; *) exit 1 ;; esac
echo "$*" >>"$S/log"
set -- $*
[ "$1 $2" = "pm list" ] || [ "$1 $2" = "pm disable-user" ] || { echo "unknown: $*"; exit 1; }
if [ "$2" = list ]; then
  shift 3; want=all
  case ${1:-} in -d) want=d; shift ;; -e) want=e; shift ;; esac
  for f in "$S"/pkgs/*; do
    [ -e "$f" ] || continue; p=$(basename "$f"); st=$(cat "$f")
    [ -n "${1:-}" ] && case $p in *"$1"*) ;; *) continue ;; esac
    [ "$want" = d ] && [ "$st" != disabled ] && continue
    [ "$want" = e ] && [ "$st" = disabled ] && continue
    printf 'package:%s\r\n' "$p"
  done
  exit 0
fi
p=${!#}
if [ -e "$S/pkgs/$p" ] && [ ! -e "$S/refuse-$p" ]; then echo disabled >"$S/pkgs/$p"; printf 'Package %s new state: disabled-user\r\n' "$p"
else printf 'Error: refused %s\r\n' "$p"; fi
FAKE
chmod +x "$T/bin/adb"
export PATH="$T/bin:$PATH" FAKE_STATE="$T/state"
reset_tv() { rm -rf "$T/state"; mkdir -p "$T/state/pkgs"; : >"$T/state/log"; for p in "$@"; do echo enabled >"$T/state/pkgs/$p"; done; }
expect() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$4"; fi; }
changed() { grep -c 'disable-user' "$T/state/log"; }

# ---- protected.sh --------------------------------------------------------------------------------
# shellcheck source=protected.sh
. scripts/protected.sh
for p in com.mediatek.android.tv.globalkeyoverlay com.android.tv.settings.hdmi com.google.android.tv.remote.service \
  com.android.bluetooth com.google.android.inputmethod.latin com.amazon.tv.ime com.android.wifi.resources \
  com.nvidia.ota com.google.android.gms com.android.vending \
  com.android.shell com.android.systemui com.amazon.firebat com.hisense.tv.smartsense com.vt.tv.input \
  com.amazon.device.controllermanager com.amazon.tv.settings com.widevine.alpha io.manish.home; do
  if why=$(protected_why "$p"); then ok "protected: $p ($why)"; else bad "not protected: $p"; fi
done
# The stock Home and setup wizard are 04-disable-stock-launcher.sh's to disable, so verify-device.sh
# must not fail a TV where they are off.
for p in com.amazon.tv.website_launcher com.amazon.connectivitydiag com.netflix.ninja com.example.weather \
  com.google.android.apps.tv.launcherx com.google.android.tvlauncher com.google.android.tungsten.setupwraith; do
  if why=$(protected_why "$p"); then bad "wrongly protected: $p ($why)"; else ok "not protected: $p"; fi
done
# Every model's tested list must still pass, or onboard.sh would refuse its own batches.
for f in devices/*/debloat-disable.txt; do
  hits=""
  while read -r p; do
    if why=$(protected_why "$p"); then hits="$hits $p ($why)"; fi
  done < <(sed -E 's/[[:space:]]*#.*$//' "$f" | awk 'NF{print $1}')
  if [ -z "$hits" ]; then ok "nothing protected in $f"; else bad "$f has protected packages:$hits"; fi
done

# ---- 05-disable-list.sh --------------------------------------------------------------------------
D=scripts/05-disable-list.sh
printf 'com.example.ads   # an ad app\n\ncom.example.games\n' >"$T/ok.txt"
reset_tv com.example.ads com.example.games com.android.bluetooth
if YES=1 bash "$D" tv:5555 "$T/ok.txt" >"$T/out" 2>&1 && [ "$(cat "$T/state/pkgs/com.example.ads")" = disabled ] \
  && [ "$(cat "$T/state/pkgs/com.example.games")" = disabled ] && grep -q 'pm enable' "$T/out"; then
  ok "a clean batch is disabled and the undo is printed"
else bad "clean batch: $(cat "$T/out")"; fi

# The key safety test: one protected package in the batch, and nothing at all is disabled.
printf 'com.example.ads\ncom.android.bluetooth\n' >"$T/prot.txt"
reset_tv com.example.ads com.android.bluetooth
if YES=1 bash "$D" tv:5555 "$T/prot.txt" >"$T/out" 2>&1; then bad "a batch with a protected package was accepted"
elif [ "$(changed)" != 0 ]; then bad "a batch with a protected package still changed the TV"
elif ! grep -q 'com.android.bluetooth' "$T/out" || ! grep -q 'bluetooth' "$T/out"; then bad "the refusal does not name the package and pattern: $(cat "$T/out")"
else ok "a batch with a protected package changes nothing and names it"; fi

printf 'com.example.ads\ncom.google.android.apps.tv.launcherx\n' >"$T/home.txt"
reset_tv com.example.ads com.google.android.apps.tv.launcherx
if YES=1 bash "$D" tv:5555 "$T/home.txt" >"$T/out" 2>&1 || [ "$(changed)" != 0 ]; then bad "a batch with the stock Home was not refused before any change"
elif grep -q '04-disable-stock-launcher' "$T/out"; then ok "the stock Home is refused and pointed to 04-disable-stock-launcher.sh"
else bad "stock Home refusal unclear: $(cat "$T/out")"; fi

printf 'com.a.one\ncom.a.two\ncom.a.three\ncom.a.four\ncom.a.five\ncom.a.six\n' >"$T/six.txt"
reset_tv com.a.one com.a.two com.a.three com.a.four com.a.five com.a.six
if YES=1 bash "$D" tv:5555 "$T/six.txt" >"$T/out" 2>&1 || [ "$(changed)" != 0 ]; then bad "six packages were not refused before any change"
else ok "more than five packages are refused before any change"; fi

printf 'com.example.ads\ncom.example.missing\n' >"$T/miss.txt"
reset_tv com.example.ads
if YES=1 bash "$D" tv:5555 "$T/miss.txt" >"$T/out" 2>&1 || [ "$(changed)" != 0 ]; then bad "a package that is not installed was not refused before any change"
else ok "a package that is not installed is refused before any change"; fi

reset_tv com.example.ads com.example.games; touch "$T/state/refuse-com.example.games"
if YES=1 bash "$D" tv:5555 "$T/ok.txt" >"$T/out" 2>&1; then bad "a package the TV would not disable was reported as fine"
elif grep -q 'com.example.games' "$T/out"; then ok "a package that stays enabled fails the batch and is named"
else bad "failed disable not named: $(cat "$T/out")"; fi

reset_tv com.example.ads com.example.games
if bash "$D" tv:5555 "$T/ok.txt" </dev/null >"$T/out" 2>&1 || [ "$(changed)" != 0 ]; then bad "without YES=1 or a terminal it still changed the TV"
else ok "without YES=1 or a terminal it asks and changes nothing"; fi

# ---- adb-closed.py -------------------------------------------------------------------------------
C=scripts/adb-closed.py
read -r OPEN_PORT < <(python3 -I -c '
import socket, sys, time
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(5)
print(s.getsockname()[1], flush=True); sys.stdout.close(); time.sleep(20)' &)
python3 -I "$C" 127.0.0.1 "$OPEN_PORT" >/dev/null; r=$?
expect "$r" 1 "an open port exits 1" "an open port exited $r"
CLOSED_PORT=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
python3 -I "$C" 127.0.0.1 "$CLOSED_PORT" >/dev/null; r=$?
expect "$r" 0 "a refused connection exits 0" "a refused connection exited $r"
python3 -I "$C" no-such-tv.invalid 5555 >/dev/null; r=$?   # .invalid never resolves
expect "$r" 2 "an address that does not answer exits 2 (proves nothing)" "no answer exited $r"
# A timeout must also count as "could not check", never as closed.
python3 -I -c "import socket, sys; sys.path.insert(0, 'scripts'); m = __import__('importlib').import_module('adb-closed'); socket.create_connection = lambda *a, **k: (_ for _ in ()).throw(TimeoutError()); sys.exit(m.check('tv', 5555))"; r=$?
expect "$r" 2 "a timeout exits 2" "a timeout exited $r"
python3 -I "$C" 127.0.0.1 notaport >/dev/null 2>&1; r=$?
expect "$r" 2 "a bad port exits 2" "a bad port exited $r"

echo "$fails test(s) failed."
exit "$fails"
