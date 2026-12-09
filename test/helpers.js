// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { PedalClient } from '../src/link/client.js';

/**
 * A connected app and fake pedal over the in-memory transport.
 * @param {{ pedal?: import('../src/fake/fake-pedal.js').FakePedalOptions, chunkSize?: number, timeoutMs?: number }} [options]
 */
export async function connect(options = {}) {
  const { app, pedal } = createMemoryPair({ chunkSize: options.chunkSize });
  await app.open();
  await pedal.open();
  const fake = new FakePedal(pedal, options.pedal);
  const client = new PedalClient(app, { timeoutMs: options.timeoutMs ?? 200 });
  return { app, pedal, fake, client };
}

/** Lets queued deliveries happen. */
export function settle(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Collects a client event into an array.
 * @param {PedalClient} client @param {string} event
 */
export function collect(client, event) {
  const items = [];
  client.on(/** @type {any} */ (event), (x) => items.push(x));
  return items;
}
