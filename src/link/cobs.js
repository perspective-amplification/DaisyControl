// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { DecodeError } from './bytes.js';

/**
 * Consistent Overhead Byte Stuffing. The encoded form never contains 0x00;
 * the frame delimiter is added separately (see frame.js).
 */

/**
 * Largest encoded size for n input bytes.
 * @param {number} n
 */
export function cobsMaxEncodedLength(n) {
  return n + Math.max(1, Math.ceil(n / 254));
}

/**
 * @param {Uint8Array} input
 * @returns {Uint8Array} Encoded bytes, without a delimiter
 */
export function cobsEncode(input) {
  const out = new Uint8Array(cobsMaxEncodedLength(input.length));
  let codeIndex = 0;
  let code = 1;
  let o = 1;
  for (let i = 0; i < input.length; i++) {
    const byte = input[i];
    if (byte === 0) {
      out[codeIndex] = code;
      codeIndex = o++;
      code = 1;
    } else {
      out[o++] = byte;
      code++;
      // A full block of 254 bytes; start another only if more input follows.
      if (code === 0xff && i + 1 < input.length) {
        out[codeIndex] = code;
        codeIndex = o++;
        code = 1;
      }
    }
  }
  out[codeIndex] = code;
  return out.slice(0, o);
}

/**
 * @param {Uint8Array} input Encoded bytes, without the delimiter
 * @returns {Uint8Array}
 * @throws {DecodeError} If the input contains 0x00 or a code runs past the end
 */
export function cobsDecode(input) {
  const out = new Uint8Array(input.length);
  let o = 0;
  let i = 0;
  while (i < input.length) {
    const code = input[i++];
    if (code === 0) throw new DecodeError('COBS: unexpected zero byte');
    const end = i + code - 1;
    if (end > input.length) throw new DecodeError('COBS: code runs past the end');
    for (; i < end; i++) {
      if (input[i] === 0) throw new DecodeError('COBS: unexpected zero byte');
      out[o++] = input[i];
    }
    if (code !== 0xff && i < input.length) out[o++] = 0;
  }
  return out.slice(0, o);
}
