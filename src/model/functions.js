// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { FunctionBit, Mode, PedalFunction } from '../link/protocol.js';

/**
 * The pedal's functions the app can turn on and off (SET_FUNCTION, protocol
 * version 21): the tuner, the metronome and the expression pedal controlling
 * volume. What each can do now follows the protocol document's table, from
 * STATE; the pedal still decides. No DOM, so Node can test it.
 */

/** @typedef {import('../link/messages.js').Message} Message */

/**
 * @typedef {object} FunctionView
 * @property {boolean} on
 * @property {boolean} allowed Whether pressing its button would do anything
 * @property {string | null} note Why it cannot be turned on, or why nothing is heard
 */

/**
 * @param {Message | null} state STATE
 * @param {number} fn A PedalFunction
 * @returns {FunctionView}
 */
export function functionView(state, fn) {
  if (!state) return { on: false, allowed: false, note: null };
  const playing = state.mode === Mode.PLAYING;
  const can = (/** @type {number} */ bit) => ((state.functions ?? 0) & bit) !== 0;
  if (fn === PedalFunction.TUNER) {
    const on = state.mode === Mode.TUNER;
    return { on, allowed: on || (playing && !state.soundMenu), note: null };
  }
  const valid = playing && !state.invalidSound;
  if (fn === PedalFunction.METRONOME) {
    const on = !!state.metronome;
    const note = valid && on && !can(FunctionBit.CLICK)
      ? 'The metronome is on, but this sound makes no click: it needs a Delay or Mod Delay with its tempo mode on, or a chain with a tempo.'
      : null;
    return { on, allowed: valid, note };
  }
  const on = !!state.expressionVolume;
  let note = null;
  if (valid && !on) {
    if (!can(FunctionBit.PEDAL_IN)) note = 'Expression volume needs an expression pedal plugged in.';
    else if (can(FunctionBit.PEDAL_USED)) note = 'This sound uses the expression pedal itself, so it cannot control volume.';
  }
  return { on, allowed: playing && (on || (valid && !note)), note };
}

/** @param {Message | null} state @returns {string[]} The notes to show now */
export function functionNotes(state) {
  return [PedalFunction.METRONOME, PedalFunction.VOLUME]
    .map((fn) => functionView(state, fn).note)
    .filter((n) => n !== null);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** The pedal's meter: full scale either way, and where it turns to its sharp colour (DaisyFX's ShowTunerOverlay). */
const METER_CENTS = 25;
const SHARP_CENTS = 3;

/**
 * @typedef {object} TunerView
 * @property {string} note As on the pedal: "E2", or "-" for none
 * @property {number} offset The meter's bar, from -1 (flat) to 1 (sharp); 0 for no note
 * @property {boolean} sharp Drawn in the pedal's colour for sharp
 * @property {string} detail Cents and frequency, or that there is no note
 * @property {string} reference
 */

/**
 * The tuner's display from a TUNER message, or as it opens (null). The
 * numbers are untrusted: anything not finite or out of range is no note.
 * @param {Message | null} reading
 * @returns {TunerView}
 */
export function tunerView(reading) {
  const ref = reading?.reference;
  const reference = Number.isFinite(ref) ? `REF ${ref.toFixed(1)} Hz` : '';
  const name = NOTE_NAMES[reading?.note ?? -1];
  if (!reading || !name || !Number.isFinite(reading.cents) || !Number.isFinite(reading.frequency)) {
    return { note: '-', offset: 0, sharp: false, detail: 'No note', reference };
  }
  const cents = Math.round(reading.cents);
  const how = cents === 0 ? 'In tune' : `${Math.abs(cents)} cent${Math.abs(cents) === 1 ? '' : 's'} ${cents < 0 ? 'flat' : 'sharp'}`;
  return {
    note: `${name}${reading.octave}`,
    offset: Math.max(-1, Math.min(1, reading.cents / METER_CENTS)),
    sharp: reading.cents > SHARP_CENTS,
    detail: `${how}, ${reading.frequency.toFixed(1)} Hz`,
    reference,
  };
}
