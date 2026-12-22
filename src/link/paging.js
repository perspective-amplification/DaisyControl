// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ProtocolError } from './client.js';
import { MsgType } from './protocol.js';
import { decodeChainRecord, decodeConfiguration, decodeSoundList } from './records.js';

/** @typedef {import('./client.js').PedalClient} PedalClient */
/** @typedef {import('./messages.js').Message} Message */
/** @typedef {import('./messages.js').EffectListEntry} EffectListEntry */
/** @typedef {import('./messages.js').DescriptionRecord} DescriptionRecord */
/** @typedef {import('./messages.js').ParamRecord} ParamRecord */
/** @typedef {import('./messages.js').ValueEntry} ValueEntry */
/** @typedef {import('./records.js').ChainRecord} ChainRecord */
/** @typedef {import('./records.js').SoundList} SoundList */
/** @typedef {import('./records.js').Configuration} Configuration */

/**
 * Reads a paged list to the end: request with start 0, then start + count,
 * until start + count equals total. A page's `count` is the number of items it
 * holds; the items returned may be fewer when the decoder skipped some (a
 * description record with a tag this app does not know). Stops with a
 * ProtocolError if the pedal's pages are inconsistent, so a faulty pedal
 * cannot make the app loop forever.
 * @template T
 * @param {(start: number) => Promise<Message>} fetchPage
 * @param {(page: Message) => T[]} itemsOf
 * @param {string} what For error messages
 * @param {(page: Message) => void} [checkPage] Extra check of each page
 * @returns {Promise<T[]>}
 */
export async function readAllPages(fetchPage, itemsOf, what, checkPage) {
  /** @type {T[]} */
  const items = [];
  /** @type {number | null} */
  let total = null;
  let start = 0;
  for (;;) {
    const page = await fetchPage(start);
    checkPage?.(page);
    const pageItems = itemsOf(page);
    const count = typeof page.count === 'number' ? page.count : pageItems.length;
    if (page.start !== start) {
      throw new ProtocolError(`${what}: asked for start ${start}, got ${page.start}`);
    }
    if (total === null) total = page.total;
    else if (page.total !== total) {
      throw new ProtocolError(`${what}: total changed from ${total} to ${page.total} while reading`);
    }
    if (count === 0 && start < /** @type {number} */ (total)) {
      throw new ProtocolError(`${what}: empty page at ${start} of ${total}`);
    }
    items.push(...pageItems);
    start += count;
    if (start > /** @type {number} */ (total)) {
      throw new ProtocolError(`${what}: ${start} items is more than the total of ${total}`);
    }
    if (start === total) return items;
  }
}

/**
 * Reads a record sent in byte pages (CHAIN, SOUNDS, CONFIGURATION) and joins
 * the pages.
 * @param {(start: number) => Promise<Message>} fetchPage
 * @param {string} what
 * @param {(page: Message) => void} [checkPage]
 * @returns {Promise<{ bytes: Uint8Array, first: Message }>} The record and its first page
 */
export async function readBytePages(fetchPage, what, checkPage) {
  /** @type {Message | null} */
  let first = null;
  const chunks = await readAllPages(
    fetchPage,
    (p) => {
      first ??= p;
      return [p.bytes];
    },
    what,
    checkPage,
  );
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const bytes = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) {
    bytes.set(c, pos);
    pos += c.length;
  }
  return { bytes, first: /** @type {Message} */ (/** @type {unknown} */ (first)) };
}

/**
 * Sends a record in pages, in order from 0 (PUT_SOUNDS, PUT_CONFIGURATION).
 * @param {(start: number, total: number, bytes: Uint8Array, last: boolean) => Promise<Message>} sendPage
 * @param {Uint8Array} record
 * @param {number} pageSize Bytes of the record in each page
 * @param {(sent: number, total: number) => void} [onProgress]
 */
export async function writeBytePages(sendPage, record, pageSize, onProgress) {
  if (record.length < 1) throw new RangeError('an empty record cannot be sent');
  if (record.length > 0xffff) throw new RangeError(`a record of ${record.length} bytes is longer than 65535`);
  if (!(pageSize >= 1)) throw new RangeError('page size must be at least 1');
  for (let start = 0; start < record.length; start += pageSize) {
    const end = Math.min(start + pageSize, record.length);
    await sendPage(start, record.length, record.subarray(start, end), end === record.length);
    onProgress?.(end, record.length);
  }
}

/**
 * The whole effect list.
 * @param {PedalClient} client
 * @returns {Promise<EffectListEntry[]>}
 */
export function listEffects(client) {
  return readAllPages((start) => client.listEffectsPage(start), (p) => p.entries, 'effect list');
}

/**
 * The whole description of one effect: node and parameter records in pre-order.
 * @param {PedalClient} client
 * @param {number} effectIndex
 * @returns {Promise<DescriptionRecord[]>}
 */
export function describeEffect(client, effectIndex) {
  return readAllPages(
    (start) => client.describeEffectPage(effectIndex, start),
    (p) => p.records,
    `description of effect ${effectIndex}`,
    (p) => checkEffectIndex(p, effectIndex),
  );
}

/**
 * The description of an effect type by its key (DESCRIBE_TYPE, protocol
 * version 12): node 0 and its parameters, each value at its default. It
 * depends only on the firmware, so it can be kept while INFO reports the
 * same firmware version.
 * @param {PedalClient} client
 * @param {string} key A type key from COSTS table 0
 * @returns {Promise<DescriptionRecord[]>}
 */
export function describeType(client, key) {
  return readAllPages(
    (start) => client.describeTypePage(key, start),
    (p) => p.records,
    `description of effect type ${key}`,
    (p) => {
      if (p.key !== key) throw new ProtocolError(`asked about effect type ${key}, got ${p.key}`);
    },
  );
}

/**
 * All parameter values of one effect, in description order.
 * @param {PedalClient} client
 * @param {number} effectIndex
 * @returns {Promise<ValueEntry[]>}
 */
export function getValues(client, effectIndex) {
  return readAllPages(
    (start) => client.getValuesPage(effectIndex, start),
    (p) => p.entries,
    `values of effect ${effectIndex}`,
    (p) => checkEffectIndex(p, effectIndex),
  );
}

/**
 * The chain record of an effect flagged as a chain.
 * @param {PedalClient} client
 * @param {number} effectIndex
 * @returns {Promise<ChainRecord>}
 */
export async function getChain(client, effectIndex) {
  const { bytes } = await readBytePages(
    (start) => client.getChainPage(effectIndex, start),
    `chain record of effect ${effectIndex}`,
    (p) => checkEffectIndex(p, effectIndex),
  );
  return decodeChainRecord(bytes);
}

/** How many times the sound list is read again when it changes while being read. */
export const SOUND_LIST_ATTEMPTS = 3;

/**
 * The pedal's sound list and its list version. If the list changes between
 * pages (the list version differs), reads it again from the start, up to
 * SOUND_LIST_ATTEMPTS times.
 * @param {PedalClient} client
 * @returns {Promise<SoundList & { listVersion: number }>}
 */
export async function getSounds(client) {
  for (let attempt = 1; ; attempt++) {
    /** @type {number | null} */
    let listVersion = null;
    let changed = false;
    try {
      const { bytes } = await readBytePages(
        (start) => client.getSoundsPage(start),
        'sound list',
        (p) => {
          if (listVersion === null) listVersion = p.listVersion;
          else if (p.listVersion !== listVersion) {
            changed = true;
            throw new ProtocolError('the sound list changed while it was read');
          }
        },
      );
      return { ...decodeSoundList(bytes), listVersion: /** @type {number} */ (/** @type {unknown} */ (listVersion)) };
    } catch (err) {
      // A list that changed may also change its total, which readAllPages
      // reports first; either way, start again while attempts remain.
      const totalChanged = err instanceof ProtocolError && /total changed/.test(err.message);
      if (!(changed || totalChanged) || attempt >= SOUND_LIST_ATTEMPTS) throw err;
    }
  }
}

/**
 * The running configuration and where it came from (CONFIGURATION's source).
 * @param {PedalClient} client
 * @returns {Promise<{ source: number, bytes: Uint8Array, configuration: Configuration }>}
 */
export async function getConfiguration(client) {
  const { bytes, first } = await readBytePages((start) => client.getConfigurationPage(start), 'configuration');
  return { source: first.source, bytes, configuration: decodeConfiguration(bytes) };
}

/**
 * One whole GET_COSTS table.
 * @param {PedalClient} client
 * @param {number} table 0 effect types, 1 chains
 */
export function getCosts(client, table) {
  return readAllPages(
    (start) => client.getCostsPage(table, start),
    (p) => p.entries,
    `cost table ${table}`,
    (p) => {
      if (p.table !== table) throw new ProtocolError(`asked for cost table ${table}, got ${p.table}`);
    },
  );
}

/**
 * All settings, as parameter records.
 * @param {PedalClient} client
 * @param {Message} [firstPage] A SETTINGS already received from start 0 (a
 *   notification or SET_SETTING's reply); the rest are read
 * @returns {Promise<ParamRecord[]>}
 */
export function getSettings(client, firstPage) {
  let given = firstPage;
  return readAllPages(
    (start) => {
      if (given && start === 0) {
        const page = given;
        given = undefined;
        return Promise.resolve(page);
      }
      return client.getSettingsPage(start);
    },
    (p) => p.records,
    'settings',
  );
}

/**
 * The payload space for record bytes in an upload page: the pedal's largest
 * payload less the list version, start and total.
 * @param {number} maxPayload From INFO
 */
export function uploadPageSize(maxPayload) {
  // List version, start and total
  return Math.max(1, maxPayload - 6);
}

/**
 * Replaces the sound list (PUT_SOUNDS). Changes the pedal: call only after the
 * user confirms. If the pedal's list version is no longer `listVersion`, the
 * pedal refuses with CHANGED and writes nothing.
 * @param {PedalClient} client
 * @param {Uint8Array} record An encoded sound list record
 * @param {number} listVersion The list version of the list this replaces, as read
 * @param {(sent: number, total: number) => void} [onProgress]
 */
export function putSounds(client, record, listVersion, onProgress) {
  return writeBytePages(
    (start, total, bytes, last) => client.putPage(MsgType.PUT_SOUNDS, start, total, bytes, last, listVersion),
    record,
    uploadPageSize(client.info?.maxPayload ?? 508),
    onProgress,
  );
}

/**
 * Replaces the configuration (PUT_CONFIGURATION); the pedal restarts after
 * the last page. Changes the pedal: call only after the user confirms. If
 * the configuration has sounds and the pedal's list version is no longer
 * `listVersion`, the pedal refuses with CHANGED and writes nothing.
 * @param {PedalClient} client
 * @param {Uint8Array} record An encoded configuration record
 * @param {number} listVersion The sound list version its sounds replace, as read
 * @param {(sent: number, total: number) => void} [onProgress]
 */
export function putConfiguration(client, record, listVersion, onProgress) {
  return writeBytePages(
    (start, total, bytes, last) => client.putPage(MsgType.PUT_CONFIGURATION, start, total, bytes, last, listVersion),
    record,
    uploadPageSize(client.info?.maxPayload ?? 508),
    onProgress,
  );
}

/**
 * Stores a cab impulse response in a slot, replacing what is there
 * (PUT_CAB_IR). Changes the pedal: call only after the user confirms.
 * @param {PedalClient} client
 * @param {number} slot From 0
 * @param {Uint8Array} record From encodeCabIr()
 * @param {(sent: number, total: number) => void} [onProgress]
 */
export function putCabIr(client, slot, record, onProgress) {
  return writeBytePages(
    (start, total, bytes, last) => client.putCabIrPage(slot, start, total, bytes, last),
    record,
    Math.max(1, (client.info?.maxPayload ?? 508) - 5), // Slot, start and total
    onProgress,
  );
}

/** @param {Message} page @param {number} effectIndex */
function checkEffectIndex(page, effectIndex) {
  if (page.effectIndex !== effectIndex) {
    throw new ProtocolError(`asked about effect ${effectIndex}, got effect ${page.effectIndex}`);
  }
}
