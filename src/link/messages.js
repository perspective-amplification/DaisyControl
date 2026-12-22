// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ByteReader, ByteWriter, DecodeError } from './bytes.js';
import {
  CostTable, EffectFlag, MsgType, ParamFlag, ParamKind, RecordTag, StateFlag, errorName, typeName,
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
 * @property {boolean} [reversed]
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
 * @property {boolean} compound It has children
 * @property {boolean} chain GET_CHAIN reads its structure
 * @property {number} schemaVersion
 */

/**
 * @typedef {object} TypeCost An entry of GET_COSTS table 0
 * @property {string} key
 * @property {number} limit Instances its buffer pool holds; 255 for no pool
 * @property {number} used Instances in the running configuration
 * @property {number} heap Bytes of heap one instance takes
 * @property {number} external Bytes of external RAM one instance claims
 * @property {number} defaultCost Per mille of a block at its defaults; 65535 if not measured
 * @property {number} maxCost The same with every parameter at its maximum
 * @property {number} monoDefaultCost As defaultCost, processing one channel, as inside a split block (version 20)
 * @property {number} monoMaxCost As maxCost, processing one channel
 */

/**
 * @typedef {object} ChainCost An entry of GET_COSTS table 1, in effect index order
 * @property {number} heap
 * @property {number} external
 * @property {number} defaultCost
 * @property {number} maxCost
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
  const b = new ByteWriter();
  if (rec.tag === RecordTag.NODE) {
    b.u8(rec.node, 'node').u8(rec.parent, 'parent').u8(rec.routing, 'routing')
      .u16(rec.schemaVersion, 'schema version').str8(rec.key, 'key').str8(rec.name, 'name');
  } else {
    b.u8(rec.node, 'node').u8(rec.id, 'id').u8(rec.kind, 'kind').u8(rec.flags, 'flags')
      .u8(rec.displayRow, 'display row').u8(rec.binding, 'binding').u8(rec.control, 'control')
      .u8(rec.macroRole, 'macro role')
      .f32(rec.min, 'min').f32(rec.max, 'max').f32(rec.defaultValue, 'default').f32(rec.value, 'value')
      .f32(rec.step, 'step')
      .str8(rec.name, 'name').str8(rec.displayName, 'display name');
    if (rec.kind === ParamKind.ENUM) {
      const options = rec.options ?? [];
      b.u8(options.length, 'option count');
      for (const o of options) b.str8(o, 'option');
    }
    if (rec.kind === ParamKind.TIME) b.u8(rec.modeToggle ?? 255, 'mode toggle');
  }
  w.u8(rec.tag, 'record tag').u8(b.length, 'record length').bytes(b.toBytes());
}

/**
 * Reads one description record. Each record carries its length (protocol
 * version 5), so fields added later are skipped, and a record with a tag this
 * app does not know is skipped whole (null).
 * @param {ByteReader} outer
 * @returns {DescriptionRecord | null}
 */
function readDescriptionRecord(outer) {
  const tag = outer.u8('record tag');
  const length = outer.u8('record length');
  const r = new ByteReader(outer.bytesN(length, 'record'));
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
  if (tag !== RecordTag.PARAM) return null;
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
    reversed: (flags & ParamFlag.REVERSED) !== 0,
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

/**
 * Reads `count` description records, leaving out those skipped.
 * @param {ByteReader} r @param {number} count
 * @returns {DescriptionRecord[]}
 */
function readDescriptionRecords(r, count) {
  /** @type {DescriptionRecord[]} */
  const records = [];
  for (let i = 0; i < count; i++) {
    const rec = readDescriptionRecord(r);
    if (rec) records.push(rec);
  }
  return records;
}

/** @param {number} flags */
/**
 * INFO's panel: the counts (version 13), then the knob for each macro role
 * (version 14), from role 1, 255 for none, then the row limit (version 17):
 * the most rows an effect may use, which the display scrolls through. A
 * pedal before version 14 has no role knobs (null), and one before 17 no
 * row limit (null). The count must fit the payload.
 * @param {ByteReader} r
 */
function decodePanel(r) {
  const panel = { knobs: r.u8('knobs'), encoders: r.u8('encoders'), footswitches: r.u8('footswitches'), displayRows: r.u8('display rows') };
  if (!r.remaining) return { ...panel, roleKnobs: null, rowLimit: null };
  const count = r.u8('role count');
  /** @type {number[]} */
  const roleKnobs = [];
  for (let i = 0; i < count; i++) roleKnobs.push(r.u8('role knob'));
  const rowLimit = r.remaining ? r.u8('row limit') : null;
  return { ...panel, roleKnobs, rowLimit };
}

function stateFlags(flags) {
  return {
    bypassed: (flags & StateFlag.BYPASSED) !== 0,
    invalidSound: (flags & StateFlag.INVALID_SOUND) !== 0,
    metronome: (flags & StateFlag.METRONOME) !== 0,
    expressionVolume: (flags & StateFlag.EXPRESSION_VOLUME) !== 0,
    edited: (flags & StateFlag.EDITED) !== 0,
    editing: (flags & StateFlag.EDITING) !== 0,
    soundMenu: (flags & StateFlag.SOUND_MENU) !== 0,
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

/** @param {string} field @returns {Codec} */
const oneU16 = (field) => ({
  encode: (w, m) => { w.u16(m[field], field); },
  decode: (r) => ({ [field]: r.u16(field) }),
});

/** @type {Codec} */
const indexAndStart = {
  encode: (w, m) => { w.u8(m.effectIndex, 'effect index').u16(m.start, 'start'); },
  decode: (r) => ({ effectIndex: r.u8('effect index'), start: r.u16('start') }),
};

/**
 * A PUT_SOUNDS or PUT_CONFIGURATION page: it starts with the version of the
 * sound list it replaces (PUT_SOUNDS from version 15, PUT_CONFIGURATION from
 * version 16).
 * @type {Codec}
 */
const versionedPage = {
  encode: (w, m) => {
    w.u16(m.listVersion, 'list version');
    uploadPage.encode(w, m);
  },
  decode: (r) => ({ listVersion: r.u16('list version'), ...uploadPage.decode(r) }),
};

/** A page of a paged upload, after its list version. @type {Codec} */
const uploadPage = {
  encode: (w, m) => {
    if (!(m.bytes instanceof Uint8Array) || m.bytes.length < 1) throw new RangeError('an upload page needs at least 1 byte');
    w.u16(m.start, 'start').u16(m.total, 'total').bytes(m.bytes);
  },
  decode: (r) => {
    const start = r.u16('start');
    const total = r.u16('total');
    const bytes = r.rest();
    if (bytes.length < 1) throw new DecodeError('an upload page needs at least 1 byte');
    return { start, total, bytes };
  },
};

/**
 * Reads the u16 count and that many bytes of a byte page.
 * @param {ByteReader} r
 */
function readPageBytes(r) {
  const count = r.u16('count');
  return { count, bytes: r.bytesN(count, 'page bytes') };
}

/** @param {ByteWriter} w @param {Uint8Array} bytes */
function writePageBytes(w, bytes) {
  w.u16(bytes.length, 'count').bytes(bytes);
}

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
  [MsgType.GET_CHAIN]: indexAndStart,
  [MsgType.GET_SOUNDS]: oneU16('start'),
  [MsgType.GET_CONFIGURATION]: oneU16('start'),
  [MsgType.GET_LIMITS]: empty,
  [MsgType.GET_COSTS]: {
    encode: (w, m) => { w.u8(m.table, 'table').u8(m.start, 'start'); },
    decode: (r) => ({ table: r.u8('table'), start: r.u8('start') }),
  },
  [MsgType.GET_SETTINGS]: oneU8('start'),
  [MsgType.DESCRIBE_TYPE]: {
    encode: (w, m) => { w.u16(m.start, 'start').str8(m.key, 'type key'); },
    decode: (r) => ({ start: r.u16('start'), key: r.str8('type key') }),
  },
  [MsgType.SET_PARAMETER]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index').u8(m.node, 'node').u8(m.id, 'parameter ID').f32(m.value, 'value');
    },
    decode: (r) => ({ effectIndex: r.u8(), node: r.u8(), id: r.u8(), value: r.f32() }),
  },
  [MsgType.SELECT_EFFECT]: oneU8('effectIndex'),
  [MsgType.SET_BYPASS]: flagU8('bypassed'),
  [MsgType.SUBSCRIBE]: flagU8('on'),
  [MsgType.SELECT_SOUND]: oneU8('soundIndex'),
  [MsgType.SET_SETTING]: {
    encode: (w, m) => { w.u8(m.id, 'setting id').f32(m.value, 'value'); },
    decode: (r) => ({ id: r.u8('setting id'), value: r.f32('value') }),
  },
  [MsgType.SET_FUNCTION]: {
    encode: (w, m) => { w.u8(m.function, 'function').u8(m.on ? 1 : 0, 'on'); },
    decode: (r) => ({ function: r.u8('function'), ...flagU8('on').decode(r) }),
  },
  [MsgType.PUT_SOUNDS]: versionedPage,
  [MsgType.SAVE_SOUND]: empty,
  [MsgType.PUT_CONFIGURATION]: versionedPage,
  [MsgType.RESTORE_DEFAULTS]: empty,
  [MsgType.GET_CAB_IRS]: empty,
  [MsgType.PUT_CAB_IR]: {
    encode: (w, m) => { w.u8(m.slot, 'slot'); uploadPage.encode(w, m); },
    decode: (r) => ({ slot: r.u8('slot'), ...uploadPage.decode(r) }),
  },
  [MsgType.DELETE_CAB_IR]: oneU8('slot'),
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
      if (m.panel) {
        w.u8(m.panel.knobs, 'knobs').u8(m.panel.encoders, 'encoders').u8(m.panel.footswitches, 'footswitches')
          .u8(m.panel.displayRows, 'display rows');
        if (m.panel.roleKnobs) {
          w.u8(m.panel.roleKnobs.length, 'role count');
          for (const k of m.panel.roleKnobs) w.u8(k, 'role knob');
          if (m.panel.rowLimit !== undefined && m.panel.rowLimit !== null) {
            w.u8(m.panel.rowLimit, 'row limit');
            if (m.oldestAppVersion !== undefined && m.oldestAppVersion !== null) w.u16(m.oldestAppVersion, 'oldest app version');
          }
        }
      }
    },
    decode: (r) => {
      const info = {
        protocolVersion: r.u16('protocol version'),
        platform: r.u8('platform'),
        bootloader: r.u8('bootloader'),
        maxPayload: r.u16('max payload'),
        firmwareName: r.str8('firmware name'),
        firmwareVersion: r.str8('firmware version'),
        // From protocol version 13; a pedal on an older version leaves them out
        panel: r.remaining >= 4 ? decodePanel(r) : null,
      };
      // From DaisyFX v1.0.0, after the row limit; any later fields are ignored
      const oldestAppVersion = info.panel?.rowLimit !== null && info.panel?.rowLimit !== undefined && r.remaining >= 2
        ? r.u16('oldest app version') : null;
      return { ...info, oldestAppVersion };
    },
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
      w.u8(m.mode, 'mode').u8(m.effectIndex, 'effect index').u8(m.soundIndex, 'sound index').u8(m.flags, 'flags')
        .u8(m.soundCount, 'sound count');
      if (m.selectedRow !== undefined && m.selectedRow !== null) {
        w.u8(m.selectedRow, 'selected row').u8(m.pickup, 'pickup');
        if (m.firstRow !== undefined && m.firstRow !== null) {
          w.u8(m.firstRow, 'first row');
          if (m.functions !== undefined && m.functions !== null) w.u8(m.functions, 'functions');
        }
      }
    },
    decode: (r) => {
      const mode = r.u8('mode');
      const effectIndex = r.u8('effect index');
      const soundIndex = r.u8('sound index');
      const flags = r.u8('flags');
      const soundCount = r.u8('sound count');
      // From protocol version 13: the row E1 has selected (255 for none) and
      // the knobs waiting to be picked up, a bit each. From version 17 the
      // row at the top of the display's view, and from 21 what the functions
      // can do now. Later fields are ignored.
      const more = r.remaining >= 2;
      const selectedRow = more ? r.u8('selected row') : null;
      const pickup = more ? r.u8('pickup') : null;
      const firstRow = more && r.remaining ? r.u8('first row') : null;
      const functions = more && r.remaining ? r.u8('functions') : null;
      return { mode, effectIndex, soundIndex, flags, ...stateFlags(flags), soundCount, selectedRow, pickup, firstRow, functions };
    },
  },
  [MsgType.TUNER]: {
    encode: (w, m) => {
      w.u8(m.note, 'note').u8(m.octave & 0xff, 'octave').f32(m.cents, 'cents').f32(m.frequency, 'frequency').f32(m.reference, 'reference');
    },
    decode: (r) => ({
      note: r.u8('note'),
      octave: (r.u8('octave') << 24) >> 24, // i8
      cents: r.f32('cents'),
      frequency: r.f32('frequency'),
      reference: r.f32('reference'),
    }),
  },
  // Version 23: what each cab impulse response slot holds; samples 0 for an empty one
  [MsgType.CAB_IRS]: {
    encode: (w, m) => {
      w.u8(m.slots.length, 'slots').u16(m.maxSamples, 'max samples').u8(m.playing, 'playing');
      for (const s of m.slots) w.u16(s.samples, 'samples').str8(s.name, 'name');
    },
    decode: (r) => {
      const count = r.u8('slots');
      const maxSamples = r.u16('max samples');
      const playing = r.u8('playing');
      /** @type {{ samples: number, name: string }[]} */
      const slots = [];
      for (let i = 0; i < count; i++) slots.push({ samples: r.u16('samples'), name: r.str8('name') });
      return { maxSamples, playing, slots };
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
        entries.push({
          index: start + i, key, name, flags,
          compound: (flags & EffectFlag.COMPOUND) !== 0,
          chain: (flags & EffectFlag.CHAIN) !== 0,
          schemaVersion,
        });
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
      return { effectIndex, total, start, count, records: readDescriptionRecords(r, count) };
    },
  },
  [MsgType.TYPE_DESCRIPTION]: {
    encode: (w, m) => {
      w.str8(m.key, 'type key').u16(m.total, 'total').u16(m.start, 'start').u8(m.records.length, 'count');
      for (const rec of m.records) writeDescriptionRecord(w, rec);
    },
    decode: (r) => {
      const key = r.str8('type key');
      const total = r.u16('total');
      const start = r.u16('start');
      const count = r.u8('count');
      return { key, total, start, count, records: readDescriptionRecords(r, count) };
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
  [MsgType.CHAIN]: {
    encode: (w, m) => {
      w.u8(m.effectIndex, 'effect index').u16(m.total, 'total').u16(m.start, 'start');
      writePageBytes(w, m.bytes);
    },
    decode: (r) => {
      const effectIndex = r.u8('effect index');
      const total = r.u16('total');
      const start = r.u16('start');
      return { effectIndex, total, start, ...readPageBytes(r) };
    },
  },
  [MsgType.SOUNDS]: {
    encode: (w, m) => {
      w.u16(m.listVersion, 'list version').u16(m.total, 'total').u16(m.start, 'start');
      writePageBytes(w, m.bytes);
    },
    decode: (r) => {
      const listVersion = r.u16('list version');
      const total = r.u16('total');
      const start = r.u16('start');
      return { listVersion, total, start, ...readPageBytes(r) };
    },
  },
  [MsgType.CONFIGURATION]: {
    encode: (w, m) => {
      w.u8(m.source, 'source').u16(m.total, 'total').u16(m.start, 'start');
      writePageBytes(w, m.bytes);
    },
    decode: (r) => {
      const source = r.u8('source');
      const total = r.u16('total');
      const start = r.u16('start');
      return { source, total, start, ...readPageBytes(r) };
    },
  },
  [MsgType.LIMITS]: {
    encode: (w, m) => {
      w.u16(m.blockMicros, 'block').u16(m.warn, 'warn').u16(m.refuse, 'refuse').u32(m.heapFree, 'heap free')
        .u32(m.heapReserve, 'heap reserve').u8(m.maxChains, 'max chains').u8(m.maxSounds, 'max sounds')
        .u8(m.maxValues, 'max values').u8(m.maxNodes, 'max nodes').u8(m.maxMappings, 'max mappings')
        .u16(m.maxConfigurationBytes, 'max configuration bytes');
      if (m.keep !== undefined && m.keep !== null) w.u16(m.keep, 'keep');
    },
    decode: (r) => ({
      blockMicros: r.u16('block'),
      warn: r.u16('warn'),
      refuse: r.u16('refuse'),
      heapFree: r.u32('heap free'),
      heapReserve: r.u32('heap reserve'),
      maxChains: r.u8('max chains'),
      maxSounds: r.u8('max sounds'),
      maxValues: r.u8('max values'),
      maxNodes: r.u8('max nodes'),
      maxMappings: r.u8('max mappings'),
      maxConfigurationBytes: r.u16('max configuration bytes'),
      // Version 18; null from a pedal without it
      keep: r.remaining >= 2 ? r.u16('keep') : null,
    }),
  },
  [MsgType.COSTS]: {
    encode: (w, m) => {
      w.u8(m.table, 'table').u8(m.total, 'total').u8(m.start, 'start').u8(m.entries.length, 'count');
      for (const e of m.entries) {
        if (m.table === CostTable.EFFECT_TYPES) w.str8(e.key, 'key').u8(e.limit, 'limit').u8(e.used, 'used');
        w.u32(e.heap, 'heap').u32(e.external, 'external').u16(e.defaultCost, 'default').u16(e.maxCost, 'max');
        if (m.table === CostTable.EFFECT_TYPES) w.u16(e.monoDefaultCost, 'mono default').u16(e.monoMaxCost, 'mono max');
      }
    },
    decode: (r) => {
      const table = r.u8('table');
      const total = r.u8('total');
      const start = r.u8('start');
      const count = r.u8('count');
      if (table !== CostTable.EFFECT_TYPES && table !== CostTable.CHAINS) {
        throw new DecodeError(`COSTS: unknown table ${table}`);
      }
      /** @type {(TypeCost | ChainCost)[]} */
      const entries = [];
      for (let i = 0; i < count; i++) {
        const head = table === CostTable.EFFECT_TYPES
          ? { key: r.str8('key'), limit: r.u8('limit'), used: r.u8('used') }
          : {};
        entries.push({
          ...head,
          heap: r.u32('heap'),
          external: r.u32('external'),
          defaultCost: r.u16('default'),
          maxCost: r.u16('max'),
          ...(table === CostTable.EFFECT_TYPES ? { monoDefaultCost: r.u16('mono default'), monoMaxCost: r.u16('mono max') } : {}),
        });
      }
      return { table, total, start, count, entries };
    },
  },
  [MsgType.SETTINGS]: {
    encode: (w, m) => {
      w.u8(m.total, 'total').u8(m.start, 'start').u8(m.records.length, 'count');
      for (const rec of m.records) writeDescriptionRecord(w, rec);
    },
    decode: (r) => {
      const total = r.u8('total');
      const start = r.u8('start');
      const count = r.u8('count');
      // Settings are parameter records; any other record is skipped.
      const records = readDescriptionRecords(r, count).filter((rec) => rec.tag === RecordTag.PARAM);
      return { total, start, count, records };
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
 * Whether the app knows a pedal message type. A later protocol version may add
 * types; the app ignores those it does not know (DaisyFX v1.0.0's rules).
 * @param {number} type
 */
export function isKnownPedalType(type) {
  return Object.hasOwn(pedalCodecs, type);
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
