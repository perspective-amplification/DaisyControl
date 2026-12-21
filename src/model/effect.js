// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, MacroRole, NONE_U8, ParamKind, RecordTag, Routing } from '../link/protocol.js';
import { encoderLabel, knobLabel } from './panel.js';

/**
 * An effect as the page shows it: a tree of nodes built from the pedal's
 * EFFECT_DESCRIPTION records, with each node's parameters and their current
 * values. The records come from the pedal and are checked before use, so a
 * faulty description gives a plain error instead of a broken page.
 */

/** @typedef {import('../link/messages.js').DescriptionRecord} DescriptionRecord */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */

/** The description cannot be used. */
export class EffectError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'EffectError';
  }
}

/**
 * @typedef {object} EffectNode
 * @property {number} node
 * @property {number} parent 255 for node 0
 * @property {number} routing 0 primitive, 1 series, 2 parallel, 3 split
 * @property {number} schemaVersion
 * @property {string} key
 * @property {string} name
 * @property {EffectNode[]} children
 * @property {EffectParam[]} params In the effect's order
 */

/**
 * A parameter: its description record plus where it lives.
 * @typedef {ParamRecord & { key: string, editable: boolean }} EffectParam
 */

/**
 * @typedef {object} Effect
 * @property {number} index Effect index on the pedal
 * @property {EffectNode} root Node 0
 * @property {EffectNode[]} nodes In pre-order
 * @property {Map<string, EffectParam>} params By paramKey(node, id)
 */

/** @param {number} node @param {number} id */
export function paramKey(node, id) {
  return `${node}:${id}`;
}

/**
 * Builds the tree from description records in pre-order.
 * @param {number} index
 * @param {DescriptionRecord[]} records
 * @returns {Effect}
 * @throws {EffectError}
 */
export function buildEffect(index, records) {
  /** @type {EffectNode[]} */
  const nodes = [];
  /** @type {Map<string, EffectParam>} */
  const params = new Map();

  for (const rec of records) {
    if (rec.tag === RecordTag.NODE) {
      if (rec.node !== nodes.length) {
        throw new EffectError(`node ${rec.node} is out of order (expected node ${nodes.length})`);
      }
      if (rec.node === 0 ? rec.parent !== NONE_U8 : !(rec.parent < rec.node)) {
        throw new EffectError(`node ${rec.node} has parent ${rec.parent}, which does not come before it`);
      }
      /** @type {EffectNode} */
      const node = {
        node: rec.node, parent: rec.parent, routing: rec.routing, schemaVersion: rec.schemaVersion,
        key: rec.key, name: rec.name, children: [], params: [],
      };
      nodes.push(node);
      if (rec.node !== 0) nodes[rec.parent].children.push(node);
      continue;
    }
    const owner = nodes.at(-1);
    if (!owner || rec.node !== owner.node) {
      throw new EffectError(`parameter ${rec.id} of node ${rec.node} is not after its node record`);
    }
    const key = paramKey(rec.node, rec.id);
    if (params.has(key)) throw new EffectError(`parameter ${rec.id} of node ${rec.node} appears twice`);
    for (const field of /** @type {const} */ (['min', 'max', 'defaultValue', 'value', 'step'])) {
      if (!Number.isFinite(rec[field])) throw new EffectError(`parameter ${rec.name || rec.id}: ${field} is not a number`);
    }
    if (rec.min > rec.max) throw new EffectError(`parameter ${rec.name || rec.id}: minimum is above maximum`);
    if (rec.kind === ParamKind.ENUM && !(rec.options && rec.options.length > 0)) {
      throw new EffectError(`parameter ${rec.name || rec.id}: a list with no options`);
    }
    /** @type {EffectParam} */
    const param = {
      ...rec,
      key,
      // SET_PARAMETER sets node 0's parameters and, from protocol version 9,
      // a chain's inner parameters that are not derived. Derived ones are set
      // by the chain itself.
      editable: !rec.derived && rec.kind <= ParamKind.INTEGER,
    };
    params.set(key, param);
    owner.params.push(param);
  }
  if (nodes.length === 0) throw new EffectError('the description has no nodes');
  return { index, root: nodes[0], nodes, params };
}

/**
 * Applies values from VALUES, VALUES_CHANGED or a reply. Unknown parameters
 * and values that are not numbers are ignored.
 * @param {Effect} effect
 * @param {ValueEntry[]} entries
 * @returns {string[]} Keys of the parameters whose value changed
 */
export function applyValues(effect, entries) {
  const changed = [];
  for (const e of entries) {
    const p = effect.params.get(paramKey(e.node, e.id));
    if (!p || !Number.isFinite(e.value) || Object.is(p.value, e.value)) continue;
    p.value = e.value;
    changed.push(p.key);
  }
  return changed;
}

/**
 * Parameters in the pedal's display order: by display row, hidden ones
 * (row 255) last, otherwise in the effect's order.
 * @param {EffectParam[]} params
 * @returns {{ shown: EffectParam[], hidden: EffectParam[] }}
 */
export function displayOrder(params) {
  const shown = params.filter((p) => p.displayRow !== NONE_U8)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.displayRow - b.p.displayRow || a.i - b.i)
    .map(({ p }) => p);
  return { shown, hidden: params.filter((p) => p.displayRow === NONE_U8) };
}

/** @type {Record<number, string>} */
const MACRO_NAMES = {
  [MacroRole.MIX]: 'Mix', [MacroRole.DEPTH]: 'Depth', [MacroRole.RATE]: 'Rate',
  [MacroRole.FEEDBACK]: 'Feedback', [MacroRole.SUBDIVISION]: 'Subdivision',
};

/** @param {number} routing */
export function routingName(routing) {
  if (routing === Routing.SERIES) return 'Series';
  if (routing === Routing.PARALLEL) return 'Parallel';
  if (routing === Routing.SPLIT) return 'Split';
  if (routing === Routing.PRIMITIVE) return '';
  return `Routing ${routing}`;
}

/**
 * How a parameter is reached on the pedal, as short phrases, with the labels
 * printed on the pedal ("Knob K1" for knob 0; see panel.js). From protocol
 * version 13 an effect's parameters are on a knob, the expression pedal or
 * none; an encoder or push binding is the pedal's settings' only, so is
 * shown as it is if received.
 * @param {EffectParam} p
 * @returns {string[]}
 */
export function bindingPhrases(p) {
  const out = [];
  const known = p.control !== NONE_U8;
  if (p.binding === Binding.KNOB) out.push(known ? `Knob ${knobLabel(p.control)}` : 'Knob');
  else if (p.binding === Binding.ENCODER) out.push(known ? `Encoder ${encoderLabel(p.control)}` : 'Encoder');
  else if (p.binding === Binding.BUTTON) out.push(known ? `${encoderLabel(p.control)}’s push` : 'Push button');
  else if (p.binding === Binding.EXPRESSION) out.push('Expression pedal');
  if (p.reversed) out.push('E2 edits it reversed');
  // A binding or macro role a later version added is not shown (DaisyFX
  // v1.0.0's rules: an unknown binding is none)
  if (p.macroRole !== MacroRole.NONE && MACRO_NAMES[p.macroRole]) {
    out.push(`${MACRO_NAMES[p.macroRole]} role${p.primary ? ' (primary)' : ''}`);
  }
  out.push(p.displayRow === NONE_U8 ? 'Not on the display' : `Display row ${p.displayRow + 1}`);
  return out;
}

/** Decimal places to show for a step size. @param {number} step */
function decimalsFor(step) {
  if (!(step > 0) || step >= 1) return 0;
  // The step arrives as a 32-bit float (0.01 is 0.0099999998), so tidy it first.
  const tidy = Number(step.toPrecision(6));
  return Math.min(4, Math.max(0, Math.ceil(-Math.log10(tidy) - 1e-9)));
}

/**
 * A value as text, for the page.
 * @param {EffectParam} p
 * @param {number} value
 */
export function formatValue(p, value) {
  switch (p.kind) {
    case ParamKind.ENUM: return p.options?.[value] ?? `Option ${value}`;
    case ParamKind.TIME: return `${Math.round(value)} ms`;
    case ParamKind.INTEGER: return String(Math.round(value));
    default: return Number(value.toFixed(decimalsFor(p.step))).toString();
  }
}
