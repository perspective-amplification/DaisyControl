# DaisyControl

A browser app for controlling Daisy Seed guitar effects pedals over USB: show and select the current effect, edit its parameters, manage and back up its sounds, update the firmware, and build configurations and effect chains, by drag and drop or the keyboard. It is the control half of the Perspective Amplification Daisy platform.

**Status:** early. The page connects to a pedal (or a built-in demo pedal) and shows its firmware and log; shows and edits the current effect, including how a chain is built and its free inner parameters; plays, saves, organises and backs up the pedal's sounds; changes its settings; downloads and uploads its configuration; and updates the pedal's firmware from the DaisyFX releases. Its configuration editor builds and changes configurations and chains: chains added, copied, reordered and deleted; a chain's blocks and effects arranged by drag and drop or the keyboard; its controls, mappings, fixed and starting values in forms, with a live description and an estimate of what the pedal needs; saved as JSON or `.bin`, or uploaded. Roadmap phases 6 and 7 are built and checked in Node and in demo mode; the owner's checks on a pedal ([hardware-check.md](docs/hardware-check.md)) are still to come, and firmware update is checked on the stereo build only. The app is built phase by phase from the [roadmap](roadmap.md).

| | |
| --- | --- |
| Runs in | Chrome or Edge on Windows first, then Android tablets (see the [roadmap](roadmap.md)). Apple devices are not supported. |
| Talks to | Daisy firmware that speaks the DaisyFX control protocol, over USB serial (Web Serial on a computer, WebUSB on Android); firmware update over WebUSB, which on Windows needs the WinUSB driver (see the app's Firmware section, on the Settings and firmware tab) |
| Hosted at | https://perspective-amplification.github.io/DaisyControl/ (GitHub Pages, published from release tags) |
| Licence | GPL-3.0-or-later (see [LICENSE](LICENSE)) |
| Standard | [software-repo-standard](https://github.com/perspective-amplification/standards/blob/main/software-repo-standard.md) |

## Companion projects

| Project | Contents | Tested with this repository |
|---------|----------|-----------------------------|
| [DaisyFX](https://github.com/perspective-amplification/DaisyFX) | Pedal firmware, and the [control protocol](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md) this app follows | *Not yet tested.* Targets protocol version 12 only (DaisyFX `main` from fb1d6d0, after v0.5.0, which is version 11); a pedal on another version can still be connected to and updated. |
| [DaisyPlatform](https://github.com/perspective-amplification/DaisyPlatform) | Controller board hardware (CERN-OHL-S-2.0) | *Not yet tested.* |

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
