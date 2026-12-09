// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePedalMessage, decodeRequest, encodePedalMessage, encodeRequest, presetRecordProblems,
} from '../src/link/messages.js';
import { MsgType, ParamKind, PresetStatus } from '../src/link/protocol.js';
import { DecodeError } from '../src/link/bytes.js';

// Payloads below are written out by hand from the tables in the protocol
// document, field by field, not produced by the encoder under test.
const str = (s) => [s.length, ...new TextEncoder().encode(s)];
const u16 = (v) => [v & 0xff, v >> 8];
const F1 = [0x00, 0x00, 0x80, 0x3f]; // 1.0
const F0 = [0x00, 0x00, 0x00, 0x00]; // 0.0
const F05 = [0x00, 0x00, 0x00, 0x3f]; // 0.5
const F400 = [0x00, 0x00, 0xc8, 0x43]; // 400.0
const F3 = [0x00, 0x00, 0x40, 0x40]; // 3.0
const bytes = (...parts) => Uint8Array.from(parts.flat());

test('request payloads match the document', () => {
  const cases = [
    [{ type: MsgType.HELLO, version: 4 }, [0x04, 0x00]],
    [{ type: MsgType.PING, data: Uint8Array.of(9, 8) }, [9, 8]],
    [{ type: MsgType.ENTER_BOOTLOADER }, []],
    [{ type: MsgType.SET_LOG_LEVEL, level: 3 }, [3]],
    [{ type: MsgType.GET_STATE }, []],
    [{ type: MsgType.LIST_EFFECTS, start: 5 }, [5]],
    [{ type: MsgType.DESCRIBE_EFFECT, effectIndex: 2, start: 300 }, [2, 0x2c, 0x01]],
    [{ type: MsgType.GET_VALUES, effectIndex: 1, start: 0 }, [1, 0, 0]],
    [{ type: MsgType.SET_PARAMETER, effectIndex: 2, node: 0, id: 1, value: 1 }, [2, 0, 1, ...F1]],
    [{ type: MsgType.SELECT_EFFECT, effectIndex: 3 }, [3]],
    [{ type: MsgType.SET_BYPASS, bypassed: true }, [1]],
    [{ type: MsgType.LOAD_PRESET, slot: 15 }, [15]],
    [{ type: MsgType.SUBSCRIBE, on: false }, [0]],
    [{ type: MsgType.GET_PRESET, slot: 4 }, [4]],
    [{ type: MsgType.DELETE_PRESET, slot: 4 }, [4]],
    [
      { type: MsgType.PUT_PRESET, slot: 2, record: { effectKey: 'demo_delay', schemaVersion: 1, name: 'Hi', entries: [{ node: 0, id: 1, value: 0.5 }] } },
      [2, ...str('demo_delay'), ...u16(1), ...str('Hi'), 1, 0, 1, ...F05],
    ],
  ];
  for (const [msg, expected] of cases) {
    assert.deepEqual([...encodeRequest(msg)], expected, `encode ${msg.type}`);
    const back = decodeRequest(msg.type, Uint8Array.from(expected));
    for (const [k, v] of Object.entries(msg)) assert.deepEqual(back[k], v, `decode ${msg.type} ${k}`);
  }
});

test('decodeRequest is strict about length and flag values', () => {
  assert.throws(() => decodeRequest(MsgType.SELECT_EFFECT, Uint8Array.of()), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SELECT_EFFECT, Uint8Array.of(1, 2)), DecodeError);
  assert.throws(() => decodeRequest(MsgType.SET_BYPASS, Uint8Array.of(2)), DecodeError);
  assert.throws(() => decodeRequest(MsgType.PUT_PRESET, bytes([1], str('a'), u16(1), str(''), [0], [99])), DecodeError);
});

test('encodeRequest refuses a malformed preset record and out-of-range fields', () => {
  const rec = { effectKey: 'Bad Key', schemaVersion: 1, name: 'x', entries: [] };
  assert.throws(() => encodeRequest({ type: MsgType.PUT_PRESET, slot: 0, record: rec }), RangeError);
  assert.throws(() => encodeRequest({ type: MsgType.SELECT_EFFECT, effectIndex: 256 }), RangeError);
  assert.throws(() => encodeRequest({ type: MsgType.ACK }), RangeError);
});

test('INFO, with extra fields at the end ignored', () => {
  const m = decodePedalMessage(MsgType.INFO, bytes(u16(4), [2, 3], u16(508), str('DaisyFX'), str('v0.4.0-3-g1a2b3c4-dirty'), [0xaa, 0xbb]));
  assert.equal(m.name, 'INFO');
  assert.equal(m.protocolVersion, 4);
  assert.equal(m.platform, 2);
  assert.equal(m.bootloader, 3);
  assert.equal(m.maxPayload, 508);
  assert.equal(m.firmwareName, 'DaisyFX');
  assert.equal(m.firmwareVersion, 'v0.4.0-3-g1a2b3c4-dirty');
});

test('LOG, STATE and ERROR', () => {
  const log = decodePedalMessage(MsgType.LOG, bytes([1], [0x10, 0x27, 0, 0], u16(3), [...new TextEncoder().encode('Hello')]));
  assert.deepEqual({ level: log.level, time: log.time, dropped: log.dropped, text: log.text }, { level: 1, time: 10000, dropped: 3, text: 'Hello' });

  const state = decodePedalMessage(MsgType.STATE, bytes([1, 2, 7, 0b1011]));
  assert.equal(state.mode, 1);
  assert.equal(state.effectIndex, 2);
  assert.equal(state.presetSlot, 7);
  assert.equal(state.bypassed, true);
  assert.equal(state.presetEmptyOrInvalid, true);
  assert.equal(state.metronome, false);
  assert.equal(state.expressionVolume, true);

  const err = decodePedalMessage(MsgType.ERROR, bytes([6, 0x20]));
  assert.equal(err.code, 6);
  assert.equal(err.codeName, 'BAD_STATE');
  assert.equal(err.requestType, 0x20);
});

test('EFFECT_LIST entries carry their effect index', () => {
  const m = decodePedalMessage(MsgType.EFFECT_LIST, bytes(
    [5, 3, 2],
    str('delay'), str('Delay'), [0], u16(1),
    str('sandman'), str('Sandman'), [1], u16(258),
  ));
  assert.equal(m.total, 5);
  assert.equal(m.start, 3);
  assert.deepEqual(m.entries.map((e) => [e.index, e.key, e.name, e.compound, e.schemaVersion]), [
    [3, 'delay', 'Delay', false, 1],
    [4, 'sandman', 'Sandman', true, 258],
  ]);
});

test('EFFECT_DESCRIPTION with node, enum and time records', () => {
  const payload = bytes(
    [1], u16(10), u16(0), [3],
    // node record: node 0, parent 255, primitive, schema 2, key, name
    [1, 0, 255, 0], u16(2), str('demo'), str('Demo'),
    // enum parameter: node 0 id 4, flags primary|wraps, row 3, encoder 1, macro subdivision
    [2, 0, 4, ParamKind.ENUM, 0b0110, 3, 2, 1, 5], F0, F3, F0, F1, F1, str('Sub'), str('E2 Sub'),
    [2], str('1/4'), str('1/8'),
    // time parameter: derived, hidden, no binding, mode toggle 5
    [2, 0, 3, ParamKind.TIME, 0b0001, 255, 0, 255, 0], F0, F400, F400, F400, F1, str('Time'), str('Time'), [5],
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
  assert.equal(time.derived, true);
  assert.equal(time.displayRow, 255);
  assert.equal(time.max, 400);
  assert.equal(time.modeToggle, 5);
  assert.equal(time.options, undefined);
  // And the encoder gives back the same bytes.
  assert.deepEqual(encodePedalMessage(m), payload);
});

test('an unknown record tag cannot be skipped and is an error', () => {
  assert.throws(() => decodePedalMessage(MsgType.EFFECT_DESCRIPTION, bytes([0], u16(1), u16(0), [1], [9, 0, 0])), /tag 9/);
});

test('VALUES and VALUES_CHANGED', () => {
  const v = decodePedalMessage(MsgType.VALUES, bytes([2], u16(9), u16(4), [2], [0, 1], F05, [1, 3], F400));
  assert.deepEqual([v.effectIndex, v.total, v.start, v.count], [2, 9, 4, 2]);
  assert.deepEqual(v.entries, [{ node: 0, id: 1, value: 0.5 }, { node: 1, id: 3, value: 400 }]);
  const c = decodePedalMessage(MsgType.VALUES_CHANGED, bytes([2, 1, 0, 1], F1));
  assert.deepEqual(c.entries, [{ node: 0, id: 1, value: 1 }]);
});

test('PRESET: empty, and invalid returned as stored', () => {
  const empty = decodePedalMessage(MsgType.PRESET, bytes([3, PresetStatus.EMPTY]));
  assert.equal(empty.record, null);
  const invalid = decodePedalMessage(MsgType.PRESET, bytes([4, PresetStatus.INVALID], str('gone'), u16(7), str('Old one'), [1, 0, 2], F05));
  assert.equal(invalid.status, PresetStatus.INVALID);
  assert.deepEqual(invalid.record, { effectKey: 'gone', schemaVersion: 7, name: 'Old one', entries: [{ node: 0, id: 2, value: 0.5 }] });
});

test('truncated pedal messages are decode errors', () => {
  assert.throws(() => decodePedalMessage(MsgType.STATE, bytes([0, 1, 2])), DecodeError);
  assert.throws(() => decodePedalMessage(MsgType.VALUES_CHANGED, bytes([0, 2, 0, 1], F1)), DecodeError);
  assert.throws(() => decodePedalMessage(MsgType.INFO, bytes(u16(4), [1, 1], u16(508), [10], [0x41])), DecodeError);
  assert.throws(() => decodePedalMessage(0x99, bytes([])), DecodeError);
});

test('every pedal message round trips through encode and decode', () => {
  const rec = { effectKey: 'k', schemaVersion: 1, name: 'n', entries: [{ node: 0, id: 1, value: 0.5 }] };
  const msgs = [
    { type: MsgType.ACK },
    { type: MsgType.PONG, data: Uint8Array.of(1, 2, 3) },
    { type: MsgType.LOG, level: 2, time: 123456, dropped: 0, text: 'ok' },
    { type: MsgType.STATE, mode: 0, effectIndex: 1, presetSlot: 0, flags: 1 },
    { type: MsgType.PRESET, slot: 1, status: 1, record: rec },
    { type: MsgType.ERROR, code: 4, requestType: 0x31 },
  ];
  for (const m of msgs) {
    const back = decodePedalMessage(m.type, encodePedalMessage(m));
    for (const [k, v] of Object.entries(m)) assert.deepEqual(back[k], v, `${m.type} ${k}`);
  }
});

test('preset record rules', () => {
  const ok = { effectKey: 'a_1', schemaVersion: 1, name: 'Printable name ~!', entries: [] };
  assert.deepEqual(presetRecordProblems(ok), []);
  assert.equal(presetRecordProblems({ ...ok, effectKey: '' }).length, 1);
  assert.equal(presetRecordProblems({ ...ok, effectKey: 'a'.repeat(16) }).length, 1);
  assert.equal(presetRecordProblems({ ...ok, name: 'x'.repeat(24) }).length, 1);
  assert.equal(presetRecordProblems({ ...ok, name: 'tab\there' }).length, 1);
  assert.equal(presetRecordProblems({ ...ok, entries: new Array(65).fill({ node: 0, id: 1, value: 0 }) }).length, 1);
});
