// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  controlFlags, decodeChainRecord, decodeConfiguration, decodeSoundList, encodeChainRecord,
  encodeConfiguration, encodeSoundList, soundProblems, soundUsesTempo,
} from '../src/link/records.js';
import { DecodeError } from '../src/link/bytes.js';

// Records written out by hand from DaisyFX docs/protocol.md ("Chain record",
// "Sound list record") and docs/design/configurations.md ("Record").
const str = (s) => [s.length, ...new TextEncoder().encode(s)];
const u16 = (v) => [v & 0xff, v >> 8];
const F1 = [0x00, 0x00, 0x80, 0x3f]; // 1.0
const F0 = [0x00, 0x00, 0x00, 0x00]; // 0.0
const F05 = [0x00, 0x00, 0x00, 0x3f]; // 0.5
const F400 = [0x00, 0x00, 0xc8, 0x43]; // 400.0
const bytes = (...parts) => Uint8Array.from(parts.flat(Infinity));

/** A control record with its u16 length in front. */
const control = (...body) => {
  const b = body.flat(Infinity);
  return [...u16(b.length), ...b];
};

const mixControl = [
  [0, 0, 0b0001, 1, 0, 0, 1, 0], // id 0, value, primary, knob K1, linear, mix, row 0
  F0, F1, F05, F05, F1, // min, max, default, step, display scale
  str('Mix'), str(''), [255, 255, 0], // name, tempo-mode name, mode toggle, tempo link, no options
];
const modeControl = [
  [1, 1, 0b0010, 2, 0, 0, 0, 254], // id 1, enum, wraps, encoder E1, next free row
  F0, F1, F0, F1, F1,
  str('Mode'), str(''), [255, 255, 2], str('Abs'), str(''), str('\x01T'), str('Tempo'),
];

/** @param {number} format */
const chainBytes = (format, extraInControl = []) => bytes(
  [format], str('demo_chain'), str('Chain'), u16(3), [0, 255, 1, 255],
  [3], [1, 255], [0, 0], str('demo_tremolo'), [0, 0], str('demo_delay'),
  [1], [2, 5], F05,
  [2], control(mixControl, extraInControl), control(modeControl),
  [2], [0, 1, 2, 0], F1, F0, [255, 0], [0, 2, 1, 1], F400, F0, [1, 1],
  format === 2 ? [[1], [2, 3], F400] : [],
);

test('chain record, format 2', () => {
  const c = decodeChainRecord(chainBytes(2));
  assert.deepEqual(
    [c.format, c.key, c.name, c.schemaVersion, c.flags, c.tempoControl, c.envelopeNode, c.pulseNode],
    [2, 'demo_chain', 'Chain', 3, 0, 255, 1, 255],
  );
  assert.deepEqual(c.nodes, [{ kind: 1, parent: 255 }, { kind: 0, parent: 0, key: 'demo_tremolo' }, { kind: 0, parent: 0, key: 'demo_delay' }]);
  assert.deepEqual(c.fixed, [{ node: 2, id: 5, value: 0.5 }]);
  const [mix, mode] = c.controls;
  assert.deepEqual(
    [mix.id, mix.kind, mix.binding, mix.control, mix.macroRole, mix.displayRow, mix.min, mix.max, mix.defaultValue, mix.name],
    [0, 0, 1, 0, 1, 0, 0, 1, 0.5, 'Mix'],
  );
  assert.equal(controlFlags(mix).primary, true);
  assert.equal(controlFlags(mode).enumWraps, true);
  assert.equal(mode.displayRow, 254);
  assert.deepEqual(mode.options, [{ display: 'Abs', label: '' }, { display: '\x01T', label: 'Tempo' }]);
  assert.deepEqual(c.mappings, [
    { control: 0, node: 1, id: 2, kind: 0, scale: 1, offset: 0, conditionControl: 255, conditionOption: 0 },
    { control: 0, node: 2, id: 1, kind: 1, scale: 400, offset: 0, conditionControl: 1, conditionOption: 1 },
  ]);
  assert.deepEqual(c.starts, [{ node: 2, id: 3, value: 400 }]);
  assert.deepEqual(encodeChainRecord(c), chainBytes(2), 'encodes back to the same bytes');
});

test('chain record, format 1 has no starting values and is written as format 1', () => {
  const c = decodeChainRecord(chainBytes(1));
  assert.deepEqual(c.starts, []);
  assert.deepEqual(encodeChainRecord(c), chainBytes(1));
});

test('fields added at the end of a control record are skipped', () => {
  const c = decodeChainRecord(chainBytes(2, [0xee, 0xff]));
  assert.equal(c.controls[0].name, 'Mix');
  assert.equal(c.controls[1].name, 'Mode');
});

test('malformed chain records are decode errors', () => {
  const good = chainBytes(2);
  assert.throws(() => decodeChainRecord(bytes([3], [...good].slice(1))), /format 3/);
  assert.throws(() => decodeChainRecord(bytes([...good], [0])), /unexpected bytes/);
  assert.throws(() => decodeChainRecord(good.slice(0, good.length - 1)), DecodeError);
});

const soundListBytes = bytes(
  [1, 2],
  str('demo_delay'), str('Lead'), [1], u16(1), [1, 0, 1], F05,
  str('gone'), str(''), [0], u16(7), [0],
);

test('sound list record', () => {
  const list = decodeSoundList(soundListBytes);
  assert.equal(list.format, 1);
  assert.deepEqual(list.sounds, [
    { chain: 'demo_delay', name: 'Lead', flags: 1, schemaVersion: 1, values: [{ node: 0, id: 1, value: 0.5 }] },
    { chain: 'gone', name: '', flags: 0, schemaVersion: 7, values: [] },
  ]);
  assert.equal(soundUsesTempo(list.sounds[0]), true);
  assert.deepEqual(encodeSoundList(list.sounds), soundListBytes);
  assert.throws(() => decodeSoundList(bytes([2, 0])), /format 2/);
  assert.throws(() => decodeSoundList(soundListBytes.slice(0, -1)), DecodeError);
});

test('sound rules, and an encoder that refuses what the pedal would', () => {
  const ok = { chain: 'a_1', name: 'Printable name ~!', flags: 0, schemaVersion: 1, values: [] };
  assert.deepEqual(soundProblems(ok), []);
  assert.equal(soundProblems({ ...ok, chain: '' }).length, 1);
  assert.equal(soundProblems({ ...ok, chain: 'a'.repeat(16) }).length, 1);
  assert.equal(soundProblems({ ...ok, name: 'x'.repeat(24) }).length, 1);
  assert.equal(soundProblems({ ...ok, name: 'tab\there' }).length, 1);
  assert.equal(soundProblems({ ...ok, values: new Array(65).fill(0).map((_, i) => ({ node: 0, id: i, value: 0 })) }).length, 1);
  assert.equal(soundProblems({ ...ok, values: [{ node: 0, id: 1, value: 0 }, { node: 0, id: 1, value: 1 }] }).length, 1);
  assert.equal(soundProblems({ ...ok, values: [{ node: 0, id: 1, value: NaN }] }).length, 1);
  assert.throws(() => encodeSoundList([]), /1 to 64/);
  assert.throws(() => encodeSoundList(new Array(65).fill(ok)), /1 to 64/);
  assert.throws(() => encodeSoundList([{ ...ok, name: 'x'.repeat(24) }]), /sound 1/);
});

const chainRecord = chainBytes(1);
const configBytes = bytes(
  [1], str('Test'), [2],
  [0], str('demo_delay'),
  [1], str('demo_chain'), u16(chainRecord.length), [...chainRecord],
  [1], str('demo_chain'), str(''), [0], u16(3), [0],
);

test('configuration record', () => {
  const cfg = decodeConfiguration(configBytes);
  assert.equal(cfg.name, 'Test');
  assert.deepEqual(cfg.chains.map((e) => [e.kind, e.key]), [['effect', 'demo_delay'], ['chain', 'demo_chain']]);
  assert.equal(cfg.chains[1].kind === 'chain' && cfg.chains[1].chain.nodes.length, 3);
  assert.equal(cfg.sounds.length, 1);
  assert.deepEqual(encodeConfiguration(cfg), configBytes);
});

test('malformed configurations are decode errors', () => {
  const twice = bytes([1], str('T'), [2], [0], str('a'), [0], str('a'), [0]);
  assert.throws(() => decodeConfiguration(twice), /appears twice/);
  const mismatch = bytes([1], str('T'), [1], [1], str('other'), u16(chainRecord.length), [...chainRecord], [0]);
  assert.throws(() => decodeConfiguration(mismatch), /holds chain/);
  assert.throws(() => decodeConfiguration(bytes([1], str('T'), [1], [7], str('a'), [0])), /unknown kind 7/);
  assert.throws(() => decodeConfiguration(bytes([2], str('T'), [0], [0])), /format 2/);
});
