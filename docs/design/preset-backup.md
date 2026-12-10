# Preset backup file

> **Withdrawn.** Protocol version 6 replaced presets with sounds, and phase 6a removed presets and this file's code (`src/model/backup.js`) from the app, which no longer reads or writes these files. Phase 6b replaces it with a backup of sounds ([roadmap.md](../../roadmap.md)). The page is kept until then as a record.

DaisyControl's **Back up to file** saves all 16 preset slots of a pedal as one JSON file, and **Restore from file** reads it back. This page defines the file, version 1. The code is `src/model/backup.js`.

## Example

```json
{
  "format": "daisycontrol-presets",
  "version": 1,
  "created": "2026-12-09T12:00:00.000Z",
  "pedal": {
    "firmwareName": "DaisyFX",
    "firmwareVersion": "v0.4.0",
    "platform": "Stereo",
    "protocolVersion": 4
  },
  "slots": [
    {
      "slot": 1,
      "status": "valid",
      "effectKey": "delay",
      "effectName": "Delay",
      "schemaVersion": 1,
      "name": "Slapback",
      "values": [
        { "node": 0, "id": 1, "value": 0.3499999940395355 }
      ]
    },
    { "slot": 2, "status": "empty" }
  ]
}
```

The effect in the example is only an illustration; real keys and names are whatever the pedal reports.

## Fields

| Field | Meaning | Used on restore |
| --- | --- | --- |
| `format` | Always `daisycontrol-presets` | Must match |
| `version` | File version, a whole number; this page is version 1 | Files with a higher version are refused, with a message saying a newer DaisyControl made them |
| `created` | When the backup was made, ISO 8601 in UTC | Shown only |
| `pedal` | Firmware name and version, platform and protocol version of the pedal backed up | Shown only |
| `slots` | One entry per slot; DaisyControl writes all 16 | Each slot at most once |

Each slot:

| Field | Meaning |
| --- | --- |
| `slot` | **1 to 16**, as the app shows slots. The protocol numbers them from 0; DaisyControl converts. |
| `status` | `empty`, `valid` or `invalid`, as the pedal reported it. Invalid presets (an effect the firmware does not have, or a different schema version) are kept exactly as stored, so nothing is lost. |
| `effectKey`, `schemaVersion`, `name` | The preset record's fields, as in the protocol document's preset record. Absent when empty. |
| `effectName` | The pedal's name for the effect when the backup was made. For information only; may be `null`. |
| `values` | The record's entries: `node`, `id` (parameter ID) and `value`. Absent when empty. |

Values are written exactly as the pedal holds them, 32-bit floats written as JSON numbers (so `0.35` appears as `0.3499999940395355`), so a restore writes back exactly what was backed up. On reading, each value is rounded to the nearest 32-bit float.

Fields DaisyControl does not know are ignored, so later versions can add fields without breaking this one; a change that older versions would misread raises `version`.

## Restore

A file that is not JSON, has another `format`, a newer `version`, no `slots`, a slot numbered outside 1 to 16, or the same slot twice, is refused as a whole. A slot that is malformed (unknown status, missing fields, a malformed value, or a record breaking the protocol document's limits on key, name and number of values) is shown with its problem and cannot be restored; the other slots can.

Before anything is written, each preset in the file is checked against the connected pedal's own description of its effect, with the checks the protocol document lists for `PUT_PRESET`: the pedal has the effect, with the same schema version, and every value is for node 0, a known parameter, not repeated, a number within its range, and whole for enum and integer parameters. Slots that fail, and slots that already hold the same preset, cannot be chosen.

The preview chooses by default the slots that differ from the pedal and are not empty in the file. A slot empty in the file can be chosen, which empties it on the pedal, but is never chosen by default. One confirmation lists every slot that will change. Slots are then written one at a time; a refusal is reported for that slot and the rest carry on; if the pedal can no longer be reached the restore stops and says which slots were not written.
