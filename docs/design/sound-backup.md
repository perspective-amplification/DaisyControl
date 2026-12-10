# Sound backup file

DaisyControl's **Back up to file** saves the pedal's whole sound list as one JSON file, and **Restore from file** reads it back. This page defines the file, version 1. The code is `src/model/sound-backup.js`.

## Example

```json
{
  "format": "daisycontrol-sounds",
  "version": 1,
  "created": "2026-12-10T12:00:00.000Z",
  "pedal": {
    "firmwareName": "DaisyFX",
    "firmwareVersion": "v0.5.0",
    "platform": "Stereo",
    "protocolVersion": 11
  },
  "sounds": [
    {
      "chain": "delay",
      "chainName": "Delay",
      "name": "Slapback",
      "flags": 0,
      "schemaVersion": 1,
      "values": [
        { "node": 0, "id": 1, "value": 0.30000001192092896 }
      ]
    },
    {
      "chain": "delay",
      "chainName": "Delay",
      "name": "",
      "flags": 0,
      "schemaVersion": 1,
      "values": []
    }
  ]
}
```

The chains in the example are only an illustration; real keys and names are whatever the pedal reports.

## Fields

| Field | Meaning | Used on restore |
| --- | --- | --- |
| `format` | Always `daisycontrol-sounds` | Must match. A preset backup (`daisycontrol-presets`, from before protocol version 6) is refused with a message saying presets cannot be restored |
| `version` | File version, a whole number; this page is version 1 | Files with a higher version are refused, with a message saying a newer DaisyControl made them |
| `created` | When the backup was made, ISO 8601 in UTC | Not used |
| `pedal` | Firmware name and version, platform and protocol version of the pedal backed up, or `null` | Not used |
| `sounds` | The list, in order: 1 to 64 sounds | All of them, in order |

Each sound has the fields of a sound in the protocol document's sound list record:

| Field | Meaning |
| --- | --- |
| `chain` | Type key of the chain it plays |
| `chainName` | The pedal's name for the chain when the backup was made. For information only; may be `null` |
| `name` | Up to 23 printable ASCII characters; empty to show the chain's name |
| `flags` | The sound's flags byte (bit 0: apply its saved tempo when selected). Optional on reading; 0 if absent |
| `schemaVersion` | The chain's schema version when the values were saved |
| `values` | Up to 64 entries of `node`, `id` (parameter ID) and `value` |

Values are written exactly as the pedal holds them, 32-bit floats written as JSON numbers (so `0.3` appears as `0.30000001192092896`), so a restore writes back exactly what was backed up. On reading, each value is rounded to the nearest 32-bit float. Fields the app does not know are ignored.

## Restoring

The list is written whole (`PUT_SOUNDS`), so a file is used whole or not at all: a file with a malformed sound is refused, naming the sound. A file that reads correctly replaces the app's draft of the list; nothing is sent until the user chooses **Write changes** and confirms. Each sound is then checked as `PUT_SOUNDS` will check it:

- A sound on a chain the pedal does not build, or saved with another schema version of its chain, is kept and shown as invalid, as the pedal keeps it. Such a sound becomes valid again on firmware that has that chain.
- A sound on a chain the pedal builds, with the same schema version, whose values do not fit the chain's description (an unknown node or parameter, a parameter the chain sets itself, a value out of range or not whole where it must be) would be refused, so it is marked and the list cannot be written until it is changed or deleted.
