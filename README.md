# DaisyControl

A browser app for controlling Daisy Seed guitar effects pedals over USB: show and select the current effect, edit its parameters, manage and back up its sounds, update the firmware, and build configurations and effect chains, by drag and drop or the keyboard. It is the control half of the Perspective Amplification Daisy platform.

**Status:** in use, on the owner's two pedals, from a Windows computer and an Android tablet. The page connects to a pedal (or a built-in demo pedal) and shows its firmware and log; shows and edits the current effect, including how a chain is built and its free inner parameters; plays, saves, organises and backs up the pedal's sounds; changes its settings; downloads and uploads its configuration; and updates the pedal's firmware from the DaisyFX releases, or switches it between the stereo and amp builds. Its configuration editor builds and changes configurations and chains: chains added, copied, reordered and deleted; a chain's blocks and effects arranged by drag and drop or the keyboard; its controls, mappings, fixed and starting values in forms, with a live description and an estimate of what the pedal needs; saved as JSON or `.bin`, or uploaded. What has been checked on a pedal, and what has not, is in the [roadmap](roadmap.md); the checks themselves are in [hardware-check.md](docs/hardware-check.md).

| | |
| --- | --- |
| Runs in | Chrome or Edge on Windows, and Chrome on [Android tablets](#on-an-android-tablet). Apple devices are not supported: their browsers have neither Web Serial nor WebUSB. |
| Talks to | Daisy firmware that speaks the DaisyFX control protocol, over USB serial (Web Serial on a computer, WebUSB on Android); firmware update over WebUSB, which on Windows needs the WinUSB driver (see the app's Firmware section, on the Settings and firmware tab) |
| Hosted at | https://perspective-amplification.github.io/DaisyControl/ (GitHub Pages, published from release tags) |
| Licence | GPL-3.0-or-later (see [LICENSE](LICENSE)) |
| Standard | [software-repo-standard](https://github.com/perspective-amplification/standards/blob/main/software-repo-standard.md) |

## Companion projects

| Project | Contents | Tested with this repository |
|---------|----------|-----------------------------|
| [DaisyFX](https://github.com/perspective-amplification/DaisyFX) | Pedal firmware, and the [control protocol](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md) this app follows | The published app works with protocol version 20 only (DaisyFX v1.4.0 and v1.5.0), the app here with version 21 only (the next DaisyFX release); a pedal on another version can still be connected to and updated. |
| [DaisyPlatform](https://github.com/perspective-amplification/DaisyPlatform) | Controller board hardware (CERN-OHL-S-2.0) | R1 and R2 boards, both with DaisyControl v1.13.0 and DaisyFX v1.5.0. |

## On an Android tablet

The published app does everything on a tablet that it does on a computer, firmware update included.

1. Join the tablet and the pedal with a USB cable that carries data, not a charge-only one. A Daisy Seed 3 has a USB-C socket, so a USB-C to USB-C cable reaches it; an original Seed is micro USB and needs an OTG adapter.
2. Open https://perspective-amplification.github.io/DaisyControl/ in Chrome and press Connect on the Pedal tab, then choose the pedal and allow Chrome to use it.

- **If Chrome lists no pedal:** on the Log tab, Browser support should say "Connects to the pedal with: WebUSB". If it says Web Serial, set Connect with, just below, to WebUSB, or turn off Desktop site in Chrome's menu.
- **Firmware update** needs no driver on Android. Chrome may ask for the pedal again, as "DFU in FS Mode", while it is in update mode.
- **A copy served from a computer does not work on the tablet** for a pedal: `localhost` there is the tablet itself, and any other plain `http` address is not a secure page. Use the published app.

## Building and running

There is no build step: the app is plain HTML, CSS and JavaScript modules. The browser only allows USB and serial access from a secure page, so serve it locally from the repository root:

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Then open http://localhost:8000/ in Chrome or Edge. Stop the server with Ctrl+C, and reload with Ctrl+Shift+R after a change so the browser does not use a cached copy. `npm run serve` does the same. On localhost the app does not keep itself for offline use unless the address ends in `?sw` (see [architecture.md](docs/design/architecture.md#installing-and-offline-use)).

Tests need only [Node.js](https://nodejs.org/) (current LTS, version 22 or later); there are no packages to install:

```sh
npm test      # runs: node --test "test/**/*.test.js"
```

Tests run without a pedal, and so do phases 0 and 1 of the roadmap; see [AGENTS.md](AGENTS.md) for when hardware may be used.

Source files start with `// @ts-check`, so editors that read [jsconfig.json](jsconfig.json) (such as VS Code) check types from the JSDoc comments. Nothing needs installing for this, and the check is not run in CI.

## Publishing

Two GitHub Actions workflows are in `.github/workflows/`: `test.yml` runs `npm test` on every push and pull request, with DaisyFX's `main` checked out beside the app, so the tests that compare the app's chain compiler with DaisyFX's `chainc.py` run there too (on your own machine they run when a DaisyFX clone is beside this repository, and are skipped otherwise), and `release.yml` releases the app when a tag `vMAJOR.MINOR.PATCH` is pushed. It checks that the tag is the app's version in [src/version.js](src/version.js) and `package.json`, with notes in [CHANGELOG.md](CHANGELOG.md) (`tools/release.js`), runs the tests, creates the GitHub release with those notes and publishes the app to GitHub Pages. Pushing to `main` publishes nothing. Run it by hand on a tag to publish that release again. Only the files the browser loads (`index.html`, `style.css`, `manifest.webmanifest`, `sw.js`, `icons/`, `src/` and `vendor/`) are published. The steps of a release are in [AGENTS.md](AGENTS.md).

Pages needs two one-time settings in the GitHub repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**, and **Settings → Environments → github-pages → Deployment branches and tags**, allowing tags `v*.*.*`. Until they are set, the release workflow fails at the deploy step.

## Documentation

Design notes start at [docs/design/README.md](docs/design/README.md). Planned work is in [roadmap.md](roadmap.md). Contributor and agent guidance is in [AGENTS.md](AGENTS.md).

## Licence

Copyright (c) 2026 Oliver Gardiner.

GPL-3.0-or-later. Third-party components keep their own licences: see [docs/third-party.md](docs/third-party.md).

Source location: https://github.com/perspective-amplification/DaisyControl
