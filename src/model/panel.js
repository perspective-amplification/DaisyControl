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
 * @property {number} displayRows Parameter rows the display shows at a time,
 *   below the title
 * @property {number} rowLimit The most rows an effect's parameters may use
 *   (version 17); the display scrolls through them, displayRows at a time
 * @property {number[]} roleKnobs The knob for each macro role, from role 1
 *   (mix) at index 0, NONE (255) for a role with no knob (version 14); empty
 *   from a pedal that does not say
 */

/** Most knobs the chain editor offers when no pedal says how many it has. */
export const UNKNOWN_PANEL_KNOBS = 16;

/** Largest count of each kind the app accepts from a pedal. */
const MAX_COUNT = 32;

/** Highest row limit the app accepts: rows 254 and 255 mean auto and hidden. */
const MAX_ROW_LIMIT = 254;

/** A role with no knob. */
export const NO_KNOB = 255;

/**
 * The panel from INFO's counts, role knobs and row limit, or null if a count
 * is out of the range the app accepts (INFO is untrusted input). A role knob
 * the panel does not have counts as none; roles past MAX_COUNT are dropped.
 * A missing row limit (a pedal before version 17, or a panel remembered
 * before it) is the display rows: no scrolling.
 * @param {{ knobs: number, encoders: number, footswitches: number, displayRows: number, roleKnobs?: number[] | null, rowLimit?: number | null }} counts
 * @returns {Panel | null}
 */
export function panelFrom(counts) {
  const { knobs, encoders, footswitches, displayRows } = counts;
  const ok = [knobs, encoders, footswitches, displayRows]
    .every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT);
  if (!ok) return null;
  const rowLimit = counts.rowLimit ?? displayRows;
  if (!Number.isInteger(rowLimit) || rowLimit < displayRows || rowLimit > MAX_ROW_LIMIT) return null;
  const raw = Array.isArray(counts.roleKnobs) ? counts.roleKnobs.slice(0, MAX_COUNT) : [];
  const roleKnobs = raw.map((k) => (Number.isInteger(k) && k >= 0 && k < knobs ? k : NO_KNOB));
  return { knobs, encoders, footswitches, displayRows, rowLimit, roleKnobs };
}

/**
 * The knob for a macro role (1 mix … 5 subdivision), or null for none.
 * @param {Panel} panel @param {number} role
 */
export function roleKnob(panel, role) {
  const k = panel.roleKnobs[role - 1];
  return k === undefined || k === NO_KNOB ? null : k;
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
