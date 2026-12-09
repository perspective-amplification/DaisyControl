// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc16 } from '../src/link/crc16.js';
import { cobsDecode, cobsEncode } from '../src/link/cobs.js';
import { DecodeError } from '../src/link/bytes.js';

const ascii = (s) => new TextEncoder().encode(s);
const range = (from, to) => Uint8Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('CRC-16/CCITT-FALSE check value for "123456789" is 0x29B1', () => {
  assert.equal(crc16(ascii('123456789')), 0x29b1);
});

test('CRC of nothing is the initial value', () => {
  assert.equal(crc16(new Uint8Array(0)), 0xffff);
});

test('CRC over a sub-range', () => {
  const b = ascii('xx123456789yy');
  assert.equal(crc16(b, 2, 11), 0x29b1);
});

// Standard COBS examples (as listed in the Wikipedia article on COBS).
const cobsCases = [
  [[0x00], [0x01, 0x01]],
  [[0x00, 0x00], [0x01, 0x01, 0x01]],
  [[0x00, 0x11, 0x00], [0x01, 0x02, 0x11, 0x01]],
  [[0x11, 0x22, 0x00, 0x33], [0x03, 0x11, 0x22, 0x02, 0x33]],
  [[0x11, 0x22, 0x33, 0x44], [0x05, 0x11, 0x22, 0x33, 0x44]],
  [[0x11, 0x00, 0x00, 0x00], [0x02, 0x11, 0x01, 0x01, 0x01]],
];

test('COBS encodes the standard examples', () => {
  for (const [input, expected] of cobsCases) {
    assert.deepEqual([...cobsEncode(Uint8Array.from(input))], expected, `encode ${input}`);
    assert.deepEqual([...cobsDecode(Uint8Array.from(expected))], input, `decode ${expected}`);
  }
});

test('COBS: 254 non-zero bytes need no extra block', () => {
  const input = range(1, 254);
  const encoded = cobsEncode(input);
  assert.deepEqual([...encoded], [0xff, ...input]);
  assert.deepEqual(cobsDecode(encoded), input);
});

test('COBS: 255 non-zero bytes split after 254', () => {
  const input = range(1, 255);
  const encoded = cobsEncode(input);
  assert.deepEqual([...encoded], [0xff, ...range(1, 254), 0x02, 0xff]);
  assert.deepEqual(cobsDecode(encoded), input);
});

test('COBS: empty input', () => {
  assert.deepEqual([...cobsEncode(new Uint8Array(0))], [0x01]);
  assert.deepEqual([...cobsDecode(Uint8Array.from([0x01]))], []);
});

test('COBS round trips random data', () => {
  let seed = 12345;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < 200; n++) {
    const len = Math.floor(rand() * 600);
    const input = Uint8Array.from({ length: len }, () => (rand() < 0.2 ? 0 : Math.floor(rand() * 256)));
    const encoded = cobsEncode(input);
    assert.ok(!encoded.includes(0), 'encoded data has no zero');
    assert.deepEqual(cobsDecode(encoded), input);
  }
});

test('COBS decode rejects a zero byte and a code past the end', () => {
  assert.throws(() => cobsDecode(Uint8Array.from([0x03, 0x11, 0x00])), DecodeError);
  assert.throws(() => cobsDecode(Uint8Array.from([0x00])), DecodeError);
  assert.throws(() => cobsDecode(Uint8Array.from([0x05, 0x11, 0x22])), DecodeError);
});
