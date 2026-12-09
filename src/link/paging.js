// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ProtocolError } from './client.js';

/** @typedef {import('./client.js').PedalClient} PedalClient */
/** @typedef {import('./messages.js').Message} Message */
/** @typedef {import('./messages.js').EffectListEntry} EffectListEntry */
/** @typedef {import('./messages.js').DescriptionRecord} DescriptionRecord */
/** @typedef {import('./messages.js').ValueEntry} ValueEntry */

/**
 * Reads a paged list to the end: request with start 0, then start + count,
 * until start + count equals total. Stops with a ProtocolError if the pedal's
 * pages are inconsistent, so a faulty pedal cannot make the app loop forever.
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
    if (page.start !== start) {
      throw new ProtocolError(`${what}: asked for start ${start}, got ${page.start}`);
    }
    if (total === null) total = page.total;
    else if (page.total !== total) {
      throw new ProtocolError(`${what}: total changed from ${total} to ${page.total} while reading`);
    }
    if (pageItems.length === 0 && start < /** @type {number} */ (total)) {
      throw new ProtocolError(`${what}: empty page at ${start} of ${total}`);
    }
    items.push(...pageItems);
    start += pageItems.length;
    if (start > /** @type {number} */ (total)) {
      throw new ProtocolError(`${what}: ${start} items is more than the total of ${total}`);
    }
    if (start === total) return items;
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

/** @param {Message} page @param {number} effectIndex */
function checkEffectIndex(page, effectIndex) {
  if (page.effectIndex !== effectIndex) {
    throw new ProtocolError(`asked about effect ${effectIndex}, got effect ${page.effectIndex}`);
  }
}
