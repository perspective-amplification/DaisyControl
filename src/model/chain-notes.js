// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, ParamKind } from '../link/protocol.js';
import { BlockSetting, BlockSettingRange, SIDE_NAMES, childrenOf, nodeKind, removeValue, walk } from './chain-model.js';
import { cannotControl, controlFromParam, putOnKnob } from './chain-panel.js';
import { NOT_MEASURED, perMille, typeCost } from './configuration.js';
import { displayOrder, formatValue } from './effect.js';
import { knobLabel } from './panel.js';

/** @typedef {import('./chain-drawing.js').DrawNode} DrawNode */
/** @typedef {import('./type-catalogue.js').EffectType} EffectType */
/** @typedef {import('./configuration.js').TypeCost} TypeCost */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */
/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {Record<string, any>} ChainJson */

/**
 * What the chain's drawing says about each block beyond its name: the knobs
 * that work it, its main value and what it costs the processor. Also what a
 * knob can be given to in a block, for a knob dropped on it. No DOM code.
 */

/**
 * @typedef {object} Note
 * @property {string[]} knobs "K1", in knob order
 * @property {string | null} value Its first parameter on the display, with its value when the chain starts
 * @property {string | null} cost As a percentage of a block's time
 */

/**
 * A parameter's value when the chain starts: what the chain fixes it at, or
 * what its controls set at their defaults, or its starting value or default.
 * @param {ChainJson} chain @param {string} node @param {ParamRecord} p
 */
export function valueAtStart(chain, node, p) {
  const same = (/** @type {any} */ e) => e.node === node && e.id === p.id;
  const controls = /** @type {any[]} */ (chain.controls ?? []);
  let value = (chain.fixed ?? []).find(same)?.value ?? (chain.start ?? []).find(same)?.value ?? p.defaultValue;
  // In order, so the last that applies wins, as on the pedal.
  for (const c of controls) {
    for (const m of c.map ?? []) {
      if (m.to !== node || m.id !== p.id) continue;
      if (m.when && controls.find((x) => x.id === m.when.control)?.default !== m.when.option) continue;
      const { scale = 1, offset = 0 } = m;
      if (m.kind === 'reciprocal') { if (c.default !== 0) value = offset + scale / c.default; } else value = offset + scale * c.default;
    }
  }
  return Math.min(p.max, Math.max(p.min, value));
}

/** @param {Iterable<number>} indices */
const labels = (indices) => [...new Set(indices)].sort((a, b) => a - b).map(knobLabel);

/** @param {DrawNode} node @param {boolean} mono @param {(n: DrawNode, mono: boolean) => Note} note */
function noteAll(node, mono, note) {
  node.note = note(node, mono);
  for (const c of node.children) noteAll(c, mono || node.kind === 'split', note);
  return node;
}

/**
 * Notes on every node of a chain in the JSON form.
 * @param {DrawNode} root From drawingOfChain() @param {ChainJson} chain With every node named
 * @param {{ types: Map<string, EffectType>, costs: TypeCost[] | null }} facts As far as they are known
 * @returns {DrawNode} The same nodes, with their notes
 */
export function noteChain(root, chain, { types, costs }) {
  const nodes = new Map(walk(chain).map((e) => [e.name, e.node]));
  return noteAll(root, false, (n, mono) => {
    const knobs = labels((chain.controls ?? []).filter((/** @type {any} */ c) => Number.isInteger(c.knob?.index) && (c.map ?? []).some((/** @type {any} */ m) => m.to === n.id))
      .map((/** @type {any} */ c) => c.knob.index));
    if (n.kind !== 'effect') return { knobs, value: null, cost: null };
    const key = nodes.get(n.id)?.effect;
    const type = types.get(key);
    const main = type && displayOrder(/** @type {any} */ ([...type.params.values()])).shown[0];
    const cost = costs?.find((t) => t.key === key);
    const measured = cost ? typeCost(cost, mono) : NOT_MEASURED;
    return {
      knobs,
      value: main ? `${main.name} ${formatValue(main, valueAtStart(chain, n.id, main))}` : null,
      cost: measured === NOT_MEASURED ? null : perMille(measured),
    };
  });
}

/**
 * The knobs on every node of a chain in the form the pedal sends. Its values
 * and measured cost are shown elsewhere on the page.
 * @param {DrawNode} root From drawingOfRecord() @param {ChainRecord} record
 * @returns {DrawNode} The same nodes, with their notes
 */
export function noteRecord(root, record) {
  const knobOf = new Map(record.controls.filter((c) => c.binding === Binding.KNOB).map((c) => [c.id, c.control]));
  return noteAll(root, false, (n) => ({
    knobs: labels(record.mappings.filter((m) => String(m.node) === n.id && knobOf.has(m.control)).map((m) => /** @type {number} */ (knobOf.get(m.control)))),
    value: null,
    cost: null,
  }));
}

/** A note in words, to follow a block's name. @param {Note | undefined} note */
export function noteText(note) {
  if (!note) return '';
  return [note.knobs.length ? `on ${note.knobs.join(', ')}` : null, note.value, note.cost ? `${note.cost} of the processor` : null].filter(Boolean).map((t) => `, ${t}`).join('');
}

// ---------------------------------------------------------------- a knob on a block

/**
 * The settings of a block that a control can sweep, as parameters: a
 * parallel block's levels and a split's.
 * @param {Record<string, any>} node @returns {ParamRecord[]}
 */
function blockParams(node) {
  const kind = nodeKind(node);
  const level = (/** @type {number} */ id, /** @type {string} */ name, /** @type {{ min: number, max: number, default: number }} */ r) => /** @type {any} */ ({
    id, name, kind: ParamKind.VALUE, min: r.min, max: r.max, defaultValue: r.default, step: 0.01, derived: false, reversed: false,
  });
  const { dryLevel, branchGain } = BlockSettingRange;
  const lanes = childrenOf(node) ?? [];
  if (kind === 'split') return SIDE_NAMES.map((s, i) => level(BlockSetting.BRANCH_GAIN + i, `${s} level`, branchGain));
  if (kind !== 'parallel') return [];
  return [level(BlockSetting.DRY_LEVEL, 'Dry level', dryLevel), ...lanes.slice(0, 16).map((_, i) => level(BlockSetting.BRANCH_GAIN + i, `Branch ${i + 1} gain`, branchGain))];
}

/**
 * @typedef {object} KnobChoice
 * @property {string} value To tell choices apart
 * @property {string} label
 * @property {number} [control] A control to put on the knob
 * @property {ParamRecord} [param] Or a parameter to make a control for
 */

/**
 * What a knob can work in a node: the controls that set it already, and the
 * parameters none does. A fixed or starting value gives way to the control,
 * and becomes its default.
 * @param {ChainJson} chain @param {string} name The node's @param {Map<string, EffectType>} types @param {number} knob
 * @returns {KnobChoice[]} Empty if there is nothing, or the effect's type is not known
 */
export function knobChoices(chain, name, types, knob) {
  const node = walk(chain).find((e) => e.name === name)?.node;
  if (!node) return [];
  const params = nodeKind(node) === 'effect' ? displayed(types.get(node.effect)) : blockParams(node);
  const nameOf = new Map(params.map((p) => [p.id, p.name]));
  /** @type {KnobChoice[]} */
  const out = [];
  const taken = new Set();
  for (const c of chain.controls ?? []) {
    const sets = (c.map ?? []).filter((/** @type {any} */ m) => m.to === name).map((/** @type {any} */ m) => m.id);
    if (!sets.length) continue;
    for (const id of sets) taken.add(id);
    if (c.knob?.index === knob) continue;
    const at = Number.isInteger(c.knob?.index) ? `now on ${knobLabel(c.knob.index)}` : 'on no knob now';
    out.push({ value: `control ${c.id}`, control: c.id, label: `${c.name} (sets ${[...new Set(sets)].map((id) => nameOf.get(id) ?? `parameter ${id}`).join(' and ')}, ${at})` });
  }
  for (const p of params) {
    if (taken.has(p.id)) continue;
    const held = heldAt(chain, name, p);
    if (!held && cannotControl(chain, name, p)) continue;
    if (p.derived || p.kind > ParamKind.INTEGER) continue;
    out.push({ value: `param ${p.id}`, param: p, label: held ? `${p.name} (${held.field === 'fixed' ? 'fixed' : 'starts'} at ${formatValue(/** @type {any} */ (p), held.value)} now)` : p.name });
  }
  return out;
}

/** An effect's parameters as its display orders them, then the rest. @param {EffectType | undefined} type @returns {ParamRecord[]} */
function displayed(type) {
  if (!type) return [];
  const { shown, hidden } = displayOrder(/** @type {any} */ ([...type.params.values()]));
  return /** @type {any} */ ([...shown, ...hidden]);
}

/** @param {ChainJson} chain @param {string} node @param {ParamRecord} p */
function heldAt(chain, node, p) {
  for (const field of /** @type {const} */ (['fixed', 'start'])) {
    const e = (chain[field] ?? []).find((/** @type {any} */ x) => x.node === node && x.id === p.id);
    if (e) return { field, value: /** @type {number} */ (e.value) };
  }
  return null;
}

/**
 * Puts a knob on a choice, as one edit. What was on the knob comes off it,
 * and stays in the chain as a control on no knob.
 * @param {ChainJson} chain @param {string} name The node's @param {KnobChoice} choice @param {number} knob
 * @returns {{ chain: ChainJson, control: string, off: string[] }} The control's name, and those taken off
 */
export function giveKnob(chain, name, choice, knob) {
  let out = chain;
  const off = [];
  for (const c of chain.controls ?? []) {
    if (c.knob?.index !== knob || c.id === choice.control) continue;
    out = putOnKnob(out, c.id, null);
    off.push(c.name);
  }
  let id = choice.control;
  if (id !== undefined) out = putOnKnob(out, id, knob);
  else {
    let p = /** @type {ParamRecord} */ (choice.param);
    const held = heldAt(chain, name, p);
    if (held) {
      out = removeValue(out, held.field, name, p.id);
      p = { ...p, defaultValue: held.value };
    }
    ({ chain: out, id } = controlFromParam(out, name, p, knob));
  }
  return { chain: out, control: out.controls.find((/** @type {any} */ c) => c.id === id).name, off };
}
