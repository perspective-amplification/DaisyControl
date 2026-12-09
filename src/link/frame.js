// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { DecodeError } from './bytes.js';
import { cobsDecode, cobsEncode, cobsMaxEncodedLength } from './cobs.js';
import { crc16 } from './crc16.js';

/**
 * Framing (protocol document, "Framing"): type u8, seq u8, payload, CRC-16
 * little-endian over type, seq and payload; COBS-encoded and followed by 0x00.
 */

/** Largest payload in bytes. */
export const MAX_PAYLOAD = 508;
/** Largest decoded frame: type, seq, payload and CRC. */
export const MAX_FRAME = MAX_PAYLOAD + 4;
/** Shortest decoded frame: type, seq and CRC. */
export const MIN_FRAME = 4;

/**
 * @typedef {object} Frame
 * @property {number} type Message type, 0 to 255
 * @property {number} seq Sequence number, 0 to 255
 * @property {Uint8Array} payload
 */

/**
 * Encodes a frame, ready to write: COBS-encoded with the trailing delimiter.
 * @param {Frame} frame
 * @param {number} [maxPayload]
 * @returns {Uint8Array}
 */
export function encodeFrame({ type, seq, payload }, maxPayload = MAX_PAYLOAD) {
  for (const [name, v] of /** @type {const} */ ([['type', type], ['seq', seq]])) {
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`frame ${name} ${v} out of range`);
  }
  if (payload.length > maxPayload) {
    throw new RangeError(`payload of ${payload.length} bytes is longer than ${maxPayload}`);
  }
  const raw = new Uint8Array(payload.length + 4);
  raw[0] = type;
  raw[1] = seq;
  raw.set(payload, 2);
  const crc = crc16(raw, 0, payload.length + 2);
  raw[payload.length + 2] = crc & 0xff;
  raw[payload.length + 3] = crc >>> 8;
  const encoded = cobsEncode(raw);
  const out = new Uint8Array(encoded.length + 1);
  out.set(encoded);
  return out; // last byte is already 0x00
}

/**
 * Decodes one frame from its COBS-encoded bytes, without the delimiter.
 * @param {Uint8Array} encoded
 * @returns {Frame}
 * @throws {DecodeError} For bad COBS, a short or long frame, or a bad CRC
 */
export function decodeFrame(encoded) {
  const raw = cobsDecode(encoded);
  if (raw.length < MIN_FRAME) throw new DecodeError(`frame of ${raw.length} bytes is shorter than ${MIN_FRAME}`);
  if (raw.length > MAX_FRAME) throw new DecodeError(`frame of ${raw.length} bytes is longer than ${MAX_FRAME}`);
  const n = raw.length;
  const expected = raw[n - 2] | (raw[n - 1] << 8);
  const actual = crc16(raw, 0, n - 2);
  if (expected !== actual) {
    throw new DecodeError(`CRC mismatch: frame has 0x${hex4(expected)}, computed 0x${hex4(actual)}`);
  }
  return { type: raw[0], seq: raw[1], payload: raw.slice(2, n - 2) };
}

/** @param {number} v */
function hex4(v) {
  return v.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * @typedef {{ kind: 'frame', frame: Frame }
 *   | { kind: 'error', reason: 'badFrame' | 'tooLong', message: string }} FrameEvent
 */

/**
 * Splits a byte stream into frames. Bytes arrive in chunks of any size; a
 * frame is complete at each 0x00. Empty frames are ignored. A frame that grows
 * past the largest encoded size is discarded up to the next delimiter, and a
 * frame that fails to decode is reported; either way reading carries on.
 */
export class FrameReader {
  /** @param {number} [maxFrame] Largest decoded frame accepted */
  constructor(maxFrame = MAX_FRAME) {
    this.maxEncoded = cobsMaxEncodedLength(maxFrame);
    this.buf = new Uint8Array(this.maxEncoded);
    this.len = 0;
    this.overflow = false;
  }

  /**
   * @param {Uint8Array} chunk
   * @returns {FrameEvent[]} Frames and errors completed by this chunk, in order
   */
  push(chunk) {
    /** @type {FrameEvent[]} */
    const events = [];
    for (const byte of chunk) {
      if (byte !== 0) {
        if (this.len < this.maxEncoded) this.buf[this.len++] = byte;
        else this.overflow = true;
        continue;
      }
      if (this.overflow) {
        events.push({ kind: 'error', reason: 'tooLong', message: `frame longer than ${this.maxEncoded} encoded bytes discarded` });
      } else if (this.len > 0) {
        try {
          events.push({ kind: 'frame', frame: decodeFrame(this.buf.subarray(0, this.len)) });
        } catch (err) {
          if (!(err instanceof DecodeError)) throw err;
          events.push({ kind: 'error', reason: 'badFrame', message: err.message });
        }
      }
      this.len = 0;
      this.overflow = false;
    }
    return events;
  }

  /** Discards a partly received frame, for example after reconnecting. */
  reset() {
    this.len = 0;
    this.overflow = false;
  }
}
