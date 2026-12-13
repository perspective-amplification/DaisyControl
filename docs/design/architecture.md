# Architecture

How the app's files are arranged and how the parts depend on each other. Only what is marked **built** exists; the rest is the agreed layout for the phases in [roadmap.md](../../roadmap.md), recorded here so new code lands in the right place.

## Principles

- Plain JavaScript ES modules loaded directly by the browser: no build step, no bundler, no framework. Imports use explicit relative paths with the `.js` extension.
- Code that frames, encodes and decodes messages has no DOM or browser device APIs, so Node tests it directly.
- The transport (Web Serial now, WebUSB later if Android needs it) is a small module behind one interface. Tests and the demo mode use an in-memory transport connected to a fake pedal.
- Files start with `// @ts-check` so editors check types from the JSDoc comments ([jsconfig.json](../../jsconfig.json)). Nothing runs the checker in CI.

## Layout

| Path | Contents | Status |
| --- | --- | --- |
| `index.html`, `style.css` | The page: pedal connection, sounds, effect, settings, configuration and its editor, firmware details and update, log, browser support | **Built** (phases 2 to 7) |
| `vendor/pa-style/`, `vendor/fonts/`, `src/ui/theme.js` | The look, from Perspective Amplification's [web app style standard](https://github.com/perspective-amplification/standards/blob/main/webapp-style/webapp-style-standard.md): its `pa-tokens.css` (colours, type, spacing and components, which `style.css` uses through its variables), the Inter and JetBrains Mono fonts, self-hosted, and the light, dark or system theme, kept in the browser's local storage | **Built** |
| `src/app.js` | Entry point: wires the page to the connection | **Built** (phase 2) |
| `src/link/` | Protocol code, free of DOM and device APIs | **Built** (phase 1) |
| `src/transport/` | Transport interface, Web Serial transport and the in-memory transport | **Built** (phase 1); Web Serial used with a pedal since phase 2 |
| `src/fake/` | Fake pedal, its demo effects, `demo.js` for demo mode, and `fake-dfu.js`, a fake update-mode device | **Built** |
| `src/firmware/` | Firmware checks (`checks.js`: identity record, release index, write range; no device code) and the WebUSB DFU writer (`dfu.js`, using webdfu) | **Built** (phase 5); the writer used by the owner on the stereo build, not yet the amp build |
| `src/model/` | State the page shows, without DOM code: `connection.js`, `effect.js`, `chain-text.js`, `session.js`, `sounds.js`, `sound-backup.js`, `settings.js`, `configuration.js`, `chain-json.js`, `chain-model.js`, `type-catalogue.js`, `config-draft.js`, `panel.js`, `updater.js` | **Built** (phases 2 to 5, protocol version 11 in phase 6a, 12 in 7a and 13 in 8a, sounds in 6b, chains in 6c, settings in 6d, configuration in 6e, chain JSON and model in 7b, the configuration draft in 7c, chain edits in 7d and 7e) |
| `src/ui/` | `edge-scroll.js` (scrolls the page while a drag is held near its top or bottom edge, as a finger busy dragging cannot scroll; used by both editors' drags). `support.js` (what the browser has, what it says it is, which operating system it runs on, and the note by Connect when the page cannot connect; the Windows driver help is shown only on Windows or when unsure). Panels: `connect-panel.js`, `sounds-panel.js`, `effect-panel.js`, `settings-panel.js`, `configuration-panel.js`, `config-editor.js`, `chain-editor.js` (with `chain-controls.js` and `chain-values.js`), `firmware-panel.js`, `info-panel.js`, `log-panel.js`, `support.js`; `param-row.js` for a parameter's or setting's control; `dialog.js` for confirmations; `dom.js` for small page-building helpers | **Built** (phases 2 to 6e, the configuration editor in 7c, the chain editor in 7d and 7e) |
| `manifest.webmanifest`, `icons/`, `sw.js`, `src/offline/` | Installing and offline use (phase 9d): the web manifest; the brand mark, favicon and install icons, made by `tools/make-icons.ps1` from the website's app icon; the service worker, a module that keeps the app's own files (`src/offline/app-files.js`, checked against the repository by a test) with the logic in `src/offline/offline-cache.js`, which Node tests with an in-memory cache. `src/ui/app-update.js` registers it and offers a newer version | **Built** (phase 9d) |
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
| `protocol.js` | Message type codes, error codes, enumerations, limits, and the protocol version the app speaks (12); `featuresFor()` says whether a pedal's version is supported, older or newer |
| `messages.js` | Encode and decode for both directions, so the app and the fake pedal share one codec. Description and settings records carry a length, so records with unknown tags are skipped |
| `records.js` | The byte records carried in pages: chain records (formats 1 and 2, with control records that may grow), the sound list and its rules, and the configuration record |
| `client.js` | Request layer: sequence numbers, reply matching, timeouts, typed errors, notifications and logs delivered separately |
| `paging.js` | Reading lists and byte records across several messages (effects, descriptions, effect type descriptions by key, values, chains, sounds, configuration, costs, settings), and writing byte records in pages (`PUT_SOUNDS`, `PUT_CONFIGURATION`) |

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
- An `ERROR` reply rejects the request with `PedalError` (code and request type); a missing reply with `TimeoutError`; a reply of the wrong type or one that cannot be decoded with `ProtocolError`; a connection that closes while waiting with `ConnectionClosedError`. Timeouts are the protocol document's: 1 s, and 5 s for requests that write flash (`SAVE_SOUND` and the last page of `PUT_SOUNDS` or `PUT_CONFIGURATION`). A timeout is also emitted as a `timeout` event, so the connection can start again.
- Messages with sequence number 0 are delivered as events (`client.on(...)`): `log`, `notification` (`STATE`, `VALUES_CHANGED`, `SETTINGS`) and `pedalError` (`ERROR` for a frame the pedal could not read). A `STATE`, `VALUES_CHANGED` or `SETTINGS` that answers no request in flight is still delivered as a notification, because it says how the pedal is now; this also covers further `VALUES_CHANGED` messages after a reply, whose sequence number the document does not state. Other late replies are counted in `client.stats` and emitted as `unmatched`; frames the app cannot read are counted and emitted as `frameError`.
- One request is in flight at a time, because the protocol does not say the pedal accepts more.
- `hello()` sends the app's protocol version and returns `INFO` with `features` from `featuresFor()` in `protocol.js`: whether the version is supported (only 12, until DaisyFX v1.0.0), older or newer than the app.
- `saveSound`, `putPage` (for `PUT_SOUNDS` and `PUT_CONFIGURATION`) and `enterBootloader` exist on the client, but the UI may call them only from an explicit user action with a confirmation (AGENTS.md). The page calls `saveSound` and `putPage` through `putSounds` only from the Sounds section, `putPage` through `putConfiguration` only from the Configuration section, and `enterBootloader` only from firmware update, each after a confirmation. `setSetting` is called only when the user changes a setting control or presses its Reset, without a confirmation, as a parameter edit is.

`src/link/paging.js` reads a whole effect list, description or set of values. It stops with a `ProtocolError` if a page starts in the wrong place, the total changes, a page is empty before the end, items exceed the total, or a page is about a different effect. The sound list starts again from the beginning if its list version or count changes while it is read, up to three times.

## Connection

`Connection` in `src/model/connection.js` owns one link to a pedal and has no DOM code, so Node tests it against the fake pedal. A link comes from a factory (`{ transport, dispose? }`), kept so `reconnect()` can make a new one the same way: a `WebSerialTransport` for a real port, or `createDemoLink()` for demo mode.

States: `disconnected`, `connecting`, `connected`, `unresponsive` (pings missed) and `lost` (the port went away without the user disconnecting). Each state change carries a plain-language message where there is something to say, such as why a connection failed or that the pedal's protocol version is not the app's (`describeVersion`). A pedal on another version stays connected so its firmware details and log can be seen and its firmware updated; nothing else is read.

- Connecting opens the transport, sends `HELLO`, then `SET_LOG_LEVEL` with the level chosen in the page. `HELLO` is sent again every 2 s, as the protocol document suggests, for up to 10 s, because a pedal that has just been plugged in does not answer until it has finished starting. Disconnect cancels the wait.
- When any other request times out, the connection sends `HELLO` and the log level again and reports itself connected, so the session reads everything again, as the protocol document says to.
- While connected it sends `PING` every 2 s; two missed replies make it `unresponsive`. When the pedal answers again it sends `HELLO` and the log level again.
- It sends nothing that changes or erases anything on the pedal.
- Events: `state`, `info`, `log` (pedal `LOG` messages and the app's own notes, as one kind of entry) and `notification`.

The page (`src/app.js`) sends nothing on load. Connect needs a click; the one automatic action is reconnecting when the browser's `connect` event reports a port coming back while the connection is `lost`.

## Effects and editing

`src/model/effect.js` builds an effect from its description records: a tree of nodes in pre-order, each with its routing, children and parameters. The records are checked first (node order, parents, parameters after their node and not repeated, finite numbers, minimum not above maximum, enums with options), and a faulty description is an `EffectError` with a plain message. Parameters of a known kind that are not derived are editable: node 0's, and a chain's free inner parameters (protocol version 9). It also has the text helpers the page uses: display order (by display row, hidden last), how a parameter is bound (with the labels on the pedal, from `panel.js`) and values as text. Steps, ranges and values arrive as 32-bit floats and are tidied for display.

`src/model/panel.js` (phase 8a) holds the pedal's panel from `INFO` (protocol version 13): how many knobs, encoders, footswitches and display rows it has, (version 14) the knob for each macro role, and (version 17) the row limit: the rows an effect may use, of which the display shows its display rows at a time (before version 17, the display rows), checked before use (a role knob the pedal lacks counts as none), and the one place that turns the protocol's indices, which count from 0, into the labels people see: K1 to K6, E1 and E2, B1 to B4. `PedalSession.panel` gives it, or null when not connected. With no pedal, the chain editor offers K1 to K16.

`src/model/pedal-view.js` (phase 8b) works out what the pedal's controls show for the current sound, from `INFO`'s panel, the current effect and `STATE`: each knob's parameters and whether it waits to be picked up, the display rows in view with E1's selection and E2's editing (version 17: from `STATE`'s first row, with where the view is among the rows in use for a scroll bar, and the parameters on rows outside it), the encoders' and footswitches' fixed jobs (from the protocol document's table; the footswitches' printed labels Up, Dn, BP and TT from DaisyPlatform's `mechanical/Panel.dxf`), the expression pedal's parameters, and the parameters only the app reaches. It has no DOM. `src/ui/pedal-picture.js` draws it as "The pedal" at the top of the Effect section: the controls in the panel's layout (K1 to K3 above K4 to K6, E1 under K1 and E2 under K3, then Up, Dn, BP and TT), the display beside them (the drawing does not place it), with a thin scroll bar at its right edge when rows lie past the view, and notes linking to the parameters on rows E1 scrolls to and those only the app reaches. It is text in lists, so a screen reader reads each knob as one line, and it is redrawn as `STATE` and values arrive; the notes, which hold links, only when the effect or `STATE` changes. The demo's "Turn E1" and "Push E1" buttons move the fake pedal's selection and editing.

`src/model/chain-panel.js` (phase 8c) is the chain editor's side of the picture, with no DOM: it remembers the last pedal's panel on this device (`localStorage`, checked as `INFO`'s counts are when read back), works out the row each control is shown on as the pedal places them (explicit rows, then auto rows after the highest, hidden at or past the row limit), puts a control on a knob or none (a knob already in use is shared, and the checks warn), sets the display's order as explicit rows from 0, and makes a control that copies an effect's parameter from its `DESCRIBE_TYPE` record, mapped to it one to one, unless the chain already sets that parameter. Each returns a new chain, so the editor's Undo reverses each as one edit. `src/ui/chain-panel-part.js` draws it as "On the pedal" in the chain editor, between the parallel block settings and the controls: the knobs, each a drop target with a menu of controls to put on it and a button to take each off; the display's rows, dragged into order or moved with buttons, with a dashed line before the rows reached by scrolling, and "Not on the display"; and the selected effect's parameters, each dragged onto a knob or given one from a menu, or shown with why it cannot be (`cannotControl`). Dragging uses pointer events, so a mouse, pen or touch works, with Esc to cancel. `src/app.js` remembers a real pedal's panel when it connects (not the demo's). `suggestControls` (phase 8d) puts each macro role's control on the knob `INFO` gives that role, taking a role from a control's first mapping when no control has it, and moves any other control off that knob; it returns what it did in words, and an unchanged chain when there is nothing to do. "On the pedal" has a Suggest controls button for it, which names the pedal's role knobs and is disabled when the panel has none; what it did goes to the status line, and Undo reverses it.

`PedalSession` in `src/model/session.js` keeps the pedal's state, effect list and current effect, on top of `Connection`, with no DOM code:

- On every connection to a pedal on protocol version 15 it reads the effect list, subscribes and reads the current effect's description, which carries its values.
- For an effect flagged as a chain, it then reads the chain record (`GET_CHAIN`), once per connection, keeping the record or why it could not be read (`session.chain`). A chain changes only through a configuration upload, which restarts the pedal. A record that cannot be read leaves the effect usable.
- A `STATE` with a new effect index reads that effect. `VALUES_CHANGED` that arrive while it is being read are queued and applied in order afterwards.
- `setParameter(node, id, value)` merges rapid edits: per parameter, one `SET_PARAMETER` in flight and at least 40 ms between them, sending only the latest value. The value in the pedal's reply is what is shown.
- `selectSound` and `setBypass` are sent only from the page's controls; refusals are explained from the pedal's mode (`explainRefusal`). `STATE` does not say whether the pedal's sound menu is open, so a `BAD_STATE` while playing is explained as the sound menu possibly being open.
- `canAct` (connected, supported version, playing) and `canEdit` (also a valid sound with its effect read) decide which controls are enabled. A `NOT_SUPPORTED` refusal of an edit is explained as the chain setting that parameter itself.

`src/model/chain-text.js` describes a chain in plain words from its record and the description, matched node by node, so it uses the pedal's own names; inner effects that share a name are numbered in pre-order. It gives the blocks and effects as a tree, with each block's settings (fixed values with IDs from 128: dry level, branch gains, wet only), the other fixed values, starting values, controls (range, default, knob with its curve, E2 reversed, macro role, display row, display scale, tempo mode and tempo link), mappings as formulas ("Demo Delay 2 › Time = 1.5 × Time, while Spread is Narrow", reciprocal ones as "1000 ÷ Time"), the tempo control and what the LED shows. `setByNotes` says what sets each derived parameter: its fixed value, or each mapping that targets it.

`paramRow` in `src/ui/param-row.js` builds one parameter or setting: its label, its control (slider and number, list, or read-only value), its default and a Reset button. The effect and settings panels share it.

`EffectPanel` in `src/ui/effect-panel.js` shows the sound being played (or the tuner or settings) and the flags, including edited and not saved, a note when the sound is invalid, bypass, a closed "How this chain is built" section for a chain, and the tree: one block per node, with each parameter's control (slider and number, list, or read-only value for derived parameters), its default and a Reset button, and how it is reached on the pedal (node 0) or what sets it (derived inner parameters). Inner nodes show all their parameters, with one note that they are not on the pedal's display or knobs and that those that can be changed are saved with the sound. The chain record arrives after the description; it fills in the notes without rebuilding the rows, so focus stays. Values arriving from the pedal update the rows in place; a slider being dragged is not moved under the pointer and shows the pedal's value when released.

## Settings

`SettingsStore` in `src/model/settings.js` holds the pedal's settings (protocol version 11) as its `SETTINGS` records describe them, so the cab settings appear only on an amp build and a setting added by later firmware is shown from its record. It reads them each time the session reads the effect list on connecting, follows `SETTINGS` notifications (reading further pages if there are more) and takes the reply to each `SET_SETTING` as the new values. Settings are ordered as in the pedal's settings menu.

- `set(id, value)` is called only when the user changes a setting control or presses its Reset, and sends `SET_SETTING` without a confirmation (AGENTS.md). Rapid changes are merged as parameter edits are: one request in flight per setting, at least 40 ms apart, latest value wins. The page then shows the pedal's value.
- An expression pedal heel and toe that would be less than 0.2 apart are refused before sending, with a message saying why.
- Settings cannot be changed while the pedal is not playing (its settings menu or tuner is open), and a note says so; a `BAD_STATE` refusal is explained as the settings menu or tuner being open, or a restart pending.
- Units are shown only where the protocol document gives them (Hz and dB); the records carry none.

`SettingsPanel` in `src/ui/settings-panel.js` shows each setting with its short name on the pedal and its settings menu row, a note on when the pedal stores changes, and any refusal.

## Sounds

`SoundStore` in `src/model/sounds.js` holds the pedal's sound list and its list version, on top of the session, with no DOM code. It reads the list (`GET_SOUNDS`) when the session has read the effect list on each connection, when `STATE`'s sound count differs from the list, on Refresh, and after a save or a write. A sound saved or moved on the pedal keeps the count and sends no notification, so the page says to use Refresh after doing that.

- A sound is invalid, as the protocol document says, when the pedal does not build its chain or its values were saved with another schema version; a sound with no values fits any schema version (`invalidReason`). Its shown name is its own, or its chain's when empty.
- Playing a sound sends `SELECT_SOUND` (`PedalSession.selectSound`). If the current sound has unsaved edits, the page asks first, since they are lost.
- `save()` sends `SAVE_SOUND`, called only after the user confirms, naming the sound that is overwritten.
- Changes to the list are made in a draft, a list of `{ sound, origin }` where `origin` is the sound's position on the pedal when the draft was made (null for one added, duplicated or read from a file). `draftOps` renames, moves, duplicates, deletes and adds (a sound with no values, so it plays the chain at its defaults), keeping 1 to 64 sounds. The app cannot change a sound's values; those are set on the pedal and saved there.
- `check()` checks every sound as `PUT_SOUNDS` will: malformed sounds, and, for valid sounds, values against the chain's description (read once per chain on each connection): an unknown node or ID, a repeated one, a derived parameter, or a value that is not finite, out of range or not whole for an enum or integer (`valuesProblem`). Invalid sounds are kept, as the pedal keeps them.
- Writing is in two steps. `prepareWrite()` checks the draft, describes the changes in plain words (`describeChanges`: deletions, additions, renames, and the fewest moves that explain the new order) and reads the list again to see whether its version changed since the draft was made. The page then shows the problems, which block the write, or asks for confirmation, listing the changes, saying that audio passes dry while the list is written and unsaved edits are lost, and warning if the pedal's list changed meanwhile. `write()` sends the record with `PUT_SOUNDS`, in pages, naming the version read just before the confirmation, and reads the list back. The versions held (the draft's and the write's) are forgotten when the pedal disconnects, as the list version starts somewhere new at each start-up (protocol version 16): a draft is then shown as made from a list that may have changed, and a write is asked again.
- Refusals are explained (`explainSoundError`): `BAD_STATE` from the mode, or as the sound menu possibly being open; `STORAGE_FAILED` as the pedal keeping what it had.

`src/model/sound-backup.js` makes and reads the backup file ([sound-backup.md](sound-backup.md)). Restoring reads the file whole and puts its sounds in the draft, so they are checked and written like any other change.

`SoundsPanel` in `src/ui/sounds-panel.js` shows the list (or the draft) as a table with a status per row (playing, edited, invalid, new, changed, would be refused), per-row buttons (Play, Rename, Up, Down, Duplicate, Delete, each labelled with the sound), and Save current sound, Add sound, Refresh, Back up, Restore, Write changes and Discard changes. Rebuilding the table keeps the focus on the same button, or on the moved or next row. Confirmations use `askConfirm` in `src/ui/dialog.js` (modal, Cancel focused first, Escape cancels, text set with `textContent`, with an optional text field or choice list).

## Configuration

`ConfigurationStore` in `src/model/configuration.js` covers the configuration the pedal runs (protocol version 11):

- On each connection it reads the first page of the configuration, for where it came from (built-in, stored, or a fallback to the built-in one or the one stored before, with a pointer to the log) and its size, then `LIMITS` and both `COSTS` tables. Refresh reads the limits and costs again.
- `read()` reads the whole record for **Download to file** and the editor. The record holds the current sound list, so the sound list's version is read before and after, and the record read again (up to three times) if it moved; `read()` returns that version with the record.
- `listVersion()` reads the sound list's version just before an upload's confirmation, and `upload()` names it on every page (protocol version 16). If the configuration has sounds and the pedal's list has changed since (a sound saved or moved on the pedal while the question was open), the pedal refuses it with `CHANGED` and nothing is written; the message says so. A configuration without sounds is not compared.
- **Upload from file** reads the file, checks it ([configuration-file.md](configuration-file.md)) and, if it passes, asks for a confirmation that says the chains are replaced, the sounds are replaced if the file has any (and how many) or kept if not, that the pedal restarts with audio dry and unsaved edits lost, and that the running configuration stays stored as the previous one. Processor estimates at or over the pedal's levels are listed there.
- `upload()` sends the pages with progress, telling the connection a restart is expected first. After the last `ACK` it waits up to 30 s for the pedal to come back: a real pedal's port returning is reconnected by the page, as after any restart; the demo pedal is reconnected by the store. Once the session has read the pedal again, it reports what the pedal built: the new configuration, or that it fell back and to what. Refusals are explained (`BAD_PAYLOAD`: the pedal's log says why; `BAD_STATE`: tuner, settings or sound menu, or a restart pending; `STORAGE_FAILED`: nothing changed; `CHANGED`: the pedal's sounds changed during the confirmation).

`ConfigurationPanel` in `src/ui/configuration-panel.js` shows the source, the buttons, progress and outcome, the limits in plain words, each chain's processor use at defaults and at maximum, heap and external RAM (marked when the larger of the two figures, which the pedal compares, is at or over the warning or refusal level), and each effect type's use against its pool with its figures.

## Chain JSON and model

Phase 7b, for the chain editor; the configuration editor (below) uses them.

- `src/model/chain-json.js` converts chains and configurations between their JSON form, as DaisyFX `docs/design/chain-json.md` (version 13, read at ff367de) defines it, and the records in `src/link/records.js`. That document requires the same record bytes as DaisyFX's `tools/chains/chainc.py`, so the conversion follows `chainc.py`'s rules, quirks included (truncated fields, a default step of 0.01, schema version 0 for a sound with no values), and makes every check it makes, collecting all the problems in plain words, each pointing at its node or control. Where `chainc.py` would crash or write a byte the pedal refuses, it reports a problem instead. A chain named only by key is filled in from chains given to it, such as the pedal's own read with `GET_CHAIN`.
- Going the other way, a record is written as JSON with every node named (its type key, or `series_1`, `parallel_1`), numbers in their shortest form and fields at their defaults left out. The result is compiled back and compared byte for byte; a record the JSON form cannot express exactly is refused, with the reason, and can still be kept as a record.
- `src/model/chain-model.js` edits a chain in its JSON form, where nodes have names and node numbers exist only in the record. Every edit is a pure function returning a new chain: insert, remove, move and rename nodes, change a block between series and parallel, add, change, reorder and remove controls, and set fixed and starting values. Edits keep references in step (a renamed node, a renumbered control, a parallel block's branch settings when branches move) and list, in plain words, what they had to drop. `nodeNumberChanges()` and `renumberSound()` carry sounds' values across an edit, dropping and counting values on nodes or controls that are gone. `chainProblems()` adds to the JSON checks the pedal's `LIMITS`, unknown effect type keys (from `COSTS`) and, for types described, that fixed values, starting values and mappings name real parameters, that starting values are in range and not on a parameter the chain sets, and that a block's settings exist on that block, and that each control's knob is one the pedal has (`INFO`); `sharedKnobWarnings()` lists knobs two controls share, which the protocol allows. Not checked, as the protocol does not say: a block setting's range (other than wet only, 0 or 1) and which parameter is a tempo effect's tempo.
- `src/model/type-catalogue.js` describes effect types by key with `DESCRIBE_TYPE` the first time each is needed, and keeps them in memory while `INFO` reports the same firmware name and version. A type the pedal could not build at startup (`NOT_SUPPORTED`) is reported as such; a failed read is tried again next time.

## Configuration and chain editor

One view, opened from the Configuration section, edits a draft configuration and, within it, one chain at a time. Nothing is sent to the pedal while editing except effect type descriptions (`DESCRIBE_TYPE`), until the user uploads and confirms.

### The draft and the configuration view

Phase 7c. `src/model/config-draft.js` holds a draft configuration: its name, its entries in effect list order (a single effect, a chain in its JSON form, or a chain kept as its record when the JSON form cannot hold it) and its sounds.

- It opens the running configuration (read as Download reads it, and remembering each chain's record so an unchanged chain keeps the pedal's measurement), a JSON file (chains written out kept as written; chains named by key filled in from the pedal's, read when needed) or a `.bin` file.
- Edits are pure functions: name, add a single effect, add a chain (a series block holding one effect, with a key that is not an effect type's), duplicate, change a chain's key or name (its sounds follow the key), move and delete (the chain's sounds go with it and are counted). `DraftHistory` keeps the drafts for undo and redo and knows whether the current one is saved.
- `draftBytes()` and `draftJson()` write it as the record or as DaisyFX's JSON. `draftProblems()` runs phase 6e's file checks on the record and 7b's chain checks against the effect type descriptions read so far. `capacity()` estimates instances against pools, processor use for each chain and heap for all; heap available is the app's estimate (heap free now, plus the running chains' heap, less the reserve), as the protocol gives no such figure.

`ConfigEditor` in `src/ui/config-editor.js` is a view in the same page, opened from the Configuration section (Edit running configuration, New configuration, Open file in editor), that hides the other sections while open. It lists the entries with labelled buttons (Move up, Move down, Duplicate, Delete) and Name and Key fields for chains, keeps the focus on the same control when the list is drawn again, has Undo and Redo (also Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z outside text fields), a status line, the checks, the estimate and the sounds. It reads effect type descriptions (`DESCRIBE_TYPE`) for the chains' effects while connected; otherwise it sends nothing until Upload, which goes through the same checks, confirmation (adding the sounds the edits removed) and `ConfigurationStore.upload()` as a file. A draft opened from the running configuration keeps the sound list version its sounds were read at, forgotten if the pedal disconnects; if the draft has sounds and the version read just before the confirmation differs, or was forgotten, the confirmation says the pedal's sounds may have changed since and that such a change is lost (`soundsChangedText`). A refused upload keeps the draft, and the store's messages show on the editor's status line. Closing it, or leaving the page, with changes not saved or uploaded asks first.

### The chain's structure

Phase 7d. `chain-model.js` adds the structure edits the editor needs: `wrapNode()` (wrapping the root makes a new root, and what named the root follows the old one), `unwrapNode()` (a block's own settings and its branch settings go; the root only when it holds one block), `removeNode()` taking away a block left empty, and `blockSettings()` and `setBlockSetting()` for a parallel block's dry level, branch gain and wet only, held as fixed values (IDs 128, 144 + branch, 176 + branch) and removed at their defaults. The ranges come from DaisyFX `docs/design/chains.md`, as the protocol gives only the IDs. `dropPlace()` works out where a dragged node lands from the rows' positions, with no DOM code. `editChain()` in `config-draft.js` applies an edit to one chain of a draft and moves its sounds' values to their nodes' new numbers (matched by name), counting dropped values in the draft for the upload confirmation; a rename passes `renumber: false`, since the node numbers stay the same.

`ChainEditor` in `src/ui/chain-editor.js` takes the configuration editor's place in its section while a chain is open (Edit chain on a chain's entry; Back to the configuration). The tree is an ARIA tree of nested lists: one selected node holds the focus; arrows, Home and End select; Alt+Up and Alt+Down move; Delete and F2. A toolbar acts on the selected node and a palette adds the pedal's effect types. Dragging uses pointer events from a handle (`touch-action: none`), so mouse, pen and touch work alike; the drop place is worked out again where the pointer is released. Edits go through `ConfigEditor.apply()`, so they share its undo, redo, status line and checks.

### Controls, mappings and values

Phase 7e. `chain-model.js` adds `controlProblems()` (one control's problems, found by compiling the chain with it in place, so chain-json.md's rules are written once, in `chain-json.js`), `newControl()`, `changeControlKind()`, `setMapping()`, `removeMapping()`, `moveMapping()` and `mappingRange()` (what a mapping writes across its control's range; the pedal clamps it to the target's range). `editChain()` takes `controlIds` so sounds' values on a control follow a change of its ID, and `soundFitWarnings()` in `config-draft.js` lists sounds whose control values no longer fit. `effectFromTypes()` in `chain-text.js` stands in for the pedal's description of a chain that is not running, from the effect types' descriptions, so `describeChain()` can describe the chain being edited.

`ControlsPart` (`src/ui/chain-controls.js`) lists the controls and opens one at a time in a form. Each field is applied when the focus leaves it; a control with problems is held in the form, its problems listed and linked to its fields (`aria-describedby`), and only a control without problems goes into the draft. `ValuesPart` and `DescriptionPart` (`src/ui/chain-values.js`) show fixed and starting values on effects and the description. Elements carry a `data-focus` key, so after each drawing the focus returns to the same field or button (`dom.js`).

## Firmware update

Follows DaisyFX `docs/firmware-update.md`, ported from its `tools/link-test/dfu-update.js`.

`src/firmware/checks.js` has no device code. It finds the file's identity record (exactly one `PAFWID01`), checks a file against the pedal's INFO (firmware name, platform, bootloader present, at most 480 KB; warnings for the same, an older or an incomparable version), reads the release index (schema 1, file URLs resolved against the index and kept only if on the same site), checks downloads by size and SHA-256, compares `git describe` versions (a development build is newer than its release), and checks the write range: from `0x90040000`, through writable and erasable segments only, with the last erased sector ending at or before `0x90780000`.

`src/firmware/dfu.js` is the WebUSB side, using the vendored webdfu: it finds or requests the update-mode device (`0483:df11`), chooses the DFU interface whose memory map covers `0x90040000`, checks the write range again against the map webdfu itself parsed, and writes. An access error when opening the device is marked as a likely missing Windows driver.

`Updater` in `src/model/updater.js` runs an update in phases (ready, entering, waiting, select, writing, restarting, done or failed), with no DOM code. `ENTER_BOOTLOADER` is sent only from `update()`, which the page calls after the user confirms. Before sending it, the updater tells the connection to expect the restart (`Connection.expectRestart`), so the closing port is logged as expected rather than as a failure. If the browser has not yet been allowed to use the device in update mode, the page shows Select pedal in update mode, as the browser's chooser needs a click; if nothing appears within 10 s, or the chooser is closed, the Windows driver steps are opened. After writing, the updater waits for the next connection (the existing auto-reconnect when the serial port comes back) and compares the version in INFO with the file's. `recover()` writes to a pedal caught in the bootloader's window after power-up, or chosen in the browser, checked against the build the user chose; it is offered only while no pedal is connected.

In demo mode the updater uses `createFakeDfu()` instead of WebUSB, checks files as if the demo pedal ran DaisyFX, and after the simulated write the demo pedal comes back reporting the file's version.

`FirmwarePanel` in `src/ui/firmware-panel.js` shows the release list (fetched only when asked), the chosen file with its errors and warnings, the confirmation, status and progress, the recovery area and the Windows driver steps.

## Fake pedal

A class that implements the pedal side of the protocol document (version 17) over the in-memory transport: silent until a valid frame, `INFO` then buffered logs on `HELLO`, the playing, tuner and settings modes with `BAD_STATE` refusals, parameter clamping and rounding, chains whose controls set inner parameters through their mappings, sounds (select, step, save, replace the list with its list version check and `CHANGED`, invalid sounds, a sound whose values do not fit its chain among them), the sound menu (refusals and `STATE` flag bit 6), the running and stored configuration with a paged upload (refused with `CHANGED` if it has sounds and the list version it names is not the list's) and a simulated restart, a sound list version that starts at a random value at each start-up (or one a test chooses), limits and costs, effect type descriptions by key (`DESCRIBE_TYPE`, built from a fresh instance at its defaults), settings, notifications after `SUBSCRIBE`, bootloader entry, E1 moving the selection in row order and the view following it (`STATE`'s first row), the retired preset types answered as unknown, and a configurable protocol version so other versions can be imitated. Tests drive its notification check and simulated controls directly; demo mode runs the check on a 33 ms timer.

`FakePedal` in `src/fake/fake-pedal.js` also offers, for tests and demo mode: simulated controls (`turnKnob`, `stepSound`, `selectSound`, `saveOnPedal`, `setMode`, `setSoundMenuOpen`, `setMetronome`, `changeSettingOnPedal`), `log()`, `tick()` and `startTicking()`, caps on items and bytes per page to test paging, `attach()` to a new transport after a restart, a record of every message sent (`sent`), and faults to inject (`dropReplies`, `corruptNextReply`, `storageFails`, `nextBuildFails`).

Where the protocol document leaves a choice open, the fake pedal's choice is noted in a comment: for example, a list request starting exactly at the total gets an empty page, a `SET_PARAMETER` for any effect other than the current one is `BAD_STATE`, block nodes of a chain report the keys `demo_series` and `demo_parallel`, and an invalid sound reports effect index 255.

Its effects (`src/fake/fake-effects.js`) are fictional, with keys starting `demo_`, chosen to cover every parameter kind and flag and the chain features in the protocol: `demo_delay` and `demo_tremolo` (primitives, with made-up costs), and `demo_chain` (chain record format 2), a series of a tremolo and two delays in parallel, whose controls use fixed values, linear and reciprocal mappings, conditional mappings and a starting value. The settings and the built-in configuration (`Demo`, with five sounds) are made up too. None of this is the effects of any real firmware, and demo mode says so in a banner.

Demo mode (`src/fake/demo.js`) starts the fake pedal with the built-in configuration's sounds and one more on an effect it does not have (so invalid), connects to it over the in-memory transport, runs its 33 ms notification check, and writes a demo log message every few seconds. `demoControls()` drives the page's "Simulate the pedal" buttons: turning a knob, stepping to the next sound, toggling the tuner, opening or closing the sound menu or the settings menu, and changing a setting on the pedal, which the page then follows through notifications; saving the current sound on the pedal, which the page is not told about; and making the next startup fail to build the newest configuration. When the demo pedal restarts after a configuration upload, the same pedal is attached to a new link, so what it stored is kept.

When the fake pedal changes effect it notes the new effect's values at once (`switchEffect`), so changes after the switch are notified and the switch itself is not.

## Installing and offline use

The page registers a service worker (`sw.js`, phase 9d) when it is served over HTTPS; on localhost only with `?sw` in the address, so that development sees each edit straight away. The worker answers only requests for the app's own files (the list in `src/offline/app-files.js`; the app's address counts as `index.html`) and leaves every other request to the network, the firmware index and firmware files among them, as if there were no worker.

- On install it keeps the files in the `daisycontrol-app` cache, unless a set is already there (a page may be running from it).
- The page then asks once for a check (not on a timer): every file is fetched again, each body read as it arrives. If any differs, the whole new set goes to `daisycontrol-next`, marked complete, and the page shows "A new version of DaisyControl is ready" with a Reload button. If a file cannot be fetched (offline, or half published), nothing changes.
- Reload marks the new set to be applied and reloads; the worker swaps it in at the next page load, before serving anything, so a running page never mixes versions. If the user stays on the page (the browser asks first when an edit is not saved), it is applied at the load after that.
- Offline, the page, the demo and a connected pedal work as online; Find releases says that the network is needed, and that a firmware file already on the device can still be written.
