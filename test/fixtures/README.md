# Test files of the oldest file formats

The app reads every file format it has written from DaisyFX v1.0.0 on. These files are the oldest of each, written by this app from the demo pedal on 2026-12-13 (phase 13b) and read by `test/file-formats.test.js`. Never change them.

| File | Format |
| --- | --- |
| `sounds-v1.json` | Sound backup, version 1 |
| `configuration-format-1.bin` | Configuration record, format 1, with chain records of formats 2 (`demo_chain`, with starting values) and 1 (`demo_plain`) |
| `configuration.json` | The same configuration in DaisyFX's JSON form |

When the app starts writing a newer format, add a file of that format here with a test, and keep these.
