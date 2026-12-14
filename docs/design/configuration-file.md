# Configuration file

DaisyControl's **Download to file** saves the configuration the pedal is running, and **Upload from file** replaces it. The code is `src/model/configuration.js` and `src/ui/configuration-panel.js`. The configuration editor (roadmap phase 7c) also saves and opens both kinds of file.

## Format

A configuration file is the configuration record itself, byte for byte, as DaisyFX defines it in [docs/design/configurations.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/design/configurations.md) and `GET_CONFIGURATION` and `PUT_CONFIGURATION` carry it ([protocol](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md#configuration)). The app adds no header or wrapper, so:

- a downloaded file uploads back unchanged;
- a file made by DaisyFX's `python tools/chains/chainc.py --config file.json --out file.bin` uploads as it is;
- the files the DaisyFX test page (`tools/link-test/`) downloads and uploads are the same kind.

Downloaded files are named after the configuration and the date, for example `Demo-2026-12-10.bin`. A downloaded record holds the pedal's current sounds in place of the configuration's own; a sound on a chain the configuration does not have is left out, as the protocol says.

The record carries its own format number (1); a file in a format this app does not know is not sent.

## JSON

DaisyFX also writes configurations as JSON ([chain-json.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/design/chain-json.md)). From phase 7c, Upload from file also takes a `.json` file (or one starting with `{`): the app converts it to the record exactly as `chainc.py` would (`src/model/chain-json.js`, tested against `chainc.py`'s output), and then checks and confirms it as below. Every chain in the file is written out in full: from v1.2.0, as `chainc.py` does since DaisyFX dropped the form, a chain named only by its key is refused with a message saying to write it out (until then the app filled it in from the pedal's running configuration, which failed when the pedal did not have that chain). Download still saves the record; the configuration editor saves either.

## Checks before upload

The app decodes the file and checks it against what the pedal reports, and does not send it if any check fails:

- it has at least one chain, and no more chains or sounds than `LIMITS` allows, and is no longer than the pedal stores;
- each chain record has no more nodes or mappings, and each sound no more values, than `LIMITS` allows;
- every effect it uses, as a chain or inside one, is an effect type the firmware has (`COSTS` table 0);
- no effect type is used more times than its buffer pool holds.

It also estimates each chain's processor use with every parameter at its maximum, by adding the figures of its effect types, and warns in the confirmation when that reaches the pedal's warning or refusal level. This is an estimate and does not stop the upload; the pedal measures each chain when it builds it.

These checks are advice. The pedal checks again when it stores the configuration, and heap and processor use are known only once it is built.
