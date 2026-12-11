// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * The pedal's panel: how many knobs, encoders, footswitches and display rows
 * it has (from INFO, protocol version 13), and the one place that turns the
 * protocol's indices, which count from 0, into the labels people see, which
 * count from 1: knob 0 is K1, encoder 0 is E1 and footswitch 0 is B1.
 */

/**
 * @typedef {object} Panel
 * @property {number} knobs
 * @property {number} encoders Each with a push button
 * @property {number} footswitches Never bound to a parameter
 * @property {number} displayRows Parameter rows below the title
 */

/** Most knobs the chain editor offers when no pedal says how many it has. */
export const UNKNOWN_PANEL_KNOBS = 16;

/** Largest count of each kind the app accepts from a pedal. */
const MAX_COUNT = 32;

/**
 * The panel from INFO's counts, or null if a count is out of the range the
 * app accepts (INFO is untrusted input).
 * @param {{ knobs: number, encoders: number, footswitches: number, displayRows: number }} counts
 * @returns {Panel | null}
 */
export function panelFrom(counts) {
  const ok = [counts.knobs, counts.encoders, counts.footswitches, counts.displayRows]
    .every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT);
  return ok ? { ...counts } : null;
}

/** @param {number} index Knob index from 0 */
export const knobLabel = (index) => `K${index + 1}`;

/** @param {number} index Encoder index from 0 */
export const encoderLabel = (index) => `E${index + 1}`;

/** @param {number} index Footswitch index from 0 */
export const footswitchLabel = (index) => `B${index + 1}`;

/**
 * The knob index for a label such as "K3", or null.
 * @param {string} label
 */
export function knobIndex(label) {
  const m = /^K([1-9]\d*)$/.exec(label.trim().toUpperCase());
  return m ? Number(m[1]) - 1 : null;
}
