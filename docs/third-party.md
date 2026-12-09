# Third-party components

The app has no runtime dependencies yet. It runs in the browser from plain files with no build step, so every dependency is vendored in the repository: never load code from a CDN, so the app works offline and each version is pinned.

Record each vendored component here with its licence, source and the commit or version used, and check the licence is compatible with GPL-3.0-or-later before adding it.

| Component | Used for | Licence | Version | Added |
| --- | --- | --- | --- | --- |
| None | | | | |

## Planned

| Component | Used for | Licence | Notes |
| --- | --- | --- | --- |
| [webdfu](https://github.com/devanlai/webdfu) (`dfu.js`, `dfuse.js`) | Writing firmware over WebUSB (roadmap phase 5) | ISC | Copy from DaisyFX `tools/link-test/vendor/webdfu/`, which pins commit `56d5d1d961587aca381a1ce97acbc8ff5d807acd` and carries one bug fix described in its README. Keep that README and the licence file with it. |
