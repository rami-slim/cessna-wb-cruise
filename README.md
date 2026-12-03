# Cessna Weight and Balance and Cruise Power

Weight and balance and cruise power settings for N5996J (Cessna 182P with the Trolltune gross weight increase) and N1538V and N80847 (Cessna 172M). A supplementary planning aid — the Owner's Manual, Pilot's Operating Handbook and supplement remain the authority.

**Open the app:** https://rami-slim.github.io/cessna-wb-cruise/

## Install

- **iPhone or iPad:** open the address in Safari, tap Share, then Add to Home Screen. After the first open it works with no connection.
- **Mac or Windows:** open the address in Chrome or Edge and use the install icon in the address bar, or in Safari on a Mac choose File → Add to Dock.

Phones get the phone layout, iPad in portrait gets a one-column iPad layout, and iPad in landscape and desktop get the two-column layout. People, profiles and the last loading are saved on each device. The app starts with no people or profiles; add them on the People and Profiles screen.

## How it is built

The two layouts are the approved design files, used as is:

| File | Layout |
|---|---|
| `design/Main.dc.html` | Phone (Option A) |
| `design/OptionB-LoadSheet.dc.html` | iPad and desktop (Option B) |

`tools/build.py` copies their markup and calculation code into `app/generated.js` and writes the offline cache list in `sw.js`. `app/runtime.js` draws the markup with [Preact](https://preactjs.com) (MIT license, in `vendor/`). Fonts are IBM Plex (SIL Open Font License, in `fonts/`).

To change the app, update the design files and run:

```
python3 tools/build.py
```

then commit and push. GitHub Pages publishes the `main` branch, and installed copies pick up the new version the next time they open with a connection.
