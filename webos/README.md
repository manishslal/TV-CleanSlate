# webOS Home

The TV CleanSlate look as a web app for a **rooted** LG TV. Tested on an LG 50UP8000PUA with webOS 6.5.3. See its [device log](../devices/lg-50up8000pua/CHANGELOG.md).

webOS doesn't let apps replace Home, so this runs on [CleanYourTV](https://github.com/Gathin23/cleanyourtv)'s Home takeover. The TV was rooted with [SlopBro](https://github.com/throwaway96/slopbro) and [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel). Follow those projects' own instructions. Rooting is at your own risk.

## Risks and undo

Read this before rooting a TV for it. It records what was done on one LG; it isn't a recommendation to root yours.

- **The root can't be taken back.** It uses an exploit in LG's software. LG may refuse support for a rooted TV, and installing LG's own Developer Mode app on a rooted TV breaks the root.
- **Blocking updates is a trade-off.** The tested TV blocks LG's updates in Homebrew Channel so an update can't remove the root. That also stops LG's security fixes. Turn it off in Homebrew Channel's settings to get updates again.
- **Home itself comes out cleanly:**
  - Switch off CleanYourTV as Home in its app, or run `sh /media/developer/cleanyourtv/undo-home.sh`, to get LG's Home back.
  - Each start-up hook below is one file: `rm /var/lib/webosbrew/init.d/<name>`, then restart the TV. `12-home-svc` also needs `/media/developer/cleanyourtv/home-svc.js` deleted.
  - CleanYourTV's own debloat is undone in its app (Debloat), and the app removes itself fully from there.
- Every step taken on the tested TV, with its undo, is in the [device log](../devices/lg-50up8000pua/CHANGELOG.md).

| File | Purpose |
|---|---|
| `index.src.html` | The app, with placeholders filled at build time |
| `build.py` | Builds `index.html` from the Android app's wallpaper list, icons and topics |
| `bake_frost.py` | Bakes blurred frames, because webOS video can't be read or blurred by a page |
| `home-svc.js`, `12-home-svc` | Local service for volume, network, news, Bing's photo list, power-on target, and holding LG's own screensaver off while Home's is on |
| `phone-svc.js` | The phone page's side of the helper, loaded by `home-svc.js`: listens on port 8791 for phones on the home network |
| `phone.src.html` | The phone page; `build.py` copies it to `phone.html` |
| `vendor/qrcode.js` | QR code encoder (qrcode-generator 1.4.4, MIT), inlined into `index.html` by `build.py` |
| `test/` | Tests for the helper and phone page: `node --test webos/test/*.test.js` |
| `16-lg-us-ads` | Blocks LG's US ad and telemetry hosts |
| `17-lg-slim` | Stops services this TV doesn't need |
| `20-home-on-power` | Opens Home on reboot and wake |

## Build

```bash
python3 webos/bake_frost.py   # writes frost/ and frost.json; needs ffmpeg and Pillow
python3 webos/build.py        # needs Pillow and your own logos in logos/dark/
```

`build.py` also copies the interface sounds (`ui_*.wav`, made by `tools/make-sounds.py`) next to `index.html`; deploy them with it. `index.html`, `frost/`, `frost.json`, `logo/` and the sounds are generated and not committed. Deployment steps and how to undo them are in the device log.

The daily pictures (Bing, NASA Earth Observatory, Wikimedia, Google Earth View) are fetched by the page. Bing's list does not allow web pages, so on LG the page asks `home-svc.js` (`/bing`); deploy the updated `home-svc.js` along with the page.

## Phone page

Personalize > **Set up from your phone** shows a QR code. A phone on the same home network opens it to pick the wallpaper source, send photos (**My Photos**), set the screensaver and search for a city. Changes reach Home in a few seconds while it is open, or the next time it opens.

- `home-svc.js` loads `phone-svc.js` and listens on `0.0.0.0:8791` as well as `127.0.0.1:8766`. If `phone-svc.js` is missing or broken, the helper runs as before and the row says "Phone page unavailable".
- Every phone address starts with a random 8-character token, kept in `/media/developer/cleanyourtv/phone-token` (mode 600). Anything else, and any address outside the private ranges, gets an empty 404. After 20 wrong tokens in a minute, an address is ignored for 10 minutes.
- Photos are JPEGs in `/media/developer/cleanyourtv/phone-photos/` (mode 700): at most 50 photos, 300 MB, 8 MB each, and only while 1 GB stays free.
- What the phone asked for waits in `/media/developer/cleanyourtv/phone-inbox.json` (mode 600) until Home applies it. Each setting there carries the change number it last changed at, so Home applies only what the phone changed since Home last looked, and a later change made with the remote stays.
- **Tile Pictures:** the phone lists the apps Home shows; Choose crops a PNG, JPEG or WebP to the tile's 16:9 on the phone and sends it, and Home shows it within a few seconds. Remove brings back the usual logo. Pictures are in `/media/developer/cleanyourtv/tile-pictures/` (mode 700), one file per app named by a hash of its id, listed in `/media/developer/cleanyourtv/tile-pictures/index.json`: at most 100 pictures, 2 MB each, and only while 1 GB stays free. An app id must be one Home reported.
- The phone's change and delete requests must be sent as `application/json` (pictures as `image/png`, `image/jpeg` or `image/webp`), so a page open in another site, such as one in the TV's own browser, can't send them.
- **Home key:** at every start the helper writes a new random key to `/media/developer/cleanyourtv/app/home-key.js` (mode 644). The loopback routes on `127.0.0.1:8766` (`/phone/info`, `/phone/inbox`, `/phone/report`, `/phone/photos`, `/phone/photo/<id>`, `/phone/tiles`, `/phone/tile/<app>`) need it, and refuse any request from an `http(s)` page whatever key it sends. Only the Home app, a `file://` page in `app/`, can read the key, so a page in the TV's browser can no longer read the token or the photos. Check over SSH: `curl -s -o /dev/null -w '%{http_code}' -H 'Origin: http://example.com' "http://127.0.0.1:8766/phone/info?k=x"` prints `403`.
- Deploy `phone-svc.js` next to `home-svc.js` and `phone.html` into `app/` with `index.html`, then restart the helper.
- **New address (reset the token):** `rm /media/developer/cleanyourtv/phone-token`, then restart the helper; old QR codes stop working.
- **Undo tile pictures only:** `rm -r /media/developer/cleanyourtv/tile-pictures`; every tile shows its usual logo again.
- **Undo:** delete `phone-svc.js`, `phone-token`, `phone-photos/`, `phone-inbox.json` and `app/phone.html` from `/media/developer/cleanyourtv/`, and `/media/developer/cleanyourtv/tile-pictures/` and `/media/developer/cleanyourtv/app/home-key.js`, then restart the helper. Port 8791 closes and the row says "Phone page unavailable"; put back the earlier `home-svc.js` and `index.html` to remove the row too.

Restart the helper with `pkill -f "[h]ome-svc.js"; sh /var/lib/webosbrew/init.d/12-home-svc`.
