# Test files of the oldest file formats

The app reads every file format it has written from DaisyFX v1.0.0 on. These files are the oldest of each, written by this app from the demo pedal on 2026-12-13 (phase 13b) and read by `test/file-formats.test.js`. Never change them.

| File | Format |
| --- | --- |
| `sounds-v1.json` | Sound backup, version 1 |
| `configuration-format-1.bin` | Configuration record, format 1, with chain records of formats 2 (`demo_chain`, with starting values) and 1 (`demo_plain`) |
| `configuration.json` | The same configuration in DaisyFX's JSON form |
| `chain-format-1.json` | Chain file, format 1, with the credits and versions a chain library adds (`author`, `licence`, `format`, `requires`; DaisyFX `docs/design/chain-json.md`). Made on 2026-12-15 from `configuration.json`'s `demo_chain`, as Save as JSON writes a chain, with those four fields added: the app keeps them but does not write them itself. Their values are examples |

When the app starts writing a newer format, add a file of that format here with a test, and keep these.
