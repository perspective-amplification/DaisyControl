// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePedalMessage, decodeRequest, encodePedalMessage, encodeRequest } from '../src/link/messages.js';
import { ErrorCode, MsgType, ParamKind } from '../src/link/protocol.js';
import { DecodeError } from '../src/link/bytes.js';

// Payloads below are written out by hand from the tables in the protocol
// document (DaisyFX docs/protocol.md, version 12), field by field, not
// produced by the encoder under test.
const str = (s) => [s.length, ...new TextEncoder().encode(s)];
const u16 = (v) => [v & 0xff, v >> 8];
const u32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
const F1 = [0x00, 0x00, 0x80, 0x3f]; // 1.0
const F0 = [0x00, 0x00, 0x00, 0x00]; // 0.0
const F05 = [0x00, 0x00, 0x00, 0x3f]; // 0.5
const F400 = [0x00, 0x00, 0xc8, 0x43]; // 400.0
const F440 = [0x00, 0x00, 0xdc, 0x43]; // 440.0
const F3 = [0x00, 0x00, 0x40, 0x40]; // 3.0
const bytes = (...parts) => Uint8Array.from(parts.flat());
/** A description record: tag, the length of the body, then the body. */
const record = (tag, ...body) => {
  const b = body.flat();
  return [tag, b.length, ...b];
};

test('request payloads match the document', () => {
  const cases = [
    [{ type: MsgType.HELLO, version: 11 }, [0x0b, 0x00]],
    [{ type: MsgType.PING, data: Uint8Array.of(9, 8) }, [9, 8]],
    [{ type: MsgType.ENTER_BOOTLOADER }, []],
    [{ type: MsgType.SET_LOG_LEVEL, level: 3 }, [3]],
    [{ type: MsgType.GET_STATE }, []],
    [{ type: MsgType.LIST_EFFECTS, start: 5 }, [5]],
    [{ type: MsgType.DESCRIBE_EFFECT, effectIndex: 2, start: 300 }, [2, 0x2c, 0x01]],
    [{ type: MsgType.DESCRIBE_TYPE, start: 260, key: 'reverb' }, [0x04, 0x01, 6, ...new TextEncoder().encode('reverb')]],
    [{ type: MsgType.GET_VALUES, effectIndex: 1, start: 0 }, [1, 0, 0]],
    [{ type: MsgType.GET_CHAIN, effectIndex: 4, start: 504 }, [4, 0xf8, 0x01]],
    [{ type: MsgType.GET_SOUNDS, start: 1000 }, [0xe8, 0x03]],
    [{ type: MsgType.GET_CONFIGURATION, start: 501 }, [0xf5, 0x01]],
    [{ type: MsgType.GET_LIMITS }, []],
    [{ type: MsgType.GET_COSTS, table: 1, start: 7 }, [1, 7]],
    [{ type: MsgType.GET_SETTINGS, start: 3 }, [3]],
    [{ type: MsgType.SET_PARAMETER, effectIndex: 2, node: 3, id: 1, value: 1 }, [2, 3, 1, ...F1]],
    [{ type: MsgType.SELECT_EFFECT, effectIndex: 3 }, [3]],
    [{ type: MsgType.SET_BYPASS, bypassed: true }, [1]],
    [{ type: MsgType.SUBSCRIBE, on: false }, [0]],
    [{ type: MsgType.SELECT_SOUND, soundIndex: 63 }, [63]],
    [{ type: MsgType.SET_SETTING, id: 0, value: 440 }, [0, ...F440]],
    [{ type: MsgType.SET_FUNCTION, function: 2, on: true }, [2, 1]],
    [{ type: MsgType.PUT_SOUNDS, listVersion: 0x1234, start: 504, total: 600, bytes: Uint8Array.of(7, 8, 9) }, [0x34, 0x12, 0xf8, 0x01, 0x58, 0x02, 7, 8, 9]],
    [{ type: MsgType.SAVE_SOUND }, []],
    [{ type: MsgType.PUT_CONFIGURATION, listVersion: 0xbeef, start: 0, total: 1, bytes: Uint8Array.of(1) }, [0xef, 0xbe, 0, 0, 1, 0, 1]],
    [{ type: MsgType.RESTORE_DEFAULTS }, []],
    [{ type: MsgType.GET_CAB_IRS }, []],
    [{ type: MsgType.PUT_CAB_IR, slot: 7, start: 503, total: 600, bytes: Uint8Array.of(1, 2) }, [7, 0xf7, 0x01, 0x58, 0x02, 1, 2]],
    [{ type: MsgType.DELETE_CAB_IR, slot: 7 }, [7]],
  ];
  for (const [msg, expected] of cases) {
    assert.deepEqual([...encodeRequest(msg)], expected, `encode ${msg.type}`);
    const back = decodeRequest(msg.type, Uint8Array.from(expected));
    for (const [k, v] of Object.entries(msg)) assert.deepEqual(back[k], v, `decode ${msg.type} ${k}`);
  }
});

test('version 21: STATE ends with the functions, and TUNER', () => {
  const state = decodePedalMessage(MsgType.STATE, bytes([0, 2, 7, 0, 24, 3, 0, 1, 0b101, 99]));
  assert.deepEqual([state.firstRow, state.functions], [1, 0b101]);
  assert.equal(decodePedalMessage(MsgType.STATE, bytes([0, 2, 7, 0, 24, 3, 0, 1])).functions, null);

  // The bytes DaisyFX's describetests expect: E, octave -1, -2.5 cents, 82 Hz, reference 441
  const wire = [4, 0xff, 0, 0, 0x20, 0xc0, 0, 0, 0xa4, 0x42, 0, 0x80, 0xdc, 0x43];
  const { note, octave, cents, frequency, reference } = decodePedalMessage(MsgType.TUNER, bytes([...wire, 7]));
  assert.deepEqual([note, octave, cents, frequency, reference], [4, -1, -2.5, 82, 441]);
  assert.throws(() => decodePedalMessage(MsgType.TUNER, bytes(wire.slice(1))), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SET_FUNCTION, Uint8Array.of(0, 2)), DecodeError);
});

test('preset messages and LOAD_PRESET are no longer app messages', () => {
  for (const type of [0x23, 0x30, 0x31, 0x32]) {
    assert.throws(() => encodeRequest({ type }), RangeError);
    assert.throws(() => decodeRequest(type, Uint8Array.of(0)), DecodeError);
  }
  assert.throws(() => decodePedalMessage(0xa0, Uint8Array.of(0, 0)), DecodeError);
});

test('decodeRequest is strict about length, flag values and empty upload pages', () => {
  assert.throws(() => decodeRequest(MsgType.SELECT_SOUND, Uint8Array.of()), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SELECT_SOUND, Uint8Array.of(1, 2)), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SET_BYPASS, Uint8Array.of(2)), DecodeError);
  assert.throws(() => decodeRequest(MsgType.PUT_SOUNDS, Uint8Array.of(1, 0, 0, 0, 1, 0)), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SAVE_SOUND, Uint8Array.of(0)), DecodeError);
});

test('encodeRequest refuses an empty upload page and out-of-range fields', () => {
  assert.throws(() => encodeRequest({ type: MsgType.PUT_SOUNDS, listVersion: 1, start: 0, total: 1, bytes: new Uint8Array(0) }), RangeError);
  assert.throws(() => encodeRequest({ type: MsgType.PUT_SOUNDS, start: 0, total: 1, bytes: Uint8Array.of(1) }), RangeError, 'no list version');
  assert.throws(() => encodeRequest({ type: MsgType.SELECT_SOUND, soundIndex: 256 }), RangeError);
  assert.throws(() => encodeRequest({ type: MsgType.ACK }), RangeError);
});

test('INFO, with extra fields at the end ignored', () => {
  const m = decodePedalMessage(MsgType.INFO, bytes(u16(11), [2, 3], u16(508), str('DaisyFX'), str('v0.5.0-2-ga26baa4'), [0xaa, 0xbb]));
  assert.equal(m.name, 'INFO');
  assert.equal(m.protocolVersion, 11);
  assert.equal(m.platform, 2);
  assert.equal(m.bootloader, 3);
  assert.equal(m.maxPayload, 508);
  assert.equal(m.firmwareName, 'DaisyFX');
  assert.equal(m.firmwareVersion, 'v0.5.0-2-ga26baa4');
  assert.equal(m.panel, null, 'fewer than four bytes after the version: no counts');
});

test('INFO gives the panel and, from version 14, the role knobs, and encodes back to the same bytes', () => {
  const v13 = decodePedalMessage(MsgType.INFO, bytes(u16(13), [1, 3], u16(508), str('DaisyFX'), str('v0.6.0'), [6, 2, 4, 8]));
  assert.deepEqual(v13.panel, { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, roleKnobs: null, rowLimit: null });

  const v14 = decodePedalMessage(MsgType.INFO, bytes(u16(14), [1, 3], u16(508), str('DaisyFX'), str('v0.7.0'), [6, 2, 4, 8], [5, 0, 1, 2, 3, 4]));
  assert.deepEqual(v14.panel, { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, roleKnobs: [0, 1, 2, 3, 4], rowLimit: null });

  // Version 17: the row limit after the role knobs.
  const payload = bytes(u16(17), [1, 3], u16(508), str('DaisyFX'), str('v0.10.0'), [6, 2, 4, 8], [5, 0, 1, 2, 3, 4], [32], [0xcc]);
  const m = decodePedalMessage(MsgType.INFO, payload);
  assert.deepEqual(m.panel, { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, roleKnobs: [0, 1, 2, 3, 4], rowLimit: 32 });
  assert.deepEqual(encodePedalMessage(m), payload.slice(0, -1), 'the unknown byte at the end is ignored');
  assert.equal(m.oldestAppVersion, null, 'one byte is not a u16: no oldest app version (DaisyFX v0.10.0)');

  // DaisyFX v1.0.0: the oldest app version after the row limit, at no new version.
  const v1 = bytes(u16(17), [1, 3], u16(508), str('DaisyFX'), str('v1.0.0'), [6, 2, 4, 8], [5, 0, 1, 2, 3, 4], [32], u16(17), [0xcc, 0xdd]);
  const m1 = decodePedalMessage(MsgType.INFO, v1);
  assert.equal(m1.oldestAppVersion, 17);
  assert.equal(m1.panel.rowLimit, 32);
  assert.deepEqual(encodePedalMessage(m1), v1.slice(0, -2), 'later fields are ignored');

  assert.throws(() => decodePedalMessage(MsgType.INFO, bytes(u16(14), [1, 3], u16(508), str('DaisyFX'), str('v0.7.0'), [6, 2, 4, 8], [5, 0, 1])), /role knob/, 'a count past the end');
});

test('LOG, STATE and ERROR', () => {
  const log = decodePedalMessage(MsgType.LOG, bytes([1], [0x10, 0x27, 0, 0], u16(3), [...new TextEncoder().encode('Hello')]));
  assert.deepEqual({ level: log.level, time: log.time, dropped: log.dropped, text: log.text }, { level: 1, time: 10000, dropped: 3, text: 'Hello' });

  const state = decodePedalMessage(MsgType.STATE, bytes([0, 2, 7, 0b11011, 24]));
  assert.equal(state.mode, 0);
  assert.equal(state.effectIndex, 2);
  assert.equal(state.soundIndex, 7);
  assert.equal(state.bypassed, true);
  assert.equal(state.invalidSound, true);
  assert.equal(state.metronome, false);
  assert.equal(state.expressionVolume, true);
  assert.equal(state.edited, true);
  assert.equal(state.soundCount, 24);
  assert.deepEqual([state.editing, state.selectedRow, state.pickup], [false, null, null], 'before version 13');

  // Version 13: E2 editing (bit 5), the selected row and the knobs waiting for pickup.
  const v13 = decodePedalMessage(MsgType.STATE, bytes([0, 2, 7, 0b100000, 24, 3, 0b100101]));
  assert.deepEqual([v13.editing, v13.selectedRow, v13.pickup, v13.firstRow], [true, 3, 0b100101, null]);
  assert.deepEqual(encodePedalMessage(v13), bytes([0, 2, 7, 0b100000, 24, 3, 0b100101]));

  // Version 17: the first row in view; 21: the functions; then any later field is ignored.
  const v17 = decodePedalMessage(MsgType.STATE, bytes([0, 2, 7, 0, 24, 12, 0, 5, 2, 0xee]));
  assert.deepEqual([v17.selectedRow, v17.firstRow], [12, 5]);
  assert.deepEqual(encodePedalMessage(v17), bytes([0, 2, 7, 0, 24, 12, 0, 5, 2]));

  const err = decodePedalMessage(MsgType.ERROR, bytes([6, 0x20]));
  assert.equal(err.code, 6);
  assert.equal(err.codeName, 'BAD_STATE');
  assert.equal(err.requestType, 0x20);
});

test('EFFECT_LIST entries carry their effect index and the chain flag', () => {
  const m = decodePedalMessage(MsgType.EFFECT_LIST, bytes(
    [5, 3, 2],
    str('delay'), str('Delay'), [0], u16(1),
    str('sandman'), str('Sandman'), [0b11], u16(2),
  ));
  assert.equal(m.total, 5);
  assert.equal(m.start, 3);
  assert.deepEqual(m.entries.map((e) => [e.index, e.key, e.name, e.compound, e.chain, e.schemaVersion]), [
    [3, 'delay', 'Delay', false, false, 1],
    [4, 'sandman', 'Sandman', true, true, 2],
  ]);
});

test('EFFECT_DESCRIPTION records carry their length', () => {
  const payload = bytes(
    [1], u16(10), u16(0), [3],
    // node record: node 0, parent 255, primitive, schema 2, key, name
    record(1, [0, 255, 0], u16(2), str('demo'), str('Demo')),
    // enum parameter: node 0 id 4, flags primary|wraps, row 3, encoder 1, macro subdivision
    record(2, [0, 4, ParamKind.ENUM, 0b0110, 3, 2, 1, 5], F0, F3, F0, F1, F1, str('Sub'), str('E2 Sub'),
      [2], str('1/4'), str('1/8')),
    // time parameter: derived, hidden, no binding, mode toggle 5
    record(2, [1, 3, ParamKind.TIME, 0b0001, 255, 0, 255, 0], F0, F400, F400, F400, F1, str('Time'), str('Time'), [5]),
  );
  const m = decodePedalMessage(MsgType.EFFECT_DESCRIPTION, payload);
  assert.equal(m.effectIndex, 1);
  assert.equal(m.total, 10);
  assert.equal(m.count, 3);
  const [node, en, time] = m.records;
  assert.deepEqual(node, { tag: 1, node: 0, parent: 255, routing: 0, schemaVersion: 2, key: 'demo', name: 'Demo' });
  assert.equal(en.primary, true);
  assert.equal(en.enumWraps, true);
  assert.equal(en.derived, false);
  assert.equal(en.binding, 2);
  assert.equal(en.macroRole, 5);
  assert.equal(en.max, 3);
  assert.equal(en.value, 1);
  assert.equal(en.displayName, 'E2 Sub');
  assert.deepEqual(en.options, ['1/4', '1/8']);
  assert.equal(time.node, 1);
  assert.equal(time.derived, true);
  assert.equal(time.displayRow, 255);
  assert.equal(time.max, 400);
  assert.equal(time.modeToggle, 5);
  assert.equal(time.options, undefined);
  // And the encoder gives back the same bytes.
  assert.deepEqual(encodePedalMessage(m), payload);
});

test('TYPE_DESCRIPTION: the key, then paging and records as EFFECT_DESCRIPTION', () => {
  const payload = bytes(
    str('demo'), u16(2), u16(0), [2],
    record(1, [0, 255, 0], u16(3), str('demo'), str('Demo')),
    record(2, [0, 1, ParamKind.VALUE, 0, 0, 1, 0, 1], F0, F1, F05, F05, F1, str('Mix'), str('K1 Mix')),
  );
  const m = decodePedalMessage(MsgType.TYPE_DESCRIPTION, payload);
  assert.equal(m.key, 'demo');
  assert.equal(m.total, 2);
  assert.equal(m.start, 0);
  assert.equal(m.count, 2);
  assert.equal(m.records[0].schemaVersion, 3);
  assert.equal(m.records[1].value, 0.5);
  assert.equal(m.records[1].defaultValue, 0.5);
  assert.deepEqual(encodePedalMessage(m), payload);
});

test('fields added at the end of a record and records with unknown tags are skipped', () => {
  const m = decodePedalMessage(MsgType.EFFECT_DESCRIPTION, bytes(
    [0], u16(3), u16(0), [3],
    record(1, [0, 255, 0], u16(1), str('a'), str('A'), [0xde, 0xad]),
    record(9, [1, 2, 3]),
    record(1, [1, 0, 0], u16(1), str('b'), str('B')),
  ));
  assert.equal(m.count, 3, 'count is the records in the message');
  assert.deepEqual(m.records.map((r) => r.key), ['a', 'b']);
});

test('a record shorter than its fields is a decode error', () => {
  assert.throws(() => decodePedalMessage(MsgType.EFFECT_DESCRIPTION, bytes([0], u16(1), u16(0), [1], record(1, [0, 255]))), DecodeError);
});

test('VALUES and VALUES_CHANGED', () => {
  const v = decodePedalMessage(MsgType.VALUES, bytes([2], u16(9), u16(4), [2], [0, 1], F05, [1, 3], F400));
  assert.deepEqual([v.effectIndex, v.total, v.start, v.count], [2, 9, 4, 2]);
  assert.deepEqual(v.entries, [{ node: 0, id: 1, value: 0.5 }, { node: 1, id: 3, value: 400 }]);
  const c = decodePedalMessage(MsgType.VALUES_CHANGED, bytes([2, 1, 0, 1], F1));
  assert.deepEqual(c.entries, [{ node: 0, id: 1, value: 1 }]);
});

test('CHAIN, SOUNDS and CONFIGURATION byte pages', () => {
  const chain = decodePedalMessage(MsgType.CHAIN, bytes([4], u16(700), u16(504), u16(3), [1, 2, 3]));
  assert.deepEqual([chain.effectIndex, chain.total, chain.start, chain.count, [...chain.bytes]], [4, 700, 504, 3, [1, 2, 3]]);
  const sounds = decodePedalMessage(MsgType.SOUNDS, bytes(u16(42), u16(2), u16(0), u16(2), [1, 1]));
  assert.deepEqual([sounds.listVersion, sounds.total, sounds.start, sounds.count, [...sounds.bytes]], [42, 2, 0, 2, [1, 1]]);
  const cfg = decodePedalMessage(MsgType.CONFIGURATION, bytes([3], u16(1), u16(0), u16(1), [9]));
  assert.deepEqual([cfg.source, cfg.total, cfg.start, cfg.count, [...cfg.bytes]], [3, 1, 0, 1, [9]]);
  assert.throws(() => decodePedalMessage(MsgType.SOUNDS, bytes(u16(42), u16(4), u16(0), u16(4), [1, 1])), DecodeError);
});

test('LIMITS', () => {
  const m = decodePedalMessage(MsgType.LIMITS, bytes(
    u16(1000), u16(700), u16(850), u32(123456), u32(32768), [48, 64, 64, 32, 64], u16(65535),
  ));
  assert.deepEqual(
    [m.blockMicros, m.warn, m.refuse, m.heapFree, m.heapReserve, m.maxChains, m.maxSounds, m.maxValues, m.maxNodes, m.maxMappings, m.maxConfigurationBytes],
    [1000, 700, 850, 123456, 32768, 48, 64, 64, 32, 64, 65535],
  );
  assert.equal(m.keep, null, 'version 17 has no keep level');
  // Version 18 ends with the keep level, and a later one may add more
  const v18 = decodePedalMessage(MsgType.LIMITS, bytes(
    u16(1000), u16(700), u16(850), u32(123456), u32(32768), [48, 64, 64, 32, 64], u16(65535), u16(920), [7, 7],
  ));
  assert.equal(v18.keep, 920);
  assert.equal(v18.maxConfigurationBytes, 65535);
  const back = decodePedalMessage(MsgType.LIMITS, encodePedalMessage(v18));
  assert.equal(back.keep, 920, 'encoded and decoded again');
});

test('COSTS for effect types and for chains', () => {
  const types = decodePedalMessage(MsgType.COSTS, bytes(
    [0, 17, 0, 2],
    str('delay'), [32, 3], u32(512), u32(192000), u16(40), u16(55), u16(30), u16(41),
    str('tuner'), [255, 0], u32(100), u32(0), u16(65535), u16(65535), u16(65535), u16(65535),
  ));
  assert.deepEqual([types.table, types.total, types.start, types.count], [0, 17, 0, 2]);
  assert.deepEqual(types.entries[0], { key: 'delay', limit: 32, used: 3, heap: 512, external: 192000, defaultCost: 40, maxCost: 55, monoDefaultCost: 30, monoMaxCost: 41 });
  assert.equal(types.entries[1].limit, 255);
  const chains = decodePedalMessage(MsgType.COSTS, bytes([1, 22, 21, 1], u32(9000), u32(0), u16(600), u16(640)));
  assert.deepEqual(chains.entries, [{ heap: 9000, external: 0, defaultCost: 600, maxCost: 640 }]);
  const { type, ...fields } = types;
  assert.deepEqual(decodePedalMessage(MsgType.COSTS, encodePedalMessage({ type: MsgType.COSTS, ...fields })).entries, types.entries, 'encoded and decoded again');
  assert.throws(() => decodePedalMessage(MsgType.COSTS, bytes([2, 0, 0, 0])), /unknown table/);
});

test('SETTINGS records', () => {
  const m = decodePedalMessage(MsgType.SETTINGS, bytes(
    [10, 0, 1],
    record(2, [0, 0, ParamKind.VALUE, 0, 0, 2, 0, 0], F0, F1, F05, F05, F05, str('Tuner ref'), str('Tuner ref')),
  ));
  assert.deepEqual([m.total, m.start, m.count], [10, 0, 1]);
  assert.equal(m.records[0].name, 'Tuner ref');
  assert.equal(m.records[0].binding, 2);
});

test('truncated pedal messages are decode errors', () => {
  assert.throws(() => decodePedalMessage(MsgType.STATE, bytes([0, 1, 2, 0])), DecodeError);
  assert.throws(() => decodePedalMessage(MsgType.VALUES_CHANGED, bytes([0, 2, 0, 1], F1)), DecodeError);
  assert.throws(() => decodePedalMessage(MsgType.INFO, bytes(u16(4), [1, 1], u16(508), [10], [0x41])), DecodeError);
  assert.throws(() => decodePedalMessage(0x9f, bytes([])), DecodeError);
});

test('every pedal message round trips through encode and decode', () => {
  const msgs = [
    { type: MsgType.ACK },
    { type: MsgType.PONG, data: Uint8Array.of(1, 2, 3) },
    { type: MsgType.LOG, level: 2, time: 123456, dropped: 0, text: 'ok' },
    { type: MsgType.STATE, mode: 0, effectIndex: 1, soundIndex: 3, flags: 1, soundCount: 4 },
    { type: MsgType.CHAIN, effectIndex: 1, total: 3, start: 0, bytes: Uint8Array.of(1, 2, 3) },
    { type: MsgType.SOUNDS, listVersion: 9, total: 3, start: 1, bytes: Uint8Array.of(2, 3) },
    { type: MsgType.CONFIGURATION, source: 1, total: 1, start: 0, bytes: Uint8Array.of(1) },
    { type: MsgType.ERROR, code: 4, requestType: 0x33 },
    { type: MsgType.ERROR, code: ErrorCode.CHANGED, requestType: 0x33 },
  ];
  for (const m of msgs) {
    const back = decodePedalMessage(m.type, encodePedalMessage(m));
    for (const [k, v] of Object.entries(m)) assert.deepEqual(back[k], v, `${m.type} ${k}`);
  }
});
