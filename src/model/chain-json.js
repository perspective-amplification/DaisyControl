// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  ChainNodeKind, ControlFlag, MAX_CHAINS, MAX_KEY_LENGTH, MAX_NAME_LENGTH, MAX_SOUNDS, MAX_SOUND_VALUES,
  ParamKind, SoundFlag,
} from '../link/protocol.js';
import { encodeChainRecord } from '../link/records.js';

/**
 * Chains and configurations as JSON, following DaisyFX
 * docs/design/chain-json.md (protocol version 20, read at a00f920). That document says another tool
 * must produce the same record bytes as DaisyFX's tools/chains/chainc.py for
 * the same file, so this follows chainc.py's rules and checks, including
 * its quirks: fields marked "truncated" are cut toward zero, a control's step
 * defaults to 0.01, and a sound with no values has schema version 0.
 *
 * Where chainc.py would crash or write a byte the pedal refuses (a binding on
 * control index 255, a field of the wrong JSON type), this reports a problem
 * instead. Numbers are JSON numbers: JavaScript cannot tell 1.0 from 1, so a
 * field that chainc.py requires to be a Python int accepts 1.0 here.
 *
 * No DOM code: the page and Node both use it.
 */

/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('../link/records.js').ChainControl} ChainControl */
/** @typedef {import('../link/records.js').ChainMapping} ChainMapping */
/** @typedef {import('../link/records.js').ChainNode} ChainNode */
/** @typedef {import('../link/records.js').ConfigEntry} ConfigEntry */
/** @typedef {import('../link/records.js').Sound} Sound */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */

/**
 * A problem in plain words. `node` names the node and `control` gives the
 * control ID it concerns, when it concerns one.
 * @typedef {object} Problem
 * @property {string} text
 * @property {string} [node]
 * @property {number} [control]
 */

/** The chain record's limits, as chain-json.md and chainc.py give them. */
export const ChainJsonLimits = Object.freeze({
  nodes: 32, depth: 6, controls: 32, fixed: 128, mappings: 64, starts: 64, options: 16, optionLength: 15,
});

/**
 * The newest chain file format this app reads, and the limits on a chain's
 * credits (DaisyFX docs/design/chain-json.md, Credits and versions). None of
 * format, author, licence and requires reaches the record.
 */
export const CHAIN_FILE_FORMAT = 2;
/** The first chain file format with split blocks; a chain with one must say it (protocol version 20). */
export const SPLIT_FILE_FORMAT = 2;
const MAX_AUTHOR_LENGTH = 100;
const MAX_LICENCE_LENGTH = 64;

const NONE = 255;
const ROW_AUTO = 254;
const ROW_HIDDEN = 255;
/** chainc.py's step for a control that does not give one. */
const DEFAULT_STEP = 0.01;

/** @type {Record<string, number>} */
const BLOCK_KINDS = { series: ChainNodeKind.SERIES, parallel: ChainNodeKind.PARALLEL, split: ChainNodeKind.SPLIT };
/** @type {Record<string, number>} */
const KINDS = { value: ParamKind.VALUE, enum: ParamKind.ENUM, time: ParamKind.TIME, integer: ParamKind.INTEGER };
/** @type {Record<string, number>} */
const CURVES = { lin: 0, log: 1, log_a: 2, reverse_log: 3, w_taper: 4, squared: 5, cubed: 6 };
/** @type {Record<string, number>} */
const MACROS = { none: 0, mix: 1, depth: 2, rate: 3, feedback: 4, subdivision: 5 };
/** @type {Record<string, number>} */
const MAPPING_KINDS = { linear: 0, reciprocal: 1 };

/** @param {Record<string, number>} table @param {number} value */
const nameOf = (table, value) => Object.keys(table).find((k) => table[k] === value);

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {unknown} v */
const quote = (v) => (typeof v === 'string' ? `“${v}”` : JSON.stringify(v));

/** Collects problems, each prefixed with where it is. */
class Checker {
  /** @param {string} prefix */
  constructor(prefix) {
    this.prefix = prefix;
    /** @type {Problem[]} */
    this.problems = [];
  }

  /** @param {string} text @param {{ node?: string, control?: number }} [at] */
  fail(text, at = {}) {
    this.problems.push({ text: `${this.prefix}${text}`, ...at });
  }

  /** @param {Record<string, any>} obj @param {string[]} allowed @param {string} where */
  fields(obj, allowed, where) {
    const extra = Object.keys(obj).filter((k) => !allowed.includes(k) && k !== 'note').sort();
    if (extra.length) this.fail(`${where}: unknown field${extra.length > 1 ? 's' : ''} ${extra.join(', ')}`);
  }

  /**
   * Checks text as chainc.py's text() does. Returns it, or null after a problem.
   * @param {unknown} s @param {number} max @param {string} where
   * @param {{ allowEmpty?: boolean, key?: boolean }} [opts]
   */
  text(s, max, where, opts = {}) {
    if (typeof s !== 'string') { this.fail(`${where} is missing or not text`); return null; }
    if (opts.key && !/^[a-z0-9_]*$/.test(s)) { this.fail(`${where} ${quote(s)} is not a type key (a-z, 0-9, _)`); return null; }
    if (!opts.allowEmpty && !s) { this.fail(`${where} is empty`); return null; }
    if (!/^[\x20-\x7e]*$/.test(s)) { this.fail(`${where} ${quote(s)} has characters outside printable ASCII`); return null; }
    if (s.length > max) { this.fail(`${where} ${quote(s)} is longer than ${max} characters`); return null; }
    return s;
  }

  /**
   * A number field, or its default when absent. Returns null after a problem.
   * @param {Record<string, any>} obj @param {string} field @param {string} where @param {number} [dflt]
   */
  number(obj, field, where, dflt) {
    const v = field in obj ? obj[field] : dflt;
    if (!isNumber(v)) { this.fail(`${where}: ${field} is ${v === undefined ? 'missing' : 'not a number'}`); return null; }
    return v;
  }

  /**
   * A field chain-json.md marks truncated: cut toward zero, then 0-255.
   * @param {Record<string, any>} obj @param {string} field @param {string} where @param {number} [dflt]
   */
  truncatedByte(obj, field, where, dflt) {
    const v = this.number(obj, field, where, dflt);
    if (v === null) return null;
    const t = Math.trunc(v) || 0;
    if (t < 0 || t > 255) { this.fail(`${where}: ${field} must be 0-255`); return null; }
    return t;
  }
}

// ---------------------------------------------------------------- JSON to record

/**
 * Checks a chain's format, author, licence and requires as chainc.py's
 * check_credits() does.
 * @param {Checker} ck @param {Record<string, any>} json
 */
function checkCredits(ck, json) {
  const format = 'format' in json ? json.format : 1;
  if (!Number.isInteger(format) || format < 1) ck.fail('format must be a whole number from 1');
  else if (format > CHAIN_FILE_FORMAT) {
    ck.fail(`the file is in chain file format ${format}, newer than this app reads (${CHAIN_FILE_FORMAT}): update DaisyControl`);
  }
  if ('author' in json) {
    const a = json.author;
    if (typeof a !== 'string' || a.length < 1 || a.length > MAX_AUTHOR_LENGTH) ck.fail(`author must be text of 1 to ${MAX_AUTHOR_LENGTH} characters`);
    else if (/[\u0000-\u001f\u007f-\u009f]/.test(a)) ck.fail('author has control characters');
  }
  if ('licence' in json) {
    const l = json.licence;
    if (typeof l !== 'string' || !new RegExp(`^[A-Za-z0-9.+-]{1,${MAX_LICENCE_LENGTH}}$`).test(l)) {
      ck.fail('licence must be an SPDX licence identifier, such as CC-BY-4.0');
    }
  }
  if ('requires' in json) {
    const r = json.requires;
    if (typeof r !== 'string' || !/^\d+\.\d+\.\d+$/.test(r)) ck.fail('requires must be a DaisyFX version such as 1.1.0, without a v');
  }
}

/**
 * @typedef {object} CompiledChain
 * @property {ChainRecord | null} record Null when there are problems
 * @property {Map<string, number>} names Node name to node number, "root" for 0
 * @property {Problem[]} problems
 */

/**
 * Converts a chain in its JSON form to a chain record, as chainc.py's
 * convert() does, collecting every problem rather than stopping at the first.
 * @param {unknown} json
 * @returns {CompiledChain}
 */
export function compileChain(json) {
  const label = isObject(json) && typeof json.key === 'string' ? `Chain ${quote(json.key)}: ` : 'Chain: ';
  const ck = new Checker(label);
  /** @type {Map<string, number>} */
  const names = new Map([['root', 0]]);
  if (!isObject(json)) {
    ck.fail('a chain is a JSON object');
    return { record: null, names, problems: ck.problems };
  }
  ck.fields(json, ['key', 'name', 'schema', 'envelope', 'pulse', 'tempo', 'tree', 'fixed', 'start', 'controls',
    'format', 'author', 'licence', 'requires'], 'chain');
  checkCredits(ck, json);
  const key = ck.text(json.key, MAX_KEY_LENGTH, 'key', { key: true });
  const name = ck.text(json.name, MAX_NAME_LENGTH, 'name');
  const schema = 'schema' in json ? json.schema : 1;
  if (!Number.isInteger(schema) || schema < 1 || schema > 0xffff) ck.fail('schema version must be a whole number from 1 to 65535');

  const nodes = buildTree(ck, json.tree, names);
  if ((json.format ?? 1) < SPLIT_FILE_FORMAT && nodes.some((n) => n.kind === ChainNodeKind.SPLIT)) {
    ck.fail(`a chain with a split block needs "format": ${SPLIT_FILE_FORMAT}`);
  }

  /** @param {unknown} ref @param {string} where */
  const nodeRef = (ref, where) => {
    if (typeof ref !== 'string' || !names.has(ref)) { ck.fail(`${where}: no node named ${quote(ref)}`); return null; }
    return /** @type {number} */ (names.get(ref));
  };

  /** @type {ValueEntry[]} */
  const fixed = [];
  for (const [i, f] of listOf(ck, json.fixed, 'fixed').entries()) {
    const where = `fixed value ${i + 1}`;
    if (!isObject(f)) { ck.fail(`${where} is not an object`); continue; }
    ck.fields(f, ['node', 'id', 'value'], where);
    const node = nodeRef(f.node, where);
    const id = ck.truncatedByte(f, 'id', where);
    const value = ck.number(f, 'value', where);
    if (node !== null && id !== null && value !== null) fixed.push({ node, id, value });
  }
  if (Array.isArray(json.fixed) && json.fixed.length > ChainJsonLimits.fixed) ck.fail(`more than ${ChainJsonLimits.fixed} fixed values`);

  /** @type {ValueEntry[]} */
  const starts = [];
  const startSeen = new Set();
  for (const [i, s] of listOf(ck, json.start, 'start').entries()) {
    const where = `starting value ${i + 1}`;
    if (!isObject(s)) { ck.fail(`${where} is not an object`); continue; }
    ck.fields(s, ['node', 'id', 'value'], where);
    const node = nodeRef(s.node, where);
    const id = ck.truncatedByte(s, 'id', where);
    const value = ck.number(s, 'value', where);
    if (node === 0) { ck.fail(`${where}: a control's default is set on the control, not as a starting value`, { node: 'root' }); continue; }
    if (node === null || id === null || value === null) continue;
    const at = { node: s.node };
    if (startSeen.has(`${node}/${id}`)) { ck.fail(`${where}: ${s.node} #${id} is given twice`, at); continue; }
    if (fixed.some((f) => f.node === node && f.id === id)) { ck.fail(`${where}: ${s.node} #${id} is fixed`, at); continue; }
    startSeen.add(`${node}/${id}`);
    starts.push({ node, id, value });
  }
  if (Array.isArray(json.start) && json.start.length > ChainJsonLimits.starts) ck.fail(`more than ${ChainJsonLimits.starts} starting values`);

  /** @type {ChainControl[]} */
  const controls = [];
  /** @type {ChainMapping[]} */
  const mappings = [];
  /** @type {Map<number, Record<string, any>>} */
  const ids = new Map();
  const rawControls = listOf(ck, json.controls, 'controls');
  if (rawControls.length > ChainJsonLimits.controls) ck.fail(`more than ${ChainJsonLimits.controls} controls`);
  for (const c of rawControls) {
    const control = compileControl(ck, c, ids, nodeRef, mappings);
    if (control) controls.push(control);
  }
  if (mappings.length > ChainJsonLimits.mappings) ck.fail(`more than ${ChainJsonLimits.mappings} mappings`);

  // References between controls, checked once every control is known.
  /** @param {unknown} id */
  const controlKind = (id) => {
    const t = typeof id === 'number' ? ids.get(id) : undefined;
    return t ? (t.kind ?? 'value') : null;
  };
  for (const c of controls) {
    const where = `control ${c.id}`;
    if (c.modeToggle !== NONE) {
      const t = ids.get(c.modeToggle);
      if (!t || t.kind !== 'enum' || !Array.isArray(t.options) || t.options.length !== 2) {
        ck.fail(`${where}: its mode toggle must be an enum control with two options`, { control: c.id });
      }
    }
    if (c.tempoLink !== NONE && (controlKind(c.tempoLink) !== 'value' || c.modeToggle === NONE)) {
      ck.fail(`${where}: its tempo link must be a value control, and it needs a mode toggle too`, { control: c.id });
    }
  }
  for (const m of mappings) {
    if (m.conditionControl === NONE) continue;
    const t = ids.get(m.conditionControl);
    if (!t || t.kind !== 'enum' || !Array.isArray(t.options) || m.conditionOption >= t.options.length) {
      ck.fail(`control ${m.control}, a mapping: its condition needs an enum control and one of its options`, { control: m.control });
    }
  }
  const tempo = 'tempo' in json ? json.tempo : NONE;
  if (tempo !== NONE && (!Number.isInteger(tempo) || controlKind(tempo) !== 'value')) {
    ck.fail('the tempo control must be a value control of this chain');
  }
  const envelope = 'envelope' in json ? nodeRef(json.envelope, 'envelope') : NONE;
  const pulse = 'pulse' in json ? nodeRef(json.pulse, 'pulse') : NONE;

  if (ck.problems.length || key === null || name === null || envelope === null || pulse === null) {
    return { record: null, names, problems: ck.problems };
  }
  return {
    record: {
      format: starts.length ? 2 : 1,
      key, name, schemaVersion: schema, flags: 0, tempoControl: tempo, envelopeNode: envelope, pulseNode: pulse,
      nodes, fixed, controls, mappings, starts,
    },
    names,
    problems: [],
  };
}

/**
 * A list field that may be absent.
 * @param {Checker} ck @param {unknown} v @param {string} field
 * @returns {any[]}
 */
function listOf(ck, v, field) {
  if (v === undefined) return [];
  if (!Array.isArray(v)) { ck.fail(`${field} is not a list`); return []; }
  return v;
}

/**
 * Flattens the tree in pre-order, as chainc.py's build_tree() does. A split
 * has two sides, left then right, with no split inside either; a side may be
 * an empty series block, which passes its channel through dry.
 * @param {Checker} ck @param {unknown} tree @param {Map<string, number>} names
 * @returns {ChainNode[]}
 */
function buildTree(ck, tree, names) {
  /** @type {ChainNode[]} */
  const nodes = [];
  let tooMany = false;
  /** @param {unknown} entry @param {number} parent @param {number} depth @param {boolean} inSplit @param {boolean} side A direct side of a split */
  const visit = (entry, parent, depth, inSplit, side) => {
    const where = `node ${nodes.length}`;
    if (!isObject(entry)) { ck.fail(`the tree: ${where} is not an object`); return; }
    ck.fields(entry, ['effect', 'series', 'parallel', 'split', 'as'], `the tree, ${where}`);
    const kinds = ['effect', 'series', 'parallel', 'split'].filter((k) => k in entry);
    if (kinds.length !== 1) { ck.fail(`the tree: ${where} must have exactly one of effect, series, parallel and split`); return; }
    if (depth > ChainJsonLimits.depth) { ck.fail(`the tree is more than ${ChainJsonLimits.depth} levels deep below the root`); return; }
    const index = nodes.length;
    if (index >= ChainJsonLimits.nodes) {
      if (!tooMany) ck.fail(`the tree has more than ${ChainJsonLimits.nodes} nodes`);
      tooMany = true;
      return;
    }
    if ('as' in entry) {
      const name = entry.as;
      if (parent === NONE) ck.fail('the tree: the root block is always called “root” and takes no other name');
      else if (typeof name !== 'string' || !name) ck.fail(`the tree: ${where} has a name that is empty or not text`);
      else if (names.has(name)) ck.fail(`the tree: the node name ${quote(name)} is used twice`, { node: name });
      else names.set(name, index);
    }
    const kind = kinds[0];
    if (kind === 'effect') {
      if (parent === NONE) { ck.fail('the tree: node 0 must be a series, parallel or split block'); return; }
      const key = ck.text(entry.effect, MAX_KEY_LENGTH, `the tree, ${where}'s effect`, { key: true });
      nodes.push({ kind: ChainNodeKind.EFFECT, parent, key: key ?? '' });
      return;
    }
    nodes.push({ kind: BLOCK_KINDS[kind], parent });
    const split = kind === 'split';
    if (split && inSplit) { ck.fail(`the tree: ${where}: a split block cannot stand inside another split`); return; }
    const children = entry[kind];
    if (split && (!Array.isArray(children) || children.length !== 2)) {
      ck.fail(`the tree: ${where}, a split block, has exactly two sides, left then right`);
      return;
    }
    if (Array.isArray(children) && !children.length && side && kind === 'series') return; // a dry side
    if (!Array.isArray(children) || !children.length) {
      ck.fail(`the tree: ${where}, a ${kind} block, needs at least one node in it`);
      return;
    }
    for (const child of children) visit(child, index, depth + 1, inSplit || split, split);
  };
  if (tree === undefined) ck.fail('the tree is missing');
  else visit(tree, NONE, 0, false, false);
  return nodes;
}

/**
 * One control and its mappings. Returns null after a problem.
 * @param {Checker} ck @param {unknown} c @param {Map<number, Record<string, any>>} ids
 * @param {(ref: unknown, where: string) => number | null} nodeRef @param {ChainMapping[]} mappings
 * @returns {ChainControl | null}
 */
function compileControl(ck, c, ids, nodeRef, mappings) {
  const before = ck.problems.length;
  const out = compileControlFields(ck, c, ids, nodeRef, mappings);
  // Every problem found in a control points at it.
  if (isObject(c) && Number.isInteger(c.id)) {
    for (const p of ck.problems.slice(before)) if (p.control === undefined) p.control = c.id;
  }
  return out;
}

/**
 * @param {Checker} ck @param {unknown} c @param {Map<number, Record<string, any>>} ids
 * @param {(ref: unknown, where: string) => number | null} nodeRef @param {ChainMapping[]} mappings
 * @returns {ChainControl | null}
 */
function compileControlFields(ck, c, ids, nodeRef, mappings) {
  if (!isObject(c)) { ck.fail('a control is not an object'); return null; }
  const where = `control ${c.id}`;
  const before = ck.problems.length;
  const id = c.id;
  const at = Number.isInteger(id) ? { control: id } : {};
  /** @param {string} text */
  const fail = (text) => ck.fail(`${where}: ${text}`, at);
  ck.fields(c, ['id', 'name', 'kind', 'min', 'max', 'default', 'knob', 'step', 'reversed', 'macro', 'primary', 'row',
    'scale', 'options', 'wrap', 'tempoName', 'modeToggle', 'tempoLink', 'map'], where);
  if (!Number.isInteger(id) || id < 0 || id > 127) { fail('its ID must be a whole number from 0 to 127'); return null; }
  if (ids.has(id)) { fail('its ID is used twice'); return null; }
  const kindName = c.kind ?? 'value';
  const kind = KINDS[kindName];
  if (kind === undefined) { fail(`kind must be one of ${Object.keys(KINDS).join(', ')}`); return null; }
  ids.set(id, c);

  const rawOptions = c.options ?? [];
  if (!Array.isArray(rawOptions)) { fail('options must be a list'); return null; }
  let lo;
  let hi;
  if (kind === ParamKind.ENUM) {
    if (rawOptions.length < 1 || rawOptions.length > ChainJsonLimits.options) fail(`an enum has 1 to ${ChainJsonLimits.options} options`);
    lo = 0;
    hi = rawOptions.length - 1;
  } else {
    if (rawOptions.length) fail('only an enum has options');
    lo = ck.number(c, 'min', where);
    hi = ck.number(c, 'max', where);
  }
  const dflt = ck.number(c, 'default', where);
  if (lo !== null && hi !== null && dflt !== null) {
    if (lo > hi || dflt < lo || dflt > hi) fail('needs min ≤ default ≤ max');
    if ((kind === ParamKind.ENUM || kind === ParamKind.INTEGER) && [lo, hi, dflt].some((v) => !Number.isInteger(v))) {
      fail('an enum or integer control takes whole numbers only');
    }
  }

  // Protocol version 13: a control is on a knob or on none. E1 selects and
  // E2 edits any control on the display, so step and reversed say how E2
  // edits it, whatever its binding.
  let flags = 0;
  let binding = 0;
  let index = NONE;
  let curve = 0;
  if ('knob' in c) {
    binding = 1;
    if (!isObject(c.knob)) fail('knob must be an object');
    else {
      ck.fields(c.knob, ['index', 'curve'], `${where}, knob`);
      index = ck.truncatedByte(c.knob, 'index', `${where}, knob`) ?? NONE;
      const cv = CURVES[c.knob.curve ?? 'lin'];
      if (cv === undefined) fail(`the knob curve must be one of ${Object.keys(CURVES).join(', ')}`);
      else curve = cv;
    }
  }
  if (binding && index === NONE && ck.problems.length === before) fail('255 is not a usable knob index');
  const step = ck.number(c, 'step', where, DEFAULT_STEP) ?? DEFAULT_STEP;
  const reversed = c.reversed ?? false;
  if (typeof reversed !== 'boolean') fail('reversed must be true or false');
  else if (reversed) flags |= ControlFlag.REVERSED;

  const macro = MACROS[c.macro ?? 'none'];
  if (macro === undefined) fail(`macro must be one of ${Object.keys(MACROS).join(', ')}`);
  for (const field of ['primary', 'wrap']) {
    if (field in c && typeof c[field] !== 'boolean') fail(`${field} must be true or false`);
  }
  if (macro && (c.primary ?? true)) flags |= ControlFlag.PRIMARY;
  if (kind === ParamKind.ENUM && (c.wrap ?? true)) flags |= ControlFlag.ENUM_WRAPS;
  let scale = 1.0;
  if ('scale' in c) {
    flags |= ControlFlag.SCALED_DISPLAY;
    scale = ck.number(c, 'scale', where) ?? 1.0;
  }
  let row = c.row ?? 'auto';
  if (row === 'auto') row = ROW_AUTO;
  else if (row === 'hidden') row = ROW_HIDDEN;
  if (!Number.isInteger(row) || row < 0 || row > 255) { fail('row must be a number from 0 to 255, "auto" or "hidden"'); row = ROW_AUTO; }

  if (kind !== ParamKind.TIME && ['tempoName', 'modeToggle', 'tempoLink'].some((k) => k in c)) {
    fail('tempoName, modeToggle and tempoLink are for time controls only');
  }
  for (const field of ['modeToggle', 'tempoLink']) {
    if (field in c && (!Number.isInteger(c[field]) || c[field] < 0 || c[field] > 255)) fail(`${field} must be a control ID`);
  }
  const options = [];
  for (const o of rawOptions) {
    const opt = typeof o === 'string' ? { display: o } : o;
    if (!isObject(opt)) { fail('an option is text or an object'); continue; }
    ck.fields(opt, ['display', 'label'], `${where}, option`);
    const display = ck.text(opt.display, ChainJsonLimits.optionLength, `${where}, an option's display text`);
    const label = ck.text(opt.label ?? '', MAX_NAME_LENGTH, `${where}, an option's label`, { allowEmpty: true });
    if (display !== null && label !== null) options.push({ display, label });
  }
  const name = ck.text(c.name, MAX_NAME_LENGTH, `${where}, its name`);
  const tempoModeName = ck.text(c.tempoName ?? '', MAX_NAME_LENGTH, `${where}, its tempo-mode name`, { allowEmpty: true });

  for (const [i, m] of listOf(ck, c.map, `${where}, map`).entries()) {
    const mwhere = `${where}, mapping ${i + 1}`;
    if (!isObject(m)) { ck.fail(`${mwhere} is not an object`, at); continue; }
    ck.fields(m, ['to', 'id', 'scale', 'offset', 'kind', 'when'], mwhere);
    const mkind = MAPPING_KINDS[m.kind ?? 'linear'];
    if (mkind === undefined) ck.fail(`${mwhere}: kind is linear or reciprocal`, at);
    let cond = NONE;
    let option = 0;
    if ('when' in m) {
      const w = m.when;
      if (!isObject(w) || !Number.isInteger(w.control) || !Number.isInteger(w.option) || w.option < 0 || w.option > 255) {
        ck.fail(`${mwhere}: its condition needs a control and an option, both whole numbers`, at);
      } else {
        ck.fields(w, ['control', 'option'], `${mwhere}, when`);
        cond = w.control;
        option = w.option;
      }
    }
    const node = nodeRef(m.to, mwhere);
    const pid = ck.truncatedByte(m, 'id', mwhere);
    const mscale = ck.number(m, 'scale', mwhere, 1.0);
    const offset = ck.number(m, 'offset', mwhere, 0.0);
    if (node !== null && pid !== null && mscale !== null && offset !== null && mkind !== undefined) {
      mappings.push({ control: id, node, id: pid, kind: mkind, scale: mscale, offset, conditionControl: cond, conditionOption: option });
    }
  }

  if (ck.problems.length !== before || lo === null || hi === null || dflt === null || name === null || tempoModeName === null) {
    return null;
  }
  return {
    id, kind, flags, binding, control: index, knobCurve: curve, macroRole: macro ?? 0, displayRow: row,
    min: lo, max: hi, defaultValue: dflt, step, displayScale: scale, name, tempoModeName,
    modeToggle: c.modeToggle ?? NONE, tempoLink: c.tempoLink ?? NONE, options,
  };
}

/**
 * @typedef {object} CompiledConfiguration
 * @property {{ name: string, chains: ConfigEntry[], sounds: Sound[] } | null} configuration
 *   Ready for encodeConfiguration(); null when there are problems
 * @property {Problem[]} problems
 */

/**
 * Converts a configuration in its JSON form, as chainc.py's convert_config()
 * does. Every chain is written out in full: one named only by its key is a
 * problem, as chainc.py refuses it (DaisyFX docs/design/chain-json.md).
 * @param {unknown} json
 * @returns {CompiledConfiguration}
 */
export function compileConfiguration(json) {
  const ck = new Checker('');
  if (!isObject(json)) {
    ck.fail('A configuration is a JSON object.');
    return { configuration: null, problems: ck.problems };
  }
  ck.fields(json, ['name', 'chains', 'sounds', 'app'], 'The configuration');
  // The app that wrote the file: for readers only, never checked beyond this
  if ('app' in json && !isObject(json.app)) ck.fail('The configuration’s app is not an object.');
  const name = ck.text(json.name, MAX_NAME_LENGTH, 'The configuration’s name');

  const rawChains = listOf(ck, json.chains, 'chains');
  if (rawChains.length > MAX_CHAINS) ck.fail(`A configuration holds at most ${MAX_CHAINS} chains.`);
  /** @type {ConfigEntry[]} */
  const chains = [];
  /** @type {Map<string, number | null>} key to schema version, null for an effect */
  const schemas = new Map();
  for (const [i, entry] of rawChains.entries()) {
    const where = `Chain ${i + 1}`;
    if (!isObject(entry)) { ck.fail(`${where} is not an object`); continue; }
    ck.fields(entry, ['effect', 'chain'], where);
    if (('effect' in entry) === ('chain' in entry)) { ck.fail(`${where} must have one of effect and chain`); continue; }
    /** @type {string | null} */
    let key = null;
    /** @type {number | null} */
    let schema = null;
    if ('effect' in entry) {
      key = ck.text(entry.effect, MAX_KEY_LENGTH, `${where}'s effect`, { key: true });
      if (key !== null) chains.push({ kind: 'effect', key });
    } else if (typeof entry.chain === 'string') {
      key = ck.text(entry.chain, MAX_KEY_LENGTH, `${where}'s chain`, { key: true });
      if (key !== null) {
        ck.fail(`${where}, ${quote(key)}, is named only by its key. Write the chain out in full in the file. A chain in a file of its own, such as one of DaisyFX’s standard chains, can be added in the configuration editor with Add chain from file.`);
      }
    } else {
      const compiled = compileChain(entry.chain);
      ck.problems.push(...compiled.problems);
      if (compiled.record) {
        key = compiled.record.key;
        schema = compiled.record.schemaVersion;
        chains.push({ kind: 'chain', key, chain: compiled.record });
      } else if (isObject(entry.chain) && typeof entry.chain.key === 'string') {
        key = entry.chain.key;
      }
    }
    if (key === null) continue;
    if (schemas.has(key)) ck.fail(`${where}: a second chain with key ${quote(key)}`);
    schemas.set(key, schema);
  }

  const rawSounds = listOf(ck, json.sounds, 'sounds');
  if (rawSounds.length > MAX_SOUNDS) ck.fail(`A configuration holds at most ${MAX_SOUNDS} sounds.`);
  /** @type {Sound[]} */
  const sounds = [];
  for (const [i, s] of rawSounds.entries()) {
    const sound = compileSound(ck, s, `Sound ${i + 1}`, schemas);
    if (sound) sounds.push(sound);
  }
  if (ck.problems.length || name === null) return { configuration: null, problems: ck.problems };
  return { configuration: { name, chains, sounds }, problems: [] };
}

/**
 * @param {Checker} ck @param {unknown} s @param {string} where @param {Map<string, number | null>} schemas
 * @returns {Sound | null}
 */
function compileSound(ck, s, where, schemas) {
  if (!isObject(s)) { ck.fail(`${where} is not an object`); return null; }
  const before = ck.problems.length;
  ck.fields(s, ['chain', 'name', 'useTempo', 'schema', 'values'], where);
  const key = ck.text(s.chain, MAX_KEY_LENGTH, `${where}'s chain`, { key: true });
  if (key !== null && !schemas.has(key)) ck.fail(`${where}: there is no chain ${quote(key)} in this configuration`);
  const rawValues = listOf(ck, s.values, `${where}'s values`);
  if (rawValues.length > MAX_SOUND_VALUES) ck.fail(`${where}: at most ${MAX_SOUND_VALUES} values`);
  const schema = 'schema' in s ? s.schema : (key !== null ? schemas.get(key) ?? null : null);
  if (rawValues.length && schema === null && key !== null && schemas.has(key)) {
    ck.fail(`${where}: a sound with values on a single effect needs its schema version`);
  }
  if (schema !== null && (!Number.isInteger(schema) || schema < 1 || schema > 0xffff)) {
    ck.fail(`${where}: schema version must be a whole number from 1 to 65535`);
  }
  const name = ck.text(s.name ?? '', MAX_NAME_LENGTH, `${where}'s name`, { allowEmpty: true });
  const useTempo = s.useTempo ?? false;
  if (typeof useTempo !== 'boolean') ck.fail(`${where}: useTempo must be true or false`);
  /** @type {ValueEntry[]} */
  const values = [];
  const seen = new Set();
  for (const [j, v] of rawValues.entries()) {
    const vwhere = `${where}, value ${j + 1}`;
    if (!isObject(v)) { ck.fail(`${vwhere} is not an object`); continue; }
    ck.fields(v, ['node', 'id', 'value'], vwhere);
    const node = ck.truncatedByte(v, 'node', vwhere, 0);
    const id = ck.truncatedByte(v, 'id', vwhere);
    const value = ck.number(v, 'value', vwhere);
    if (node === null || id === null || value === null) continue;
    if (seen.has(`${node}/${id}`)) { ck.fail(`${vwhere}: node ${node} parameter ${id} is given twice`); continue; }
    seen.add(`${node}/${id}`);
    values.push({ node, id, value });
  }
  if (ck.problems.length !== before || key === null || name === null) return null;
  return {
    chain: key, name, flags: useTempo ? SoundFlag.USE_TEMPO : 0,
    schemaVersion: values.length ? /** @type {number} */ (schema) : 0,
    values,
  };
}

// ---------------------------------------------------------------- record to JSON

/**
 * The shortest decimal that gives back the same 32-bit float, so a value read
 * from a record is written as 0.3 rather than 0.30000001192092896.
 * @param {number} v
 */
export function shortestFloat(v) {
  if (!Number.isFinite(v) || Number.isInteger(v)) return v;
  for (let p = 1; p <= 9; p++) {
    const n = Number(v.toPrecision(p));
    if (Math.fround(n) === v) return n;
  }
  return v;
}

/**
 * Names for a chain's nodes, numbered as in the record: "root" for node 0,
 * an effect's type key (with _2, _3 for repeats) and series_1, parallel_1,
 * split_1 for blocks. Every name is unique and none but node 0 is "root".
 * @param {ChainNode[]} nodes
 * @param {Iterable<string>} [taken] Names already in use
 * @returns {string[]}
 */
export function defaultNodeNames(nodes, taken = []) {
  const used = new Set(['root', ...taken]);
  const out = ['root'];
  for (let i = 1; i < nodes.length; i++) {
    const n = nodes[i];
    out.push(uniqueName(n.kind === ChainNodeKind.EFFECT ? (n.key || 'effect') : blockWord(n.kind), n.kind !== ChainNodeKind.EFFECT, used));
  }
  return out;
}

/** @param {number} kind */
const blockWord = (kind) => nameOf(BLOCK_KINDS, kind) ?? 'parallel';

/**
 * A name from `base` not in `used`, which it is added to.
 * @param {string} base @param {boolean} numbered Always add a number, as for blocks @param {Set<string>} used
 */
export function uniqueName(base, numbered, used) {
  let n = 1;
  let name = numbered ? `${base}_1` : base;
  while (used.has(name)) name = `${base}_${++n}`;
  used.add(name);
  return name;
}

/**
 * @typedef {object} ChainJsonResult
 * @property {Record<string, any> | null} json Null when the record cannot be written as JSON
 * @property {Problem[]} problems Why not
 */

/**
 * Writes a chain record in its JSON form, every node named and fields at
 * their defaults left out. A record that the JSON form cannot express
 * exactly (it would not compile back to the same bytes) is refused, with the
 * reasons; such a chain can still be kept as a record.
 * @param {ChainRecord} rec
 * @returns {ChainJsonResult}
 */
export function chainToJson(rec) {
  const ck = new Checker(`Chain ${quote(rec.key)}: `);
  const nodes = rec.nodes;
  if (!nodes.length || nodes[0].kind === ChainNodeKind.EFFECT || nodes[0].parent !== NONE) {
    ck.fail('node 0 is not a series, parallel or split block');
    return { json: null, problems: ck.problems };
  }
  const names = defaultNodeNames(nodes);
  /** @type {Record<string, any>[]} */
  const objs = nodes.map((n, i) => {
    const obj = n.kind === ChainNodeKind.EFFECT ? { effect: n.key } : { [blockWord(n.kind)]: [] };
    if (i > 0) obj.as = names[i];
    return obj;
  });
  for (let i = 1; i < nodes.length; i++) {
    const p = nodes[i].parent;
    if (p >= i || nodes[p].kind === ChainNodeKind.EFFECT) {
      ck.fail(`node ${i}'s parent is not an earlier block`);
      continue;
    }
    objs[p][blockWord(nodes[p].kind)].push(objs[i]);
  }
  /** @param {number} node */
  const nodeName = (node) => (node < names.length ? names[node] : (ck.fail(`there is no node ${node}`), String(node)));
  /** @param {ValueEntry} e */
  const entry = (e) => ({ node: nodeName(e.node), id: e.id, value: shortestFloat(e.value) });

  if (rec.flags !== 0) ck.fail(`its flags byte is ${rec.flags}; the JSON form always writes 0`);
  if (rec.format === 2 && !rec.starts.length) ck.fail('it is format 2 with no starting values; the JSON form writes format 1');

  /** @type {Record<string, any>} */
  const json = { key: rec.key, name: rec.name };
  if (nodes.some((n) => n.kind === ChainNodeKind.SPLIT)) json.format = SPLIT_FILE_FORMAT;
  if (rec.schemaVersion !== 1) json.schema = rec.schemaVersion;
  if (rec.envelopeNode !== NONE) json.envelope = nodeName(rec.envelopeNode);
  if (rec.pulseNode !== NONE) json.pulse = nodeName(rec.pulseNode);
  if (rec.tempoControl !== NONE) json.tempo = rec.tempoControl;
  json.tree = objs[0];
  if (rec.fixed.length) json.fixed = rec.fixed.map(entry);
  if (rec.starts.length) json.start = rec.starts.map(entry);

  const order = rec.controls.map((c) => c.id);
  let last = -1;
  for (const m of rec.mappings) {
    const pos = order.indexOf(m.control);
    if (pos < 0) ck.fail(`a mapping belongs to control ${m.control}, which the chain does not have`, { control: m.control });
    else if (pos < last) {
      ck.fail('its mappings are not in the order of their controls, as the JSON form writes them, and their order decides which wins');
      break;
    } else last = pos;
  }
  if (rec.controls.length) {
    json.controls = rec.controls.map((c) => controlToJson(ck, c, rec.mappings.filter((m) => m.control === c.id), nodeName));
  }

  if (ck.problems.length) return { json: null, problems: ck.problems };
  // Whatever else the JSON form cannot hold shows as a difference when it is
  // compiled back.
  const back = compileChain(json);
  if (back.problems.length) {
    return { json: null, problems: back.problems.map((p) => ({ ...p, text: `${p.text} (as JSON)` })) };
  }
  if (!sameBytes(encodeChainRecord(rec), encodeChainRecord(/** @type {ChainRecord} */ (back.record)))) {
    ck.fail('its record holds something the JSON form cannot write, so it would not come back the same');
    return { json: null, problems: ck.problems };
  }
  return { json, problems: [] };
}

/**
 * @param {Checker} ck @param {ChainControl} c @param {ChainMapping[]} maps @param {(n: number) => string} nodeName
 */
function controlToJson(ck, c, maps, nodeName) {
  const at = { control: c.id };
  /** @param {string} text */
  const fail = (text) => ck.fail(`control ${c.id}: ${text}`, at);
  const kind = nameOf(KINDS, c.kind);
  if (kind === undefined) fail(`its kind ${c.kind} is not one the JSON form has`);
  const isEnum = c.kind === ParamKind.ENUM;
  /** @type {Record<string, any>} */
  const out = { id: c.id, name: c.name };
  if (kind && kind !== 'value') out.kind = kind;
  if (isEnum) {
    if (c.min !== 0 || c.max !== c.options.length - 1) fail('an enum’s range is not 0 to its option count less one');
  } else {
    out.min = shortestFloat(c.min);
    out.max = shortestFloat(c.max);
  }
  out.default = shortestFloat(c.defaultValue);
  if (c.options.length) {
    if (!isEnum) fail('it has options but is not an enum');
    out.options = c.options.map((o) => (o.label ? { display: o.display, label: o.label } : o.display));
  }
  if (c.flags & ~0x0f) fail(`its flags byte has bits the JSON form does not know (${c.flags})`);
  const wraps = (c.flags & ControlFlag.ENUM_WRAPS) !== 0;
  if (isEnum && !wraps) out.wrap = false;
  if (!isEnum && wraps) fail('it is marked to wrap but is not an enum');

  if (c.binding === 1) {
    const curve = nameOf(CURVES, c.knobCurve);
    if (curve === undefined) fail(`its knob curve ${c.knobCurve} is not one the JSON form has`);
    out.knob = curve && curve !== 'lin' ? { index: c.control, curve } : { index: c.control };
  } else if (c.binding === 0) {
    if (c.control !== NONE) fail('it has a control index but no knob');
  } else {
    fail(`its binding ${c.binding} is not a knob or none`);
  }
  if (c.binding !== 1 && c.knobCurve !== 0) fail('it has a knob curve but is not on a knob');
  if (Math.fround(DEFAULT_STEP) !== Math.fround(c.step)) out.step = shortestFloat(c.step);
  if ((c.flags & ControlFlag.REVERSED) !== 0) out.reversed = true;

  const macro = nameOf(MACROS, c.macroRole);
  if (macro === undefined) fail(`its macro role ${c.macroRole} is not one the JSON form has`);
  else if (macro !== 'none') out.macro = macro;
  const primary = (c.flags & ControlFlag.PRIMARY) !== 0;
  if (macro && macro !== 'none' && !primary) out.primary = false;
  if ((!macro || macro === 'none') && primary) fail('it is marked primary but has no macro role');

  if (c.displayRow === ROW_HIDDEN) out.row = 'hidden';
  else if (c.displayRow !== ROW_AUTO) out.row = c.displayRow;
  if (c.flags & ControlFlag.SCALED_DISPLAY) out.scale = shortestFloat(c.displayScale);
  else if (c.displayScale !== 1) fail('it has a display scale but is not marked scaled');

  if (c.kind === ParamKind.TIME) {
    if (c.tempoModeName) out.tempoName = c.tempoModeName;
    if (c.modeToggle !== NONE) out.modeToggle = c.modeToggle;
    if (c.tempoLink !== NONE) out.tempoLink = c.tempoLink;
  } else if (c.tempoModeName || c.modeToggle !== NONE || c.tempoLink !== NONE) {
    fail('it has a tempo-mode name, mode toggle or tempo link but is not a time control');
  }

  if (maps.length) {
    out.map = maps.map((m) => {
      /** @type {Record<string, any>} */
      const mo = { to: nodeName(m.node), id: m.id };
      const mk = nameOf(MAPPING_KINDS, m.kind);
      if (mk === undefined) fail(`a mapping's kind ${m.kind} is not one the JSON form has`);
      else if (mk !== 'linear') mo.kind = mk;
      if (m.scale !== 1) mo.scale = shortestFloat(m.scale);
      if (m.offset !== 0 || Object.is(m.offset, -0)) mo.offset = shortestFloat(m.offset);
      if (m.conditionControl !== NONE) mo.when = { control: m.conditionControl, option: m.conditionOption };
      else if (m.conditionOption !== 0) fail('a mapping that always applies has a condition option');
      return mo;
    });
  }
  return out;
}

/** @param {Uint8Array} a @param {Uint8Array} b */
function sameBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * @typedef {object} ConfigurationJsonResult
 * @property {Record<string, any> | null} json
 * @property {Problem[]} problems Why it cannot be written as JSON
 * @property {string[]} notes Harmless changes, such as a schema version on a sound with no values
 */

/**
 * Writes a configuration in its JSON form, each chain written out in full, so
 * the file stands alone.
 * @param {{ name: string, chains: ConfigEntry[], sounds: Sound[] }} cfg
 * @returns {ConfigurationJsonResult}
 */
export function configurationToJson(cfg) {
  /** @type {Problem[]} */
  const problems = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {Map<string, number | null>} */
  const schemas = new Map();
  const chains = cfg.chains.map((e) => {
    if (e.kind === 'effect') {
      schemas.set(e.key, null);
      return { effect: e.key };
    }
    schemas.set(e.key, e.chain.schemaVersion);
    const r = chainToJson(e.chain);
    problems.push(...r.problems);
    return { chain: r.json };
  });
  const sounds = cfg.sounds.map((s, i) => {
    const where = `Sound ${i + 1}`;
    /** @type {Record<string, any>} */
    const out = { chain: s.chain };
    if (s.name) out.name = s.name;
    if (s.flags & ~SoundFlag.USE_TEMPO) problems.push({ text: `${where} has flags the JSON form does not know (${s.flags})` });
    if (s.flags & SoundFlag.USE_TEMPO) out.useTempo = true;
    if (s.values.length) {
      const chainSchema = schemas.get(s.chain);
      if (chainSchema === undefined || chainSchema === null || chainSchema !== s.schemaVersion) out.schema = s.schemaVersion;
      if (s.schemaVersion === 0) problems.push({ text: `${where} has values but schema version 0, which the JSON form cannot write` });
      out.values = s.values.map((v) => ({ node: v.node, id: v.id, value: shortestFloat(v.value) }));
    } else if (s.schemaVersion !== 0) {
      notes.push(`${where} has no values, so its schema version is written as 0 (it fits any).`);
    }
    return out;
  });
  if (problems.length) return { json: null, problems, notes };
  /** @type {Record<string, any>} */
  const json = { name: cfg.name };
  if (chains.length) json.chains = chains;
  if (sounds.length) json.sounds = sounds;
  return { json, problems, notes };
}
