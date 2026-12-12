// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { MAX_NAME_LENGTH, ParamKind } from '../link/protocol.js';
import { ChainJsonLimits } from './chain-json.js';
import { nextControlId, nodeKind, walk } from './chain-model.js';
import { panelFrom } from './panel.js';

/**
 * The chain editor's picture of the pedal (phase 8c): which controls are on
 * which knob, which display row each is on, and controls made from an
 * effect's parameter. Every function returns a new chain, so each change is
 * one edit that Undo reverses; none touches the DOM.
 *
 * Rows follow the pedal (DaisyFX docs/protocol.md, chain control record):
 * a number is that row, "auto" the row after the highest one in use, and
 * "hidden" none. An auto row past the pedal's rows is hidden.
 */

/** @typedef {import('./chain-model.js').ChainJson} ChainJson */
/** @typedef {import('./panel.js').Panel} Panel */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */

// ---------------------------------------------------------------- the panel

/** Where the last pedal's panel is kept, on this device only. */
export const LAST_PANEL_KEY = 'daisycontrol.lastPanel';

/**
 * Remembers a pedal's panel, for the chain editor when no pedal is connected.
 * @param {Pick<Storage, 'setItem'>} storage
 * @param {Panel} panel
 */
export function rememberPanel(storage, panel) {
  const { knobs, encoders, footswitches, displayRows } = panel;
  try {
    storage.setItem(LAST_PANEL_KEY, JSON.stringify({ knobs, encoders, footswitches, displayRows }));
  } catch {
    // Storage full or refused: the picture is then shown only with a pedal.
  }
}

/**
 * The remembered panel, checked as INFO's counts are, or null.
 * @param {Pick<Storage, 'getItem'>} storage
 * @returns {Panel | null}
 */
export function recalledPanel(storage) {
  try {
    const raw = storage.getItem(LAST_PANEL_KEY);
    return raw ? panelFrom(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- rows

/**
 * The row each control is shown on, as the pedal places them: explicit rows
 * as given, auto rows after the highest explicit one in the controls' order,
 * and none (null) for hidden ones or auto rows past the display.
 * @param {ChainJson} chain
 * @param {number} displayRows
 * @returns {Map<number, number | null>} By control ID
 */
export function effectiveRows(chain, displayRows) {
  const controls = chain.controls ?? [];
  const explicit = controls.map((/** @type {any} */ c) => c.row).filter((r) => Number.isInteger(r));
  let next = explicit.length ? Math.max(...explicit) + 1 : 0;
  /** @type {Map<number, number | null>} */
  const out = new Map();
  for (const c of controls) {
    const row = c.row ?? 'auto';
    if (row === 'hidden') out.set(c.id, null);
    else if (row === 'auto') out.set(c.id, next < displayRows ? next++ : null);
    else out.set(c.id, row < displayRows ? row : null);
  }
  return out;
}

/**
 * The controls on the display, in row order, and the rest.
 * @param {ChainJson} chain @param {number} displayRows
 * @returns {{ shown: { id: number, row: number }[], hidden: number[] }}
 */
export function displayList(chain, displayRows) {
  const rows = effectiveRows(chain, displayRows);
  const shown = [...rows].filter(([, r]) => r !== null).map(([id, r]) => ({ id, row: /** @type {number} */ (r) }));
  shown.sort((a, b) => a.row - b.row);
  return { shown, hidden: [...rows].filter(([, r]) => r === null).map(([id]) => id) };
}

/**
 * Puts the given controls on the display in this order, on rows from 0, and
 * takes every other control off it. Explicit rows, so the pedal's "next
 * free row" never leaves a gap.
 * @param {ChainJson} chain @param {number[]} ids
 */
export function setDisplayOrder(chain, ids) {
  const out = structuredClone(chain);
  if (new Set(ids).size !== ids.length) throw new RangeError('a control is listed twice');
  for (const c of out.controls ?? []) {
    const at = ids.indexOf(c.id);
    c.row = at < 0 ? 'hidden' : at;
  }
  for (const id of ids) if (!(out.controls ?? []).some((/** @type {any} */ c) => c.id === id)) throw new RangeError(`no control ${id}`);
  return out;
}

// ---------------------------------------------------------------- knobs

/**
 * The controls on each knob, in the controls' order.
 * @param {ChainJson} chain
 * @returns {Map<number, number[]>} Knob index to control IDs
 */
export function knobUse(chain) {
  /** @type {Map<number, number[]>} */
  const out = new Map();
  for (const c of chain.controls ?? []) {
    if (!c.knob || !Number.isInteger(c.knob.index)) continue;
    out.set(c.knob.index, [...(out.get(c.knob.index) ?? []), c.id]);
  }
  return out;
}

/**
 * Puts a control on a knob, keeping its curve, or takes it off (null). A
 * knob that already has a control is shared (the checks warn).
 * @param {ChainJson} chain @param {number} id @param {number | null} knob
 */
export function putOnKnob(chain, id, knob) {
  const out = structuredClone(chain);
  const c = (out.controls ?? []).find((/** @type {any} */ x) => x.id === id);
  if (!c) throw new RangeError(`no control ${id}`);
  if (knob === null) delete c.knob;
  else if (!Number.isInteger(knob) || knob < 0 || knob > 254) throw new RangeError(`knob index ${knob} is out of range`);
  else c.knob = { ...(c.knob ?? {}), index: knob };
  return out;
}

// ---------------------------------------------------------------- controls from parameters

/** Printable ASCII, at most `max` characters, never empty. @param {string} s @param {number} max @param {string} fallback */
function fit(s, max, fallback) {
  const t = String(s ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max).trim();
  return t || fallback;
}

/**
 * Why a parameter cannot be given a control of its own, or null if it can:
 * the chain sets it already (a fixed value or a mapping), it has a starting
 * value (which a mapping target may not have), or it is internal or derived.
 * @param {ChainJson} chain @param {string} node The node's name @param {ParamRecord} p
 * @returns {string | null}
 */
export function cannotControl(chain, node, p) {
  if (p.kind > ParamKind.INTEGER) return `${p.name} is internal to the effect`;
  if (p.derived) return `${p.name} is set by the effect itself`;
  const same = (/** @type {any} */ e) => e.node === node && e.id === p.id;
  if ((chain.fixed ?? []).some(same)) return `the chain fixes ${p.name}`;
  if ((chain.start ?? []).some(same)) return `${p.name} has a starting value; remove it to give it a control`;
  for (const c of chain.controls ?? []) {
    if ((c.map ?? []).some((/** @type {any} */ m) => m.to === node && m.id === p.id)) return `${c.name} already sets ${p.name}`;
  }
  return null;
}

/**
 * A new control that copies an effect's parameter (its name, kind, range,
 * default, step, reversal and options), maps to it one to one, sits on the
 * given knob (or none) and takes the next display row. Throws if the
 * parameter cannot be controlled (`cannotControl`) or the chain has no free
 * control ID.
 * @param {ChainJson} chain
 * @param {string} node The effect node's name in the chain
 * @param {ParamRecord} p From the type's description (DESCRIBE_TYPE)
 * @param {number | null} knob
 * @returns {{ chain: ChainJson, id: number }}
 */
export function controlFromParam(chain, node, p, knob) {
  const entry = walk(chain).find((e) => e.name === node);
  if (!entry || nodeKind(entry.node) !== 'effect') throw new RangeError(`no effect called ${node}`);
  const why = cannotControl(chain, node, p);
  if (why) throw new RangeError(why);
  if ((chain.controls ?? []).length >= ChainJsonLimits.controls) throw new RangeError(`a chain has at most ${ChainJsonLimits.controls} controls`);
  const id = nextControlId(chain);
  if (id < 0) throw new RangeError('a chain has at most 128 control IDs');

  /** @type {Record<string, any>} */
  const c = { id, name: fit(p.name, MAX_NAME_LENGTH, `Control ${id + 1}`) };
  if (p.kind === ParamKind.ENUM) {
    c.kind = 'enum';
    c.options = (p.options ?? []).slice(0, ChainJsonLimits.options)
      .map((o, i) => fit(o, ChainJsonLimits.optionLength, `Option ${i + 1}`));
    if (c.options.length < 2) throw new RangeError(`${p.name} has fewer than two options`);
    c.default = Math.min(c.options.length - 1, Math.max(0, Math.round(p.defaultValue)));
    if (p.enumWraps) c.wrap = true;
  } else {
    if (p.kind === ParamKind.TIME) c.kind = 'time';
    if (p.kind === ParamKind.INTEGER) c.kind = 'integer';
    c.min = p.min;
    c.max = p.max;
    c.default = Math.min(p.max, Math.max(p.min, p.defaultValue));
    if (p.step > 0) c.step = p.step;
  }
  if (p.reversed) c.reversed = true;
  if (knob !== null) c.knob = { index: knob };
  c.map = [{ to: node, id: p.id }];

  const out = structuredClone(chain);
  (out.controls ?? (out.controls = [])).push(c);
  return { chain: out, id };
}
