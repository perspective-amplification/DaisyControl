// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ByteReader, ByteWriter, DecodeError, utf8Length } from './bytes.js';
import {
  CAB_IR_FORMAT, CHAIN_FORMATS, CONFIGURATION_FORMAT, ChainNodeKind, ControlFlag, MAX_CAB_IR_GAIN, MAX_KEY_LENGTH, MAX_NAME_LENGTH,
  MAX_SOUNDS, MAX_SOUND_VALUES, SOUND_LIST_FORMAT, SoundFlag,
} from './protocol.js';

/**
 * The records the protocol carries in byte pages: the chain record (GET_CHAIN,
 * and inside a configuration), the sound list record (GET_SOUNDS, PUT_SOUNDS)
 * the configuration record (GET_CONFIGURATION, PUT_CONFIGURATION) and the cab
 * impulse response record (PUT_CAB_IR).
 *
 * The chain and sound list records follow DaisyFX docs/protocol.md; the
 * configuration record is laid out only in DaisyFX
 * docs/design/configurations.md, which this follows (roadmap, "Protocol
 * document issues").
 *
 * Decoding is strict: a record must be whole, of a format this app knows, and
 * end where its fields end, apart from chain control records, which carry
 * their own length so later versions can add fields. Everything decoded is
 * plain data; text stays text and is never treated as markup.
 */

/** @typedef {import('./messages.js').ValueEntry} ValueEntry */

// ---------------------------------------------------------------- chain record

/**
 * @typedef {object} ChainNode
 * @property {number} kind 0 effect, 1 series block, 2 parallel block, 3 split block
 * @property {number} parent 255 for node 0
 * @property {string} [key] Effect type key, for an effect
 */

/**
 * @typedef {object} ChainOption
 * @property {string} display As shown on the pedal; may use the pedal's font glyphs
 * @property {string} label Plain label, empty if the same as the display string
 */

/**
 * @typedef {object} ChainControl
 * @property {number} id Parameter ID on node 0, 0-127
 * @property {number} kind As in a parameter record
 * @property {number} flags Raw flags
 * @property {number} binding
 * @property {number} control 255 for none
 * @property {number} knobCurve
 * @property {number} macroRole
 * @property {number} displayRow 255 hidden, 254 the row after the highest in use
 * @property {number} min
 * @property {number} max
 * @property {number} defaultValue
 * @property {number} step
 * @property {number} displayScale
 * @property {string} name
 * @property {string} tempoModeName Empty for none
 * @property {number} modeToggle Control ID, or 255
 * @property {number} tempoLink Control ID, or 255
 * @property {ChainOption[]} options Enum only; empty otherwise
 */

/**
 * @typedef {object} ChainMapping
 * @property {number} control Control ID
 * @property {number} node
 * @property {number} id Parameter ID set
 * @property {number} kind 0 linear, 1 reciprocal
 * @property {number} scale
 * @property {number} offset
 * @property {number} conditionControl Enum control ID, or 255 for always
 * @property {number} conditionOption
 */

/**
 * @typedef {object} ChainRecord
 * @property {number} format 1, or 2 with starting values
 * @property {string} key
 * @property {string} name
 * @property {number} schemaVersion
 * @property {number} flags Reserved, 0
 * @property {number} tempoControl Control ID, or 255
 * @property {number} envelopeNode Or 255
 * @property {number} pulseNode Or 255
 * @property {ChainNode[]} nodes In pre-order
 * @property {ValueEntry[]} fixed
 * @property {ChainControl[]} controls
 * @property {ChainMapping[]} mappings
 * @property {ValueEntry[]} starts Starting values; empty in format 1
 */

/** @param {ByteReader} r @param {string} what @returns {ValueEntry[]} */
function readTriples(r, what) {
  const count = r.u8(`${what} count`);
  /** @type {ValueEntry[]} */
  const out = [];
  for (let i = 0; i < count; i++) out.push({ node: r.u8('node'), id: r.u8('parameter ID'), value: r.f32('value') });
  return out;
}

/** @param {ByteWriter} w @param {ValueEntry[]} entries @param {string} what */
function writeTriples(w, entries, what) {
  w.u8(entries.length, `${what} count`);
  for (const e of entries) w.u8(e.node, 'node').u8(e.id, 'parameter ID').f32(e.value, 'value');
}

/** @param {ByteReader} r @returns {ChainControl} */
function readControl(r) {
  const length = r.u16('control length');
  const body = new ByteReader(r.bytesN(length, 'control record'));
  const c = {
    id: body.u8('control id'),
    kind: body.u8('control kind'),
    flags: body.u8('control flags'),
    binding: body.u8('binding'),
    control: body.u8('control'),
    knobCurve: body.u8('knob curve'),
    macroRole: body.u8('macro role'),
    displayRow: body.u8('display row'),
    min: body.f32('min'),
    max: body.f32('max'),
    defaultValue: body.f32('default'),
    step: body.f32('step'),
    displayScale: body.f32('display scale'),
    name: body.str8('control name'),
    // Every control has every field, whatever its kind (protocol version 12);
    // the pedal refuses kind-specific fields that are not empty, 255 or 0.
    tempoModeName: body.str8('tempo-mode name'),
    modeToggle: body.u8('mode toggle'),
    tempoLink: body.u8('tempo link'),
    /** @type {ChainOption[]} */
    options: [],
  };
  const optionCount = body.u8('option count');
  for (let i = 0; i < optionCount; i++) {
    c.options.push({ display: body.str8('option'), label: body.str8('option label') });
  }
  // Anything left belongs to a later version and is skipped.
  return c;
}

/** @param {ByteWriter} w @param {ChainControl} c */
function writeControl(w, c) {
  const b = new ByteWriter();
  b.u8(c.id, 'control id').u8(c.kind, 'control kind').u8(c.flags, 'control flags').u8(c.binding, 'binding')
    .u8(c.control, 'control').u8(c.knobCurve, 'knob curve').u8(c.macroRole, 'macro role')
    .u8(c.displayRow, 'display row')
    .f32(c.min, 'min').f32(c.max, 'max').f32(c.defaultValue, 'default').f32(c.step, 'step')
    .f32(c.displayScale, 'display scale')
    .str8(c.name, 'control name').str8(c.tempoModeName, 'tempo-mode name')
    .u8(c.modeToggle, 'mode toggle').u8(c.tempoLink, 'tempo link').u8(c.options.length, 'option count');
  for (const o of c.options) b.str8(o.display, 'option').str8(o.label, 'option label');
  w.u16(b.length, 'control length').bytes(b.toBytes());
}

/** @param {ByteReader} r @returns {ChainRecord} */
function readChain(r) {
  const format = r.u8('chain format');
  if (!CHAIN_FORMATS.includes(format)) throw new DecodeError(`chain record format ${format} is not one this app knows`);
  const key = r.str8('chain key');
  const name = r.str8('chain name');
  const schemaVersion = r.u16('schema version');
  const flags = r.u8('chain flags');
  const tempoControl = r.u8('tempo control');
  const envelopeNode = r.u8('envelope node');
  const pulseNode = r.u8('pulse node');
  const nodeCount = r.u8('node count');
  /** @type {ChainNode[]} */
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    const kind = r.u8('node kind');
    const parent = r.u8('node parent');
    /** @type {ChainNode} */
    const node = { kind, parent };
    if (kind === ChainNodeKind.EFFECT) node.key = r.str8('node key');
    else if (kind !== ChainNodeKind.SERIES && kind !== ChainNodeKind.PARALLEL && kind !== ChainNodeKind.SPLIT) {
      throw new DecodeError(`chain node ${i}: unknown kind ${kind}`);
    }
    nodes.push(node);
  }
  const fixed = readTriples(r, 'fixed');
  const controlCount = r.u8('control count');
  /** @type {ChainControl[]} */
  const controls = [];
  for (let i = 0; i < controlCount; i++) controls.push(readControl(r));
  const mappingCount = r.u8('mapping count');
  /** @type {ChainMapping[]} */
  const mappings = [];
  for (let i = 0; i < mappingCount; i++) {
    mappings.push({
      control: r.u8('mapping control'),
      node: r.u8('mapping node'),
      id: r.u8('mapping parameter ID'),
      kind: r.u8('mapping kind'),
      scale: r.f32('scale'),
      offset: r.f32('offset'),
      conditionControl: r.u8('condition control'),
      conditionOption: r.u8('condition option'),
    });
  }
  const starts = format >= 2 ? readTriples(r, 'start') : [];
  return {
    format, key, name, schemaVersion, flags, tempoControl, envelopeNode, pulseNode,
    nodes, fixed, controls, mappings, starts,
  };
}

/** @param {ByteWriter} w @param {ChainRecord} c */
function writeChain(w, c) {
  // A chain without starting values is written as format 1, as DaisyFX does,
  // so older firmware still reads it.
  const format = c.starts.length > 0 ? 2 : 1;
  w.u8(format, 'chain format').str8(c.key, 'chain key').str8(c.name, 'chain name')
    .u16(c.schemaVersion, 'schema version').u8(c.flags, 'chain flags').u8(c.tempoControl, 'tempo control')
    .u8(c.envelopeNode, 'envelope node').u8(c.pulseNode, 'pulse node').u8(c.nodes.length, 'node count');
  for (const n of c.nodes) {
    w.u8(n.kind, 'node kind').u8(n.parent, 'node parent');
    if (n.kind === ChainNodeKind.EFFECT) w.str8(n.key ?? '', 'node key');
  }
  writeTriples(w, c.fixed, 'fixed');
  w.u8(c.controls.length, 'control count');
  for (const ctl of c.controls) writeControl(w, ctl);
  w.u8(c.mappings.length, 'mapping count');
  for (const m of c.mappings) {
    w.u8(m.control, 'mapping control').u8(m.node, 'mapping node').u8(m.id, 'mapping parameter ID')
      .u8(m.kind, 'mapping kind').f32(m.scale, 'scale').f32(m.offset, 'offset')
      .u8(m.conditionControl, 'condition control').u8(m.conditionOption, 'condition option');
  }
  if (format === 2) writeTriples(w, c.starts, 'start');
}

/** @param {ByteReader} r @param {string} what */
function expectEnd(r, what) {
  if (r.remaining !== 0) throw new DecodeError(`${what}: ${r.remaining} unexpected bytes at the end`);
}

/**
 * Decodes a whole chain record, as GET_CHAIN returns it.
 * @param {Uint8Array} bytes
 * @returns {ChainRecord}
 */
export function decodeChainRecord(bytes) {
  const r = new ByteReader(bytes);
  const chain = readChain(r);
  expectEnd(r, 'chain record');
  return chain;
}

/** @param {ChainRecord} chain @returns {Uint8Array} */
export function encodeChainRecord(chain) {
  const w = new ByteWriter();
  writeChain(w, chain);
  return w.toBytes();
}

/** @param {ChainControl} c */
export function controlFlags(c) {
  return {
    primary: (c.flags & ControlFlag.PRIMARY) !== 0,
    enumWraps: (c.flags & ControlFlag.ENUM_WRAPS) !== 0,
    reversed: (c.flags & ControlFlag.REVERSED) !== 0,
    scaledDisplay: (c.flags & ControlFlag.SCALED_DISPLAY) !== 0,
  };
}

// ---------------------------------------------------------------- sounds

/**
 * @typedef {object} Sound
 * @property {string} chain Type key of the chain it plays
 * @property {string} name Empty to show the chain's name
 * @property {number} flags Raw flags
 * @property {number} schemaVersion The chain's schema version when its values were saved
 * @property {ValueEntry[]} values
 */

/** @param {ByteReader} r @returns {Sound} */
function readSound(r) {
  const chain = r.str8('sound chain');
  const name = r.str8('sound name');
  const flags = r.u8('sound flags');
  const schemaVersion = r.u16('schema version');
  const values = readTriples(r, 'value');
  return { chain, name, flags, schemaVersion, values };
}

/** @param {ByteWriter} w @param {Sound} s */
function writeSound(w, s) {
  w.str8(s.chain, 'sound chain').str8(s.name, 'sound name').u8(s.flags, 'sound flags')
    .u16(s.schemaVersion, 'schema version');
  writeTriples(w, s.values, 'value');
}

/** @param {Sound} s */
export function soundUsesTempo(s) {
  return (s.flags & SoundFlag.USE_TEMPO) !== 0;
}

const KEY_PATTERN = new RegExp(`^[a-z0-9_]{1,${MAX_KEY_LENGTH}}$`);
const NAME_PATTERN = new RegExp(`^[\\x20-\\x7e]{0,${MAX_NAME_LENGTH}}$`);

/**
 * Whether a string is a valid effect type key.
 * @param {string} key
 */
export function isValidKey(key) {
  return KEY_PATTERN.test(key);
}

/**
 * Problems that make a sound malformed, as plain-language strings; empty if it
 * is well formed. Whether its values fit its chain is checked elsewhere,
 * against the chain's description. Names are limited to printable ASCII, the
 * characters the pedal's display can show (an assumption: the protocol
 * document gives only the length).
 * @param {Sound} s
 * @returns {string[]}
 */
export function soundProblems(s) {
  const problems = [];
  if (!isValidKey(s.chain)) problems.push(`chain key must be 1 to ${MAX_KEY_LENGTH} characters a-z, 0-9 or _`);
  if (!NAME_PATTERN.test(s.name)) problems.push(`name must be at most ${MAX_NAME_LENGTH} printable ASCII characters`);
  if (!Number.isInteger(s.flags) || s.flags < 0 || s.flags > 0xff) problems.push('flags must be a byte');
  if (!Number.isInteger(s.schemaVersion) || s.schemaVersion < 0 || s.schemaVersion > 0xffff) {
    problems.push('schema version must be a whole number from 0 to 65535');
  }
  if (s.values.length > MAX_SOUND_VALUES) problems.push(`at most ${MAX_SOUND_VALUES} values`);
  const seen = new Set();
  for (const v of s.values) {
    if (!Number.isFinite(v.value)) problems.push(`value of node ${v.node} parameter ${v.id} is not a number`);
    const k = `${v.node}/${v.id}`;
    if (seen.has(k)) problems.push(`node ${v.node} parameter ${v.id} is given twice`);
    seen.add(k);
  }
  return problems;
}

/**
 * @typedef {object} SoundList
 * @property {number} format
 * @property {Sound[]} sounds
 */

/**
 * Decodes a sound list record.
 * @param {Uint8Array} bytes
 * @returns {SoundList}
 */
export function decodeSoundList(bytes) {
  const r = new ByteReader(bytes);
  const format = r.u8('sound list format');
  if (format !== SOUND_LIST_FORMAT) throw new DecodeError(`sound list format ${format} is not one this app knows`);
  const count = r.u8('sound count');
  const sounds = [];
  for (let i = 0; i < count; i++) sounds.push(readSound(r));
  expectEnd(r, 'sound list');
  return { format, sounds };
}

/**
 * Encodes a sound list record. Refuses an empty list, too many sounds and
 * malformed sounds, which the pedal would refuse too.
 * @param {Sound[]} sounds
 * @returns {Uint8Array}
 */
export function encodeSoundList(sounds) {
  if (sounds.length < 1 || sounds.length > MAX_SOUNDS) {
    throw new RangeError(`a sound list holds 1 to ${MAX_SOUNDS} sounds, not ${sounds.length}`);
  }
  sounds.forEach((s, i) => {
    const problems = soundProblems(s);
    if (problems.length) throw new RangeError(`sound ${i + 1}: ${problems.join('; ')}`);
  });
  const w = new ByteWriter();
  w.u8(SOUND_LIST_FORMAT, 'format').u8(sounds.length, 'sound count');
  for (const s of sounds) writeSound(w, s);
  return w.toBytes();
}

// ---------------------------------------------------------------- configuration

/**
 * A configuration entry: a single effect by its type key, or a chain with its record.
 * @typedef {{ kind: 'effect', key: string } | { kind: 'chain', key: string, chain: ChainRecord }} ConfigEntry
 */

/**
 * @typedef {object} Configuration
 * @property {number} format
 * @property {string} name
 * @property {ConfigEntry[]} chains In effect list order
 * @property {Sound[]} sounds
 */

/**
 * Decodes a configuration record (DaisyFX docs/design/configurations.md).
 * Checks that keys are unique and that a chain record carries its entry's
 * key; whether the pedal can build it is the pedal's to say.
 * @param {Uint8Array} bytes
 * @returns {Configuration}
 */
export function decodeConfiguration(bytes) {
  const r = new ByteReader(bytes);
  const format = r.u8('configuration format');
  if (format !== CONFIGURATION_FORMAT) {
    throw new DecodeError(`configuration format ${format} is not one this app knows`);
  }
  const name = r.str8('configuration name');
  const chainCount = r.u8('chain count');
  /** @type {ConfigEntry[]} */
  const chains = [];
  const keys = new Set();
  for (let i = 0; i < chainCount; i++) {
    const kind = r.u8('entry kind');
    const key = r.str8('entry key');
    if (keys.has(key)) throw new DecodeError(`configuration: key ${JSON.stringify(key)} appears twice`);
    keys.add(key);
    if (kind === 0) {
      chains.push({ kind: 'effect', key });
    } else if (kind === 1) {
      const length = r.u16('chain record length');
      const chain = decodeChainRecord(r.bytesN(length, 'chain record'));
      if (chain.key !== key) {
        throw new DecodeError(`configuration: entry ${JSON.stringify(key)} holds chain ${JSON.stringify(chain.key)}`);
      }
      chains.push({ kind: 'chain', key, chain });
    } else {
      throw new DecodeError(`configuration entry ${i}: unknown kind ${kind}`);
    }
  }
  const soundCount = r.u8('sound count');
  const sounds = [];
  for (let i = 0; i < soundCount; i++) sounds.push(readSound(r));
  expectEnd(r, 'configuration');
  return { format, name, chains, sounds };
}

/**
 * Encodes a configuration record.
 * @param {{ name: string, chains: ConfigEntry[], sounds: Sound[] }} cfg
 * @returns {Uint8Array}
 */
export function encodeConfiguration(cfg) {
  if (!NAME_PATTERN.test(cfg.name)) {
    throw new RangeError(`configuration name must be at most ${MAX_NAME_LENGTH} printable ASCII characters`);
  }
  if (cfg.sounds.length > MAX_SOUNDS) throw new RangeError(`at most ${MAX_SOUNDS} sounds`);
  cfg.sounds.forEach((s, i) => {
    const problems = soundProblems(s);
    if (problems.length) throw new RangeError(`sound ${i + 1}: ${problems.join('; ')}`);
  });
  const w = new ByteWriter();
  w.u8(CONFIGURATION_FORMAT, 'format').str8(cfg.name, 'configuration name').u8(cfg.chains.length, 'chain count');
  for (const e of cfg.chains) {
    if (!isValidKey(e.key)) throw new RangeError(`configuration: ${JSON.stringify(e.key)} is not a valid key`);
    if (e.kind === 'effect') {
      w.u8(0, 'entry kind').str8(e.key, 'entry key');
    } else {
      if (e.chain.key !== e.key) throw new RangeError(`configuration: entry ${e.key} holds chain ${e.chain.key}`);
      const rec = encodeChainRecord(e.chain);
      w.u8(1, 'entry kind').str8(e.key, 'entry key').u16(rec.length, 'chain record length').bytes(rec);
    }
  }
  w.u8(cfg.sounds.length, 'sound count');
  for (const s of cfg.sounds) writeSound(w, s);
  return w.toBytes();
}

// ------------------------------------------------- cab impulse response record

/**
 * A cabinet impulse response (protocol version 23), at 48 kHz.
 * @typedef {object} CabIr
 * @property {string} name At most 23 bytes, no control characters
 * @property {number} gain Multiplies the samples: above 0, up to 16
 * @property {Float32Array} samples From -1 to 1
 */

const I24_MAX = 0x7fffff;

/** @param {CabIr} ir @returns {Uint8Array} */
export function encodeCabIr(ir) {
  const w = new ByteWriter();
  w.u8(CAB_IR_FORMAT, 'format').str8(ir.name, 'name').f32(ir.gain, 'gain').u16(ir.samples.length, 'sample count');
  const head = w.toBytes();
  const out = new Uint8Array(head.length + 3 * ir.samples.length);
  out.set(head);
  ir.samples.forEach((v, i) => {
    const n = Math.max(-I24_MAX - 1, Math.min(I24_MAX, Math.round(v * (I24_MAX + 1))));
    out.set([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff], head.length + 3 * i);
  });
  return out;
}

/**
 * Decodes a cab impulse response record, with the pedal's own checks.
 * @param {Uint8Array} bytes
 * @returns {CabIr}
 * @throws {DecodeError}
 */
export function decodeCabIr(bytes) {
  const r = new ByteReader(bytes);
  const format = r.u8('format');
  if (format !== CAB_IR_FORMAT) throw new DecodeError(`cab impulse response format ${format} is not known`);
  const name = r.str8('name');
  if (utf8Length(name) > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) throw new DecodeError('not a usable name');
  const gain = r.f32('gain');
  if (!(gain > 0 && gain <= MAX_CAB_IR_GAIN)) throw new DecodeError(`gain ${gain} is not above 0 and up to ${MAX_CAB_IR_GAIN}`);
  const count = r.u16('sample count');
  if (count < 1 || r.remaining !== 3 * count) throw new DecodeError(`${r.remaining} bytes for ${count} samples`);
  const data = r.rest();
  if (data.every((b) => b === 0)) throw new DecodeError('every sample is 0');
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = ((data[3 * i] << 8 | data[3 * i + 1] << 16 | data[3 * i + 2] << 24) >> 8) / (I24_MAX + 1);
  }
  return { name, gain, samples };
}
