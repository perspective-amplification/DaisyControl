// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

/**
 * A made-up firmware file: random-looking bytes with an identity record laid
 * out as DaisyFX docs/firmware-update.md describes. Not real firmware.
 */
export function makeFirmware({ platform = 1, name = 'DaisyFX', version = 'v0.4.0', size = 4096, at = 1024, records = 1 } = {}) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  const enc = new TextEncoder();
  for (let n = 0; n < records; n++) {
    const off = at + n * 200;
    const rec = new Uint8Array(96);
    rec.set(enc.encode('PAFWID01'), 0);
    rec[8] = platform;
    rec.set(enc.encode(name), 12);
    rec.set(enc.encode(version), 32);
    bytes.set(rec, off);
  }
  return bytes;
}

/** A DaisyFX clone beside this repository, for the tests that check the app against it. */
export const daisyFx = fileURLToPath(new URL('../../DaisyFX/', import.meta.url));

/**
 * The skip reason for a test that needs `file` in the DaisyFX clone, or false
 * to run it. With REQUIRE_DAISYFX set (as in CI, which checks DaisyFX out
 * beside this repository) it never skips, so a missing clone fails the test
 * rather than passing unnoticed.
 * @param {string} file A path inside the clone
 * @returns {string | false}
 */
export function skipWithoutDaisyFx(file) {
  if (process.env.REQUIRE_DAISYFX || fs.existsSync(path.join(daisyFx, file))) return false;
  return 'no DaisyFX clone beside this repository';
}

/** A DaisyChains clone beside this repository: the chain library, with DaisyFX's base set of chains. */
export const daisyChains = fileURLToPath(new URL('../../DaisyChains/', import.meta.url));

/**
 * As skipWithoutDaisyFx(), for `file` in the DaisyChains clone, with
 * REQUIRE_DAISYCHAINS (set in CI).
 * @param {string} file A path inside the clone
 * @returns {string | false}
 */
export function skipWithoutDaisyChains(file) {
  if (process.env.REQUIRE_DAISYCHAINS || fs.existsSync(path.join(daisyChains, file))) return false;
  return 'no DaisyChains clone beside this repository';
}
