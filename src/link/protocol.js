// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Constants of the DaisyFX control protocol (docs/protocol.md in DaisyFX),
 * all in one place. The app speaks protocol version 4.
 */

/** The protocol version this app implements and sends in HELLO. */
export const APP_PROTOCOL_VERSION = 4;

/** Message types. 0x01-0x7F are sent by the app, 0x80-0xFF by the pedal. */
export const MsgType = Object.freeze({
  HELLO: 0x01,
  PING: 0x02,
  ENTER_BOOTLOADER: 0x03,
  SET_LOG_LEVEL: 0x04,
  GET_STATE: 0x10,
  LIST_EFFECTS: 0x11,
  DESCRIBE_EFFECT: 0x12,
  GET_VALUES: 0x13,
  SET_PARAMETER: 0x20,
  SELECT_EFFECT: 0x21,
  SET_BYPASS: 0x22,
  LOAD_PRESET: 0x23,
  SUBSCRIBE: 0x24,
  GET_PRESET: 0x30,
  PUT_PRESET: 0x31,
  DELETE_PRESET: 0x32,
  ACK: 0x80,
  INFO: 0x81,
  PONG: 0x82,
  LOG: 0x83,
  STATE: 0x90,
  EFFECT_LIST: 0x91,
  EFFECT_DESCRIPTION: 0x92,
  VALUES: 0x93,
  VALUES_CHANGED: 0x94,
  PRESET: 0xa0,
  ERROR: 0xff,
});

/** @type {Map<number, string>} */
const typeNames = new Map(Object.entries(MsgType).map(([k, v]) => [v, k]));

/**
 * Name of a message type, or its hex value if unknown.
 * @param {number} type
 */
export function typeName(type) {
  return typeNames.get(type) ?? `0x${type.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** @param {number} type */
export function isPedalType(type) {
  return type >= 0x80;
}

/** The reply types that answer each request, apart from ERROR. */
export const REPLY_TYPES = Object.freeze({
  [MsgType.HELLO]: [MsgType.INFO],
  [MsgType.PING]: [MsgType.PONG],
  [MsgType.ENTER_BOOTLOADER]: [MsgType.ACK],
  [MsgType.SET_LOG_LEVEL]: [MsgType.ACK],
  [MsgType.GET_STATE]: [MsgType.STATE],
  [MsgType.LIST_EFFECTS]: [MsgType.EFFECT_LIST],
  [MsgType.DESCRIBE_EFFECT]: [MsgType.EFFECT_DESCRIPTION],
  [MsgType.GET_VALUES]: [MsgType.VALUES],
  [MsgType.SET_PARAMETER]: [MsgType.VALUES_CHANGED],
  [MsgType.SELECT_EFFECT]: [MsgType.STATE],
  [MsgType.SET_BYPASS]: [MsgType.STATE],
  [MsgType.LOAD_PRESET]: [MsgType.STATE],
  [MsgType.SUBSCRIBE]: [MsgType.STATE],
  [MsgType.GET_PRESET]: [MsgType.PRESET],
  [MsgType.PUT_PRESET]: [MsgType.ACK],
  [MsgType.DELETE_PRESET]: [MsgType.ACK],
});

/** The protocol version that introduced each app message. */
export const INTRODUCED_IN = Object.freeze({
  [MsgType.HELLO]: 1,
  [MsgType.PING]: 1,
  [MsgType.ENTER_BOOTLOADER]: 1,
  [MsgType.SET_LOG_LEVEL]: 1,
  [MsgType.GET_STATE]: 2,
  [MsgType.LIST_EFFECTS]: 2,
  [MsgType.DESCRIBE_EFFECT]: 2,
  [MsgType.GET_VALUES]: 2,
  [MsgType.SET_PARAMETER]: 3,
  [MsgType.SELECT_EFFECT]: 3,
  [MsgType.SET_BYPASS]: 3,
  [MsgType.LOAD_PRESET]: 3,
  [MsgType.SUBSCRIBE]: 3,
  [MsgType.GET_PRESET]: 4,
  [MsgType.PUT_PRESET]: 4,
  [MsgType.DELETE_PRESET]: 4,
});

/** Error codes carried by ERROR. */
export const ErrorCode = Object.freeze({
  BAD_FRAME: 1,
  TOO_LONG: 2,
  UNKNOWN_TYPE: 3,
  BAD_PAYLOAD: 4,
  NOT_SUPPORTED: 5,
  BAD_STATE: 6,
  STORAGE_FAILED: 7,
});

/** @type {Map<number, string>} */
const errorNames = new Map(Object.entries(ErrorCode).map(([k, v]) => [v, k]));

/** @param {number} code */
export function errorName(code) {
  return errorNames.get(code) ?? `error ${code}`;
}

export const Mode = Object.freeze({ EFFECT: 0, PRESET: 1, TUNER: 2, SETTINGS: 3 });
export const Platform = Object.freeze({ UNKNOWN: 0, STEREO: 1, AMP: 2 });
/** 0 none, 1 Daisy bootloader before v6, 2 v6.0, 3 v6.1 or later. */
export const Bootloader = Object.freeze({ NONE: 0, BEFORE_V6: 1, V6_0: 2, V6_1_OR_LATER: 3 });
export const LogLevel = Object.freeze({ ERROR: 0, WARNING: 1, INFO: 2, DEBUG: 3 });
export const Routing = Object.freeze({ PRIMITIVE: 0, SERIES: 1, PARALLEL: 2 });
export const ParamKind = Object.freeze({ VALUE: 0, ENUM: 1, TIME: 2, INTEGER: 3 });
export const Binding = Object.freeze({ NONE: 0, KNOB: 1, ENCODER: 2, BUTTON: 3 });
export const MacroRole = Object.freeze({ NONE: 0, MIX: 1, DEPTH: 2, RATE: 3, FEEDBACK: 4, SUBDIVISION: 5 });
export const PresetStatus = Object.freeze({ EMPTY: 0, VALID: 1, INVALID: 2 });
export const RecordTag = Object.freeze({ NODE: 1, PARAM: 2 });

/** STATE flags bits. */
export const StateFlag = Object.freeze({
  BYPASSED: 1 << 0,
  PRESET_EMPTY_OR_INVALID: 1 << 1,
  METRONOME: 1 << 2,
  EXPRESSION_VOLUME: 1 << 3,
});

/** EFFECT_LIST entry flags bits. */
export const EffectFlag = Object.freeze({ COMPOUND: 1 << 0 });

/** Parameter record flags bits. */
export const ParamFlag = Object.freeze({
  DERIVED: 1 << 0,
  PRIMARY: 1 << 1,
  ENUM_WRAPS: 1 << 2,
  ENCODER_REVERSED: 1 << 3,
});

/** Effect index meaning "no effect" in STATE. */
export const NO_EFFECT = 255;
/** Parent of node 0, display row of a hidden parameter, control or mode toggle meaning "none". */
export const NONE_U8 = 255;
/** Number of preset slots on the pedal. */
export const PRESET_SLOTS = 16;
/** Most entries in a preset record. */
export const MAX_PRESET_ENTRIES = 64;
/** Longest effect type key. */
export const MAX_KEY_LENGTH = 15;
/** Longest preset name. */
export const MAX_PRESET_NAME_LENGTH = 23;

/**
 * @typedef {object} Features
 * @property {boolean} supported Whether the app knows this version (1 to APP_PROTOCOL_VERSION)
 * @property {boolean} newer The pedal's version is newer than the app's
 * @property {boolean} effects Effect list, description and values (version 2)
 * @property {boolean} editing Editing and notifications (version 3)
 * @property {boolean} presets Preset backup and restore (version 4)
 */

/**
 * What a pedal of the given protocol version offers. A newer pedal than the
 * app may have changed messages incompatibly, so it is reported as not
 * supported; the features are still listed so the UI can explain.
 * @param {number} version The pedal's protocol version, from INFO
 * @returns {Features}
 */
export function featuresFor(version) {
  return {
    supported: version >= 1 && version <= APP_PROTOCOL_VERSION,
    newer: version > APP_PROTOCOL_VERSION,
    effects: version >= 2,
    editing: version >= 3,
    presets: version >= 4,
  };
}
