// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  Binding, ChainNodeKind, ControlFlag, KnobCurve, MappingKind, NEXT_FREE_ROW, NONE_U8, ParamKind,
} from '../link/protocol.js';
import { bindingPhrases, formatValue, paramKey } from './effect.js';

/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('../link/records.js').ChainControl} ChainControl */
/** @typedef {import('../link/records.js').ChainMapping} ChainMapping */
/** @typedef {import('./effect.js').Effect} Effect */

/**
 * How a chain is built, in plain words, from its chain record (GET_CHAIN) and
 * the pedal's description of the same effect, matched node by node. Names
 * come from the description where it has them, so the text uses the pedal's
 * own words. No DOM code.
 */

/**
 * @typedef {object} StructureItem
 * @property {string} text
 * @property {string[]} settings A block's settings, from its fixed values
 * @property {StructureItem[]} children
 */

/**
 * @typedef {object} ChainText
 * @property {StructureItem} structure Node 0 and everything inside it
 * @property {string[]} fixed Fixed values of effects (block settings are in the structure)
 * @property {string[]} starts Starting values
 * @property {string[]} controls
 * @property {string[]} mappings
 * @property {string[]} other Tempo control and LED
 */

/** @type {Record<number, string>} */
const BLOCK_NAMES = {
  [ChainNodeKind.SERIES]: 'Series block', [ChainNodeKind.PARALLEL]: 'Parallel block', [ChainNodeKind.SPLIT]: 'Split',
};

/** @type {Record<number, string>} */
const CURVE_NAMES = {
  [KnobCurve.LINEAR]: 'linear', [KnobCurve.LOG]: 'log', [KnobCurve.LOG_A]: 'log A', [KnobCurve.REVERSE_LOG]: 'reverse log',
  [KnobCurve.W]: 'W', [KnobCurve.SQUARED]: 'squared', [KnobCurve.CUBED]: 'cubed',
};

/** A number as short text: 32-bit floats tidied. @param {number} v */
export function tidy(v) {
  return String(Number(v.toPrecision(6)));
}

/**
 * A name for each node, from the description where it has one. Effects that
 * share a name are numbered in pre-order ("Demo Delay 1", "Demo Delay 2").
 * @param {ChainRecord} record
 * @param {Effect} effect
 * @returns {string[]}
 */
export function nodeNames(record, effect) {
  const base = record.nodes.map((n, i) => {
    if (i === 0) return effect.root.name || record.name || record.key;
    const described = effect.nodes[i];
    if (n.kind === ChainNodeKind.EFFECT) return described?.name || n.key || `Node ${i}`;
    return BLOCK_NAMES[n.kind] ?? 'Block';
  });
  const counts = new Map();
  for (const name of base) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map();
  return base.map((name, i) => {
    if (i === 0 || counts.get(name) === 1) return name;
    const k = (seen.get(name) ?? 0) + 1;
    seen.set(name, k);
    return `${name} ${k}`;
  });
}

/**
 * The name of a block's setting, or null if it has none with that ID.
 * @param {number} kind The block's @param {number} id
 */
export function blockSettingName(kind, id) {
  if (kind === ChainNodeKind.SPLIT) return id === 129 ? 'Mix to mono' : id === 144 ? 'Left level' : id === 145 ? 'Right level' : null;
  if (kind !== ChainNodeKind.PARALLEL) return null;
  if (id === 128) return 'Dry level';
  if (id >= 144 && id < 176) return `Branch ${id - 144 + 1} gain`;
  return id >= 176 && id < 208 ? `Branch ${id - 176 + 1} wet only` : null;
}

/**
 * Text for a block setting (a fixed value with an ID from 128 on a block node).
 * @param {number} id @param {number} value @param {number} [kind] The block's
 */
export function blockSetting(id, value, kind = ChainNodeKind.PARALLEL) {
  if (kind === ChainNodeKind.SPLIT) {
    if (id === 129) return value === 1 ? 'mixed to mono' : 'not mixed to mono';
    if (id === 144 || id === 145) return `${id === 144 ? 'Left' : 'Right'} level ${tidy(value)}`;
    return `Setting ${id} is ${tidy(value)}`;
  }
  if (id === 128) return `Dry level ${tidy(value)}`;
  if (id >= 144 && id < 176) return `Branch ${id - 144 + 1} gain ${tidy(value)}`;
  if (id >= 176 && id < 208) return `Branch ${id - 176 + 1} ${value === 1 ? 'wet only' : 'not wet only'}`;
  return `Setting ${id} is ${tidy(value)}`;
}

/**
 * Builds a describer for one chain: names of nodes, parameters, controls and
 * options, and values as text.
 * @param {ChainRecord} record
 * @param {Effect} effect
 */
function namer(record, effect) {
  const nodes = nodeNames(record, effect);
  const controls = new Map(record.controls.map((c) => [c.id, c]));
  /** @param {number} id */
  const controlName = (id) => effect.params.get(paramKey(0, id))?.name || controls.get(id)?.name || `control ${id}`;
  /** @param {number} node @param {number} id */
  const paramName = (node, id) => {
    const p = effect.params.get(paramKey(node, id));
    const block = record.nodes[node];
    const setting = block && block.kind !== ChainNodeKind.EFFECT ? blockSettingName(block.kind, id) : null;
    const name = p?.name || setting || `parameter ${id}`;
    return node === 0 ? name : `${nodes[node] ?? `Node ${node}`} › ${name}`;
  };
  /** @param {number} node @param {number} id @param {number} value */
  const valueText = (node, id, value) => {
    const p = effect.params.get(paramKey(node, id));
    return p ? formatValue(p, value) : tidy(value);
  };
  /** @param {number} id @param {number} option */
  const optionLabel = (id, option) => {
    const p = effect.params.get(paramKey(0, id));
    const fromDescription = p?.options?.[option];
    if (fromDescription) return fromDescription;
    const o = controls.get(id)?.options[option];
    return o ? (o.label || o.display) : `option ${option + 1}`;
  };
  return { nodes, controlName, paramName, valueText, optionLabel };
}

/**
 * A mapping's formula, as "0.5 × Mix" or "1000 ÷ Time".
 * @param {ChainMapping} m @param {string} control
 */
export function formula(m, control) {
  let text;
  if (m.kind === MappingKind.RECIPROCAL) text = `${tidy(m.scale)} ÷ ${control}`;
  else if (m.kind === MappingKind.LINEAR) text = m.scale === 1 ? control : `${tidy(m.scale)} × ${control}`;
  else text = `mapping kind ${m.kind} of ${control}`;
  if (m.offset > 0) text += ` + ${tidy(m.offset)}`;
  else if (m.offset < 0) text += ` − ${tidy(-m.offset)}`;
  return text;
}

/**
 * A stand-in for the pedal's description of a chain that is not running,
 * such as one being edited: each effect node named and its parameters
 * described from its type's description (DESCRIBE_TYPE), where it has been
 * read. Controls are named from the record itself.
 * @param {ChainRecord} record
 * @param {string} name The chain's name
 * @param {Map<string, import('./type-catalogue.js').EffectType>} types
 * @returns {Effect}
 */
export function effectFromTypes(record, name, types) {
  /** @type {Map<string, any>} */
  const params = new Map();
  const nodes = record.nodes.map((n, i) => {
    const type = n.kind === ChainNodeKind.EFFECT ? types.get(n.key ?? '') : undefined;
    if (type) for (const p of type.params.values()) params.set(paramKey(i, p.id), { ...p, node: i });
    return { name: type?.name ?? '' };
  });
  return /** @type {any} */ ({ index: -1, root: { name }, nodes, params });
}

/**
 * The text describing a chain.
 * @param {ChainRecord} record
 * @param {Effect} effect Its description, as read from the pedal
 * @returns {ChainText}
 */
export function describeChain(record, effect) {
  const n = namer(record, effect);

  // Structure, with block settings on their blocks.
  /** @type {StructureItem[]} */
  const items = record.nodes.map((node, i) => {
    let text = n.nodes[i];
    if (i === 0) text += `, a ${node.kind === ChainNodeKind.SPLIT ? 'split' : node.kind === ChainNodeKind.PARALLEL ? 'parallel' : 'series'} chain`;
    else if (node.kind === ChainNodeKind.EFFECT && node.key && node.key !== n.nodes[i]) text += ` (${node.key})`;
    return { text, settings: [], children: [] };
  });
  record.nodes.forEach((node, i) => {
    if (i === 0 || node.parent >= i) return;
    const parent = items[node.parent];
    if (record.nodes[node.parent].kind === ChainNodeKind.SPLIT) {
      const empty = !record.nodes.some((x, k) => k > i && x.parent === i) && node.kind !== ChainNodeKind.EFFECT;
      items[i].text = `${parent.children.length ? 'Right' : 'Left'}: ${empty ? 'dry (empty)' : items[i].text}`;
    }
    parent.children.push(items[i]);
  });
  /** @type {string[]} */
  const fixed = [];
  for (const f of record.fixed) {
    const node = record.nodes[f.node];
    if (node && node.kind !== ChainNodeKind.EFFECT && f.id >= 128) items[f.node].settings.push(blockSetting(f.id, f.value, node.kind));
    else fixed.push(`${n.paramName(f.node, f.id)} is fixed at ${n.valueText(f.node, f.id, f.value)}.`);
  }

  const starts = record.starts.map((s) => `${n.paramName(s.node, s.id)} starts at ${n.valueText(s.node, s.id, s.value)}.`);

  const controls = record.controls.map((c) => controlText(c, n));

  const mappings = record.mappings.map((m) => {
    let text = `${n.paramName(m.node, m.id)} = ${formula(m, n.controlName(m.control))}`;
    if (m.kind === MappingKind.RECIPROCAL) text += ' (skipped while it is 0)';
    if (m.conditionControl !== NONE_U8) {
      text += `, while ${n.controlName(m.conditionControl)} is ${n.optionLabel(m.conditionControl, m.conditionOption)}`;
    }
    return `${text}.`;
  });

  const other = [];
  if (record.tempoControl !== NONE_U8) other.push(`${n.controlName(record.tempoControl)} holds the chain’s tempo, in beats per minute.`);
  if (record.envelopeNode !== NONE_U8) other.push(`The LED shows the envelope of ${n.nodes[record.envelopeNode] ?? `node ${record.envelopeNode}`}.`);
  if (record.pulseNode !== NONE_U8) other.push(`The LED shows the tempo pulse of ${n.nodes[record.pulseNode] ?? `node ${record.pulseNode}`}.`);

  return { structure: items[0], fixed, starts, controls, mappings, other };
}

/**
 * One control, as a line.
 * @param {ChainControl} c
 * @param {ReturnType<typeof namer>} n
 */
function controlText(c, n) {
  const name = n.controlName(c.id);
  const parts = [];
  if (c.kind === ParamKind.ENUM) {
    parts.push(`one of ${c.options.map((_, i) => n.optionLabel(c.id, i)).join(', ')}`);
  } else {
    const unit = c.kind === ParamKind.TIME ? ' ms' : '';
    parts.push(`${tidy(c.min)} to ${tidy(c.max)}${unit}`);
  }
  parts.push(`default ${c.kind === ParamKind.ENUM ? n.optionLabel(c.id, c.defaultValue) : tidy(c.defaultValue) + (c.kind === ParamKind.TIME ? ' ms' : '')}`);
  const reach = bindingPhrases(/** @type {any} */ ({
    binding: c.binding, control: c.control, reversed: (c.flags & ControlFlag.REVERSED) !== 0,
    macroRole: c.macroRole, primary: (c.flags & ControlFlag.PRIMARY) !== 0, displayRow: NONE_U8,
  })).slice(0, -1);
  if (c.binding === Binding.KNOB && reach.length) reach[0] += `, ${CURVE_NAMES[c.knobCurve] ?? `curve ${c.knobCurve}`} curve`;
  parts.push(...reach);
  if (c.displayRow === NONE_U8) parts.push('not on the display');
  else if (c.displayRow === NEXT_FREE_ROW) parts.push('on the display row after the last in use');
  else parts.push(`display row ${c.displayRow + 1}`);
  if (c.flags & ControlFlag.SCALED_DISPLAY) parts.push(`the display shows the value × ${tidy(c.displayScale)}`);
  if (c.flags & ControlFlag.ENUM_WRAPS) parts.push('wraps round');
  if (c.modeToggle !== NONE_U8) {
    parts.push(`${n.controlName(c.modeToggle)} switches it to tempo mode${c.tempoModeName ? `, shown as “${c.tempoModeName}”` : ''}`);
  }
  if (c.tempoLink !== NONE_U8) parts.push(`tempo from ${n.controlName(c.tempoLink)}`);
  return `${name}: ${parts.join('; ')}.`;
}

/**
 * What sets each derived parameter, by parameter key: its fixed value or the
 * mappings that target it, in order. A derived parameter with neither (a
 * tempo effect's tempo, which tap tempo sets) is not in the map.
 * @param {ChainRecord} record
 * @param {Effect} effect
 * @returns {Map<string, string>}
 */
export function setByNotes(record, effect) {
  const n = namer(record, effect);
  /** @type {Map<string, string[]>} */
  const notes = new Map();
  const add = (/** @type {string} */ key, /** @type {string} */ text) => {
    const list = notes.get(key) ?? [];
    list.push(text);
    notes.set(key, list);
  };
  for (const f of record.fixed) add(paramKey(f.node, f.id), `Fixed at ${n.valueText(f.node, f.id, f.value)}`);
  for (const m of record.mappings) {
    const control = n.controlName(m.control);
    const f = formula(m, control);
    let text = f === control ? `Set by ${control}` : `Set by ${control}: ${f}`;
    if (m.conditionControl !== NONE_U8) {
      text += `, while ${n.controlName(m.conditionControl)} is ${n.optionLabel(m.conditionControl, m.conditionOption)}`;
    }
    add(paramKey(m.node, m.id), text);
  }
  return new Map([...notes].map(([k, v]) => [k, `${v.join('. ')}.`]));
}
