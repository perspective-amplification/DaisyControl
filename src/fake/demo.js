// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, LogLevel, Mode, NO_EFFECT } from '../link/protocol.js';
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
 * The demo pedal's own controls, for the "Simulate the pedal" buttons: the
 * page then follows the change through notifications, as with a real pedal.
 * @param {FakePedal} fake
 */
export function demoControls(fake) {
  return {
    /**
     * Turns a knob to a random position, if the current effect uses it.
     * @param {number} control Knob index from 0
     */
    turnKnob(control) {
      if (fake.mode !== Mode.EFFECT) return;
      const param = fake.current()?.type.params.find((p) => p.binding === Binding.KNOB && p.control === control);
      if (!param) {
        fake.log(LogLevel.INFO, `Demo pedal: knob ${control + 1} does nothing in this effect.`);
        return;
      }
      fake.turnKnob(control, param.min + Math.random() * (param.max - param.min));
    },
    /** Steps to the next effect, as a footswitch does. */
    nextEffect() {
      if (fake.mode === Mode.TUNER || fake.mode === Mode.SETTINGS) return;
      const n = fake.instances.length;
      const from = fake.effectIndex === NO_EFFECT ? -1 : fake.effectIndex;
      fake.selectEffectOnPedal((from + 1) % n);
    },
    /** Enters or leaves the tuner. */
    toggleTuner() {
      fake.setMode(fake.mode === Mode.TUNER ? Mode.EFFECT : Mode.TUNER);
    },
  };
}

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
