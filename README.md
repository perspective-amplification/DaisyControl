# DaisyControl

A browser app for controlling Daisy Seed guitar effects pedals over USB: show and select the current effect, edit its parameters, manage and back up its sounds, update the firmware, and (later) build effect chains by drag and drop. It is the control half of the Perspective Amplification Daisy platform.

**Status:** early. The page connects to a pedal (or a built-in demo pedal), shows its firmware and log, shows and edits the current effect, including how a chain is built and its free inner parameters, plays, saves, organises and backs up the pedal's sounds, changes its settings, downloads and uploads its configuration, and updates the pedal's firmware from the DaisyFX releases (firmware update checked on the stereo build, not yet on the amp build). Roadmap phase 6 is built and checked in demo mode; the owner's check on a pedal ([hardware-check.md](docs/hardware-check.md)) is still to come. Phase 7, a chain editor, has started: step 7a moved the app to protocol version 12, 7b added the chain model and DaisyFX's JSON form of chains and configurations, and 7c a configuration editor (chains added, copied, renamed, reordered and deleted, with an estimate of what the pedal needs, saved as JSON or `.bin` or uploaded), and 7d a chain structure editor (blocks and effects added, moved by drag and drop or the keyboard, wrapped, unwrapped and deleted, with parallel block settings, and sounds' values following their nodes), and 7e forms for a chain's controls, mappings, fixed and starting values, with a live description. The app is built phase by phase from the [roadmap](roadmap.md).

| | |
| --- | --- |
| Runs in | Chrome or Edge on Windows first, then Android tablets (see the [roadmap](roadmap.md)). Apple devices are not supported. |
| Talks to | Daisy firmware that speaks the DaisyFX control protocol, over USB serial (Web Serial); firmware update over WebUSB, which on Windows needs the WinUSB driver (see the app's Firmware section) |
| Hosted at | Planned: https://perspective-amplification.github.io/DaisyControl/ (GitHub Pages) |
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

Then open http://localhost:8000/ in Chrome or Edge. Stop the server with Ctrl+C, and reload with Ctrl+Shift+R after a change so the browser does not use a cached copy. `npm run serve` does the same.

Tests need only [Node.js](https://nodejs.org/) (current LTS, version 22 or later); there are no packages to install:

```sh
npm test      # runs: node --test "test/**/*.test.js"
```

Tests run without a pedal, and so do phases 0 and 1 of the roadmap; see [AGENTS.md](AGENTS.md) for when hardware may be used.

Source files start with `// @ts-check`, so editors that read [jsconfig.json](jsconfig.json) (such as VS Code) check types from the JSDoc comments. Nothing needs installing for this, and the check is not run in CI.

## Publishing

Two GitHub Actions workflows are in `.github/workflows/`: `test.yml` runs `npm test` on every push and pull request, and `pages.yml` publishes the app to GitHub Pages on every push to `main` (or when run by hand). Only the files the browser loads (`index.html`, `style.css`, `src/` and `vendor/`) are published.

Pages needs a one-time setting in the GitHub repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**. Until that is set, the Pages workflow fails at the deploy step.

## Documentation

Design notes start at [docs/design/README.md](docs/design/README.md). Planned work is in [roadmap.md](roadmap.md). Contributor and agent guidance is in [AGENTS.md](AGENTS.md).

## Licence

Copyright (c) 2026 Oliver Gardiner.

GPL-3.0-or-later. Third-party components keep their own licences: see [docs/third-party.md](docs/third-party.md).

Source location: https://github.com/perspective-amplification/DaisyControl
