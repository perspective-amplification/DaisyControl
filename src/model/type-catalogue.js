// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError } from '../link/client.js';
import { ErrorCode, ParamKind, RecordTag } from '../link/protocol.js';

/**
 * The pedal's effect types, described by key with DESCRIBE_TYPE (protocol
 * version 12) the first time each is needed. A description depends only on
 * the firmware, so descriptions are kept while INFO reports the same firmware
 * name and version, and dropped when it changes. They are kept in memory
 * only, for this visit.
 *
 * No DOM code.
 */

/** @typedef {import('../link/messages.js').DescriptionRecord} DescriptionRecord */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */

/**
 * An effect type the app has read: its name and schema version from node 0,
 * and its parameters by ID, each at its default.
 * @typedef {object} EffectType
 * @property {string} key
 * @property {string} name
 * @property {number} schemaVersion
 * @property {Map<number, ParamRecord>} params
 */

/** The pedal knows the key but could not build the type at startup. */
export class TypeUnavailableError extends Error {
  /** @param {string} key */
  constructor(key) {
    super(`The pedal could not build effect type “${key}” when it started, so it cannot describe it. Its log at startup says why.`);
    this.name = 'TypeUnavailableError';
    this.key = key;
  }
}

/**
 * Builds an EffectType from TYPE_DESCRIPTION records. Treats them as
 * untrusted: needs node 0 with the key asked for, and keeps only node 0's
 * parameters, the first of each ID.
 * @param {string} key @param {DescriptionRecord[]} records
 * @returns {EffectType}
 */
export function effectTypeFrom(key, records) {
  const node = records.find((r) => r.tag === RecordTag.NODE && r.node === 0);
  if (!node || node.tag !== RecordTag.NODE) throw new Error(`The description of “${key}” has no node 0.`);
  if (node.key !== key) throw new Error(`Asked to describe “${key}”, the pedal described “${node.key}”.`);
  /** @type {Map<number, ParamRecord>} */
  const params = new Map();
  for (const r of records) {
    if (r.tag === RecordTag.PARAM && r.node === 0 && !params.has(r.id)) params.set(r.id, r);
  }
  return { key, name: node.name, schemaVersion: node.schemaVersion, params };
}

/**
 * Whether a value is one a parameter takes: within its range, and whole for
 * an enum or integer.
 * @param {ParamRecord} p @param {number} value
 */
export function valueFits(p, value) {
  if (!Number.isFinite(value) || value < p.min || value > p.max) return false;
  return !(p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) || Number.isInteger(value);
}

export class TypeCatalogue {
  /**
   * @param {(key: string) => Promise<DescriptionRecord[]>} describe
   *   Reads one type's description, such as (key) => describeType(client, key)
   */
  constructor(describe) {
    this.describe = describe;
    /** @type {string | null} */
    this.firmware = null;
    /** @type {Map<string, Promise<EffectType>>} */
    this.pending = new Map();
    /** @type {Map<string, EffectType>} */
    this.types = new Map();
  }

  /**
   * Called with each INFO: drops the descriptions if the firmware changed.
   * @param {{ firmwareName: string, firmwareVersion: string }} info
   */
  setFirmware(info) {
    const id = `${info.firmwareName}\u0000${info.firmwareVersion}`;
    if (id === this.firmware) return;
    this.firmware = id;
    this.pending.clear();
    this.types.clear();
  }

  /**
   * The type's description, read once. A failed read is not kept, so it is
   * tried again next time.
   * @param {string} key
   * @returns {Promise<EffectType>}
   */
  get(key) {
    let p = this.pending.get(key);
    if (!p) {
      const firmware = this.firmware;
      p = this.describe(key).then(
        (records) => {
          const type = effectTypeFrom(key, records);
          if (this.firmware === firmware) this.types.set(key, type);
          return type;
        },
        (err) => {
          if (this.pending.get(key) === p) this.pending.delete(key);
          if (err instanceof PedalError && err.code === ErrorCode.NOT_SUPPORTED) throw new TypeUnavailableError(key);
          throw err;
        },
      );
      this.pending.set(key, p);
    }
    return p;
  }

  /**
   * The descriptions of several types; those that fail are left out and
   * returned with their errors.
   * @param {Iterable<string>} keys
   */
  async getAll(keys) {
    /** @type {Map<string, Error>} */
    const failed = new Map();
    await Promise.all([...new Set(keys)].map((k) => this.get(k).catch((e) => { failed.set(k, e); })));
    return { types: this.types, failed };
  }
}
