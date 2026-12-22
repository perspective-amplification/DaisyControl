# Agent guide

DaisyControl is a browser app that controls Daisy Seed guitar effects pedals over USB. It follows the [Perspective Amplification software standard](https://github.com/perspective-amplification/standards/blob/main/software-repo-standard.md) and the [project families](https://github.com/perspective-amplification/standards/blob/main/project-families.md) conventions. The firmware is [DaisyFX](https://github.com/perspective-amplification/DaisyFX); the hardware is [DaisyPlatform](https://github.com/perspective-amplification/DaisyPlatform). The rules below are the essential ones and apply even if those documents cannot be read.

The app is released and in use. [docs/design/README.md](docs/design/README.md) says what is built and gives the constraints; [roadmap.md](roadmap.md) has the plan, with what comes next under "Next task". Work in steps, and propose a plan before writing code for a new feature.

## Where things are

The interface contract is the control protocol, [docs/protocol.md in DaisyFX](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md). Firmware update is in DaisyFX [docs/firmware-update.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/firmware-update.md). If a local clone of DaisyFX is available, this file expects it at `../DaisyFX` (a sibling of this repository); its working copy may be ahead of the published branch, so say which you read. The chain library, with DaisyFX's base set of chains, is [DaisyChains](https://github.com/perspective-amplification/DaisyChains), expected at `../DaisyChains`; its [library format](https://github.com/perspective-amplification/DaisyChains/blob/main/docs/design/library-format.md) is the contract for reading a library.

## Rules

- Follow the protocol document, not the firmware C++ or DaisyFX's test page (`tools/link-test/`), which are reference material and may lag or lead the document. If the document is unclear or wrong, say so.
- No backwards compatibility while the only pedals are the owner's (decided 2026-12-15; the protocol document's "Compatibility"). The app and the firmware move together: the app supports exactly its own protocol version (23). With any other version it says which side to update and offers only the firmware details, the log and the firmware update (`HELLO`, `INFO` and `ENTER_BOOTLOADER` keep their layout for that). Keep the version and format numbers, so a mismatch is reported rather than misread, and still ignore unknown trailing bytes and values as untrusted input. Read only the current format of each file (chain files, configuration files, sound backups, library indexes) and refuse a newer one with a message to update the app; when a format changes, replace its test file in `test/fixtures` and DaisyChains' chains rather than keeping the old. Compatibility comes back, by the owner's decision, before a pedal goes to anyone else. See "Decisions so far" in [roadmap.md](roadmap.md).
- Protocol changes need coordinating. Make the change in the DaisyFX document first, then update this app, and say which protocol versions the app supports. Do not copy the protocol document into this repository. Keep the fake pedal (used by tests) in step with the document.
- Do not connect to, flash or otherwise operate hardware unless asked, and never as an incidental check. The test suite and development must work without a pedal, using the fake pedal. When asked to use hardware, say what you will send first, and report only checks you actually performed.
- Messages that change or erase something on the pedal (`SAVE_SOUND`, `PUT_SOUNDS`, `PUT_CONFIGURATION`, `RESTORE_DEFAULTS`, `PUT_CAB_IR`, `DELETE_CAB_IR`, `ENTER_BOOTLOADER`, and any firmware write) must only be sent in response to an explicit user action in the UI, with a confirmation that says what will change. `SET_SETTING` is sent only when the user changes a setting control (or presses its Reset), without a confirmation, as a parameter edit is; `SET_FUNCTION` (tuner, metronome, expression volume) likewise only when the user presses its button. Never send any of them on page load, reconnect or timer.
- Firmware writes follow the safety rules in DaisyFX `docs/firmware-update.md`: write only the application region from `0x90040000`, never internal flash, never the reserved storage area, and check the identity record, platform, size and SHA-256 before writing.
- Do not invent parameter ranges, effect names, message layouts or test results. Read them from the pedal (through the protocol or the fake pedal) or from the document, and say when something is unverified.
- Treat everything received from the pedal as untrusted input: check lengths, counts and indices before use, tolerate unknown fields at the end of messages (the protocol allows them), and never put pedal-supplied text into the page as HTML (use `textContent`).
- Do not edit vendored code under `vendor/` for routine work. Record every dependency in [docs/third-party.md](docs/third-party.md) with its licence and version. At runtime the app fetches only (1) DaisyFX's firmware release index and binaries from the DaisyFX Pages site, and (2) chain library indexes and chain files, as JSON, from DaisyChains' Pages site and from addresses the user has added (https, or http on `localhost` and `127.0.0.1` only), without cookies or credentials, and only when the user acts, never on page load, reconnect or timer. Never load code, styles, fonts or images from a CDN or any other site.
- Do not commit firmware binaries, installers, third-party documents, IDE settings or machine-specific paths.
- Keep design documents aligned with changes. Planned work belongs in `roadmap.md`; do not describe it as implemented.
- The licence is GPL-3.0-or-later. Keep `LICENSE` unmodified and preserve copyright notices. New source files start with `// SPDX-License-Identifier: GPL-3.0-or-later` and `// Copyright (c) <year> Oliver Gardiner`.
- Write in British English, in code comments and in text shown to users.
- Commit or push only when asked.
- DaisyControl has its own version from v1.0.0, set only in `src/version.js` (with `package.json`'s, without the "v"). Every publish is a tagged release; pushing to `main` publishes nothing. To release: (1) set the new version in `src/version.js` and `package.json`, following semantic versioning; (2) write its section `## vX.Y.Z` at the top of `CHANGELOG.md`, the release notes; (3) run `npm test` and check the page; (4) commit, and push `main` when asked; (5) the owner tags that commit `vX.Y.Z` and pushes the tag, which runs `.github/workflows/release.yml` (checks, tests, the GitHub release, Pages). Do not make the GitHub release by hand: the workflow creates it. An app that needs a firmware release is released after it, as before.

## Code conventions

- Plain JavaScript ES modules that run directly in the browser: no build step, no bundler, no framework until the roadmap decides otherwise. Use `.js` files, `import` with explicit relative paths and extensions, and no Node-only APIs in files the browser loads.
- Keep protocol code (framing, COBS, CRC, message encode and decode) free of DOM and browser device APIs, so Node can test it. The transport (Web Serial, later WebUSB) is a small separate module behind a simple interface, with an in-memory implementation for tests.
- Add focused tests for pure logic (CRC check value `0x29B1` for `123456789`, COBS round trips, message encode and decode, paging, validation) in `test/`, using Node's built-in runner. Do not claim tests exist that do not.
- Use JSDoc comments for types of public functions and messages. Keep the UI accessible: real buttons, labels for every control, keyboard operation and visible focus.
- The look follows the [web app style standard](https://github.com/perspective-amplification/standards/blob/main/webapp-style/webapp-style-standard.md). Use the variables and components of `vendor/pa-style/pa-tokens.css` (a copy of the standard's, recorded in [docs/third-party.md](docs/third-party.md)) rather than inventing styles: no colours or fonts of the app's own in `style.css`. If something is missing, add it to the standard's tokens first, then copy the file here again.

## Build and verification

There is no build step. Run from the repository root:

```sh
npm test                                         # node --test
python -m http.server 8000 --bind 127.0.0.1      # then open http://localhost:8000/ in Chrome or Edge
```

Report the commands you ran and what they showed. Distinguish tests run in Node, pages checked in a browser against the fake pedal, and checks against real hardware. Never report a hardware check that was not performed.
