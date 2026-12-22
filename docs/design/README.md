# DaisyControl design

This folder records how the app works **now**. Proposals stay in [roadmap.md](../../roadmap.md) and are not described here as implemented. At present the protocol code (protocol version 23), the connection, and the page for connecting, showing and editing the current effect (with a chain's inner parameters and how it is built, and a picture of the pedal's display and knobs), playing, saving, organising and backing up sounds, changing settings, loading cab impulse responses, downloading and uploading the configuration, restoring the pedal's defaults, the configuration and chain editor (with putting controls on knobs and Suggest controls), updating firmware, the log, touch use, and installing the app to use it offline are built. This page holds the fixed constraints the design starts from; add a page here when a part of the app is built.

| Page | Contents |
| --- | --- |
| [architecture.md](architecture.md) | Folder layout, the transport interface, the request layer, the connection, effects and editing, settings, configuration, sounds, chain JSON and model, the configuration and chain editor, firmware update, and the fake pedal |
| [sound-backup.md](sound-backup.md) | The sound backup file format, version 1 |
| [configuration-file.md](configuration-file.md) | The configuration file: the configuration record, its JSON form, and the checks before upload |

## Interface contract

The app and the pedal talk through the DaisyFX control protocol, specified in [docs/protocol.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md) in the DaisyFX repository. That document is the contract: follow it rather than the firmware source or DaisyFX's test page (`tools/link-test/`). The document is changed there first; this repository follows. Firmware update is described in DaisyFX [docs/firmware-update.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/firmware-update.md).

## Constraints

- **Browser APIs.** Web Serial (the control link on a computer) and WebUSB (firmware update, and the control link on Android) work only in a secure context, which means HTTPS (GitHub Pages) or `http://localhost`. A `file://` page does not qualify. Both need a user gesture to choose the device.
- **Browsers.** Chrome and Edge on desktop, with Web Serial. Chrome on Android, with WebUSB for the control link too: on the owner's tablet (2026-12-19) it reported Web Serial but offered it no USB port, while WebUSB reached the pedal, and the owner now uses the app that way. The app chooses between them (`chooseLink()`, `src/ui/support.js`), and Connect with, under Browser support, overrides the choice. A Windows computer has to use Web Serial, as Windows' own driver holds the serial interface. The tablet can use only the published app, as it cannot open a computer's `localhost`. Safari and iPadOS have neither and are out of scope.
- **No build step, no CDN.** The app is served as plain files. Dependencies are vendored and listed in [third-party.md](../third-party.md).
- **Transport independence.** The protocol does not depend on the transport, so the code that frames and decodes messages must not depend on Web Serial.
- **Windows driver.** The serial link needs no driver, but firmware update needs the WinUSB driver for the Daisy bootloader's update mode (see DaisyFX `docs/firmware-update.md`). Android needs none.
