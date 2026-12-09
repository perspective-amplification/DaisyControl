// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Bounds-checked reading and writing of the protocol's little-endian fields.
 * Everything read from the pedal is untrusted: every read checks the length
 * first and throws {@link DecodeError} rather than reading past the end.
 */

/** Thrown when bytes cannot be decoded: too short, malformed or out of range. */
export class DecodeError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'DecodeError';
  }
}

const utf8Decoder = new TextDecoder('utf-8'); // invalid sequences become U+FFFD
const utf8Encoder = new TextEncoder();

/** Reads fields in order from a byte array. */
export class ByteReader {
  /** @param {Uint8Array} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
  }

  /** Bytes not yet read. */
  get remaining() {
    return this.bytes.length - this.pos;
  }

  /**
   * @param {number} n
   * @param {string} what Field name, for the error message
   */
  need(n, what) {
    if (this.remaining < n) {
      throw new DecodeError(`${what}: needs ${n} bytes at offset ${this.pos}, ${this.remaining} left`);
    }
  }

  /** @param {string} [what] */
  u8(what = 'u8') {
    this.need(1, what);
    return this.bytes[this.pos++];
  }

  /** @param {string} [what] */
  u16(what = 'u16') {
    this.need(2, what);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  /** @param {string} [what] */
  u32(what = 'u32') {
    this.need(4, what);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** @param {string} [what] */
  f32(what = 'f32') {
    this.need(4, what);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /**
   * @param {number} n
   * @param {string} [what]
   * @returns {Uint8Array} A copy of the next n bytes
   */
  bytesN(n, what = 'bytes') {
    this.need(n, what);
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /**
   * A UTF-8 string preceded by its length as a u8.
   * @param {string} [what]
   */
  str8(what = 'string') {
    const len = this.u8(`${what} length`);
    return utf8Decoder.decode(this.bytesN(len, what));
  }

  /** @returns {Uint8Array} A copy of all remaining bytes */
  rest() {
    return this.bytesN(this.remaining);
  }

  /** All remaining bytes as UTF-8 text. */
  restString() {
    return utf8Decoder.decode(this.rest());
  }
}

/** Appends fields to a growing byte array. Values are range-checked. */
export class ByteWriter {
  constructor() {
    /** @type {number[]} */
    this.out = [];
  }

  get length() {
    return this.out.length;
  }

  /**
   * @param {number} v
   * @param {number} max
   * @param {string} what
   */
  static checkInt(v, max, what) {
    if (!Number.isInteger(v) || v < 0 || v > max) {
      throw new RangeError(`${what}: ${v} is not an integer from 0 to ${max}`);
    }
  }

  /** @param {number} v @param {string} [what] */
  u8(v, what = 'u8') {
    ByteWriter.checkInt(v, 0xff, what);
    this.out.push(v);
    return this;
  }

  /** @param {number} v @param {string} [what] */
  u16(v, what = 'u16') {
    ByteWriter.checkInt(v, 0xffff, what);
    this.out.push(v & 0xff, v >>> 8);
    return this;
  }

  /** @param {number} v @param {string} [what] */
  u32(v, what = 'u32') {
    ByteWriter.checkInt(v, 0xffffffff, what);
    this.out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24);
    return this;
  }

  /** @param {number} v @param {string} [what] */
  f32(v, what = 'f32') {
    if (typeof v !== 'number') throw new TypeError(`${what}: not a number`);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    this.out.push(...b);
    return this;
  }

  /** @param {Uint8Array} bytes */
  bytes(bytes) {
    for (const b of bytes) this.out.push(b);
    return this;
  }

  /**
   * A UTF-8 string preceded by its length as a u8.
   * @param {string} s
   * @param {string} [what]
   */
  str8(s, what = 'string') {
    const b = utf8Encoder.encode(s);
    if (b.length > 0xff) throw new RangeError(`${what}: ${b.length} bytes is longer than 255`);
    this.out.push(b.length);
    return this.bytes(b);
  }

  /** Text without a length, filling the rest of a payload. @param {string} s */
  restString(s) {
    return this.bytes(utf8Encoder.encode(s));
  }

  toBytes() {
    return Uint8Array.from(this.out);
  }
}

/** UTF-8 length of a string in bytes. @param {string} s */
export function utf8Length(s) {
  return utf8Encoder.encode(s).length;
}
