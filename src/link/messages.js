// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ByteReader, ByteWriter, DecodeError } from './bytes.js';
import {
  MAX_KEY_LENGTH, MAX_PRESET_ENTRIES, MAX_PRESET_NAME_LENGTH, MsgType, ParamFlag, ParamKind,
  PresetStatus, RecordTag, StateFlag, EffectFlag, errorName, typeName,
} from './protocol.js';

/**
 * Message payload encode and decode for both directions, following the
 * protocol document's tables. The app uses encodeRequest and
 * decodePedalMessage; the fake pedal uses the other two, so both share one
 * codec. Tests also check these against byte sequences written by hand.
 *
 * Decoding a pedal message ignores bytes after the fields it knows, as the
 * protocol allows. Decoding an app request (fake pedal) is strict: a payload of
 * the wrong length is a DecodeError, which the pedal answers with BAD_PAYLOAD.
 */

// ---------------------------------------------------------------- shared types

/**
 * @typedef {object} ValueEntry
 * @property {number} node
 * @property {number} id Parameter ID
 * @property {number} value
 */

/**
 * @typedef {object} PresetRecord
 * @property {string} effectKey
 * @property {number} schemaVersion
 * @property {string} name
 * @property {ValueEntry[]} entries
 */

/**
 * @typedef {object} NodeRecord
 * @property {1} tag
 * @property {number} node
 * @property {number} parent 255 for node 0
 * @property {number} routing 0 primitive, 1 series, 2 parallel
 * @property {number} schemaVersion
 * @property {string} key
 * @property {string} name
 */

/**
 * @typedef {object} ParamRecord
 * @property {2} tag
 * @property {number} node
 * @property {number} id
 * @property {number} kind 0 value, 1 enum, 2 time, 3 integer
 * @property {number} flags Raw flags; the booleans below are decoded from it
 * @property {boolean} [derived]
 * @property {boolean} [primary]
 * @property {boolean} [enumWraps]
 * @property {boolean} [encoderReversed]
 * @property {number} displayRow 255 if hidden
 * @property {number} binding 0 none, 1 knob, 2 encoder, 3 button
 * @property {number} control 255 for none
 * @property {number} macroRole
 * @property {number} min
 * @property {number} max
 * @property {number} defaultValue
 * @property {number} value
 * @property {number} step
 * @property {string} name
 * @property {string} displayName
 * @property {string[]} [options] Enum only
 * @property {number} [modeToggle] Time only; 255 for none
 */

/** @typedef {NodeRecord | ParamRecord} DescriptionRecord */

/**
 * @typedef {object} EffectListEntry
 * @property {number} index Effect index (start + position in the message)
 * @property {string} key
 * @property {string} name
 * @property {number} flags
 * @property {boolean} compound
 * @property {number} schemaVersion
 */

/**
 * A decoded message. `type` is the message type and `name` its name; the
 * other fields depend on the type, as in the protocol document.
 * @typedef {{ type: number, name?: string, [field: string]: any }} Message
 */

// ---------------------------------------------------------------- helpers

/** @param {ByteWriter} w @param {ValueEntry[]} entries */
function writeEntries(w, entries) {
  w.u8(entries.length, 'count');
  for (const e of entries) w.u8(e.node, 'node').u8(e.id, 'parameter ID').f32(e.value, 'value');
}

/** @param {ByteReader} r @param {number} count @returns {ValueEntry[]} */
function readEntries(r, count) {
  /** @type {ValueEntry[]} */
  const entries = [];
  for (let i = 0; i < count; i++) {
    entries.push({ node: r.u8('node'), id: r.u8('parameter ID'), value: r.f32('value') });
  }
  return entries;
}

/**
 * Problems that make a preset record malformed (protocol document, "Preset
 * record"), as plain-language strings. Empty if the record is well formed.
 * @param {PresetRecord} rec
 * @returns {string[]}
 */
export function presetRecordProblems(rec) {
  const problems = [];
  if (!new RegExp(`^[a-z0-9_]{1,${MAX_KEY_LENGTH}}$`).test(rec.effectKey)) {
    problems.push(`effect key must be 1 to ${MAX_KEY_LENGTH} characters a-z, 0-9 or _`);
  }
  if (!Number.isInteger(rec.schemaVersion) || rec.schemaVersion < 0 || rec.schemaVersion > 0xffff) {
    problems.push('schema version must be a whole number from 0 to 65535');
  }
  if (!new RegExp(`^[\\x20-\\x7e]{0,${MAX_PRESET_NAME_LENGTH}}$`).test(rec.name)) {
    problems.push(`name must be at most ${MAX_PRESET_NAME_LENGTH} printable ASCII characters`);
  }
  if (rec.entries.length > MAX_PRESET_ENTRIES) {
    problems.push(`at most ${MAX_PRESET_ENTRIES} values`);
  }
  return problems;
}

/** @param {ByteWriter} w @param {PresetRecord} rec */
function writePresetRecord(w, rec) {
  w.str8(rec.effectKey, 'effect key').u16(rec.schemaVersion, 'schema version').str8(rec.name, 'name');
  writeEntries(w, rec.entries);
}

/** @param {ByteReader} r @returns {PresetRecord} */
function readPresetRecord(r) {
  const effectKey = r.str8('effect key');
  const schemaVersion = r.u16('schema version');
  const name = r.str8('name');
  const entries = readEntries(r, r.u8('count'));
  return { effectKey, schemaVersion, name, entries };
}

/**
 * Encodes one EFFECT_DESCRIPTION record, so the pedal side can measure records
 * when filling a page.
 * @param {DescriptionRecord} rec
 * @returns {Uint8Array}
 */
export function encodeDescriptionRecord(rec) {
  const w = new ByteWriter();
  writeDescriptionRecord(w, rec);
  return w.toBytes();
}

/** @param {ByteWriter} w @param {DescriptionRecord} rec */
function writeDescriptionRecord(w, rec) {
  if (rec.tag === RecordTag.NODE) {
    w.u8(RecordTag.NODE).u8(rec.node, 'node').u8(rec.parent, 'parent').u8(rec.routing, 'routing')
      .u16(rec.schemaVersion, 'schema version').str8(rec.key, 'key').str8(rec.name, 'name');
    return;
  }
  w.u8(RecordTag.PARAM).u8(rec.node, 'node').u8(rec.id, 'id').u8(rec.kind, 'kind').u8(rec.flags, 'flags')
    .u8(rec.displayRow, 'display row').u8(rec.binding, 'binding').u8(rec.control, 'control')
    .u8(rec.macroRole, 'macro role')
    .f32(rec.min, 'min').f32(rec.max, 'max').f32(rec.defaultValue, 'default').f32(rec.value, 'value')
    .f32(rec.step, 'step')
    .str8(rec.name, 'name').str8(rec.displayName, 'display name');
  if (rec.kind === ParamKind.ENUM) {
    const options = rec.options ?? [];
    w.u8(options.length, 'option count');
    for (const o of options) w.str8(o, 'option');
  }
  if (rec.kind === ParamKind.TIME) w.u8(rec.modeToggle ?? 255, 'mode toggle');
}

/** @param {ByteReader} r @returns {DescriptionRecord} */
function readDescriptionRecord(r) {
  const tag = r.u8('record tag');
  if (tag === RecordTag.NODE) {
    return {
      tag: RecordTag.NODE,
      node: r.u8('node'),
      parent: r.u8('parent'),
      routing: r.u8('routing'),
      schemaVersion: r.u16('schema version'),
      key: r.str8('key'),
      name: r.str8('name'),
    };
  }
  if (tag !== RecordTag.PARAM) {
    // Records have no length, so an unknown tag cannot be skipped.
    throw new DecodeError(`unknown description record tag ${tag}`);
  }
  const node = r.u8('node');
  const id = r.u8('id');
  const kind = r.u8('kind');
  const flags = r.u8('flags');
  /** @type {ParamRecord} */
  const rec = {
    tag: RecordTag.PARAM,
    node, id, kind, flags,
    derived: (flags & ParamFlag.DERIVED) !== 0,
    primary: (flags & ParamFlag.PRIMARY) !== 0,
    enumWraps: (flags & ParamFlag.ENUM_WRAPS) !== 0,
    encoderReversed: (flags & ParamFlag.ENCODER_REVERSED) !== 0,
    displayRow: r.u8('display row'),
    binding: r.u8('binding'),
    control: r.u8('control'),
    macroRole: r.u8('macro role'),
    min: r.f32('min'),
    max: r.f32('max'),
    defaultValue: r.f32('default'),
    value: r.f32('value'),
    step: r.f32('step'),
    name: r.str8('name'),
    displayName: r.str8('display name'),
  };
  if (kind === ParamKind.ENUM) {
    const count = r.u8('option count');
    rec.options = [];
    for (let i = 0; i < count; i++) rec.options.push(r.str8('option'));
  }
  if (kind === ParamKind.TIME) rec.modeToggle = r.u8('mode toggle');
  return rec;
}

/** @param {number} flags */
function stateFlags(flags) {
  return {
    bypassed: (flags & StateFlag.BYPASSED) !== 0,
    presetEmptyOrInvalid: (flags & StateFlag.PRESET_EMPTY_OR_INVALID) !== 0,
    metronome: (flags & StateFlag.METRONOME) !== 0,
    expressionVolume: (flags & StateFlag.EXPRESSION_VOLUME) !== 0,
  };
}

/**
 * @typedef {object} Codec
 * @property {(w: ByteWriter, m: Message) => void} encode
 * @property {(r: ByteReader) => Record<string, any>} decode
 */

/** @type {Codec} */
const empty = { encode() {}, decode: () => ({}) };

/** @param {string} field @returns {Codec} */
const oneU8 = (field) => ({
  encode: (w, m) => { w.u8(m[field], field); },
  decode: (r) => ({ [field]: r.u8(field) }),
});

/** @param {string} field @returns {Codec} */
const flagU8 = (field) => ({
  encode: (w, m) => { w.u8(m[field] ? 1 : 0, field); },
  decode: (r) => {
    const v = r.u8(field);
    if (v > 1) throw new DecodeError(`${field}: ${v} is not 0 or 1`);
    return { [field]: v === 1 };
  },
});

/** @type {Codec} */
const indexAndStart = {
  encode: (w, m) => { w.u8(m.effectIndex, 'effect index').u16(m.start, 'start'); },
  decode: (r) => ({ effectIndex: r.u8('effect index'), start: r.u16('start') }),
};

// ---------------------------------------------------------------- app → pedal

/** @type {Record<number, Codec>} */
const requestCodecs = {
  [MsgType.HELLO]: {
    encode: (w, m) => { w.u16(m.version, 'version'); },
    decode: (r) => ({ version: r.u16('version') }),
  },
  [MsgType.PING]: {
    encode: (w, m) => { w.bytes(m.data ?? new Uint8Array(0)); },
    decode: (r) => ({ data: r.rest() }),
  },
  [MsgType.ENTER_BOOTLOADER]: empty,
  [MsgType.SET_LOG_LEVEL]: oneU8('level'),
  [MsgType.GET_STATE]: empty,
  [MsgType.LIST_EFFECTS]: oneU8('start'),
  [MsgType.DESCRIBE_EFFECT]: indexAndStart,
  [MsgType.GET_VALUES]: indexAndStart,
  [MsgType.SET_PARAMETER]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index').u8(m.node, 'node').u8(m.id, 'parameter ID').f32(m.value, 'value');
    },
    decode: (r) => ({ effectIndex: r.u8(), node: r.u8(), id: r.u8(), value: r.f32() }),
  },
  [MsgType.SELECT_EFFECT]: oneU8('effectIndex'),
  [MsgType.SET_BYPASS]: flagU8('bypassed'),
  [MsgType.LOAD_PRESET]: oneU8('slot'),
  [MsgType.SUBSCRIBE]: flagU8('on'),
  [MsgType.GET_PRESET]: oneU8('slot'),
  [MsgType.PUT_PRESET]: {
    encode: (w, m) => {
      const problems = presetRecordProblems(m.record);
      if (problems.length) throw new RangeError(`preset record: ${problems.join('; ')}`);
      w.u8(m.slot, 'slot');
      writePresetRecord(w, m.record);
    },
    decode: (r) => ({ slot: r.u8('slot'), record: readPresetRecord(r) }),
  },
  [MsgType.DELETE_PRESET]: oneU8('slot'),
};

/**
 * Encodes the payload of a request from the app.
 * @param {Message} msg
 * @returns {Uint8Array}
 */
export function encodeRequest(msg) {
  const codec = requestCodecs[msg.type];
  if (!codec) throw new RangeError(`not an app message type: ${typeName(msg.type)}`);
  const w = new ByteWriter();
  codec.encode(w, msg);
  return w.toBytes();
}

/**
 * Decodes the payload of a request, strictly (used by the fake pedal).
 * @param {number} type
 * @param {Uint8Array} payload
 * @returns {Message}
 * @throws {DecodeError} If the payload is too short or too long
 */
export function decodeRequest(type, payload) {
  const codec = requestCodecs[type];
  if (!codec) throw new DecodeError(`not an app message type: ${typeName(type)}`);
  const r = new ByteReader(payload);
  const fields = codec.decode(r);
  if (r.remaining !== 0) throw new DecodeError(`${typeName(type)}: ${r.remaining} unexpected bytes at the end`);
  return { type, name: typeName(type), ...fields };
}

/** @param {number} type */
export function isKnownRequestType(type) {
  return type in requestCodecs;
}

// ---------------------------------------------------------------- pedal → app

/** @type {Record<number, Codec>} */
const pedalCodecs = {
  [MsgType.ACK]: empty,
  [MsgType.INFO]: {
    encode: (w, m) => {
      w.u16(m.protocolVersion, 'protocol version').u8(m.platform, 'platform').u8(m.bootloader, 'bootloader')
        .u16(m.maxPayload, 'max payload').str8(m.firmwareName, 'firmware name')
        .str8(m.firmwareVersion, 'firmware version');
    },
    decode: (r) => ({
      protocolVersion: r.u16('protocol version'),
      platform: r.u8('platform'),
      bootloader: r.u8('bootloader'),
      maxPayload: r.u16('max payload'),
      firmwareName: r.str8('firmware name'),
      firmwareVersion: r.str8('firmware version'),
    }),
  },
  [MsgType.PONG]: requestCodecs[MsgType.PING],
  [MsgType.LOG]: {
    encode: (w, m) => {
      w.u8(m.level, 'level').u32(m.time, 'time').u16(m.dropped, 'dropped').restString(m.text);
    },
    decode: (r) => ({ level: r.u8('level'), time: r.u32('time'), dropped: r.u16('dropped'), text: r.restString() }),
  },
  [MsgType.STATE]: {
    encode: (w, m) => {
      w.u8(m.mode, 'mode').u8(m.effectIndex, 'effect index').u8(m.presetSlot, 'preset slot').u8(m.flags, 'flags');
    },
    decode: (r) => {
      const mode = r.u8('mode');
      const effectIndex = r.u8('effect index');
      const presetSlot = r.u8('preset slot');
      const flags = r.u8('flags');
      return { mode, effectIndex, presetSlot, flags, ...stateFlags(flags) };
    },
  },
  [MsgType.EFFECT_LIST]: {
    encode: (w, m) => {
      w.u8(m.total, 'total').u8(m.start, 'start').u8(m.entries.length, 'count');
      for (const e of m.entries) {
        w.str8(e.key, 'key').str8(e.name, 'name').u8(e.flags, 'flags').u16(e.schemaVersion, 'schema version');
      }
    },
    decode: (r) => {
      const total = r.u8('total');
      const start = r.u8('start');
      const count = r.u8('count');
      /** @type {EffectListEntry[]} */
      const entries = [];
      for (let i = 0; i < count; i++) {
        const key = r.str8('key');
        const name = r.str8('name');
        const flags = r.u8('flags');
        const schemaVersion = r.u16('schema version');
        entries.push({ index: start + i, key, name, flags, compound: (flags & EffectFlag.COMPOUND) !== 0, schemaVersion });
      }
      return { total, start, count, entries };
    },
  },
  [MsgType.EFFECT_DESCRIPTION]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index').u16(m.total, 'total').u16(m.start, 'start').u8(m.records.length, 'count');
      for (const rec of m.records) writeDescriptionRecord(w, rec);
    },
    decode: (r) => {
      const effectIndex = r.u8('effect index');
      const total = r.u16('total');
      const start = r.u16('start');
      const count = r.u8('count');
      const records = [];
      for (let i = 0; i < count; i++) records.push(readDescriptionRecord(r));
      return { effectIndex, total, start, count, records };
    },
  },
  [MsgType.VALUES]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index').u16(m.total, 'total').u16(m.start, 'start');
      writeEntries(w, m.entries);
    },
    decode: (r) => {
      const effectIndex = r.u8('effect index');
      const total = r.u16('total');
      const start = r.u16('start');
      const count = r.u8('count');
      return { effectIndex, total, start, count, entries: readEntries(r, count) };
    },
  },
  [MsgType.VALUES_CHANGED]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index');
      writeEntries(w, m.entries);
    },
    decode: (r) => {
      const effectIndex = r.u8('effect index');
      const count = r.u8('count');
      return { effectIndex, count, entries: readEntries(r, count) };
    },
  },
  [MsgType.PRESET]: {
    encode: (w, m) => {
      w.u8(m.slot, 'slot').u8(m.status, 'status');
      if (m.status !== PresetStatus.EMPTY) writePresetRecord(w, m.record);
    },
    decode: (r) => {
      const slot = r.u8('slot');
      const status = r.u8('status');
      // Any status other than empty carries a record, including unknown ones.
      const record = status === PresetStatus.EMPTY ? null : readPresetRecord(r);
      return { slot, status, record };
    },
  },
  [MsgType.ERROR]: {
    encode: (w, m) => { w.u8(m.code, 'code').u8(m.requestType, 'request type'); },
    decode: (r) => {
      const code = r.u8('code');
      const requestType = r.u8('request type');
      return { code, codeName: errorName(code), requestType };
    },
  },
};

/**
 * Encodes the payload of a pedal message (used by the fake pedal).
 * @param {Message} msg
 * @returns {Uint8Array}
 */
export function encodePedalMessage(msg) {
  const codec = pedalCodecs[msg.type];
  if (!codec) throw new RangeError(`not a pedal message type: ${typeName(msg.type)}`);
  const w = new ByteWriter();
  codec.encode(w, msg);
  return w.toBytes();
}

/**
 * Decodes the payload of a message from the pedal. Bytes after the known
 * fields are ignored, as the protocol allows.
 * @param {number} type
 * @param {Uint8Array} payload
 * @returns {Message}
 * @throws {DecodeError} If the type is unknown or the payload is too short
 */
export function decodePedalMessage(type, payload) {
  const codec = pedalCodecs[type];
  if (!codec) throw new DecodeError(`unknown pedal message type ${typeName(type)}`);
  return { type, name: typeName(type), ...codec.decode(new ByteReader(payload)) };
}
