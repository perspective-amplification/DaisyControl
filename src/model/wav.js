// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Reads a .wav file's samples, with no DOM code: uncompressed PCM of 8, 16, 24
 * or 32 bits and floating point of 32 or 64, in the plain or the extensible
 * form. The browser's own decoder is not used: it changes the sample rate to
 * the audio device's. A file is untrusted input, so every length is checked.
 */

/** Largest file read. A cabinet impulse response is a fraction of this. */
export const MAX_WAV_BYTES = 20 * 1024 * 1024;

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;

/** Why a file cannot be used, in words for the user. */
export class WavError extends Error {}

/**
 * @typedef {object} Wav
 * @property {number} sampleRate
 * @property {number} bits
 * @property {boolean} float
 * @property {Float64Array[]} channels Each from -1 to 1 for PCM
 */

/**
 * @param {Uint8Array} bytes
 * @returns {Wav}
 * @throws {WavError}
 */
export function readWav(bytes) {
  if (bytes.length > MAX_WAV_BYTES) throw new WavError('The file is too large to be a cabinet impulse response.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** @param {number} at */
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new WavError('The file is not a .wav file.');

  /** @type {{ format: number, channels: number, sampleRate: number, blockAlign: number, bits: number } | null} */
  let fmt = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    // A file cut short, or one whose length was never filled in, still holds
    // the samples that are there
    const end = Math.min(bytes.length, start + size);
    if (id === 'fmt ') {
      if (end - start < 16) throw new WavError('The .wav file is damaged: its format is cut short.');
      let format = view.getUint16(start, true);
      if (format === FORMAT_EXTENSIBLE && end - start >= 26) format = view.getUint16(start + 24, true);
      fmt = {
        format, channels: view.getUint16(start + 2, true), sampleRate: view.getUint32(start + 4, true),
        blockAlign: view.getUint16(start + 12, true), bits: view.getUint16(start + 14, true),
      };
    } else if (id === 'data') {
      if (!fmt) throw new WavError('The .wav file is damaged: its samples come before their format.');
      return samplesOf(view, start, end, fmt);
    }
    at = start + size + (size % 2); // Chunks start on an even byte
  }
  throw new WavError('The .wav file has no samples in it.');
}

/**
 * @param {DataView} view @param {number} start @param {number} end
 * @param {{ format: number, channels: number, sampleRate: number, blockAlign: number, bits: number }} fmt
 * @returns {Wav}
 */
function samplesOf(view, start, end, fmt) {
  const { format, channels: count, sampleRate, blockAlign, bits } = fmt;
  const float = format === FORMAT_FLOAT;
  const known = float ? [32, 64].includes(bits) : format === FORMAT_PCM && [8, 16, 24, 32].includes(bits);
  if (!known) throw new WavError('The .wav file is compressed or in a form this app does not read. Save it as 16-bit, 24-bit or 32-bit PCM.');
  if (count < 1 || count > 8) throw new WavError(`The .wav file has ${count} channels; this app reads 1 to 8.`);
  if (sampleRate < 8000 || sampleRate > 384000) throw new WavError(`The .wav file’s sample rate, ${sampleRate} Hz, is not one this app reads (8 to 384 kHz).`);
  const width = bits / 8;
  if (blockAlign !== width * count) throw new WavError('The .wav file is damaged: its format does not add up.');
  const frames = Math.floor((end - start) / blockAlign);
  if (frames < 1) throw new WavError('The .wav file has no samples in it.');

  /** @type {(at: number) => number} */
  const read = float
    ? (bits === 32 ? (at) => view.getFloat32(at, true) : (at) => view.getFloat64(at, true))
    : bits === 8 ? (at) => (view.getUint8(at) - 128) / 128 // 8-bit PCM alone is unsigned
    : bits === 16 ? (at) => view.getInt16(at, true) / 0x8000
    : bits === 24 ? (at) => (view.getInt16(at + 1, true) * 256 + view.getUint8(at)) / 0x800000
    : (at) => view.getInt32(at, true) / 0x80000000;
  const channels = Array.from({ length: count }, () => new Float64Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < count; c++) {
      const v = read(start + f * blockAlign + c * width);
      if (!Number.isFinite(v)) throw new WavError('The .wav file is damaged: it holds samples that are not numbers.');
      channels[c][f] = v;
    }
  }
  return { sampleRate, bits, float, channels };
}
