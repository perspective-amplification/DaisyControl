// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, LogLevel, Mode, Platform } from '../link/protocol.js';
import { knobLabel } from '../model/panel.js';
import { createMemoryPair } from '../transport/memory.js';
import { DEMO_CONFIGURATION } from './fake-effects.js';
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
      const inst = fake.current();
      if (fake.mode !== Mode.PLAYING || fake.soundMenuOpen || !inst) return;
      const param = inst.nodes[0].params.find((p) => p.binding === Binding.KNOB && p.control === control);
      if (!param) {
        fake.log(LogLevel.INFO, `Demo pedal: knob ${knobLabel(control)} does nothing in this effect.`);
        return;
      }
      fake.turnKnob(control, param.min + Math.random() * (param.max - param.min));
    },
    /** Moves E1's selection down a row, back to the top after the last; the view follows. */
    turnE1() {
      const free = fake.mode === Mode.SETTINGS ? !fake.menu.editing : fake.current() && fake.selectionShown() && !fake.editing;
      if (!free) {
        fake.log(LogLevel.INFO, 'Demo pedal: E1 selects a row only in a sound or the settings menu, and not while editing.');
        return;
      }
      fake.turnE1(1);
    },
    /** Starts or ends editing the selected row, as E1's push does. */
    pushE1() {
      fake.pushE1();
    },
    /** Changes the selected setting a step, while it is being edited in the settings menu. */
    turnE2() {
      if (!fake.turnE2(1)) fake.log(LogLevel.INFO, 'Demo pedal: E2 changes the selected setting only while editing it in the settings menu.');
    },
    /** Steps to the next sound, as footswitch 1 does. */
    nextSound() {
      fake.stepSound(1);
    },
    /** Enters or leaves the tuner. */
    toggleTuner() {
      fake.setMode(fake.mode === Mode.TUNER ? Mode.PLAYING : Mode.TUNER);
    },
    /** Plugs in or unplugs the expression pedal. */
    toggleExpressionPedal() {
      fake.expressionPedalIn = !fake.expressionPedalIn;
      fake.log(LogLevel.INFO, `Demo pedal: expression pedal ${fake.expressionPedalIn ? 'plugged in' : 'unplugged'}.`);
    },
    /**
     * Saves the current sound from the pedal's sound menu: the list changes
     * but its length does not, so the page is not told.
     */
    saveOnPedal() {
      if (fake.saveOnPedal()) fake.log(LogLevel.INFO, `Demo pedal: sound ${fake.soundIndex + 1} saved on the pedal.`);
      else fake.log(LogLevel.INFO, 'Demo pedal: nothing to save (tuner, settings or an invalid sound).');
    },
    /** Enters or leaves the pedal's settings menu, where E1 and E2 select and change a setting. */
    toggleSettingsMenu() {
      fake.setMode(fake.mode === Mode.SETTINGS ? Mode.PLAYING : Mode.SETTINGS);
      fake.log(LogLevel.INFO, `Demo pedal: settings menu ${fake.mode === Mode.SETTINGS ? 'open' : 'closed'}.`);
    },
    /** Changes the tuner reference on the pedal; the page follows at once. */
    changeSetting() {
      const current = fake.settingValues.get(0) ?? 440;
      const value = current >= 445 ? 435 : current + 1;
      fake.log(LogLevel.INFO, `Demo pedal: tuner reference set to ${value} Hz on the pedal.`);
      fake.changeSettingOnPedal(0, value);
    },
    /**
     * Makes the pedal's next startup fail to build its newest stored
     * configuration, so it falls back to the one stored before.
     */
    failNextBuild() {
      fake.faults.nextBuildFails = true;
      fake.log(LogLevel.INFO, 'Demo pedal: the next startup will not be able to build the newest configuration.');
    },
    /** Opens or closes the sound menu, in which the pedal refuses most requests. */
    toggleSoundMenu() {
      fake.setSoundMenuOpen(!fake.soundMenuOpen);
      fake.log(LogLevel.INFO, `Demo pedal: sound menu ${fake.soundMenuOpen ? 'open' : 'closed'}.`);
    },
  };
}

/**
 * What the demo pedal reports as its firmware version and build. A simulated
 * update changes them, so the demo pedal comes back reporting the version and
 * build "written".
 */
export const demoFirmware = { version: 'v0.0.0', platform: Platform.STEREO };

/**
 * Makes a link to a new fake pedal, or a new link to one that restarted (its
 * port came back, with what it stored kept). The pedal checks for changes
 * every 33 ms, as a real one does, and writes a demo log message every few
 * seconds.
 * @param {{ logEveryMs?: number, fake?: FakePedal }} [options]
 * @returns {Promise<import('../model/connection.js').Link & { fake: FakePedal }>}
 */
export async function createDemoLink(options = {}) {
  const { app, pedal } = createMemoryPair();
  await pedal.open();
  let fake = options.fake;
  if (fake) {
    fake.attach(pedal);
    fake.firmwareVersion = demoFirmware.version;
    fake.setPlatform(demoFirmware.platform);
    // Back from a simulated update: the new firmware starts
    if (fake.inBootloader) fake.boot();
  } else {
    // The built-in configuration's sounds, and one on an effect the demo pedal
    // does not have, so it shows as invalid.
    const sounds = [
      ...structuredClone(DEMO_CONFIGURATION.sounds),
      { chain: 'demo_retired', name: 'Old favourite', flags: 0, schemaVersion: 1, values: [] },
    ];
    fake = new FakePedal(pedal, { firmwareVersion: demoFirmware.version, platform: demoFirmware.platform, sounds, expressionPedalIn: true });
    fake.log(LogLevel.INFO, 'Demo pedal started. Nothing here is real firmware.');
  }
  const pedalFake = fake;
  fake.startTicking(33);
  let n = 0;
  const timer = setInterval(() => {
    const [level, text] = DEMO_LOGS[n++ % DEMO_LOGS.length];
    pedalFake.log(/** @type {number} */ (level), /** @type {string} */ (text));
  }, options.logEveryMs ?? 4000);
  // In the tuner, a low E drifting either side of in tune, with gaps
  let beat = 0;
  const tuning = setInterval(() => {
    beat = (beat + 1) % 120;
    const cents = 20 * Math.sin((beat / 100) * 2 * Math.PI);
    pedalFake.tunerNote = beat < 100 ? { note: 4, octave: 2, cents, frequency: 82.41 * 2 ** (cents / 1200) } : null;
  }, 100);
  return {
    transport: app,
    fake,
    dispose() {
      clearInterval(timer);
      clearInterval(tuning);
      pedalFake.stopTicking();
      void pedal.close();
    },
  };
}
