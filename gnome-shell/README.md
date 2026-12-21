# VLIQ for GNOME Shell 50

VLIQ keeps the native Ubuntu/GNOME desktop UI and replaces supported Shell surface materials with Liquid Glass.


## Active runtime

    vliq@wonderer.tech/
      runtime.js
      liquidGlassDock.js
      popupGlass.js
      notificationGlass.js
      runtime.css
      vendor/liquid-glass/

PopupGlassManager is the canonical path for standard GNOME PopupMenu surfaces. It inserts the material inside BoxPointer.bin under the original menu.box, so GNOME continues to own layout and animation.

Notifications retain the validated wallpaper-only material implementation.

The vendored renderer remains the production rendering engine.

## Install / update

From the repository root:

    git pull --ff-only origin main
    bash gnome-shell/install.sh

VLIQ targets GNOME Shell 50.

For a fresh bootstrap/schema install, follow the installer's unsafe-mode prompt if shown. Ordinary runtime revisions use the hot-swap path.

## Logs

    journalctl -f -o cat /usr/bin/gnome-shell | grep -i -E 'vliq|liquid glass|liquidglass'

Expected popup adapter startup log:

    [VLIQ][PopupGlass] global PopupMenu adapter active

When a popup is first converted:

    [VLIQ][PopupGlass] attached ...

## Preferences

    gnome-extensions prefs vliq@wonderer.tech

The main VLIQ page contains only the shared system-glass profile. Advanced renderer controls come from the vendored Liquid Glass preference pages.

## Architecture

See:

    ../docs/ARCHITECTURE.md
