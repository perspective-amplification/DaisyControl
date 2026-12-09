// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF, no reflection,
 * no final XOR. The check value for the ASCII string "123456789" is 0x29B1.
 */

const table = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let crc = i << 8;
  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  table[i] = crc;
}

/**
 * @param {Uint8Array} bytes
 * @param {number} [start] First index, default 0
 * @param {number} [end] Index after the last, default the length
 * @returns {number} The CRC, 0 to 0xFFFF
 */
export function crc16(bytes, start = 0, end = bytes.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc = ((crc << 8) & 0xffff) ^ table[((crc >>> 8) ^ bytes[i]) & 0xff];
  }
  return crc;
}
