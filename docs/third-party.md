# Third-party components

The app runs in the browser from plain files with no build step, so every dependency is vendored in the repository: never load code from a CDN, so the app works offline and each version is pinned.

Record each vendored component here with its licence, source and the commit or version used, and check the licence is compatible with GPL-3.0-or-later before adding it.

| Component | Used for | Licence | Version | Added |
| --- | --- | --- | --- | --- |
| [webdfu](https://github.com/devanlai/webdfu) (`vendor/webdfu/dfu.js`, `dfuse.js`) | Writing firmware over WebUSB DFU (roadmap phase 5) | ISC (`vendor/webdfu/LICENSE`), compatible with GPL-3.0-or-later | Commit `56d5d1d961587aca381a1ce97acbc8ff5d807acd`, with one bug fix in `dfuse.js` described in `vendor/webdfu/README.md` | Phase 5, copied unchanged from DaisyFX `tools/link-test/vendor/webdfu/` at v0.4.0-1-g8e30c4b (files identical by SHA-256) |

The webdfu README's last line points to DaisyFX's `dfu-update.js`; in this repository the update logic that uses webdfu is in `src/firmware/`.
