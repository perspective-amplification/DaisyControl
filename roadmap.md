# DaisyControl roadmap

Proposed work, in the order it is intended to be built. Phases 0 to 4 are done, including the owner's hardware checks. Phase 5 is built and checked in Node, in demo mode and by the owner on the stereo build; the amp build and recovery are still to be checked on hardware. Nothing else is implemented yet. When a phase is done, tick its items, say what was checked and how (Node tests, browser against the fake pedal, or real hardware), and move the description of how it works into `docs/design/`.

## Goal

A browser app, hosted on GitHub Pages, that connects to a Daisy pedal over USB serial and lets the user:

- see the current effect, whether a single effect or a chain of effects, and edit every parameter;
- select effects and presets, and bypass the pedal;
- back up, restore and manage presets;
- update the firmware without build tools;
- later, build effect chains by drag and drop and upload them, and choose which controls on the pedal drive which parameters.

Targets: Chrome or Edge on Windows first, then Android tablets. Not planned: Apple devices, USB MIDI or DAW control.

## Dependencies on DaisyFX

The app can only do what the protocol offers. Protocol version 4 (firmware constant `kProtocolVersion`; in DaisyFX release v0.4.0 and described in `docs/protocol.md`) covers connection and logging, bootloader entry, effect list and description, parameter values, editing and notifications, and presets. Phases 1 to 5 below need nothing more.

Chains (phases 6 and 7) need new protocol messages and firmware work that are phases 6 and 7 of the DaisyFX roadmap. Change the protocol document in DaisyFX first, then build the app side. Until then the app side can be designed and prototyped against the fake pedal only.

Support protocol versions by feature: connect to any firmware (`HELLO` always gets `INFO`), say clearly when the version is not supported, and turn off only the features the pedal's version lacks (for example presets on version 3).

## Decisions so far

- The app is its own repository, DaisyControl, separate from the firmware and the hardware.
- Plain HTML, CSS and JavaScript modules with no build step, served as static files. Vendored dependencies only, no CDN. No framework for now; revisit before phase 6 if the chain editor needs one.
- Web Serial is the transport for the control link, behind a small interface so a WebUSB transport can be added if Android needs it. WebUSB (with vendored webdfu) is used for firmware update.
- Hosted on GitHub Pages (a secure context, needed by both APIs). The test page in DaisyFX stays as a developer tool and is not the app.
- Firmware is fetched from the DaisyFX Pages site (`firmware/index.json`), never committed here.
- A fake pedal in the tests and in a "demo" mode lets the app be built and checked without hardware.
- Licence GPL-3.0-or-later, like DaisyFX.
- Static checking: source files start with `// @ts-check` and [jsconfig.json](jsconfig.json) lets editors check them from JSDoc. No TypeScript or linter is installed and CI does not run a checker; revisit if type errors start slipping through.
- The fake pedal's effects are fictional, with keys starting `demo_`, designed to cover every parameter kind and flag in the protocol. They are not copied from DaisyFX, and demo mode says they are not real firmware effects.
- The request layer keeps one request in flight at a time and times out after 500 ms by default, because the protocol document specifies neither.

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
- [ ] Hardware check by the owner: edit single and compound effects, and confirm knob pickup behaves as `docs/protocol.md` describes.

## Phase 4: presets

Needs protocol version 4, which DaisyFX v0.4.0 and later have.

Checked: 135 tests pass in Node v26.14.0 (`npm test`). The page was checked in Chrome (the Claude desktop app's browser pane) in demo mode only: the slots were read, including an invalid preset; saving to an empty slot through the dialog, with a name the pedal cannot show refused as typed; a delete refused while the demo pedal's preset edit menu was open, then two deletes; a backup file, and a restore from it that ticked the two changed slots, skipped the same and invalid ones and wrote the two; a file from a newer version refused; Escape cancelling a dialog with nothing sent; no console errors. Not yet checked with a real pedal.

- [x] Show all 16 slots with name, effect and status (empty, valid, invalid), reading with `GET_PRESET` on every connection and on Refresh. The pedal does not announce preset changes made on the pedal, so the page says they show after Refresh.
- [x] Load a preset, rename it, delete it, and save the current effect's values into a slot, each with a confirmation naming the slot and what will be replaced, and saying the pedal passes the signal dry for about 0.1 s. Rename re-reads the slot and writes it back with the new name (the protocol has no rename). Names are checked as typed. Each write is followed by reading the slot back.
- [x] Back up all slots to a versioned JSON file, keeping invalid presets as stored; restore from one, checking each preset against the pedal's own description of its effect before sending, with a preview to choose slots, one confirmation listing the changes, and a result for each slot (refusals reported and the rest carried on; a lost connection stops the restore).
- [x] Define and document the backup file format: [docs/design/preset-backup.md](docs/design/preset-backup.md), version 1.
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

## Phase 6: chain editor

Depends on DaisyFX phase 6 (chain description format) and the protocol messages that go with it. The owner is driving that work from DaisyFX; this app's part starts once the chain format and messages are in DaisyFX `docs/protocol.md`.

- [ ] Agree the chain model and the protocol messages in DaisyFX first; then add them to the fake pedal.
- [ ] A chain model in the app with validation: series and parallel groups, nested; effects with fixed and exposed parameters; mappings from controls to parameters, including scale, offset and inversion.
- [ ] Capacity estimate: total the cost table the pedal reports (instances, external RAM, heap, CPU) and warn or refuse before upload, with the thresholds the firmware reports.
- [ ] A drag and drop editor that works with mouse and touch, keyboard operable, with undo and redo.
- [ ] Upload, validation errors from the pedal shown clearly, and reading back and showing the chains already stored.
- [ ] Save and load chains as files; keep factory chains readable as examples.
- [ ] Decide if a framework or library is needed for the editor; if so, vendor it and record the licence.

## Phase 7: control mapping on the pedal

- [ ] A picture of the pedal's controls (6 knobs, 2 encoders with buttons, 4 footswitches, expression input), driven by the board's control indices.
- [ ] Propose a mapping for a chain from the macro roles (Mix, Depth, Rate, Feedback, Subdivision on knobs 1 to 5), let the user drag parameters onto controls, and show the deeper parameters that only the app reaches.
- [ ] Upload the mapping with the chain; needs the matching firmware messages.

## Phase 8: Android tablets and offline use

- [ ] Test wired Web Serial on the target tablet; add a WebUSB transport behind the transport interface if it does not work.
- [ ] Touch-sized controls and layouts for a tablet.
- [ ] Installable, cached app (web manifest and service worker). Never serve a stale firmware index or binary from the cache.
- [ ] Test firmware update on a tablet separately.

## Protocol document issues

Points in DaisyFX `docs/protocol.md` (read at v0.4.0-1-g8e30c4b; rechecked at 47f5664, which changed only the version header) to resolve there, not here. Until then the app takes the assumption given.

- The list of replies that carry the request's sequence number omits `PRESET`. Assumed: it carries it.
- Node and parameter records in `EFFECT_DESCRIPTION` have no length, so a field added to a record later breaks older apps (only the last record of a message could grow). Worth settling before the chain messages of phase 6.
- Not stated: whether the log level set with `SET_LOG_LEVEL` survives the pedal treating the app as gone. Assumed not: the app sends it again after every `HELLO`.
- Not stated: how soon after its serial port appears a pedal answers `HELLO`. On the owner's stereo build its start-up log ran to about 2.8 s, and a `HELLO` sent as soon as the port appeared was not answered. The app now retries for up to 10 s.
- Control indices: the document does not say how a parameter's control index relates to the pedal's labels. The app shows index 0 as "Knob 1", which display names such as `K1 Mix` suggest; unverified.
- Tempo mode: the document says which enum switches a time parameter to tempo mode (option 1), but not what the time value means or whether it can be set while tempo mode is on. The app shows the switch's setting beside the time and leaves the time editable.
- The pedal's USB vendor and product IDs are not given, so the app cannot filter the browser's port chooser to show only pedals.
- DaisyFX's test page (`tools/link-test/dfu-update.js`) compares a file's firmware name with `info.name`, but INFO's field is the firmware name (`firmwareName` in this app); worth checking there. This app compares with the INFO firmware name.
- Not stated: the reply to an out-of-range preset slot (assumed `BAD_PAYLOAD`); whether the pedal accepts a request before answering the previous one (assumed not); the sequence number of further `VALUES_CHANGED` messages when the values do not fit in one reply; how long an app should wait for a reply.

## Open questions

- How the amp build's specifics (mono FX loop, cab simulator) appear in the app.
- Whether user chains must survive firmware updates, or may be cleared like presets (decided in DaisyFX).
- Whether to keep a copy of the pedal's description between sessions so the app can show the effect list offline.

## Next task

Phase 6 starts in DaisyFX: the chain format and its protocol messages are agreed and documented there first. When DaisyFX `docs/protocol.md` has them, read it (say which version) and propose a plan for this app's part of phase 6. Meanwhile, the owner's remaining hardware checks of phase 5 (above) are open: an update on the amp build, and a recovery. Do not connect to a pedal unless the owner asks.
