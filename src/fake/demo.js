// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { LogLevel } from '../link/protocol.js';
import { createMemoryPair } from '../transport/memory.js';
import { FakePedal } from './fake-pedal.js';

/**
 * Demo mode: a fake pedal in the page, so the app can be tried without
 * hardware. Its effects are fictional (see fake-effects.js).
 */

const DEMO_LOGS = [
  [LogLevel.INFO, 'Demo pedal: this is a simulated log message.'],
  [LogLevel.DEBUG, 'Demo pedal: a debug message, shown at the debug level only.'],
  [LogLevel.WARNING, 'Demo pedal: a simulated warning.'],
];

/**
 * Makes a link to a new fake pedal. The pedal checks for changes every 33 ms,
 * as a real one does, and writes a demo log message every few seconds.
 * @param {{ logEveryMs?: number }} [options]
 * @returns {Promise<import('../model/connection.js').Link & { fake: FakePedal }>}
 */
export async function createDemoLink(options = {}) {
  const { app, pedal } = createMemoryPair();
  await pedal.open();
  const fake = new FakePedal(pedal);
  fake.log(LogLevel.INFO, 'Demo pedal started. Nothing here is real firmware.');
  fake.startTicking(33);
  let n = 0;
  const timer = setInterval(() => {
    const [level, text] = DEMO_LOGS[n++ % DEMO_LOGS.length];
    fake.log(/** @type {number} */ (level), /** @type {string} */ (text));
  }, options.logEveryMs ?? 4000);
  return {
    transport: app,
    fake,
    dispose() {
      clearInterval(timer);
      fake.stopTicking();
      void pedal.close();
    },
  };
}
