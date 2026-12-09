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
| `index.html`, `style.css` | The page | **Built**: placeholder that reports browser support |
| `src/app.js` | Entry point | **Built**: browser support check only |
| `src/link/` | Protocol code, free of DOM and device APIs | Phase 1 |
| `src/transport/` | Web Serial transport and the in-memory transport | Phase 1 |
| `src/fake/` | Fake pedal and its demo effects, used by tests and by demo mode | Phase 1 |
| `src/model/` | Effects, parameters and presets as the UI sees them | Phase 3; added when it has contents |
| `src/ui/` | UI components | Phase 2; added when it has contents |
| `test/` | Node tests (`*.test.js`), run with `npm test` | Phase 1 |
| `vendor/` | Vendored third-party code, listed in [third-party.md](../third-party.md) | Phase 5 (webdfu) |
| `.github/workflows/` | `test.yml` runs `npm test`; `pages.yml` publishes the site | **Built** |

### `src/link/` (planned, phase 1)

| Module | Purpose |
| --- | --- |
| `bytes.js` | Bounds-checked byte reader and writer: u8, u16, u32, f32 little-endian, strings with a u8 length |
| `crc16.js` | CRC-16/CCITT-FALSE |
| `cobs.js` | COBS encode and decode |
| `frame.js` | Frame encode and decode, and a streaming frame reader that splits on `0x00`, discards oversized frames and resynchronises at the next delimiter |
| `protocol.js` | Message type codes, error codes, enumerations, the protocol version the app speaks, and which features each pedal protocol version has |
| `messages.js` | Encode and decode for both directions, so the app and the fake pedal share one codec |
| `client.js` | Request layer: sequence numbers, reply matching, timeouts, typed errors, notifications and logs delivered separately |
| `paging.js` | Reading the effect list, an effect description and values across several messages |

Because the app and the fake pedal share `messages.js`, a codec mistake could go unnoticed in tests that only pass messages between them. Tests therefore also compare against byte sequences written out by hand from the tables in the protocol document.

## Transport interface (planned, phase 1)

```js
/** @typedef {object} Transport
 *  @property {() => Promise<void>} open
 *  @property {(bytes: Uint8Array) => Promise<void>} write
 *  @property {() => Promise<void>} close
 *  @property {(chunk: Uint8Array) => void} onData   set by the client; called with each chunk received
 *  @property {(reason: 'closed'|'disconnected'|'error', err?: Error) => void} onClose
 */
```

Received data is pushed to `onData`; the Web Serial transport runs its own read loop and reports a removed cable as `onClose('disconnected')`. Choosing a port needs a user gesture and happens outside the transport: a Web Serial transport is constructed with a `SerialPort` the user has already chosen. The in-memory transport is created as a connected pair and can deliver data in arbitrary chunks, inject bytes and simulate a disconnect, for tests.

## Request layer (planned, phase 1)

- Sequence numbers 1 to 255, wrapping. A reply is matched by sequence number and must be a type that can answer the request.
- An `ERROR` reply rejects the request with a typed error carrying the code and request type; a missing reply rejects with a timeout error. The default timeout (500 ms) is the app's choice: the protocol does not give one.
- Messages with sequence number 0 (`LOG`, `STATE` and `VALUES_CHANGED` notifications, `ERROR` for an unreadable frame) are delivered to separate handlers. Replies that arrive after their timeout, and frames the app cannot read, are counted and dropped.
- One request is in flight at a time, because the protocol does not say the pedal accepts more.
- `HELLO` is sent with the app's protocol version. The app connects to a pedal of any version and turns off the features that version lacks.

## Fake pedal (planned, phase 1)

A class that implements the pedal side of the protocol document over the in-memory transport: silent until a valid frame, `INFO` then buffered logs on `HELLO`, the four modes with `BAD_STATE` refusals, parameter clamping and rounding, compound effects setting their children, notifications after `SUBSCRIBE`, 16 preset slots with `PUT_PRESET` validation, bootloader entry, and a configurable protocol version so older pedals can be imitated. Tests drive its notification check and simulated controls directly; demo mode runs the check on a 33 ms timer.

Its effects are fictional, with keys starting `demo_`, chosen to cover every parameter kind and flag in the protocol. They are not the effects of any real firmware, and demo mode says so.
