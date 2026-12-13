# DaisyControl roadmap

Proposed work, in the order it is intended to be built. Phases 0 to 4 are done, including the owner's hardware checks. Phase 5 is built and checked in Node, in demo mode and by the owner on the stereo build; the amp build and recovery are still to be checked on hardware. Phases 6 (sounds, chains, settings, configuration) and 7 (the configuration and chain editor) are built and checked in Node and in demo mode; the owner's checks on a pedal are still to come. Phases 0 to 5 were built for protocol version 4; phase 6 moved the app to protocol version 11, which replaces presets with sounds, and phase 7a to version 12. Phases 8 and 9 are not started. When a phase is done, tick its items, say what was checked and how (Node tests, browser against the fake pedal, or real hardware), and move the description of how it works into `docs/design/`.

## Goal

A browser app, hosted on GitHub Pages, that connects to a Daisy pedal over USB serial and lets the user:

- see the current effect, whether a single effect or a chain of effects, and edit every parameter;
- select sounds, and bypass the pedal;
- back up, restore and manage the list of sounds;
- change the pedal's settings;
- update the firmware without build tools;
- later, build effect chains by drag and drop and upload them in a configuration, and choose which controls on the pedal drive which parameters.

Targets: Chrome or Edge on Windows first, then Android tablets. Not planned: Apple devices, USB MIDI or DAW control.

## Dependencies on DaisyFX

The app can only do what the protocol offers. Phases 1 to 5 were built for protocol version 4 (DaisyFX v0.4.0). DaisyFX v0.5.0 has protocol version 11 (firmware constant `kProtocolVersion`), read at a26baa4 (v0.5.0-2-ga26baa4, the same as `origin/main` on 2026-12-10). DaisyFX v0.6.0 (tagged 2026-12-12 at f83b174) has protocol version 13. DaisyFX v0.7.0 (tagged 2026-12-12 at 9df7128) has protocol version 14. DaisyFX v0.8.0 (tagged 2026-12-13 at 72d41a3) has protocol version 15, which this app speaks. Since version 4 it has added:

| Version | Adds |
| --- | --- |
| 5 | `GET_CHAIN`; a chain flag in `EFFECT_LIST`; a length byte in each `EFFECT_DESCRIPTION` record; the clarifications this app asked for |
| 6 | Sounds replace effect and preset modes: `GET_SOUNDS`, `PUT_SOUNDS`, `SELECT_SOUND`, `SAVE_SOUND`; a new `STATE` layout; the preset messages reply `NOT_SUPPORTED` |
| 7 | `GET_CONFIGURATION`, `PUT_CONFIGURATION`: read and replace the configuration (chains and sounds); the pedal restarts to build it |
| 8 | `GET_LIMITS`, `GET_COSTS`: what a configuration can hold and what each effect type and chain costs |
| 9 | A chain's inner parameters that it does not set are editable and saved in sounds |
| 10 | Chain record format 2: starting values for inner parameters |
| 11 | Settings: `GET_SETTINGS`, `SET_SETTING`, and a `SETTINGS` notification |
| 12 | `DESCRIBE_TYPE` and `TYPE_DESCRIPTION`: an effect type's description by key, whatever the configuration lists (DaisyFX fb1d6d0, after v0.5.0, for phase 7a); the JSON form of chains and configurations documented in DaisyFX `docs/design/chain-json.md`; and the clarifications below |
| 13 | `INFO` gives the number of knobs, encoders, footswitches and display rows; an effect's parameters are on a knob, the expression pedal (binding 4) or none, and a chain's controls on a knob or none (encoder and push bindings are for settings only); a time parameter's mode toggle is on E2's push; two parameters may share a knob, each with its own pickup (phase 8a, DaisyFX ff367de) |
| 14 | `INFO` ends with the knob for each macro role (phase 8d, DaisyFX v0.7.0) |

New protocol work is still done in the DaisyFX document first, then here.

The app requires protocol version 15 from phase 10b (14 in phase 8d, 13 from phase 8a, 12 in phase 7, 11 in phase 6) (see [Decisions so far](#decisions-so-far)). It still connects to any firmware (`HELLO` always gets `INFO`), says clearly when the version is not supported, and offers the firmware update, which needs only `HELLO`, `INFO` and `ENTER_BOOTLOADER`; everything else is turned off for other versions.

## Decisions so far

- The app is its own repository, DaisyControl, separate from the firmware and the hardware.
- Plain HTML, CSS and JavaScript modules with no build step, served as static files. Vendored dependencies only, no CDN. No framework for now; revisit before phase 7 if the chain editor needs one.
- Web Serial is the transport for the control link, behind a small interface so a WebUSB transport can be added if Android needs it. WebUSB (with vendored webdfu) is used for firmware update.
- Hosted on GitHub Pages (a secure context, needed by both APIs). The test page in DaisyFX stays as a developer tool and is not the app.
- Firmware is fetched from the DaisyFX Pages site (`firmware/index.json`), never committed here.
- A fake pedal in the tests and in a "demo" mode lets the app be built and checked without hardware.
- Licence GPL-3.0-or-later, like DaisyFX.
- Static checking: source files start with `// @ts-check` and [jsconfig.json](jsconfig.json) lets editors check them from JSDoc. No TypeScript or linter is installed and CI does not run a checker; revisit if type errors start slipping through.
- The fake pedal's effects are fictional, with keys starting `demo_`, designed to cover every parameter kind and flag in the protocol. They are not copied from DaisyFX, and demo mode says they are not real firmware effects.
- The request layer keeps one request in flight at a time and times out after 500 ms by default, because the protocol document of version 4 specified neither. Version 5 and later say one request at a time, about 1 s, and 5 s for requests that write flash; phase 6 adopts those.
- No legacy support before DaisyFX 1.0.0 (decided by the owner on 2026-12-10). Until the firmware reaches v1.0.0, its first public release, no one is using the pedal or the app outside development, so the app supports exactly one protocol version, the latest, and drops older ones rather than switching features by version. The same goes for the app's own file formats (backups, configurations): no migration from earlier formats. From phase 6 the protocol version was 11, and from phase 7a it is 12; the preset code of phase 4 (version 4 only) is removed. A pedal on another version can still be connected to and updated, since that needs only `HELLO`, `INFO` and `ENTER_BOOTLOADER`, whose layouts the protocol keeps fixed. When DaisyFX v1.0.0 is released, record its protocol version (and the app's file format versions at that point) as the oldest the app supports; from then on, compatibility is decided by protocol version, never by the firmware version string, with features turned on by version and older file formats still read.
- Configuration files are the configuration record as it is, as DaisyFX's `chainc.py --out` writes it (decided in phase 6e; [configuration-file.md](docs/design/configuration-file.md)). The JSON form, which the chain editor needs, comes in phase 7.

## Phase 0: repository and tooling

- [x] Tell the owner about the stale header in DaisyFX `docs/protocol.md`, which says "Protocol version: 3" while the document describes version 4 and the firmware reports 4; the fix belongs in DaisyFX. Told on 2026-12-09, together with the other points under [Protocol document issues](#protocol-document-issues).
- [x] Choose the folder layout and record it in [docs/design/architecture.md](docs/design/architecture.md).
- [x] A placeholder `index.html` that checks for a secure context, Web Serial and WebUSB and says plainly what is missing. The check is unit-tested in `test/app.test.js`.
- [x] A workflow that runs `npm test` on every push and pull request (`.github/workflows/test.yml`). Passed on GitHub for commit a401467.
- [x] A workflow that publishes the site to GitHub Pages from `main` (`.github/workflows/pages.yml`), and the one-time Pages setting documented in the README. Published successfully from GitHub for commit a401467.
- [x] Decide on a static check: `// @ts-check` with `jsconfig.json`, no installed tools (see [Decisions so far](#decisions-so-far)).

## Phase 1: link layer and fake pedal

All in Node-testable code, with no hardware.

Checked: all 75 phase 1 tests pass in Node v26.14.0 (`npm test`), and earlier in Chrome through a temporary runner.

- [x] CRC-16/CCITT-FALSE (check value `0x29B1` for `123456789`), COBS encode and decode, frame encode and decode, following `docs/protocol.md` (`src/link/`).
- [x] Message encode and decode for every message in the protocol, with the type codes, error codes and field layouts in one place, tolerating extra bytes at the end of pedal messages.
- [x] A transport interface (open, write, close, data and close events), a Web Serial implementation, and an in-memory implementation. The Web Serial transport is tested only against a stand-in port built on web streams; it is first used with a real device in phase 2.
- [x] A request layer: sequence numbers (1 to 255, wrapping), reply matching, timeouts, `ERROR` replies as typed errors, notifications and log messages delivered separately.
- [x] Paging helpers for `LIST_EFFECTS`, `DESCRIBE_EFFECT`, `GET_VALUES`, with checks against inconsistent pages.
- [x] A fake pedal that implements the pedal side of the protocol over the in-memory transport, with fictional effects (two single effects and a nested compound), presets, notifications, logs and error cases, and fault injection. Using it as a demo mode in the page is part of phase 2.
- [x] Tests: framing round trips, resynchronisation after garbage, bad CRC, oversized frames, every message (including frames and payloads worked out by hand, the frames with a separate implementation of CRC and COBS), paging across several messages, timeouts, the transports and the fake pedal.

## Phase 2: connection

Checked: 92 tests pass in Node v26.14.0 (`npm test`), including the connection controller against the fake pedal. The page was checked in Chrome (the Claude desktop app's browser pane) in demo mode only: connect, firmware details, logs, changing the log level to Debug, disconnect, with no console errors. Nothing has been checked with a real pedal or a real serial port.

- [x] Connect and disconnect buttons (Web Serial needs a user gesture). Connect uses the port the user already allowed if there is exactly one, otherwise opens the browser's chooser; "Choose port…" always opens it. No USB filter, because the protocol document does not give the pedal's USB IDs.
- [x] Send `HELLO`, show `INFO`: firmware name and version, platform, bootloader, protocol version, and a message when the version is newer than the app, unknown, or lacks features.
- [x] Log panel with level selection (`SET_LOG_LEVEL`, sent again after every `HELLO`), a line where the pedal reports dropped messages, the app's own notes marked separately, and the last 1000 entries kept.
- [x] Handle the pedal going away: a closed port is reported as lost, and when the browser reports a port the user already chose coming back, the app reconnects by itself (`HELLO` and the log level only). A `PING` every 2 s marks the pedal as not answering after two missed replies, and when it answers again the app sends `HELLO` again, since the pedal may have treated the app as gone.
- [x] Demo mode with the fake pedal ("Try demo"), with a banner saying its effects are made up.
- [x] Hardware check by the owner: connect, version, logs, pulling the cable and plugging it back in, on the stereo build.
  - First check (owner, DaisyFX v0.4.0-1-g8e30c4b): connect, firmware details and the pedal's log worked. Pulling the cable was reported as "The connection failed: The device has been lost.." instead of as a disconnect, and the automatic reconnect gave up because the pedal did not answer its single `HELLO` while it was still starting; connecting by hand afterwards worked. Fixed (a lost device counts as a disconnect; `HELLO` is retried for up to 10 s after an automatic reconnect), with Node tests.
  - Recheck (owner, 2026-12-09, same firmware): pulling the cable and plugging it back in now reconnects by itself.

## Phase 3: show, select and edit

Checked: 117 tests pass in Node v26.14.0 (`npm test`). The page was checked in Chrome (the Claude desktop app's browser pane) in demo mode only: simulated knob turns and effect changes followed on the page, the compound shown as a series and parallel tree with derived values read-only, editing a compound's parameter updated its derived children, tuner mode disabled the controls with an explanation, bypass, loading an empty preset slot and choosing an effect again, and the slider operated from the keyboard; no console errors. Not yet checked with a real pedal.

- [x] Read `GET_STATE` (through `SUBSCRIBE`'s reply), the effect list and the current effect's description, which carries its values; show the effect as a tree of nodes with routing (single effect, series, parallel) and each node's parameters, in the pedal's display order with hidden parameters listed after.
- [x] A control for each parameter kind: value (slider and number within min and max), enum (options, with wrapping noted), time (milliseconds, with the current setting of its tempo-mode switch shown beside it), integer. Show defaults and offer reset to default.
- [x] Derived parameters (children of compounds) shown read-only. Edits to node 0 only.
- [x] `SET_PARAMETER` with the pedal's answer as the truth. While a slider is dragged, at most one request per parameter is in flight and requests are at least 40 ms apart; only the latest value is sent.
- [x] `SUBSCRIBE`: apply `STATE` and `VALUES_CHANGED` notifications; re-read the description when the effect index changes, applying values that change meanwhile; read everything and subscribe again after reconnecting. Version 2 pedals are shown read-only with a Refresh button.
- [x] `SELECT_EFFECT`, `SET_BYPASS`, `LOAD_PRESET`, and the pedal's mode and flags, with the actions the mode allows; refusals explained from the mode.
- [x] Show how each parameter is bound on the pedal: the pedal's display name, knob, encoder (and if reversed) or button, macro role, and display row.
- [x] Tests with the fake pedal for each of the above, including notifications arriving while an edit is in flight and while a description is being read. A demo-mode panel simulates the pedal's knobs, footswitch and tuner.
- [x] Hardware check by the owner: edit single and compound effects, and confirm knob pickup behaves as `docs/protocol.md` describes. Also check that "Knob 1" in the app is the knob the pedal labels K1.
  - Owner, 2026-12-09, stereo build with DaisyFX v0.4.0-1-g8e30c4b: reported that phase 3 works on the pedal. The control numbering remains a question for the protocol document (below), since the document does not define it.

## Phase 4: presets

Needs protocol version 4, which only DaisyFX v0.4.0 has: version 6 replaced presets with sounds. Phase 6 removes this code and replaces it with sounds.

Checked: 135 tests pass in Node v26.14.0 (`npm test`). The page was checked in Chrome (the Claude desktop app's browser pane) in demo mode only: the slots were read, including an invalid preset; saving to an empty slot through the dialog, with a name the pedal cannot show refused as typed; a delete refused while the demo pedal's preset edit menu was open, then two deletes; a backup file, and a restore from it that ticked the two changed slots, skipped the same and invalid ones and wrote the two; a file from a newer version refused; Escape cancelling a dialog with nothing sent; no console errors. Not yet checked with a real pedal.

- [x] Show all 16 slots with name, effect and status (empty, valid, invalid), reading with `GET_PRESET` on every connection and on Refresh. The pedal does not announce preset changes made on the pedal, so the page says they show after Refresh.
- [x] Load a preset, rename it, delete it, and save the current effect's values into a slot, each with a confirmation naming the slot and what will be replaced, and saying the pedal passes the signal dry for about 0.1 s. Rename re-reads the slot and writes it back with the new name (the protocol has no rename). Names are checked as typed. Each write is followed by reading the slot back.
- [x] Back up all slots to a versioned JSON file, keeping invalid presets as stored; restore from one, checking each preset against the pedal's own description of its effect before sending, with a preview to choose slots, one confirmation listing the changes, and a result for each slot (refusals reported and the rest carried on; a lost connection stops the restore).
- [x] Define and document the backup file format: `docs/design/preset-backup.md`, version 1 (removed in phase 6b; it is in the git history).
- [x] Tests with the fake pedal, including refusal cases (edit menu open, storage failure, invalid preset) and a restore that is interrupted. A demo-mode button opens and closes the demo pedal's preset edit menu.
- [x] Hardware check by the owner: back up, change, restore, and compare.
  - Owner, 2026-12-09, stereo build with DaisyFX v0.4.0-1-g8e30c4b: reported that phase 4 works on the pedal.

## Phase 5: firmware update

Reuse the logic in DaisyFX `tools/link-test/dfu-update.js` and its vendored webdfu rather than writing it again; copy it, add it to `docs/third-party.md`, and keep DaisyFX's safety rules.

Checked: 160 tests pass in Node v26.14.0 (`npm test`), using made-up firmware files and memory maps, a fake update-mode device and the vendored webdfu's own descriptor parser. The page was checked in Chrome (the Claude desktop app's browser pane) in demo mode: the published release index was fetched, the v0.4.0 stereo file downloaded and passed its size, SHA-256 and identity checks (DaisyFX v0.4.0, stereo), and a simulated update ran through confirmation, progress, the demo pedal reconnecting and "Update confirmed". The recovery area was checked up to choosing a file (the amp file refused once Stereo was chosen, a file without an identity record refused); recovery was not started, as it uses real WebUSB. Nothing was sent to a real pedal or a real update-mode device.

- [x] Fetch `firmware/index.json` from the DaisyFX Pages site, only when the user clicks Check for updates; check `schema`, keep only files on the same site, then check size and SHA-256 of any file before use.
- [x] Choose the right file for the connected pedal's platform; accept a local `.bin` too; check the identity record (magic, platform, firmware name, version) and refuse the wrong platform or firmware, a file too large for the application region, or a pedal without a bootloader; warn if the version is already installed or older, and if the bootloader is older than v6.
- [x] `ENTER_BOOTLOADER` (only after a confirmation) then DFU write from `0x90040000` only, with progress and clear errors; the write range is checked against the memory map webdfu will use, refusing internal flash and anything that would erase the storage area. The expected restart is not reported as a failure, and after it the app checks the version the pedal reports.
- [x] Windows WinUSB driver (Zadig) guidance, opened when no update-mode device appears within 10 s, when the browser's chooser is closed without a device, or when opening the device is refused.
- [x] Recovery for a failed update (remove all power, then recover from the page), for a build the user chooses, waiting for the bootloader's window or choosing a device already in update mode.
- [x] Tests for index and identity-record checking and the safety rules, and for the update and recovery flows with a fake update-mode device, without hardware. Demo mode simulates an update with a fake device.
- [x] Hardware check by the owner on the stereo build, from localhost and from the published Pages copy.
  - Owner, 2026-12-09: reported that updating the stereo build works from both.
- [ ] Hardware check by the owner on the amp build.
- [ ] Hardware check by the owner of recovery (remove all power, then recover from the page).

## Phase 6: protocol version 11

Moves the app to DaisyFX v0.5.0 (protocol version 11, read at a26baa4) and drops older versions (see [Decisions so far](#decisions-so-far)). Built in the steps below, each with its tests and working in demo mode before the next starts. Presets went in step 6a, and sounds replaced them in step 6b.

### 6a: link layer and fake pedal

- [x] `APP_PROTOCOL_VERSION` 11. A pedal on any other version: firmware details, the log and the firmware update stay available; the rest is turned off, with a message saying to update the firmware (older) or the app (newer).
- [x] Codec changes: the length byte in each `EFFECT_DESCRIPTION` record (read the known fields, skip the rest, skip records with an unknown tag); the chain flag in `EFFECT_LIST`; the version 6 `STATE` (modes playing, tuner and settings; sound index; flags for bypass, invalid sound, metronome, expression volume and edited; sound count); every message added in versions 5 to 11. Remove the preset messages and `LOAD_PRESET` from the app's side.
- [x] Records: decode the chain record (formats 1 and 2) and the sound list and configuration records, and encode the sound list and configuration records, all with the document's limits checked and pedal-supplied text kept as text.
- [x] Paging: byte-paged reads for `GET_CHAIN`, `GET_SOUNDS` (starting again from 0 when the list version changes between pages) and `GET_CONFIGURATION`; paged writes for `PUT_SOUNDS` and `PUT_CONFIGURATION`; item-paged reads for `GET_COSTS` and `GET_SETTINGS`.
- [x] Timeouts as the document says: 1 s, and 5 s for `SAVE_SOUND` and the last page of `PUT_SOUNDS` and `PUT_CONFIGURATION`; on a timeout, `HELLO` and start again. `HELLO` is resent every 2 s until the first `INFO`, still for up to 10 s after an automatic reconnect.
- [x] Fake pedal at version 11, its effects still fictional (`demo_` keys): a configuration of single effects and chains, with `demo_chain` rebuilt as a chain record with fixed values, mappings (one conditional), an editable inner parameter and a starting value; a sound list including an invalid sound; the sound menu as a state that refuses requests; settings, with notifications; limits and costs; configuration upload followed by a simulated restart and fallback. Presets removed.
- [x] Tests: frames and payloads written out by hand from the document's tables for each new message and record, paging, and the fake pedal.
- [x] The page follows the version 6 `STATE`: the sound being played and its count, edited and not saved, an invalid sound explained, and effect and bypass enabled only while playing. Effect selection stays (`SELECT_EFFECT` plays the first sound on that effect). Inner parameters stay read-only until 6c. Demo controls step sounds and open the sound menu.
- [x] Presets removed: the presets panel, model, backup code and their tests, and the preset slot control. `preset-backup.md` was marked withdrawn, and removed in 6b.

Checked: `npm test` in Node (173 tests), and the page in demo mode in the browser pane. Not checked against a pedal.

### 6b: sounds

- [x] Show the list: position, name (or the chain's name), chain, valid or invalid; the current sound and the edited `*`. Select with `SELECT_SOUND`. Read the list on connecting, when `STATE`'s sound count changes and on Refresh; the pedal does not announce a move or save on the pedal that keeps the list's length, and the page says so.
- [x] Save the current sound (`SAVE_SOUND`), after a confirmation.
- [x] Edit the list in the app (rename, reorder, duplicate, delete, add a sound on a chain), then write it whole with `PUT_SOUNDS` after one confirmation listing the changes and saying that audio passes dry while it is written and unsaved edits to the current sound are dropped. Read the list back afterwards.
- [x] Back up the list to a versioned JSON file and restore it, checking each sound against the pedal's descriptions as `PUT_SOUNDS` will; sounds on chains the pedal does not have are kept as invalid, as the pedal keeps them. The format is documented in [sound-backup.md](docs/design/sound-backup.md), in place of `preset-backup.md`.
- [x] The effect selector is gone: sounds are selected instead, and a chain with no sound gets one through Add sound. `SELECT_EFFECT` stays in the link layer but the page does not send it.
- [x] Playing another sound while the current one has unsaved edits asks first. A restore goes into the draft, so it is checked and confirmed like any other change.

Checked: `npm test` in Node (193 tests), and the page in demo mode in the browser pane: playing, the unsaved-edits question, rename, move, add, delete, writing with the list changed on the pedal meanwhile, restoring a file with a sound the pedal would refuse, the tuner turning actions off, and the save confirmation. The backup download was not clicked in the browser; the file it makes is checked in Node. Not checked against a pedal.

### 6c: chains and inner parameters

- [x] For an effect flagged as a chain, read `GET_CHAIN` and show how it is built: blocks and their settings, effects by key, fixed values, controls, and mappings with their conditions, in plain words.
- [x] Edit inner parameters that are not derived (version 9), saying they are not on the pedal's display or knobs and are saved with the sound; starting values appear as their defaults.
- [x] Each derived inner parameter says what sets it (its fixed value or the mappings that target it), and inner effects that share a name are numbered, in the tree and the chain view alike.

Checked: `npm test` in Node (206 tests), and the page in demo mode in the browser pane: the chain view of `demo_chain`, the notes on derived parameters, editing a free inner parameter (the sound shows as edited), and a conditional mapping following its enum control. Not checked against a pedal, and against no real chain record: the demo chain is made up.

### 6d: settings

- [x] A settings panel built from the `SETTINGS` records (so amp-only settings appear only when the pedal lists them), set with `SET_SETTING`, following `SETTINGS` notifications. Explain `BAD_STATE` (the pedal's settings menu or tuner is open) and the heel and toe being at least 0.2 apart.

Checked: `npm test` in Node (216 tests), and the page in demo mode in the browser pane: the settings listed in menu order with units and defaults, a change showing the pedal's clamped value, the heel refused before sending when too near the toe, controls turned off while the settings menu is open, and a change made in the settings menu arriving when it is left. Not checked against a pedal.

### 6e: configuration

- [x] Download the running configuration to a file, and show its source (built-in, stored, or a fallback, with a pointer to the log for why).
- [x] Upload a configuration file, after a confirmation saying that it replaces the chains, and the sounds if it has any, and that the pedal restarts; then wait for the pedal to come back and report the source it built.
- [x] Show `LIMITS` and `COSTS`: free heap, and each chain's CPU against the warning and refusal thresholds.
- [x] Decide the configuration file format: the configuration record as it is, as `chainc.py --out` writes it ([configuration-file.md](docs/design/configuration-file.md)); DaisyFX's JSON form comes with the chain editor in phase 7.
- [x] Check a file before sending it, against `LIMITS` and the effect types in `COSTS` (unknown effects, pool limits, counts and size), with processor estimates as warnings in the confirmation.

Checked: `npm test` in Node (228 tests), and the page in demo mode in the browser pane: the source, limits and costs; a download (558 bytes) uploaded back through the file input and the confirmation, the demo pedal restarting and the page reporting the stored configuration; a fallback to the previous configuration reported; files with no chains and with an unknown effect not sent. The download was captured in the page, not saved to disk. Not checked against a pedal.

### 6f: finish

- [x] Update `docs/design/` (architecture, the backup format) and the README.
- [x] Check the page in demo mode in Chrome.
- [ ] Hardware check by the owner, following [hardware-check.md](docs/hardware-check.md), now on DaisyFX fb1d6d0 or later (protocol version 12, since phase 7a; v0.5.0 is version 11): sounds (select, save, back up, edit the list, restore), a chain and an inner parameter, settings, and a configuration downloaded and uploaded again; with phase 5's open checks (an update on the amp build, and a recovery).

Checked: `npm test` in Node (229 tests, including one that every element the page's code looks up is in `index.html`, once), and the whole page in demo mode in the browser pane (Chromium, as Chrome and Edge are): every section after connecting, playing a chain sound, a knob edit, the tuner turning off sound, settings and configuration actions, and disconnecting; keyboard only (focus visible, a slider moved with the arrow keys, a dialog opened with Enter with Cancel focused and closed with Escape); every visible control named; nothing wider than a 768 px tablet window outside the scrolling tables; no console errors. Not checked against a pedal.

## Phase 7: chain editor

Built in steps, as phase 6 was, each with its tests and working in demo mode before the next starts. It builds on phase 6's chain record and configuration code.

### 7a: protocol version 12

- [x] In DaisyFX first (fb1d6d0): `DESCRIBE_TYPE` (0x1A) and `TYPE_DESCRIPTION` (0x9B) describe an effect type by key, whatever the configuration lists; the JSON form of chains and configurations in `docs/design/chain-json.md`; the protocol document's open points settled (see [Protocol document issues](#protocol-document-issues)).
- [x] The app speaks version 12 only: the new messages in the codec, `describeType()` in paging, and the fake pedal answering them; the processor levels compare the larger of a chain's two figures.

Checked: `npm test` in Node (234 tests, including the new message's bytes written out by hand from the document, and describing a type the configuration does not list), and the page connecting to the demo pedal at version 12. Not checked against a pedal; DaisyFX reports its own host tests and builds pass, and its hardware checks of `DESCRIBE_TYPE` are still to do.

### 7b: chain model and JSON

- [x] A chain model in the app with validation (`chain-model.js`), held in the JSON form with named nodes: series and parallel blocks, nested; effects by type key; fixed values, controls and mappings; starting values; pure edits that keep references in step and say what they drop; sounds' values renumbered across an edit; checks in plain words against `chainc.py`'s rules, the pedal's `LIMITS` and type keys, and the effect types' descriptions.
- [x] Read and write chains and configurations as DaisyFX's JSON (`chain-json.js`, following `chain-json.md` at fb1d6d0), with chains written out; a chain named only by key filled in from chains given (the pedal's `GET_CHAIN`). A record the JSON form cannot express exactly is refused with the reason.
- [x] Effect type descriptions (`type-catalogue.js`) read with `DESCRIBE_TYPE` when needed and kept while `INFO` reports the same firmware.

Checked: `npm test` in Node (261 tests). They include a chain written out byte by byte from `chain-json.md`; every `chainc.py` check; DaisyFX's built-in configuration compiled to the bytes in its `effects/defaultconfiguration.h`, and its five example configurations to the bytes `chainc.py` writes (run by the test with Python); all of them, and the five factory chains, back through JSON to the same bytes; and the catalogue against the fake pedal. The DaisyFX comparisons are skipped when `../DaisyFX` (or Python, for the examples) is missing. No page uses these modules yet, so nothing was checked in a browser or on a pedal.

### 7c: configuration editor

- [x] A view, opened from the Configuration section, holding the running configuration (read from the pedal), a file (JSON or `.bin`) or a new one: add a single effect or a new chain, duplicate, rename (key and name), reorder, delete, with undo and redo; its sounds carried along (a deleted chain's sounds go with it and are counted). A chain the JSON form cannot hold is kept as its record: moved, renamed and uploaded, not edited.
- [x] Capacity estimate: each effect type's instances against its pool, processor use for each chain alone (the pedal's own measurement for a chain it runs unchanged, otherwise the sum of its types) at the pedal's levels, and heap for the whole configuration against the app's estimate of what is available (heap free now, plus the running chains' heap, less the reserve: not a figure the protocol gives). External RAM has no total to compare with, so it is not estimated.
- [x] Save as JSON or `.bin`; upload through phase 6e's checks, confirmation and restart handling, the confirmation adding how many sounds the edits removed. The Configuration section's Upload from file also takes JSON.

Checked: `npm test` in Node (271 tests: opening JSON, `.bin` and the fake pedal's configuration; each edit; undo, redo and the saved state; problems and the pedal's limits; the estimate; DaisyFX's examples saved as JSON and `.bin` unchanged). In the browser against the demo pedal: opened the running configuration; duplicated, renamed (focus moving on with Tab), moved with the keyboard, deleted and undone with Ctrl+Z; an upload refused for a full pool, then a confirmed upload after which the demo pedal ran the new configuration and its sounds; a new configuration with chains added; the prompt before discarding changes; 768 px wide; no console errors. Not checked in a browser: saving files (a download) and the Configuration section's JSON upload (it needs the file chooser; its conversion is tested in Node). Not checked on a pedal.

### 7d: chain structure editor

- [x] The tree of series and parallel blocks and effects (`chain-editor.js`), opened with Edit chain from the configuration editor: add from a palette of the pedal's effect types, move, wrap in a series or parallel block, unwrap, change a block's kind, rename and delete (a block left empty goes too, never the root); a parallel block's settings (dry level, branch gain, wet only, with the ranges in DaisyFX `docs/design/chains.md`, stored as fixed values and removed at their defaults); the chain's name, key, schema version and LED nodes; its checks as it changes.
- [x] Drag and drop with pointer events (mouse, pen and touch) from a handle on each node and palette entry, with a drop line, Esc to cancel and a message for a place it cannot go; the same moves from the keyboard (an ARIA tree: arrows, Home and End select, Alt+Up and Alt+Down move, Delete, F2 renames) and a toolbar; undo and redo through the configuration editor's history.
- [x] An edit that renumbers a chain's nodes rewrites its sounds' node numbers (`editChain()`, using `renumberSound()` from 7b); values on a deleted node or control are dropped, the status line says so, and the upload confirmation says how many. Raising the schema version is a separate field, with a note that sounds with values on that chain then show as Invalid on the pedal.
- [x] No framework or library: the editor is plain DOM code.

Checked: `npm test` in Node (277 tests: wrapping and unwrapping, deleting a block's last node, block settings and their defaults, where a dragged node lands, and sounds' values following an edit, dropped values counted, a rename leaving them alone, and undo). In the browser against the demo pedal: the demo chain opened in the editor; the keyboard (selecting, Alt+Up, Delete) with the focus kept on the node, also after Ctrl+Z; a mouse drag of an effect into a parallel block; block settings set (the focus moving on with Tab); an effect added from the palette, wrapped and unwrapped; Back to the configuration; a confirmed upload after which the demo pedal ran the edited chain, read back the same; 768 px wide; no console errors. Not checked: dragging by touch or pen (the browser pane gives only a mouse), and anything on a pedal.

### 7e: controls and mappings

- [x] Forms for controls (`chain-controls.js`): add by kind, edit, duplicate (without its mappings), reorder and delete; name, ID, kind (changing it clears what the new kind may not have, and says so), range or options (display text and label), wrap, binding (knob with curve, encoder with step and reversed, button), macro role and primary, display row and scale, and for a time control its tempo-mode name, mode toggle and tempo link. Mappings (target node and parameter chosen by name from the effect types' descriptions, or a parallel block's settings; linear or reciprocal, scale, offset, condition), reordered, each showing what it writes across the control's range against the target's. The chain's tempo control. A change is checked with chain-json.md's rules (`controlProblems()`) and goes into the draft only when the control has none; until then the form holds it and shows its problems.
- [x] Fixed and starting values on effects (`chain-values.js`), parameters chosen by name, values checked against their ranges (a choice from its options), a starting value not offered for a parameter the chain sets. The LED's nodes stayed in 7d's chain fields.
- [x] A live description of the chain, as phase 6c's chain view writes it, from the effect types' descriptions (`effectFromTypes()`).
- [x] Sounds: values on a control follow a change of its ID and go with a deleted control (counted, as in 7d); values that no longer fit a control's range are a warning in the checks and the upload confirmation, which suggests raising the schema version.

Checked: `npm test` in Node (284 tests, adding one control's problems; new controls of each kind; changing kind; mappings and what they write; deleting a mode toggle taking its tempo link; sounds' control values following an ID, dropped with a control, and checked against its range; the description from the types matching the pedal's own for the demo chain; and a chain built with the editor's edits compiled to the bytes `chainc.py` writes, run with Python). In the browser against the demo pedal: a control's range changed in two steps, held with its problem until it fitted, with the focus moving on by Tab; an enum control added with options, mappings with a condition, a time control given a mode toggle, tempo link and tempo-mode name; a control's ID changed with the sound's value following it; a range narrowed below a sound's value, warned; fixed and starting values added, one refused for its range, deleted; a control deleted with what referred to it, then undone with Ctrl+Z; a mapping and an option added from the keyboard; a confirmed upload after which the demo pedal ran the chain, read back the same, and the effect panel showed the new control; 768 px wide; no console errors. Not checked on a pedal. While checking, deleting a mode toggle was found to leave a tempo link the rules refuse (a 7b gap); it now goes too.

### 7f: finish

- [x] Docs brought up to date: the README's description and status, `docs/design/README.md`, the architecture's layout and its editor sections joined under one heading, and stale notes on hardware already checked.
- [x] "How the editor works" notes in the configuration editor and the chain editor.
- [x] The page in demo mode, start to finish (below), with what it found put right.
- [ ] The owner's hardware check: section 7 of [hardware-check.md](docs/hardware-check.md), an edited chain uploaded and played, and sounds kept.

Checked: `npm test` in Node (285 tests, adding a chain's fields saved in one order however it was edited), and `node --check` on every source file. In the browser against the demo pedal: a new configuration with a chain built from scratch (an effect added and moved, a parallel block made and filled, its dry level, three controls with mappings and a mode toggle, a fixed and a starting value) and a single effect; saved as JSON and `.bin` (the files handed to the browser as downloads and kept for comparison); each opened again through the editor's file input (given the saved file by script, as the file chooser cannot be clicked here) and saved again unchanged; the JSON written from the `.bin` the same as the JSON saved; the JSON uploaded from the Configuration section, after which the demo pedal ran it, with the old chains' sounds shown as Invalid; a sound added on the new chain, written, played, changed and saved; that sound kept, with its values, through a structure edit; every control in both editors labelled; the keyboard order through the chain editor; 768 px wide; no console errors. Not checked on a pedal.

Found and put right: a value added at a parameter's default was stored with the description's 32-bit float in full (0.4000000059604645), not in its shortest form; a chain edited in the editor saved its fields, controls' fields and mappings' fields in the order they were added, so the same chain could be saved two ways; the upload confirmation said only that sounds not backed up are lost, and now also says how many sounds the pedal has that the configuration does not (reading the running configuration leaves out sounds on chains it does not have, so uploading it from the editor drops them); two controls in the chain editor shared the label "Kind".

## Phase 8: control mapping on the pedal

A chain's controls already carry their binding (knob, encoder, button), control index, knob curve, macro role and display row in the chain record, so this needs no new messages for those. Planned 2026-12-11 from DaisyFX fb1d6d0 (protocol version 12), its `controls.h` and `perspective.cpp`, and DaisyPlatform cba9a55's `Panel.dxf`.

Decided by the owner:

- `INFO` reports how many knobs, encoders and buttons the pedal has, and how many display rows, so the app takes nothing about the panel from a platform name.
- Users see controls numbered from 1: K1 to K6, E1 and E2 (each with its push button), B1 to B4 (the footswitches, which are not on the display). The protocol and code number from 0 and map between the two in one place (as `controls.h` does with `KNOB_1_IDX`).
- The footswitches cannot be bound: they keep their jobs (next and previous sound, bypass, tap tempo, and their holds).
- Two controls on one knob is not banned outright; whether it is allowed, and what the pedal then does, is to be settled (below).

Found in the firmware at fb1d6d0 (`perspective.cpp`, `effectparameter.cpp`, `controls.h`), which bears out the owner's view that only the knobs drive parameters directly:

- Encoders: while playing, E1 selects any parameter on the display and E2 edits it; no parameter is driven by an encoder of its own. An encoder binding's index is used only in the settings menu (the pedal's settings, not effects). Its step and reversal are the parameter's, and apply whenever E2 edits it.
- Buttons: index 4 toggles edit mode. The only button binding in use is the delays' tempo mode, bound to button index 5 (which `controls.h` called E1's push; the owner found on the pedal on 2026-12-11 that it is E2's, and index 4, which toggles edit mode, is E1's), which acts only while its Time parameter is selected. Button indices are 0 to 3 for the footswitches, 4 for E2's push and 5 for E1's. Nothing stops a chain binding a control to button 0 to 4, and if it did, the pedal would act on it as well as doing the switch's own job.
- Two parameters on one knob: the pedal moves only the first in the list, and the knob's pickup is shared, so the second never follows.

Agreed for protocol version 13 (owner, 2026-12-11): binding becomes knob or none. A time control's mode toggle is worked by E2's push while the time control is selected (the push it has always been on, which `controls.h` had named E1's), as a property of the mode toggle rather than a binding, so the button binding goes. Step and reversal stay, as how E2 edits the control. Encoder and button counts stay in `INFO` for the picture of the controls.

Parts, each planned in detail before code:

- [x] 8a: protocol version 13.
  - [x] In DaisyFX first (ff367de): `docs/protocol.md` (version 13), `docs/design/chain-json.md` (a control's `step` and `reversed` in place of `encoder` and `button`), `docs/design/chains.md`, `tools/chains/chainc.py`, the factory chains in `chains/`, and `effects/defaultconfiguration.h` regenerated (`chainc.py --check` passes).
  - [x] The app speaks version 13 only: `INFO`'s counts decoded and checked (`src/model/panel.js`, which also turns indices into K1, E1 and B1); bindings shown with the pedal's labels; chain JSON and the chain editor put a control on a knob (K1 to K*n*, from `INFO`; K1 to K16 with no pedal) or none, with E2's step and reversal for any control; a knob the pedal does not have is a problem, a shared knob a warning; the fake pedal gives the counts, refuses other bindings in a chain, and moves every parameter on a knob.
  - [x] The firmware, in a separate DaisyFX session (also ff367de): the counts in `INFO`, the effects' encoder and button bindings removed, E2's push working the mode toggle, a knob driving each parameter on it with its own pickup, chain records with other bindings refused, and the test page. It reports both builds, DaisyFX's 10 host test suites and `chainc.py --check` passing (the last also run here); its `INFO`, pickup and E1 push changes were read here against the document. The wah's expression pedal sweep was reported as knob 6, which an app would show as K7: the owner chose a binding of its own, and the document now has binding 4, control 0, for an effect's parameter on the expression pedal (refused in a chain). The app shows it as "Expression pedal"; the firmware reports it so (both builds and the host tests pass, the session reports; the change was read here). The owner's check on the pedal (2026-12-11) found `controls.h`'s push names swapped: button 4 is E1's push (editing, the sound menu's choice, the expression sweep in settings) and 5 is E2's (the mode toggle, Start On). The firmware's names, `SETTINGS` (Start On is binding 3, control 1), the documents and the app now say so; what the pedal does is unchanged (builds from 13:39; read here).

  Checked: `npm test` in Node (290 tests, adding `INFO`'s counts, the labels, the knob checks and shared knobs on the fake pedal, and a built chain matching the updated `chainc.py`'s bytes); `node --check` on every source file. In the browser against the demo pedal: the knob choice offers K1 to K6; a second control put on K1 gives the warning in both editors; saved as JSON with `step` and the knob (the download blocked in the page); uploaded, and the demo's K1 moved both. Not checked on a pedal: no firmware speaks version 13 yet.

  The owner flashed a version 13 stereo build (from DaisyFX's working copy, before the push names were corrected) and reported on 2026-12-11 that the version 13 checks worked: connecting, bindings with the pedal's labels, the tempo mode on a push, pickup and a shared knob. That check found the encoder pushes named the wrong way round (above). Not checked on an amp build. A pedal on protocol version 12 connects to this app only for its firmware details, the log and an update.
- [x] 8b: a picture of the controls (planned 2026-12-11; done 2026-12-12 but for the amp check).
  - [x] Protocol first, still version 13 as no release has it yet (the owner's choice, so v0.6.0 is tagged after 8b). The fixed controls' jobs (B1 to B4 press and hold, E1 and E2 turn and push) are now a table in the protocol document (DaisyFX f83b174), so the app does not take them from DaisyFX's design docs: `STATE` ends with the display row E1 has selected (255 for none) and a byte of knobs waiting to be picked up, and flag bit 5 says E2 is editing; `INFO`'s display rows are the 8 above the always-shown status line, and a chain control on another row is refused. Written in DaisyFX's working copy and made in the firmware by the DaisyFX session (DaisyFX fad3fec). The owner flashed the stereo build and checked it with DaisyFX's test page on 2026-12-11: "All looks good" (the selection, E2 editing, pickup, and the status line on its own row). Not checked on an amp build. The app decodes the new fields, the fake pedal reports them (with E1's turn and push simulated), and the chain checks and editor keep controls to the pedal's rows.
  - [x] Model, in Node (`src/model/pedal-view.js`, `test/pedal-view.test.js`): what each control shows, from the panel, the effect and `STATE`: each knob's parameters and values (a shared knob lists each; an unused knob says so; one waiting for pickup says the value to reach), the display (the sound's name with `*` when edited, each row's display name and value, the selected row, and whether E2 is editing it), E1 and E2 with their jobs, B1 to B4 with the panel's labels (Up, Dn, BP, TT) and jobs (next and previous sound, bypass lit from `STATE`, tap tempo with the metronome on its hold), the expression pedal's parameter, and node 0's parameters on no knob or row with a count of a chain's inner parameters only the app reaches.
  - [x] Page (`src/ui/pedal-picture.js`, checked in the browser against the demo pedal, 2026-12-12: pickup, E1's selection and editing, bypass, the tuner, 768 px): "The pedal" in the Effect section, laid out as `Panel.dxf` (K1 to K3 above K4 to K6, E1 and E2, the display, the footswitches), drawn with HTML and CSS, and read as labelled lists by screen readers ("K1, Mix, 0.54"); updated in place as values and `STATE` arrive; hidden with an invalid sound or no pedal; 768 px wide.
  - [x] Finish: docs and the page in demo mode (done with the page); [hardware-check.md](docs/hardware-check.md) section 8 written (2026-12-12). The owner ran it on a stereo pedal (DaisyFX fad3fec or later, the app at 5dd6813) on 2026-12-12: "Section 8 all passed on the stereo pedal". Step 11, the amp build, is not yet run.
- [x] 8c: in the chain editor, the same picture to put controls on knobs (planned and done 2026-12-12). No protocol change: a chain control's knob and display row are already in the chain record.

  Decided by the owner: with no pedal connected, the picture shows the panel of the last pedal seen in this browser (its `INFO` counts, remembered on this device only), saying so; with none ever seen there is no picture and the knob menu offers K1 to K16 as now. A control put on a knob that already has one shares it, with the shared-knob warning from 8a (Undo reverses it). An effect's parameter dropped on a knob makes a control that copies it: its name, kind, range, default, step and enum options, on that knob and the next display row, with a linear mapping (scale 1, offset 0) to the parameter.

  - [x] Model, in Node (`src/model/chain-panel.js`, `test/chain-panel.test.js`, 2026-12-12; every edited chain compiled in the tests): the panel remembered and checked (`panelFrom`); a control put on a knob or none; a control made from a type's parameter (from `DESCRIBE_TYPE`) with its mapping, refused for a parameter the chain already sets; display rows set in an order (explicit rows from 0, so the pedal's "next free row" never leaves a gap; a control can be taken off the display); checks against the panel as in 8a and 8b. Each change one edit that Undo reverses.
  - [x] Page (`src/ui/chain-panel-part.js`, "On the pedal"; checked in the browser against the demo pedal on 2026-12-12: a control put on K3 from the menu, Spread dragged onto K1 sharing it with the warning, Time dragged to the top row, Spread hidden, Undo and Redo, Repeat limit dragged from the parameters onto K4, the no-pedal and remembered-panel texts, and 768 px, which needed the display to stack under the knobs): a "Panel" part in the chain editor using the 8b layout. Each knob is a drop target and has a menu button (for the keyboard and screen readers) listing the controls to put on it, or none; the display's rows can be dragged into order or moved with Up and Down buttons, with a "Not on the display" list; the selected effect's parameters are listed, each draggable onto a knob or with a "Put on K…" menu. Controls dragged by the same handle as the chain tree. Shares the drag code with the tree.
  - [x] Finish: docs and the page in demo mode (done with the page); [hardware-check.md](docs/hardware-check.md) section 9 written (2026-12-12) and run by the owner on 2026-12-12 ("All good on the hardware"; build not stated): the remembered panel, keyboard and pointer edits with Undo, a control made from a parameter, and the uploaded chain's knobs and rows on the pedal.
- [x] 8d: "Suggest controls" (planned 2026-12-12; done 2026-12-12): put each macro role's control on that role's knob, as one edit that Undo reverses. Nothing goes to the pedal until it is uploaded.

  Found in DaisyFX v0.6.0: the protocol defines the macro roles (mix, depth, rate, feedback, subdivision) but not their knobs; the pairing (Mix K1 to Subdivision K5) is a convention in `controls.h` and each effect's `Init()`.

  Decided by the owner: `INFO` reports the knob for each macro role, so the app takes nothing from the firmware's conventions (a wire change after v0.6.0, so protocol version 14). A control already on a role's knob is moved off it (to no knob), so Suggest controls never leaves a shared knob. A control with no role that maps to a parameter whose type gives it a macro role takes that role first, if no other control has it.

  - [x] Protocol version 14, in DaisyFX's document first (DaisyFX 9df7128, released as v0.7.0; the app decodes it and the fake pedal reports it, with `npm test` passing; the firmware made in the DaisyFX session, builds from 13:55 on 2026-12-12, host tests passing as that session reports, the role-knob code read here; checked on the stereo pedal with hardware-check section 10 on a pedal): `INFO` ends with a count of macro roles, then the knob for each role from 1 (255 for none). The firmware (in a DaisyFX session) reports `controls.h`'s pairing; the app decodes it (only version 14, as before v1.0.0), keeps it on the session's panel, and the fake pedal reports it.
  - [x] Model, in Node (`suggestControls` in `src/model/chain-panel.js`, tested in `test/chain-panel.test.js`, 2026-12-12): which control each role gets (one with the role and primary, else the first with the role; else, from the mappings, a control with no role whose first mapped parameter has that role in its type's description, which then takes the role); each goes on its role's knob, keeping its curve; a control already there goes to no knob; roles with no knob or no control are left. Returns the new chain and what it did, in words.
  - [x] Page (checked in the browser against the demo pedal on 2026-12-12: Mix moved to K4 went back to K1, Time took the rate role from its mapping to the tremolo's Rate and went on K3, a second press said nothing to change, Undo reversed it, no console errors): a "Suggest controls" button in "On the pedal", with the list of what it did in the status line and Undo to reverse it. Disabled, with why, when the pedal's (or the remembered) panel has no role knobs.
  - [x] Finish: docs and the page in demo mode (done with the page); [hardware-check.md](docs/hardware-check.md) section 10 written (2026-12-12), passed on the owner's pedal (2026-12-12) before v0.7.0 was tagged: connecting, the role knobs in the hint, Suggest controls with Undo, the roles taken from mappings on real chains, and the uploaded chain's role knobs on the pedal.

Later, in a future firmware version (DaisyFX's roadmap): the parameter rows could scroll, so an effect is not limited to the 8 on the display, with the status line always shown. The protocol would then let a display row go past `INFO`'s count, and the picture would scroll with it.

Not in phase 8: the expression pedal as a binding for chain controls (only the wah uses it, through `UsesExpressionPedal()`), and the panel's FS jack, which DaisyFX does not mention.

## Phase 9: Android tablets and offline use

Planned 2026-12-12. The app runs on Android Chrome only if the tablet's browser gives it the device APIs, which only a trial on the owner's tablet can show: nothing here assumes Web Serial or WebUSB works there until 9a has been run. Windows Chrome and Edge must keep working as they do.

- [ ] 9a: trial on the tablet (the owner, with the pedal; no app changes except the support line below). Done 2026-12-12 (tested in Node, and in the browser on Windows and with an Android phone emulated): Browser support at the end of the page, which already said whether Web Serial and WebUSB are available, now also shows what the browser says it is; a note by Connect says when the page cannot connect, and why; the Windows driver help, and the confirmation's line about it, show only on Windows (or when the system is unknown). The note itself was not seen in a browser without Web Serial, only in Node. To do: the owner's trial, [hardware-check.md](docs/hardware-check.md) section 11, with the published app; put off by the owner (2026-12-12) until the next hardware version, whose Daisy Seed has a USB-C connector (the current one is micro USB). 9b waits for it; 9c and 9d go ahead without it, checked in the browser with emulation. Then, on the tablet in Chrome with the published app over a USB-C OTG cable or hub: record the tablet, Android and Chrome versions; Try demo; Connect, and if it connects, play, edit, save a sound and back up the sounds; and, separately, put the pedal in update mode and see whether Select pedal in update mode finds it (no write unless the owner chooses to update). The results decide 9b.
- [ ] 9b: WebUSB transport, only if 9a finds Web Serial missing or not working on the tablet. A second transport behind the same interface (`src/transport/web-usb.js`), speaking USB CDC ACM over WebUSB: the interfaces and endpoints read from the device's own descriptors at run time, not assumed; claim, bulk in and out, and close when the device goes away. Connect uses Web Serial where the browser has it and WebUSB otherwise. Tested in Node against a fake `USBDevice`, then on the tablet. The USB IDs are those in DaisyFX's protocol document.
- [x] 9c: touch (done 2026-12-12; tested in Node, and in the browser with a phone emulated, where every button, menu, field, slider, drag handle and tree row in the page, the configuration editor and the chain editor measured at least 44 px; at 800 × 1280 and 1280 × 800 with the touch styles forced, as tablet sizes do not emulate touch; drags made with simulated touch pointer events, a control onto a knob and an effect type into the tree, with Undo; scrolling while a drag is held near the page's edge. The simulated pointers made `setPointerCapture` throw, as the browser had no such pointer; capture is now tried and a refusal ignored, not checked again in the browser. Not yet tried with a real finger on a tablet: that is part of section 11). Controls at least 44 CSS pixels on a touch screen (`pointer: coarse`), knob and parameter drags that work with a finger without scrolling the page (the drag handles already set `touch-action: none`; check long-press and scrolling), and layouts for a tablet held either way (about 800 × 1280 and 1280 × 800). Checked in the browser with touch emulation against the demo, then on the tablet.
- [x] 9d: installable and offline (done 2026-12-12: tested in Node with an in-memory cache, including the file list against the repository; checked in the browser on localhost with `?sw`: the worker kept the app's 64 files, the page opened and the demo connected with the server stopped, a file outside the app went to the network, and a changed stylesheet was offered with Reload and applied only when Reload was pressed; the manifest and icons load. A first try stalled, as the worker left fetched bodies unread; fixed by reading each as it arrives. Installing, and offline with a pedal, are for the owner: [hardware-check.md](docs/hardware-check.md) section 12). A web manifest and the app's own icons (made here, no third-party art); a service worker that keeps the app's own files so it opens without a network. Never from its cache: the firmware index and firmware files (DaisyFX's Pages site, same host as the app), which go straight to the network as they do now, and the Find releases button says so when offline. A new version of the app is offered with a Reload button (the owner's decision), never applied in the middle of an edit. Offline, the demo and a connected pedal work as online; a firmware file chosen from the device can still be written.
- [ ] 9e: finish. Docs (architecture, design README's browser constraint, README), and a hardware-check section for the tablet: connect, edit, save and back up sounds, the chain editor by touch, install and open offline, and firmware update on the tablet, run by the owner.

Decided by the owner (2026-12-12): 9a comes first; a new app version is offered with a Reload button; the app keeps no copy of the pedal's effect list, as the pedal gives it on every connection and the demo works offline. Still to record in 9a: which tablet.

## Phase 10: protocol version 15

Planned 2026-12-12, from the open points under "Protocol document issues" below, read in DaisyFX at 9df7128 (v0.7.0), document and firmware. Decided by the owner (2026-12-12) where marked. As before, the DaisyFX document changes first, the firmware is changed in a DaisyFX session, and the app follows.

Found in the firmware at 9df7128: the sound list's version is a counter in memory that starts at 1 at each start-up and goes up with every change; `STATE` is sent whenever its bytes change, so a new flag is announced without more work; the sound menu refuses `SET_PARAMETER`, `SELECT_SOUND`, `SAVE_SOUND`, `PUT_SOUNDS`, `PUT_CONFIGURATION` and others with `BAD_STATE`; and at start-up a sound counts as unplayable only for a chain the pedal lacks or another schema version, so one whose values do not fit its chain at the same schema version, which only `PUT_CONFIGURATION` can store, is played with whatever its values do.

- [x] 10a: protocol version 15, in DaisyFX's document, then the firmware (done: committed in DaisyFX at 4da0db5 and released as v0.8.0, tagged 2026-12-13 at 72d41a3; checked on a stereo pedal by the owner in hardware-check section 13. Written 2026-12-12: the firmware made in the DaisyFX session, which reports both builds, all ten host suites and `chainc --check` passing; here the code change was read, both builds and the link host tests (282 checks) were run again, and the other suites were not; the version check runs on every page, so a list changed partway through an upload is refused too):
  - `PUT_SOUNDS` carries the list version the app read (u16, on every page); when the last page arrives, a list that has changed since is refused with a new error code, `CHANGED` (8), and nothing is written. Always checked, with no way to skip it (the owner's decision): the app reads the version just before its confirmation, a restore from backup included.
  - `STATE` flag bit 6: the sound menu is open.
  - A configuration's sounds whose values do not fit their chains at the same schema version are kept as invalid at start-up (shown `Invalid`, audio passed through, logged), as other unplayable sounds are (the owner's decision; refusing them in `PUT_CONFIGURATION` would need each chain's parameters without building it).
  - Written down, with no change to the wire: the parallel block's settings' ranges and defaults (from DaisyFX `docs/design/chains.md`) in the chain record's section; the configuration record stays in DaisyFX `docs/design/configurations.md`, which the protocol links (the owner's decision), so that point is closed.
  - Host tests and the DaisyFX test page in step; both builds; a release (v0.8.0) after the owner's hardware check.
- [x] 10b: the app on version 15 (2026-12-12; `npm test` passing, and checked in the browser against the fake pedal; on a stereo pedal by the owner in section 13). Published 2026-12-13, after DaisyFX v0.8.0, as a published app on version 15 offers a v0.7.0 pedal only firmware update. `PUT_SOUNDS` sends the list version read just before the confirmation, and `CHANGED` says the sounds changed on the pedal and reads them again, keeping the user's draft to compare; the sound-menu flag replaces the guess after `BAD_STATE` (`src/model/session.js`, `src/model/sounds.js`), with a note while the menu is open and the buttons it would refuse disabled; the configuration upload's warning says what the pedal does with an unfitting sound. The fake pedal and its tests in step.
- [x] 10c: finish. Docs, a hardware-check section (the sound menu shown while open; a change on the pedal between reading and uploading sounds refused; an unfitting sound in an uploaded configuration), run by the owner. Written 2026-12-12 as hardware-check section 13, with the docs brought up to date (and a write or save the pedal cannot take now says why rather than doing nothing). The owner reported on 2026-12-13 that section 13 passed on a stereo pedal with v0.8.0; step 6, the amp build, was not run. The same day the owner updated a pedal from v0.7.0 with the published app, after a fix (d3b1983) to the update confirmation, which since 9a had not opened for a real pedal.

## Phase 11: protocol version 16

Planned 2026-12-13, from the open point under "Protocol document issues" below, read in DaisyFX at fb4bc4c (v0.8.0 and later), document and firmware. Decided by the owner (2026-12-13) where marked. As before, the DaisyFX document changes first, the firmware is changed in a DaisyFX session, and the app follows.

Found in the firmware at fb4bc4c: `PUT_CONFIGURATION` checks nothing about the sound list. When the last page arrives it decodes the record, checks what it can, and if the configuration has sounds writes them over the pedal's stored list, so a sound saved on the pedal after the app read the configuration is lost. The sound list's version (`SoundList::version_`) starts at 1 at every start-up, so a version read before a restart can equal a different list's after it (read at 1, a save on the pedal, a power cycle, 1 again); that affects `PUT_SOUNDS` as well. libDaisy (03fa8c51) has the processor's true random number generator, `daisy::Random::GetValue()`, set up by `System::Init` and returning 0 if it fails.

- [x] 11a: protocol version 16, in DaisyFX's document, then the firmware (written 2026-12-13, not yet committed in DaisyFX: the document here, the firmware, host tests, test page and design docs in the DaisyFX session, which reports both builds, all ten host suites and `chainc --check` passing; here the code change was read, both builds, the link host tests (282 checks) and the configuration host tests (2037) were run again, and the other suites were not; nothing checked on a pedal):
  - Every `PUT_CONFIGURATION` page starts with the sound list version the app read (u16), before start and total, as `PUT_SOUNDS`' pages do.
  - It is compared once, when the last page arrives, and only when the configuration has sounds (the owner's decision): one without sounds leaves the list alone, and nothing is written before the last page, so an earlier check gains nothing. A list that has changed gets `CHANGED` (8), and nothing is written, the configuration included. No way to skip it, as for `PUT_SOUNDS`.
  - The list version starts at a different value at each start-up, from `daisy::Random::GetValue()` (a fixed start if that returns 0), and the document says a version read before a restart says nothing about the list after it (the owner's decision).
  - Host tests and the DaisyFX test page in step; both builds.
- [x] 11b: the app on version 16 (written 2026-12-13, not committed; `npm test` 331 passing; checked in Chrome against the demo pedal: the editor's confirmation warns after a save on the pedal and after a reconnect, a save during the confirmation is refused with the editor's draft kept, the upload after a reconnect goes through, and a file upload is refused the same way; nothing checked on a pedal, and the app must not be published before DaisyFX v0.9.0):
  - The configuration store's `read()` returns the list version its sounds come from (it already reads the version before and after). The editor keeps it with its draft.
  - Upload, from the editor: just before the confirmation the app reads the list version again. If it moved, the confirmation says the pedal's sounds changed since the editor read them (a sound saved or moved on the pedal) and that replacing the configuration loses that change; confirming sends the version just read, so the pedal still refuses a change made while the question is open (the owner's decision, as for sound writes).
  - Upload from a file: the version is read just before the confirmation, which already says the file's sounds replace the pedal's.
  - `CHANGED` says the pedal's sounds changed during the confirmation and nothing was written; the editor keeps the draft.
  - The app forgets any list version it holds (the editor's, and a sound write's) when the pedal disconnects, so it never sends one from before a restart (the owner's decision); after a reconnect the editor's next upload is treated as changed.
  - The fake pedal in step (the list version on configuration pages, `CHANGED`, a random start), and tests.
- [x] 11c: finish. Docs and a hardware-check section (a sound saved on the pedal while the editor is open is warned about; one saved while the upload's confirmation is open is refused and nothing changes; a configuration without sounds uploads whatever the list does), run by the owner; then DaisyFX v0.9.0 and publishing the app, as in phase 10. Docs and hardware-check section 14 written 2026-12-13 (not committed), with the protocol issues marked resolved; the owner reported on 2026-12-13 that section 14 passed on a stereo pedal, with a build of the uncommitted DaisyFX changes and the app served from this repository; step 7, the amp build, was not run. The changes were committed (DaisyFX bcf6ec8, the app 7373961), DaisyFX v0.9.0 was tagged on bcf6ec8 and released by its workflow on 2026-12-13 (after a first run failed because of a release made by hand), and the app speaking version 16 was then published.

## Protocol document issues

Points in DaisyFX `docs/protocol.md` to resolve there, not here. Until then the app takes the assumption given.

None open.

Resolved in version 16 (phase 11, in DaisyFX's document, not yet released): `PUT_CONFIGURATION` carries the sound list version the app read and a configuration with sounds is refused with `CHANGED` if the list has changed, so a sound saved on the pedal after the configuration was read is no longer lost without a warning; and the sound list's version starts at a different value at each start-up, so a version read before a restart says nothing about the list after it.

Resolved in version 15 (raised at fb1d6d0, protocol version 12): `STATE` says whether the sound menu is open (flag bit 6), so the app no longer guesses after a `BAD_STATE`; `PUT_SOUNDS` carries the list version it replaces and a changed list is refused with `CHANGED`; the parallel block's settings' ranges and defaults are in the chain record's section; a configuration's sound whose values do not fit its chain is invalid at startup; and the configuration record stays in DaisyFX `docs/design/configurations.md`, which the protocol links (the owner's decision).

Resolved in version 13 (raised in phase 8 planning, DaisyFX ff367de): how many knobs, encoders, footswitches and display rows a pedal has (now in `INFO`); which button index is which, settled by ending encoder and button bindings for effects and chains (a push binding is now an encoder's push, for settings only); and whether two controls may share a knob (they may).

Resolved in version 12 (raised at a26baa4): the version in the header; the compatibility table's order; which replies carry the request's sequence number (all of them); that every chain control record has every field, and the pedal refuses kind-specific fields that are not empty, 255 or 0 for other kinds; what a time value means in tempo mode (always milliseconds; a beat length unless the effect has a separate tempo); further `VALUES_CHANGED` are notifications with sequence number 0; the JSON form of chains and configurations, now in DaisyFX `docs/design/chain-json.md`; a configuration's sounds replace the stored sound list on upload, as the app's confirmation says (`configurations.md` was wrong); and the processor levels compare the larger of a chain's two figures, which the app now does.

Resolved in versions 5 to 11 (raised at v0.4.0-1-g8e30c4b): `PRESET`'s sequence number, record lengths in `EFFECT_DESCRIPTION`, the log level after the pedal treats the app as gone, start-up timing, control indices, USB IDs, one request at a time and the timeout. Not checked again: DaisyFX's test page comparing a firmware file's name with `info.name`.

## Open questions

None open. Settled: the amp build's specifics (mono FX loop, cab simulator) stay as the app shows them now, the cab simulator's settings in the Settings section (phase 6d) (the owner, 2026-12-13).

## Next task

Phases 8a to 8d are done (8c's and 8d's hardware checks passed for the owner): DaisyFX v0.7.0 (tagged 2026-12-12 at 9df7128, after hardware-check section 10; published with the stereo and amp sizes of local builds of that commit, SHA-256 not compared) has protocol version 14. Open hardware checks: the amp build (section 8 step 11, section 10 step 7, section 13 step 6 and section 14 step 7, unless the owner ran them), sections 1 to 7 (phases 6 and 7), which can be run with v0.8.0, and section 12 (installing and offline use, with the icons and files as changed on 2026-12-13). Phase 9 is planned and decided (2026-12-12), and 9a's support line is built; it is published (683af3e). The owner's tablet trial (section 11) waits for the next hardware version with USB-C, and 9b with it; 9c (touch) and 9d (installable and offline) are built; the owner's check of 9d is hardware-check section 12, and 9e (finishing) follows the tablet trial. Phase 10 (protocol version 15) is done: DaisyFX v0.8.0 (tagged 2026-12-13 at 72d41a3) has protocol version 15, the app speaking it is published (2026-12-13), and section 13 passed on a stereo pedal; its step 6, the amp build, is open. Phase 11 (protocol version 16: the sound list version in `PUT_CONFIGURATION`, and a version that does not repeat across restarts) is done: DaisyFX v0.9.0 (tagged 2026-12-13 on bcf6ec8) has protocol version 16, the app speaking it is published (2026-12-13), and section 14 passed on a stereo pedal; its step 7, the amp build, is open. Do not connect to a pedal unless the owner asks.
