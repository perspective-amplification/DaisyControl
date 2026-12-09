// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameReader, MAX_PAYLOAD, decodeFrame, encodeFrame } from '../src/link/frame.js';
import { DecodeError } from '../src/link/bytes.js';

// Frames worked out from the protocol document with a separate implementation
// of CRC-16/CCITT-FALSE and COBS (not this code), so a mistake shared by the
// encoder and decoder here would still be caught.
const HELLO_SEQ1_V4 = [0x04, 0x01, 0x01, 0x04, 0x03, 0x80, 0x09, 0x00];
const INFO_SEQ1 = [
  0x04, 0x81, 0x01, 0x04, 0x16, 0x01, 0x03, 0xfc, 0x01, 0x07, 0x44, 0x61, 0x69, 0x73, 0x79, 0x46, 0x58,
  0x06, 0x76, 0x30, 0x2e, 0x34, 0x2e, 0x30, 0x6f, 0x06, 0x00,
];
const SET_PARAMETER_SEQ7 = [0x04, 0x20, 0x07, 0x02, 0x02, 0x01, 0x01, 0x03, 0x80, 0x3f, 0x02, 0x6e, 0x00];
const ERROR_BAD_FRAME_SEQ0 = [0x02, 0xff, 0x02, 0x01, 0x03, 0x52, 0xfc, 0x00];

test('encodes HELLO exactly as worked out by hand', () => {
  const bytes = encodeFrame({ type: 0x01, seq: 1, payload: Uint8Array.from([0x04, 0x00]) });
  assert.deepEqual([...bytes], HELLO_SEQ1_V4);
});

test('encodes SET_PARAMETER, whose CRC has a zero byte', () => {
  const payload = Uint8Array.from([0x02, 0x00, 0x01, 0x00, 0x00, 0x80, 0x3f]);
  assert.deepEqual([...encodeFrame({ type: 0x20, seq: 7, payload })], SET_PARAMETER_SEQ7);
});

test('decodes INFO and ERROR worked out by hand', () => {
  const info = decodeFrame(Uint8Array.from(INFO_SEQ1.slice(0, -1)));
  assert.equal(info.type, 0x81);
  assert.equal(info.seq, 1);
  assert.equal(info.payload.length, 21); // 2 + 1 + 1 + 2, then 1 + 7 and 1 + 6 for the strings
  const err = decodeFrame(Uint8Array.from(ERROR_BAD_FRAME_SEQ0.slice(0, -1)));
  assert.deepEqual({ ...err, payload: [...err.payload] }, { type: 0xff, seq: 0, payload: [1, 0] });
});

test('frame round trip at the largest payload', () => {
  const payload = Uint8Array.from({ length: MAX_PAYLOAD }, (_, i) => i % 7);
  const bytes = encodeFrame({ type: 0x82, seq: 200, payload });
  assert.equal(bytes.at(-1), 0);
  assert.ok(!bytes.subarray(0, -1).includes(0));
  const f = decodeFrame(bytes.subarray(0, -1));
  assert.deepEqual(f.payload, payload);
});

test('refuses to encode an oversized payload or bad header', () => {
  assert.throws(() => encodeFrame({ type: 1, seq: 1, payload: new Uint8Array(MAX_PAYLOAD + 1) }), RangeError);
  assert.throws(() => encodeFrame({ type: 256, seq: 1, payload: new Uint8Array(0) }), RangeError);
});

test('decodeFrame rejects a bad CRC and a short frame', () => {
  const bad = Uint8Array.from(HELLO_SEQ1_V4.slice(0, -1));
  bad[3] = 0x05;
  assert.throws(() => decodeFrame(bad), /CRC/);
  assert.throws(() => decodeFrame(Uint8Array.from([0x04, 0x01, 0x01, 0x01])), DecodeError);
});

test('FrameReader: two frames in one chunk, and one byte at a time', () => {
  const stream = [...HELLO_SEQ1_V4, ...ERROR_BAD_FRAME_SEQ0];
  const r1 = new FrameReader();
  assert.deepEqual(r1.push(Uint8Array.from(stream)).map((e) => e.kind), ['frame', 'frame']);
  const r2 = new FrameReader();
  const events = stream.flatMap((b) => r2.push(Uint8Array.of(b)));
  assert.deepEqual(events.map((e) => e.kind === 'frame' && e.frame.type), [0x01, 0xff]);
});

test('FrameReader ignores empty frames', () => {
  const r = new FrameReader();
  assert.deepEqual(r.push(Uint8Array.from([0, 0, 0, ...HELLO_SEQ1_V4, 0])).length, 1);
});

test('FrameReader resynchronises after garbage', () => {
  const r = new FrameReader();
  const events = r.push(Uint8Array.from([0x13, 0x37, 0x42, 0x00, ...HELLO_SEQ1_V4]));
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].kind === 'error' && events[0].reason, 'badFrame');
  assert.equal(events[1].kind, 'frame');
});

test('FrameReader reports a bad CRC and carries on', () => {
  const corrupt = [...HELLO_SEQ1_V4];
  corrupt[2] = 0x02;
  const events = new FrameReader().push(Uint8Array.from([...corrupt, ...HELLO_SEQ1_V4]));
  assert.deepEqual(events.map((e) => (e.kind === 'error' ? e.reason : 'frame')), ['badFrame', 'frame']);
});

test('FrameReader discards an oversized frame up to the next delimiter', () => {
  const r = new FrameReader();
  const long = new Uint8Array(2000).fill(0x55);
  const events = [...r.push(long), ...r.push(Uint8Array.from([0x55, 0x00, ...HELLO_SEQ1_V4]))];
  assert.deepEqual(events.map((e) => (e.kind === 'error' ? e.reason : 'frame')), ['tooLong', 'frame']);
});
