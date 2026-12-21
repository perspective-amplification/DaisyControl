# Test files of the file formats

One file of each format the app reads, read by `test/file-formats.test.js`. While the only pedals are the owner's (decided 2026-12-15; AGENTS.md), the app reads only the current format of each file, so a format change replaces its file here rather than adding one beside it. The first four were written by this app from the demo pedal on 2026-12-13 (phase 13b), when from DaisyFX v1.0.0 the app kept reading every format it had written.

| File | Format |
| --- | --- |
| `sounds-v1.json` | Sound backup, version 1 |
| `configuration-format-1.bin` | Configuration record, format 1, with chain records of formats 2 (`demo_chain`, with starting values) and 1 (`demo_plain`) |
| `configuration.json` | The same configuration in DaisyFX's JSON form |
| `chain-format-2.json` | Chain file, format 2 (protocol version 20): one with a split block, whose right side is empty. Written by hand on 2026-12-21, on the demo pedal's effects. Format 1 stays current for a chain without a split |
| `chain-format-1.json` | Chain file, format 1, with the credits and versions a chain library adds (`author`, `licence`, `format`, `requires`; DaisyFX `docs/design/chain-json.md`). Made on 2026-12-15 from `configuration.json`'s `demo_chain`, as Save as JSON writes a chain, with those four fields added: the app keeps them but does not write them itself. Their values are examples |

When the app starts writing a newer format, replace that format's file here and its test.
