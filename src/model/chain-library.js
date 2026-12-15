// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * A chain library, as DaisyChains' docs/design/library-format.md lays it
 * out: an index.json listing chain files, each with its credits, the effect
 * types it uses, the oldest DaisyFX it needs and its SHA-256. The app has
 * Perspective Amplification's library, the base set, among its own files
 * (library/, copied by tools/copy-library.js), for Add chain from library.
 *
 * What a library holds is treated as untrusted, like a file the user opens:
 * sizes and counts are limited, every field is checked, unknown fields are
 * ignored, and a chain file is used only if its SHA-256 matches. No DOM here.
 */

import { CHAIN_FILE_FORMAT } from './chain-json.js';
import { compareVersions } from '../firmware/checks.js';

/** The newest index format this app reads. */
export const LIBRARY_INDEX_FORMAT = 1;

/** The library format's limits (chosen, not measured; library-format.md). */
export const LibraryLimits = Object.freeze({ indexBytes: 262144, chains: 500, chainBytes: 65536 });

/** The app's own copy of the base set, relative to the app's address. */
export const BUILT_IN_LIBRARY = 'library/';

/**
 * @typedef {object} LibraryChain One chain the index lists
 * @property {string} file Relative to the index: chains/<key>.json
 * @property {string} key
 * @property {string} name
 * @property {string} note Empty if the chain has none
 * @property {string} author
 * @property {string} licence An SPDX identifier
 * @property {string[]} effects The effect type keys it uses
 * @property {number} format The chain file format
 * @property {string} requires The oldest DaisyFX release it needs, such as 1.0.0
 * @property {string} sha256 Lower-case hexadecimal
 */

/**
 * @typedef {object} Library
 * @property {string} name
 * @property {string} description
 * @property {LibraryChain[]} chains In index order
 */

const KEY = /^[a-z0-9_]{1,15}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** @param {unknown} s @param {number} min @param {number} max */
const isText = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && !CONTROL.test(s);

/**
 * Reads a library's index.json. A chain entry that is not as the format says
 * is left out, with a problem; an index that cannot be read at all gives no
 * library.
 * @param {Uint8Array} bytes
 * @returns {{ library: Library | null, problems: string[] }}
 */
export function readIndex(bytes) {
  /** @type {string[]} */
  const problems = [];
  const none = (/** @type {string} */ why) => ({ library: null, problems: [why] });
  if (bytes.length > LibraryLimits.indexBytes) return none(`The library’s index is ${bytes.length} bytes, more than an index may be (${LibraryLimits.indexBytes}).`);
  let json;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (err) {
    return none(`The library’s index is not JSON: ${/** @type {Error} */ (err).message}.`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return none('The library’s index is not a JSON object.');
  if (!Number.isInteger(json.format) || json.format < 1) return none('The library’s index has no format number.');
  if (json.format > LIBRARY_INDEX_FORMAT) {
    return none(`The library’s index is in format ${json.format}, newer than this app reads (${LIBRARY_INDEX_FORMAT}): update DaisyControl.`);
  }
  if (!isText(json.name, 1, 60)) return none('The library’s name is missing or not 1 to 60 characters of text.');
  const description = isText(json.description, 0, 500) ? json.description : '';
  if (!Array.isArray(json.chains)) return none('The library’s index has no list of chains.');
  if (json.chains.length > LibraryLimits.chains) return none(`The library lists ${json.chains.length} chains, more than a library may (${LibraryLimits.chains}).`);

  /** @type {LibraryChain[]} */
  const chains = [];
  const keys = new Set();
  json.chains.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    const why = entryProblem(c);
    const label = c && typeof c === 'object' && typeof c.key === 'string' ? `“${c.key}”` : `${i + 1}`;
    if (why) { problems.push(`Chain ${label} is left out: ${why}.`); return; }
    if (keys.has(c.key)) { problems.push(`Chain ${label} is left out: the key is listed twice.`); return; }
    keys.add(c.key);
    chains.push({
      file: c.file, key: c.key, name: c.name, note: typeof c.note === 'string' ? c.note : '',
      author: c.author, licence: c.licence, effects: [...c.effects], format: c.format, requires: c.requires, sha256: c.sha256,
    });
  });
  return { library: { name: json.name, description, chains }, problems };
}

/** Why an index entry cannot be used, or null. @param {any} c */
function entryProblem(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'it is not an object';
  if (typeof c.key !== 'string' || !KEY.test(c.key)) return 'its key is not a type key';
  // The file is the chain's own, in the library's chains folder: an index
  // cannot point the app anywhere else
  if (c.file !== `chains/${c.key}.json`) return `its file must be chains/${c.key}.json`;
  if (!isText(c.name, 1, 23)) return 'its name is not 1 to 23 characters of text';
  if ('note' in c && typeof c.note !== 'string') return 'its note is not text';
  if (!isText(c.author, 1, 100)) return 'its author is not 1 to 100 characters of text';
  if (typeof c.licence !== 'string' || !/^[A-Za-z0-9.+-]{1,64}$/.test(c.licence)) return 'its licence is not an SPDX identifier';
  if (!Array.isArray(c.effects) || c.effects.length < 1 || c.effects.length > 32 || !c.effects.every((/** @type {unknown} */ k) => typeof k === 'string' && KEY.test(k))) {
    return 'its effects are not a list of type keys';
  }
  if (!Number.isInteger(c.format) || c.format < 1) return 'its format is not a whole number from 1';
  if (typeof c.requires !== 'string' || !/^\d+\.\d+\.\d+$/.test(c.requires)) return 'its requires is not a version such as 1.0.0';
  if (typeof c.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.sha256)) return 'its SHA-256 is not 64 hexadecimal digits';
  return null;
}

/**
 * Why a chain file fetched for an entry cannot be used, or null.
 * @param {LibraryChain} chain @param {Uint8Array} bytes
 * @returns {Promise<string | null>}
 */
export async function chainFileProblem(chain, bytes) {
  if (bytes.length > LibraryLimits.chainBytes) return `${chain.file} is ${bytes.length} bytes, more than a chain file may be (${LibraryLimits.chainBytes}).`;
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', /** @type {BufferSource} */ (bytes)));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === chain.sha256 ? null : `${chain.file} is not the file the library lists (its SHA-256 differs).`;
}

/**
 * @typedef {object} PedalForLibrary What the connected pedal reported
 * @property {string[] | null} types Its effect type keys, null if not read
 * @property {string | null} firmwareVersion As INFO gives it, such as v1.1.0
 */

/**
 * @typedef {object} Offer Whether a chain can be added
 * @property {boolean} ok
 * @property {string[]} reasons Why not, if not
 * @property {string | null} note Something to know if it is added, such as that it was not checked against a pedal
 */

/**
 * Whether a library chain can be added to a configuration for the connected
 * pedal. Without a pedal it can, unchecked: the editor's checks and the pedal
 * check it again when the configuration is uploaded.
 * @param {LibraryChain} chain @param {PedalForLibrary | null} pedal
 * @returns {Offer}
 */
export function offerChain(chain, pedal) {
  /** @type {string[]} */
  const reasons = [];
  /** @type {string | null} */
  let note = null;
  if (chain.format > CHAIN_FILE_FORMAT) reasons.push(`Its file is in chain file format ${chain.format}, newer than this app reads: update DaisyControl.`);
  if (!pedal) return { ok: !reasons.length, reasons, note: 'Not checked against a pedal: connect one to check it fits.' };
  if (pedal.types) {
    const have = new Set(pedal.types);
    const missing = chain.effects.filter((k) => !have.has(k));
    if (missing.length) reasons.push(`It needs ${missing.length > 1 ? 'the effect types' : 'the effect type'} ${missing.join(', ')}, which this pedal does not have.`);
  } else {
    note = 'The pedal’s effect types have not been read, so they were not checked.';
  }
  if (pedal.firmwareVersion) {
    const cmp = compareVersions(pedal.firmwareVersion, `v${chain.requires}`);
    if (cmp !== null && cmp < 0) reasons.push(`It needs DaisyFX v${chain.requires} or later; the pedal has ${pedal.firmwareVersion}.`);
    if (cmp === null) note = `The pedal’s firmware version, ${pedal.firmwareVersion}, could not be compared with v${chain.requires}.`;
  }
  return { ok: !reasons.length, reasons, note };
}
