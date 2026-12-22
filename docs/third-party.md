# Third-party components

The app runs in the browser from plain files with no build step, so every dependency is vendored in the repository: never load code from a CDN, so the app works offline and each version is pinned.

Record each vendored component here with its licence, source and the commit or version used, and check the licence is compatible with GPL-3.0-or-later before adding it.

| Component | Used for | Licence | Version | Added |
| --- | --- | --- | --- | --- |
| [webdfu](https://github.com/devanlai/webdfu) (`vendor/webdfu/dfu.js`, `dfuse.js`) | Writing firmware over WebUSB DFU (roadmap phase 5) | ISC (`vendor/webdfu/LICENSE`), compatible with GPL-3.0-or-later | Commit `56d5d1d961587aca381a1ce97acbc8ff5d807acd`, with one bug fix in `dfuse.js` described in `vendor/webdfu/README.md` | Phase 5, copied unchanged from DaisyFX `tools/link-test/vendor/webdfu/` at v0.4.0-1-g8e30c4b (files identical by SHA-256) |

| [Inter](https://github.com/rsms/inter) (`vendor/fonts/inter/`: Regular, SemiBold and Bold `.woff2`) | The page's text, as the web app style standard asks | SIL Open Font License 1.1 (`vendor/fonts/inter/LICENSE.txt`), compatible with GPL-3.0-or-later for use with it | Release v4.1, files from `Inter-4.1.zip` `web/` unchanged (zip SHA-256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`) | Branding, 2026-12-13 |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (`vendor/fonts/jetbrains-mono/`: Regular and Bold `.woff2`) | Values, the log and the pedal's display | SIL Open Font License 1.1 (`vendor/fonts/jetbrains-mono/OFL.txt`) | Release v2.304, files from `JetBrainsMono-2.304.zip` `fonts/webfonts/` unchanged (zip SHA-256 `6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf`) | Branding, 2026-12-13 |

## Perspective Amplification's own files

Not third-party, but copied from other repositories, so their source is recorded here to keep drift visible.

| File | From | Version |
| --- | --- | --- |
| `vendor/pa-style/pa-tokens.css` | [standards](https://github.com/perspective-amplification/standards) `webapp-style/pa-tokens.css`, the web app style standard's tokens, unchanged | Commit `b2493c3aa6a85ae1fbe7ab03aeb62f4c8ad4174e` |
| `icons/mark-on-dark.svg`, `icons/favicon.svg`, `icons/favicon.ico` | The website repository's `assets/logo/`, unchanged | Commit `b43fa6074138408fdaa4256ab8112a72ffea6d75` |
| `library/index.json`, `library/chains/*.json` | [DaisyChains](https://github.com/perspective-amplification/DaisyChains), Perspective Amplification's chain library (the base set): its site as `tools/make_index.py` builds it, copied by `tools/copy-library.js`, which checks each file's SHA-256. The chains are CC BY 4.0, by the authors each names (Perspective Amplification for the base set); see DaisyChains' `chains/LICENSE.md` | Commit `d4d42aa2e121d53dc40e2781f1776601c5ca5c76` |
| `icons/icon-192.png`, `icons/icon-512.png`, `icons/icon-maskable-512.png` | Made by `tools/make-icons.ps1` from `assets/logo/app-icon-1024.png` at that commit | As above |

The website repository states no licence for the brand marks; they are the project's own and are used as the style standard directs (not recoloured or stretched).

The webdfu README's last line points to DaisyFX's `dfu-update.js`; in this repository the update logic that uses webdfu is in `src/firmware/`.
