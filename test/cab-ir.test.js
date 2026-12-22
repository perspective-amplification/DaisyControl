// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DecodeError } from '../src/link/bytes.js';
import { decodePedalMessage } from '../src/link/messages.js';
import { MsgType } from '../src/link/protocol.js';
import { decodeCabIr, encodeCabIr } from '../src/link/records.js';
import { FADE_SAMPLES, bandLevel, cabIrName, cabIrNameProblem, channelName, prepareCabIr, preparedText, resample } from '../src/model/cab-ir.js';
import { WavError, readWav } from '../src/model/wav.js';

/** A .wav file. frames is an array of frames, each an array of raw sample values as `put` writes them. */
export function makeWav({ rate = 48000, bits = 16, format = 1, channels = 1, frames = [[0]], extensible = false, before = [], dataSize, blockAlign }) {
  const width = bits / 8;
  const data = new Uint8Array(frames.length * channels * width);
  const dv = new DataView(data.buffer);
  frames.flat().forEach((v, i) => {
    const at = i * width;
    if (format === 3) (bits === 32 ? dv.setFloat32(at, v, true) : dv.setFloat64(at, v, true));
    else if (bits === 8) dv.setUint8(at, v);
    else if (bits === 16) dv.setInt16(at, v, true);
    else if (bits === 24) { dv.setUint8(at, v & 0xff); dv.setInt16(at + 1, v >> 8, true); }
    else dv.setInt32(at, v, true);
  });
  const fmt = new Uint8Array(extensible ? 40 : 16);
  const fv = new DataView(fmt.buffer);
  fv.setUint16(0, extensible ? 0xfffe : format, true);
  fv.setUint16(2, channels, true);
  fv.setUint32(4, rate, true);
  fv.setUint32(8, rate * channels * width, true);
  fv.setUint16(12, blockAlign ?? channels * width, true);
  fv.setUint16(14, bits, true);
  if (extensible) { fv.setUint16(16, 22, true); fv.setUint16(24, format, true); }
  const out = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WAVE')];
  const chunk = (id, bytes, size = bytes.length) => {
    out.push(...Buffer.from(id), size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, ...bytes);
    if (bytes.length % 2) out.push(0);
  };
  for (const [id, bytes] of before) chunk(id, bytes);
  chunk('fmt ', fmt);
  chunk('data', data, dataSize);
  return Uint8Array.from(out);
}

const wavOf = (samples, rate = 48000) => ({ sampleRate: rate, bits: 32, float: true, channels: [Float64Array.from(samples)] });

test('reads each .wav sample form', () => {
  const read = (options) => [...readWav(makeWav(options)).channels[0]];
  assert.deepEqual(read({ bits: 8, frames: [[0], [128], [192]] }), [-1, 0, 0.5]);
  assert.deepEqual(read({ bits: 16, frames: [[-32768], [0], [16384]] }), [-1, 0, 0.5]);
  assert.deepEqual(read({ bits: 24, frames: [[-8388608], [-1], [4194304]] }), [-1, -1 / 8388608, 0.5]);
  assert.deepEqual(read({ bits: 32, frames: [[-2147483648], [1073741824]] }), [-1, 0.5]);
  assert.deepEqual(read({ bits: 32, format: 3, frames: [[-1.5], [0.25]] }), [-1.5, 0.25]);
  assert.deepEqual(read({ bits: 64, format: 3, frames: [[0.1]] }), [0.1]);
  assert.deepEqual(read({ bits: 24, extensible: true, frames: [[4194304]] }), [0.5]);
});

test('a .wav file’s channels, rate and other chunks', () => {
  const wav = readWav(makeWav({ rate: 44100, channels: 2, frames: [[16384, -16384], [0, 8192]], before: [['LIST', [1, 2, 3]]] }));
  assert.equal(wav.sampleRate, 44100);
  assert.deepEqual(wav.channels.map((c) => [...c]), [[0.5, 0], [-0.5, 0.25]]);
  // A length never filled in, as some recorders leave it
  assert.equal(readWav(makeWav({ frames: [[1], [2]], dataSize: 0xffffffff })).channels[0].length, 2);
});

test('files that are not usable .wav files are refused in words', () => {
  const refused = (bytes, pattern) => assert.throws(() => readWav(bytes), (e) => e instanceof WavError && pattern.test(e.message));
  refused(new Uint8Array(0), /not a \.wav/);
  refused(Uint8Array.from(Buffer.from('ID3 something else entirely')), /not a \.wav/);
  refused(makeWav({ format: 85 }), /compressed/);
  refused(makeWav({ frames: [] }), /no samples/);
  refused(makeWav({ rate: 4000 }), /sample rate/);
  refused(makeWav({ channels: 9, frames: [Array(9).fill(0)] }), /9 channels/);
  refused(makeWav({ blockAlign: 7 }), /damaged/);
  refused(makeWav({ bits: 32, format: 3, frames: [[NaN]] }), /not numbers/);
  // Cut short anywhere: refused or read, never anything else
  const whole = makeWav({ frames: [[1], [2], [3]] });
  for (let n = 0; n < whole.length; n++) {
    try { readWav(whole.subarray(0, n)); } catch (e) { assert.ok(e instanceof WavError, `${n}: ${e}`); }
  }
});

test('the record is as the protocol document lays it out, and comes back the same', () => {
  const bytes = encodeCabIr({ name: 'ab', gain: 1, samples: Float32Array.of(0.5, -1, 1, -1 / 8388608) });
  assert.deepEqual([...bytes], [1, 2, 97, 98, 0, 0, 128, 63, 4, 0, 0, 0, 0x40, 0, 0, 0x80, 0xff, 0xff, 0x7f, 0xff, 0xff, 0xff]);
  const back = decodeCabIr(bytes);
  assert.deepEqual([back.name, back.gain, ...back.samples], ['ab', 1, 0.5, -1, 8388607 / 8388608, -1 / 8388608]);
  for (let n = 0; n < bytes.length; n++) assert.throws(() => decodeCabIr(bytes.subarray(0, n)), DecodeError);
  assert.throws(() => decodeCabIr(Uint8Array.from([...bytes, 0])), DecodeError);
  const refused = (ir) => assert.throws(() => decodeCabIr(encodeCabIr({ name: 'a', gain: 1, samples: Float32Array.of(1), ...ir })), DecodeError);
  refused({ samples: Float32Array.of(0, 0) });
  refused({ samples: new Float32Array(0) });
  refused({ gain: 0 });
  refused({ gain: 17 });
  refused({ name: 'x'.repeat(24) });
  refused({ name: 'a\nb' });
});

test('CAB_IRS, with fields a later version may add', () => {
  const m = decodePedalMessage(MsgType.CAB_IRS, Uint8Array.of(2, 0, 8, 2, 0, 0, 0, 2, 1, 2, 97, 98, 99));
  assert.deepEqual([m.maxSamples, m.playing, m.slots], [2048, 2, [{ samples: 0, name: '' }, { samples: 0x102, name: 'ab' }]]);
  assert.throws(() => decodePedalMessage(MsgType.CAB_IRS, Uint8Array.of(2, 0, 8, 0, 0, 0, 0)), DecodeError);
});

test('resampling keeps a tone’s pitch, level and time, and removes what the new rate cannot hold', () => {
  const tone = (hz, rate, n) => Float64Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * hz * i / rate));
  for (const rate of [44100, 88200, 96000, 192000]) {
    const out = resample(tone(5000, rate, rate / 10), rate, 48000, 0, 4800);
    const want = tone(5000, 48000, 4800);
    let worst = 0;
    for (let i = 500; i < 4300; i++) worst = Math.max(worst, Math.abs(out[i] - want[i]));
    assert.ok(worst < 1e-3, `${rate}: ${worst}`);
  }
  const alias = resample(tone(30000, 96000, 9600), 96000, 48000, 0, 4800);
  assert.ok(Math.max(...alias.subarray(500, 4300).map(Math.abs)) < 1e-3, 'above 24 kHz');
  assert.deepEqual([...resample([1, 2, 3], 48000, 48000, 1, 4)], [2, 3, 0, 0]);
});

test('the quiet before the sound is left out, and nothing else of a short one', () => {
  const x = [...Array(480).fill(0.0001), 0.5, -0.25, 0.1];
  const { ir, trimmed, cut } = prepareCabIr(wavOf(x), 0, { name: 'Cab', maxSamples: 2048 });
  assert.equal(ir.samples.length, 8 + 3);
  assert.equal(ir.samples[8], 1, 'as large as the record holds');
  assert.ok(Math.abs(ir.samples[9] + 0.5) < 1e-6);
  assert.deepEqual([trimmed, cut], [472 / 48000, 0]);
});

test('a long one is cut to the slot and faded', () => {
  const x = Array.from({ length: 48000 }, (_, i) => (i % 2 ? 0.5 : 1));
  const { ir, cut } = prepareCabIr(wavOf(x), 0, { name: 'Cab', maxSamples: 2048 });
  assert.equal(ir.samples.length, 2048);
  assert.equal(cut, (48000 - 2048) / 48000);
  assert.equal(ir.samples[2048 - FADE_SAMPLES - 2], 1, 'untouched before the fade');
  assert.ok(Math.abs(ir.samples[2047]) < 1e-6);
});

test('the level comes out the same whatever the file’s level and rate', () => {
  const cab = (rate) => Float64Array.from({ length: rate / 20 }, (_, i) => Math.exp(-i / rate * 400) * Math.sin(2 * Math.PI * 900 * (i + 1) / rate));
  const levels = [[48000, 1], [48000, 0.01], [44100, 1], [96000, 0.3]].map(([rate, scale]) => {
    const { ir } = prepareCabIr(wavOf(cab(rate).map((v) => v * scale), rate), 0, { name: 'Cab', maxSamples: 2048 });
    return bandLevel(ir.samples) * ir.gain;
  });
  for (const l of levels) assert.ok(Math.abs(l - 1) < 1e-6, String(levels));
  // One that changes nothing gets a gain that changes nothing
  assert.ok(Math.abs(prepareCabIr(wavOf([0.3]), 0, { name: 'x', maxSamples: 2048 }).ir.gain - 1) < 1e-9);
});

test('what is prepared always makes a record the pedal accepts', () => {
  for (const [x, rate] of [[[1], 48000], [[0, 0, 1e-3], 384000], [Array(5000).fill(-1), 8000], [[1, -1, 1, -1], 48000]]) {
    const { ir } = prepareCabIr(wavOf(x, rate), 0, { name: 'Cab', maxSamples: 2048 });
    assert.ok(decodeCabIr(encodeCabIr(ir)).samples.length <= 2048);
  }
  assert.equal(prepareCabIr(wavOf([0, 0, 1e-6]), 0, { name: 'x', maxSamples: 2048 }), null, 'silent');
});

test('names fit the pedal, cut between characters', () => {
  assert.equal(cabIrName('  4x12\tGreenback '), '4x12 Greenback');
  assert.equal(cabIrName('x'.repeat(40)), 'x'.repeat(23));
  assert.equal(cabIrName('é'.repeat(20)), 'é'.repeat(11));
  assert.equal(cabIrNameProblem('Fine'), null);
  assert.match(cabIrNameProblem('  '), /Give it a name/);
  assert.match(cabIrNameProblem('x'.repeat(24)), /too long/);
});

test('the confirmation says what is done to the file', () => {
  const x = [...Array(960).fill(0), ...Array(48000).fill(1)];
  const wav = { ...wavOf(x, 96000), channels: [Float64Array.from(x), Float64Array.from(x)] };
  assert.equal(preparedText(wav, prepareCabIr(wav, 0, { name: 'x', maxSamples: 2048 })),
    'The file is 96 kHz, stereo, 510 ms long. The app converts it to 48 kHz, leaves out the 9.8 ms of quiet before the sound, keeps the first 43 ms with the end faded and sets its level to match other impulse responses.');
  assert.deepEqual([channelName(0, 2), channelName(1, 2), channelName(2, 4)], ['Left', 'Right', 'Channel 3']);
});
