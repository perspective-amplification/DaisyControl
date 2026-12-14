// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Constants of the DaisyFX control protocol (docs/protocol.md in DaisyFX),
 * all in one place. From DaisyFX v1.0.0 (protocol version 17) the app works
 * with every protocol version from OLDEST_PROTOCOL_VERSION to its own, and
 * with newer ones as far as it knows them, turning features on by version
 * (the document's "From DaisyFX v1.0.0").
 */

/** The newest protocol version this app implements; it sends it in HELLO. */
export const APP_PROTOCOL_VERSION = 18;

/** The oldest protocol version this app works with: DaisyFX v1.0.0's. */
export const OLDEST_PROTOCOL_VERSION = 17;

/**
 * INFO's oldest app version when a pedal does not send it (DaisyFX v0.10.0):
 * the document says to take 17.
 */
export const DEFAULT_OLDEST_APP_VERSION = 17;

/**
 * The protocol version that added each feature the app uses after
 * OLDEST_PROTOCOL_VERSION, by name: a feature is on for a pedal of that
 * version or later; check with `hasFeature`.
 * - keepLevel: LIMITS ends with the keep level, and the pedal applies the
 *   refuse level only on the first startup after an upload (version 18).
 *   The app reads the field when it is there, so a pedal without it is
 *   described as before.
 * @type {Readonly<Record<string, number>>}
 */
export const FEATURE_VERSIONS = Object.freeze({ keepLevel: 18 });

/**
 * Message types. 0x01-0x7F are sent by the app, 0x80-0xFF by the pedal.
 * 0x23, 0x30-0x32 and 0xA0, the preset messages of version 4, are retired
 * (version 17): reserved, never sent and never reused.
 */
export const MsgType = Object.freeze({
  HELLO: 0x01,
  PING: 0x02,
  ENTER_BOOTLOADER: 0x03,
  SET_LOG_LEVEL: 0x04,
  GET_STATE: 0x10,
  LIST_EFFECTS: 0x11,
  DESCRIBE_EFFECT: 0x12,
  GET_VALUES: 0x13,
  GET_CHAIN: 0x14,
  GET_SOUNDS: 0x15,
  GET_CONFIGURATION: 0x16,
  GET_LIMITS: 0x17,
  GET_COSTS: 0x18,
  GET_SETTINGS: 0x19,
  DESCRIBE_TYPE: 0x1a,
  SET_PARAMETER: 0x20,
  SELECT_EFFECT: 0x21,
  SET_BYPASS: 0x22,
  SUBSCRIBE: 0x24,
  SELECT_SOUND: 0x25,
  SET_SETTING: 0x26,
  PUT_SOUNDS: 0x33,
  SAVE_SOUND: 0x34,
  PUT_CONFIGURATION: 0x35,
  ACK: 0x80,
  INFO: 0x81,
  PONG: 0x82,
  LOG: 0x83,
  STATE: 0x90,
  EFFECT_LIST: 0x91,
  EFFECT_DESCRIPTION: 0x92,
  VALUES: 0x93,
  VALUES_CHANGED: 0x94,
  CHAIN: 0x95,
  SOUNDS: 0x96,
  CONFIGURATION: 0x97,
  LIMITS: 0x98,
  COSTS: 0x99,
  SETTINGS: 0x9a,
  TYPE_DESCRIPTION: 0x9b,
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
  [MsgType.GET_CHAIN]: [MsgType.CHAIN],
  [MsgType.GET_SOUNDS]: [MsgType.SOUNDS],
  [MsgType.GET_CONFIGURATION]: [MsgType.CONFIGURATION],
  [MsgType.GET_LIMITS]: [MsgType.LIMITS],
  [MsgType.GET_COSTS]: [MsgType.COSTS],
  [MsgType.GET_SETTINGS]: [MsgType.SETTINGS],
  [MsgType.DESCRIBE_TYPE]: [MsgType.TYPE_DESCRIPTION],
  [MsgType.SET_PARAMETER]: [MsgType.VALUES_CHANGED],
  [MsgType.SELECT_EFFECT]: [MsgType.STATE],
  [MsgType.SET_BYPASS]: [MsgType.STATE],
  [MsgType.SUBSCRIBE]: [MsgType.STATE],
  [MsgType.SELECT_SOUND]: [MsgType.STATE],
  [MsgType.SET_SETTING]: [MsgType.SETTINGS],
  [MsgType.PUT_SOUNDS]: [MsgType.ACK],
  [MsgType.SAVE_SOUND]: [MsgType.ACK],
  [MsgType.PUT_CONFIGURATION]: [MsgType.ACK],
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
  /** Version 15: what the request replaces changed since it was read (PUT_SOUNDS). */
  CHANGED: 8,
});

/** @type {Map<number, string>} */
const errorNames = new Map(Object.entries(ErrorCode).map(([k, v]) => [v, k]));

/** @param {number} code */
export function errorName(code) {
  return errorNames.get(code) ?? `error ${code}`;
}

/** STATE modes. Mode 1 (preset mode) existed before protocol version 6. */
export const Mode = Object.freeze({ PLAYING: 0, TUNER: 2, SETTINGS: 3 });
export const Platform = Object.freeze({ UNKNOWN: 0, STEREO: 1, AMP: 2 });
/** 0 none, 1 Daisy bootloader before v6, 2 v6.0, 3 v6.1 or later. */
export const Bootloader = Object.freeze({ NONE: 0, BEFORE_V6: 1, V6_0: 2, V6_1_OR_LATER: 3 });
export const LogLevel = Object.freeze({ ERROR: 0, WARNING: 1, INFO: 2, DEBUG: 3 });
export const Routing = Object.freeze({ PRIMITIVE: 0, SERIES: 1, PARALLEL: 2 });
export const ParamKind = Object.freeze({ VALUE: 0, ENUM: 1, TIME: 2, INTEGER: 3 });
/**
 * Bindings. From version 13 an effect's parameters are on a knob, the
 * expression pedal (control 0) or none, and a chain's controls on a knob or
 * none; ENCODER and BUTTON (an encoder's push, whose control is the encoder's
 * index) are for the pedal's settings only.
 */
export const Binding = Object.freeze({ NONE: 0, KNOB: 1, ENCODER: 2, BUTTON: 3, EXPRESSION: 4 });
export const MacroRole = Object.freeze({ NONE: 0, MIX: 1, DEPTH: 2, RATE: 3, FEEDBACK: 4, SUBDIVISION: 5 });
export const RecordTag = Object.freeze({ NODE: 1, PARAM: 2 });

/** STATE flags bits. */
export const StateFlag = Object.freeze({
  BYPASSED: 1 << 0,
  INVALID_SOUND: 1 << 1,
  METRONOME: 1 << 2,
  EXPRESSION_VOLUME: 1 << 3,
  EDITED: 1 << 4,
  /** Version 13: E2 is editing the selected row. */
  EDITING: 1 << 5,
  /** Version 15: the sound menu is open. */
  SOUND_MENU: 1 << 6,
});

/** EFFECT_LIST entry flags bits. */
export const EffectFlag = Object.freeze({ COMPOUND: 1 << 0, CHAIN: 1 << 1 });

/** Parameter record flags bits. */
export const ParamFlag = Object.freeze({
  DERIVED: 1 << 0,
  PRIMARY: 1 << 1,
  ENUM_WRAPS: 1 << 2,
  REVERSED: 1 << 3,
});

/** Chain record node kinds. */
export const ChainNodeKind = Object.freeze({ EFFECT: 0, SERIES: 1, PARALLEL: 2 });

/** Chain record control flags bits. */
export const ControlFlag = Object.freeze({
  PRIMARY: 1 << 0,
  ENUM_WRAPS: 1 << 1,
  REVERSED: 1 << 2,
  SCALED_DISPLAY: 1 << 3,
});

/** Knob curves in a chain record's control. */
export const KnobCurve = Object.freeze({ LINEAR: 0, LOG: 1, LOG_A: 2, REVERSE_LOG: 3, W: 4, SQUARED: 5, CUBED: 6 });

/** Chain record mapping kinds. */
export const MappingKind = Object.freeze({ LINEAR: 0, RECIPROCAL: 1 });

/** Sound flags bits. */
export const SoundFlag = Object.freeze({ USE_TEMPO: 1 << 0 });

/** CONFIGURATION sources. */
export const ConfigSource = Object.freeze({ BUILT_IN: 0, STORED: 1, BUILT_IN_FALLBACK: 2, PREVIOUS: 3 });

/** GET_COSTS tables. */
export const CostTable = Object.freeze({ EFFECT_TYPES: 0, CHAINS: 1 });

/** Effect index meaning "no effect" in STATE. */
export const NO_EFFECT = 255;
/** Parent of node 0, display row of a hidden parameter, control or mode toggle meaning "none". */
export const NONE_U8 = 255;
/** A chain control's display row meaning "the row after the highest in use" (the document's auto row). */
export const NEXT_FREE_ROW = 254;
/** A cost that was not measured. */
export const NOT_MEASURED = 65535;
/** A buffer pool limit meaning "no pool, limited only by the heap". */
export const NO_POOL = 255;
/** Longest effect type key. */
export const MAX_KEY_LENGTH = 15;
/** Longest sound or configuration name. */
export const MAX_NAME_LENGTH = 23;
/** Most sounds in a list or a configuration. */
export const MAX_SOUNDS = 64;
/** Most values in a sound. */
export const MAX_SOUND_VALUES = 64;
/** Most chains in a configuration. */
export const MAX_CHAINS = 48;
/** Format of the sound list record this app knows. */
export const SOUND_LIST_FORMAT = 1;
/** Format of the configuration record this app knows. */
export const CONFIGURATION_FORMAT = 1;
/** Chain record formats this app knows: 1, and 2 with starting values. */
export const CHAIN_FORMATS = Object.freeze([1, 2]);

/**
 * @typedef {object} Features
 * @property {number} version The pedal's protocol version
 * @property {boolean} supported The app works with the pedal: its version is
 *   OLDEST_PROTOCOL_VERSION or later, and it does not need a newer app
 * @property {boolean} older The pedal's version is older than the oldest the app works with
 * @property {boolean} newer The pedal's version is newer than the app's: the app
 *   works with it, without the features added since
 * @property {boolean} appTooOld INFO's oldest app version is newer than the app's
 * @property {number} oldestAppVersion INFO's oldest app version (or its default)
 */

/**
 * What the app can do with a pedal of the given protocol version. Any pedal
 * can still be identified (HELLO always gets INFO) and updated.
 * @param {number} version The pedal's protocol version, from INFO
 * @param {number | null} [oldestAppVersion] INFO's oldest app version; absent: 17
 * @returns {Features}
 */
export function featuresFor(version, oldestAppVersion) {
  const oldest = oldestAppVersion ?? DEFAULT_OLDEST_APP_VERSION;
  const older = version < OLDEST_PROTOCOL_VERSION;
  const appTooOld = oldest > APP_PROTOCOL_VERSION;
  return {
    version,
    supported: !older && !appTooOld,
    older,
    newer: version > APP_PROTOCOL_VERSION,
    appTooOld,
    oldestAppVersion: oldest,
  };
}

/**
 * Whether a feature from FEATURE_VERSIONS is on for the pedal: only for a
 * supported pedal of the version that added it or later.
 * @param {Features | null | undefined} features
 * @param {string} name A key of FEATURE_VERSIONS
 */
export function hasFeature(features, name) {
  const since = FEATURE_VERSIONS[name];
  if (since === undefined) throw new Error(`unknown feature ${name}`);
  return !!features?.supported && features.version >= since;
}
