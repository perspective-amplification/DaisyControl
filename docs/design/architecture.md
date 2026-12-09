# Architecture

How the app's files are arranged and how the parts depend on each other. Only what is marked **built** exists; the rest is the agreed layout for the phases in [roadmap.md](../../roadmap.md), recorded here so new code lands in the right place.

## Principles

- Plain JavaScript ES modules loaded directly by the browser: no build step, no bundler, no framework. Imports use explicit relative paths with the `.js` extension.
- Code that frames, encodes and decodes messages has no DOM or browser device APIs, so Node tests it directly.
- The transport (Web Serial now, WebUSB later if Android needs it) is a small module behind one interface. Tests and the demo mode use an in-memory transport connected to a fake pedal.
- Files start with `// @ts-check` so editors check types from the JSDoc comments ([jsconfig.json](../../jsconfig.json)). Nothing runs the checker in CI yet.

## Layout

| Path | Contents | Status |
| --- | --- | --- |
| `index.html`, `style.css` | The page: pedal connection, effect, presets, firmware details and update, log, browser support | **Built** (phases 2 to 5) |
| `src/app.js` | Entry point: wires the page to the connection | **Built** (phase 2) |
| `src/link/` | Protocol code, free of DOM and device APIs | **Built** (phase 1) |
| `src/transport/` | Transport interface, Web Serial transport and the in-memory transport | **Built** (phase 1); Web Serial checked only against a stand-in port, not a real device |
| `src/fake/` | Fake pedal, its demo effects, `demo.js` for demo mode, and `fake-dfu.js`, a fake update-mode device | **Built** |
| `src/firmware/` | Firmware checks (`checks.js`: identity record, release index, write range; no device code) and the WebUSB DFU writer (`dfu.js`, using webdfu) | **Built** (phase 5); the writer not yet used with a real device |
| `src/model/` | State the page shows, without DOM code: `connection.js`, `effect.js`, `session.js`, `presets.js`, `backup.js`, `updater.js` | **Built** (phases 2 to 5) |
| `src/ui/` | Panels: `connect-panel.js`, `effect-panel.js`, `presets-panel.js`, `firmware-panel.js`, `info-panel.js`, `log-panel.js`, `support.js`; `dialog.js` for confirmations | **Built** (phases 2 to 5) |
| `test/` | Node tests (`*.test.js`), run with `npm test`; `helpers.js` connects a client to the fake pedal | **Built** |
| `vendor/` | Vendored third-party code, listed in [third-party.md](../third-party.md): webdfu, loaded by `index.html` as plain scripts | **Built** (phase 5) |
| `.github/workflows/` | `test.yml` runs `npm test`; `pages.yml` publishes the site | **Built** |

### `src/link/`

| Module | Purpose |
| --- | --- |
| `bytes.js` | Bounds-checked byte reader and writer: u8, u16, u32, f32 little-endian, strings with a u8 length |
| `crc16.js` | CRC-16/CCITT-FALSE |
| `cobs.js` | COBS encode and decode |
| `frame.js` | Frame encode and decode, and a streaming frame reader that splits on `0x00`, discards oversized frames and resynchronises at the next delimiter |
| `protocol.js` | Message type codes, error codes, enumerations, the protocol version the app speaks, and which features each pedal protocol version has |
| `messages.js` | Encode and decode for both directions, so the app and the fake pedal share one codec; preset record rules |
| `client.js` | Request layer: sequence numbers, reply matching, timeouts, typed errors, notifications and logs delivered separately |
| `paging.js` | Reading the effect list, an effect description and values across several messages |

Because the app and the fake pedal share `messages.js`, a codec mistake could go unnoticed in tests that only pass messages between them. Tests therefore also compare against byte sequences written out by hand from the tables in the protocol document.

## Transport interface

Defined in `src/transport/transport.js`:

```js
/** @typedef {object} Transport
 *  @property {() => Promise<void>} open
 *  @property {(bytes: Uint8Array) => Promise<void>} write
 *  @property {() => Promise<void>} close
 *  @property {boolean} isOpen
 *  @property {(chunk: Uint8Array) => void} onData   set by the client; called with each chunk received
 *  @property {(reason: 'closed'|'disconnected'|'error', err?: Error) => void} onClose
 */
```

Received data is pushed to `onData`; the Web Serial transport runs its own read loop and reports a removed cable as `onClose('disconnected')`. Choosing a port needs a user gesture and happens outside the transport: a Web Serial transport is constructed with a `SerialPort` the user has already chosen. A read that fails with `NetworkError` (Chrome's "The device has been lost.", which can come before the port's `disconnect` event) is reported as `disconnected`, not as an error. `web-serial.js` also has `webSerial()`, `requestPort()` and `knownPorts()` for choosing a port; no USB device filter is applied, because the protocol document does not give the pedal's USB IDs. After a pulled cable it releases the port so it can be opened again; that has not been checked against a real device.

The in-memory transport (`createMemoryPair()`) is a connected pair that delivers data in order, optionally in chunks of a fixed size, and can inject bytes and simulate a disconnect. `peerOpen` tells the fake pedal whether anything is reading, which stands in for the pedal's 250 ms transmit check.

## Request layer

`PedalClient` in `src/link/client.js`:

- Sequence numbers 1 to 255, wrapping. A reply is matched by sequence number and must be a type that can answer the request.
- An `ERROR` reply rejects the request with `PedalError` (code and request type); a missing reply with `TimeoutError`; a reply of the wrong type or one that cannot be decoded with `ProtocolError`; a connection that closes while waiting with `ConnectionClosedError`. The default timeout (500 ms) is the app's choice: the protocol does not give one.
- Messages with sequence number 0 are delivered as events (`client.on(...)`): `log`, `notification` (`STATE`, `VALUES_CHANGED`) and `pedalError` (`ERROR` for a frame the pedal could not read). A `STATE` or `VALUES_CHANGED` that answers no request in flight is still delivered as a notification, because it says how the pedal is now; this also covers further `VALUES_CHANGED` messages after a reply, whose sequence number the document does not state. Other late replies are counted in `client.stats` and emitted as `unmatched`; frames the app cannot read are counted and emitted as `frameError`.
- One request is in flight at a time, because the protocol does not say the pedal accepts more.
- `hello()` sends the app's protocol version and returns `INFO` with `features` from `featuresFor()` in `protocol.js`: whether the version is supported (1 to 4) or newer than the app, and whether it has effects (2), editing (3) and presets (4).
- `putPreset`, `deletePreset` and `enterBootloader` exist on the client, but the UI may call them only from an explicit user action with a confirmation (AGENTS.md).

`src/link/paging.js` reads a whole effect list, description or set of values. It stops with a `ProtocolError` if a page starts in the wrong place, the total changes, a page is empty before the end, items exceed the total, or a page is about a different effect.

## Connection

`Connection` in `src/model/connection.js` owns one link to a pedal and has no DOM code, so Node tests it against the fake pedal. A link comes from a factory (`{ transport, dispose? }`), kept so `reconnect()` can make a new one the same way: a `WebSerialTransport` for a real port, or `createDemoLink()` for demo mode.

States: `disconnected`, `connecting`, `connected`, `unresponsive` (pings missed) and `lost` (the port went away without the user disconnecting). Each state change carries a plain-language message where there is something to say, such as why a connection failed or which features an older firmware lacks (`describeVersion`).

- Connecting opens the transport, sends `HELLO`, then `SET_LOG_LEVEL` with the level chosen in the page. `HELLO` is sent again after each timeout until a deadline (5 s for Connect, 10 s for an automatic reconnect), because a pedal that has just been plugged in does not answer until it has finished starting. Disconnect cancels the wait.
- While connected it sends `PING` every 2 s; two missed replies make it `unresponsive`. When the pedal answers again it sends `HELLO` and the log level again.
- It sends nothing that changes or erases anything on the pedal.
- Events: `state`, `info`, `log` (pedal `LOG` messages and the app's own notes, as one kind of entry) and `notification`.

The page (`src/app.js`) sends nothing on load. Connect needs a click; the one automatic action is reconnecting when the browser's `connect` event reports a port coming back while the connection is `lost`.

## Effects and editing

`src/model/effect.js` builds an effect from its description records: a tree of nodes in pre-order, each with its routing, children and parameters. The records are checked first (node order, parents, parameters after their node and not repeated, finite numbers, minimum not above maximum, enums with options), and a faulty description is an `EffectError` with a plain message. Only node 0's parameters of a known kind are editable. It also has the text helpers the page uses: display order (by display row, hidden last), how a parameter is bound (control indices shown counting from 1, which the protocol document does not confirm) and values as text. Steps, ranges and values arrive as 32-bit floats and are tidied for display.

`PedalSession` in `src/model/session.js` keeps the pedal's state, effect list and current effect, on top of `Connection`, with no DOM code:

- On every connection it reads the effect list, subscribes (protocol version 3 and later; `GET_STATE` on version 2) and reads the current effect's description, which carries its values.
- A `STATE` with a new effect index reads that effect. `VALUES_CHANGED` that arrive while it is being read are queued and applied in order afterwards.
- `setParameter` merges rapid edits: per parameter, one `SET_PARAMETER` in flight and at least 40 ms between them, sending only the latest value. The value in the pedal's reply is what is shown.
- `selectEffect`, `setBypass` and `loadPreset` are sent only from the page's controls; refusals are explained from the pedal's mode (`explainRefusal`).
- `canEdit` (effect mode, connected, version 3 or later) and `canAct` (effect or preset mode) decide which controls are enabled.

`EffectPanel` in `src/ui/effect-panel.js` shows the mode and flags, the effect choice, bypass and preset slot, and the tree: one block per node, with each parameter's control (slider and number, list, or read-only value for derived parameters), its default and a Reset button, and how it is reached on the pedal. Values arriving from the pedal update the rows in place; a slider being dragged is not moved under the pointer and shows the pedal's value when released.

## Presets

`PresetStore` in `src/model/presets.js` holds the 16 slots, read with `GET_PRESET` on every connection to a pedal with protocol version 4 or later, and again on Refresh; reading changes nothing. The pedal does not announce preset changes made on the pedal, so the list can be out of date until refreshed.

Writes go only through `saveCurrent`, `rename`, `remove` and `restore`, which the page calls only after the user confirms in a dialog (`askConfirm` in `src/ui/dialog.js`: modal, Cancel focused first, Escape cancels, text set with `textContent`). Each write is followed by reading the slot back, so the list shows what the pedal stored. Saving makes a record of every node 0 parameter of the current effect. Rename reads the slot, then writes it back with the new name, as the protocol has no rename. Names are checked before sending (at most 23 printable ASCII characters). Refusals are explained: `BAD_STATE` as the pedal's preset edit menu being open, `STORAGE_FAILED` as the slot keeping what it had.

`src/model/backup.js` makes and reads the backup file ([preset-backup.md](preset-backup.md)) and plans a restore. The plan compares each slot of the file with the pedal and checks each preset against the pedal's own description of its effect (read once per effect), with the same checks the protocol document lists for `PUT_PRESET`; a slot that fails cannot be chosen. Slots that differ and are not empty in the file are chosen by default; emptying a slot is offered but never chosen by default. `restore()` writes the chosen slots one at a time: a refusal is reported and the rest carry on; a lost connection or a pedal that stops answering ends it, and the slots not yet written are reported as such.

`PresetsPanel` in `src/ui/presets-panel.js` shows the slot table (made once and updated in place, so focus stays put), the backup and restore buttons, and the restore preview with a checkbox and a result per slot.

## Firmware update

Follows DaisyFX `docs/firmware-update.md`, ported from its `tools/link-test/dfu-update.js`.

`src/firmware/checks.js` has no device code. It finds the file's identity record (exactly one `PAFWID01`), checks a file against the pedal's INFO (firmware name, platform, bootloader present, at most 480 KB; warnings for the same, an older or an incomparable version), reads the release index (schema 1, file URLs resolved against the index and kept only if on the same site), checks downloads by size and SHA-256, compares `git describe` versions (a development build is newer than its release), and checks the write range: from `0x90040000`, through writable and erasable segments only, with the last erased sector ending at or before `0x90780000`.

`src/firmware/dfu.js` is the WebUSB side, using the vendored webdfu: it finds or requests the update-mode device (`0483:df11`), chooses the DFU interface whose memory map covers `0x90040000`, checks the write range again against the map webdfu itself parsed, and writes. An access error when opening the device is marked as a likely missing Windows driver.

`Updater` in `src/model/updater.js` runs an update in phases (ready, entering, waiting, select, writing, restarting, done or failed), with no DOM code. `ENTER_BOOTLOADER` is sent only from `update()`, which the page calls after the user confirms. Before sending it, the updater tells the connection to expect the restart (`Connection.expectRestart`), so the closing port is logged as expected rather than as a failure. If the browser has not yet been allowed to use the device in update mode, the page shows Select pedal in update mode, as the browser's chooser needs a click; if nothing appears within 10 s, or the chooser is closed, the Windows driver steps are opened. After writing, the updater waits for the next connection (the existing auto-reconnect when the serial port comes back) and compares the version in INFO with the file's. `recover()` writes to a pedal caught in the bootloader's window after power-up, or chosen in the browser, checked against the build the user chose; it is offered only while no pedal is connected.

In demo mode the updater uses `createFakeDfu()` instead of WebUSB, checks files as if the demo pedal ran DaisyFX, and after the simulated write the demo pedal comes back reporting the file's version.

`FirmwarePanel` in `src/ui/firmware-panel.js` shows the release list (fetched only when asked), the chosen file with its errors and warnings, the confirmation, status and progress, the recovery area and the Windows driver steps.

## Fake pedal

A class that implements the pedal side of the protocol document over the in-memory transport: silent until a valid frame, `INFO` then buffered logs on `HELLO`, the four modes with `BAD_STATE` refusals, parameter clamping and rounding, compound effects setting their children, notifications after `SUBSCRIBE`, 16 preset slots with `PUT_PRESET` validation, bootloader entry, and a configurable protocol version so older pedals can be imitated. Tests drive its notification check and simulated controls directly; demo mode runs the check on a 33 ms timer.

`FakePedal` in `src/fake/fake-pedal.js` also offers, for tests and demo mode: simulated controls (`turnKnob`, `selectEffectOnPedal`, `setMode`, `setPresetMenuOpen`, `setMetronome`), `log()`, `tick()` and `startTicking()`, a cap on items per page to test paging, a record of every message sent (`sent`), and faults to inject (`dropReplies`, `corruptNextReply`, `storageFails`).

Where the protocol document leaves a choice open, the fake pedal's choice is noted in a comment: for example, a list request starting exactly at the total gets an empty page, a `SET_PARAMETER` for any effect other than the current one is `BAD_STATE`, and an empty or invalid preset slot reports effect index 255.

Its effects (`src/fake/fake-effects.js`) are fictional, with keys starting `demo_`, chosen to cover every parameter kind and flag in the protocol: `demo_delay` and `demo_tremolo` (single effects), and `demo_chain`, a series compound of a tremolo and a parallel group (`demo_split`) of two delays, whose own knobs set its children. They are not the effects of any real firmware, and demo mode says so in a banner.

Demo mode (`src/fake/demo.js`) starts the fake pedal with three made-up presets, one of them for an effect it does not have (so invalid), connects to it over the in-memory transport, runs its 33 ms notification check, and writes a demo log message every few seconds. `demoControls()` drives the page's "Simulate the pedal" buttons: turning a knob, stepping to the next effect, toggling the tuner and opening or closing the preset edit menu, which the page then follows through notifications.

When the fake pedal changes effect it notes the new effect's values at once (`switchEffect`), so changes after the switch are notified and the switch itself is not.
