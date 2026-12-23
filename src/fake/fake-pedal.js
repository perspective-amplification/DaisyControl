// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { knobLabel } from '../model/panel.js';
import { DecodeError, utf8Length } from '../link/bytes.js';
import { FrameReader, MAX_PAYLOAD, encodeFrame } from '../link/frame.js';
import {
  decodeRequest, encodeDescriptionRecord, encodePedalMessage, isKnownRequestType,
} from '../link/messages.js';
import {
  APP_PROTOCOL_VERSION, Binding, Bootloader, ChainNodeKind, ConfigSource, ControlFlag, CostTable, ErrorCode, FunctionBit,
  LogLevel, MAX_KEY_LENGTH, MAX_SOUNDS, MAX_SOUND_VALUES, MappingKind, Mode, MsgType, NEXT_FREE_ROW, NONE_U8, NO_EFFECT,
  ParamFlag, ParamKind, PedalFunction, Platform, RecordTag, Routing, StateFlag,
} from '../link/protocol.js';
import {
  decodeCabIr,
  decodeConfiguration, decodeSoundList, encodeChainRecord, encodeConfiguration, encodeSoundList, soundProblems,
} from '../link/records.js';
import {
  DEMO_CHAIN_OVERHEAD, DEMO_CONFIGURATION, DEMO_AMP_LEVELS, DEMO_LIMITS, DEMO_PANEL, DEMO_TYPES, demoSettings,
} from './fake-effects.js';

/** @typedef {import('./fake-effects.js').FakeEffectType} FakeEffectType */
/** @typedef {import('./fake-effects.js').FakeParam} FakeParam */
/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */
/** @typedef {import('../link/messages.js').DescriptionRecord} DescriptionRecord */
/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('../link/records.js').ChainControl} ChainControl */
/** @typedef {import('../link/records.js').Configuration} Configuration */
/** @typedef {import('../link/records.js').ConfigEntry} ConfigEntry */
/** @typedef {import('../link/records.js').Sound} Sound */

/**
 * A pedal that lives in memory, implementing the pedal side of the protocol
 * document (version 12) over a transport (normally the pedal end of
 * createMemoryPair). It is used by the tests and by the app's demo mode. It
 * follows the document, not the DaisyFX firmware; where the document leaves
 * something open, the choice made here is noted in a comment.
 */

/** A request the pedal refuses with ERROR. */
class Refusal extends Error {
  /** @param {number} code */
  constructor(code) {
    super(`refused with code ${code}`);
    this.code = code;
  }
}

/** @param {number} code */
function refuse(code) {
  return new Refusal(code);
}

/** @param {number} node @param {number} id */
const keyOf = (node, id) => `${node}:${id}`;

/** Cab impulse response slots, and the longest in samples (version 23). */
const CAB_IR_SLOTS = 8;
const CAB_IR_MAX_SAMPLES = 2048;
/** IDs from this one up are a block's settings: internal, never described. */
const FIRST_BLOCK_SETTING = 128;

/**
 * Clamps a value to a parameter's range and rounds enum and integer values,
 * then rounds to single precision as the pedal stores it.
 * @param {FakeParam} p @param {number} v
 */
function applyRange(p, v) {
  let x = Math.min(Math.max(v, p.min), p.max);
  if (p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) x = Math.round(x);
  return Math.fround(x);
}

/**
 * Whether a value fits a parameter as stored, without clamping.
 * @param {FakeParam} p @param {number} v
 */
function fits(p, v) {
  if (!Number.isFinite(v) || v < Math.fround(p.min) || v > Math.fround(p.max)) return false;
  return !((p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) && !Number.isInteger(v));
}

/**
 * The label the pedal's display puts before a knob-bound name ("K1 "), as
 * DaisyFX does; encoder-bound names carry none.
 * @param {number} binding @param {number} control
 */
function controlLabel(binding, control) {
  return binding === Binding.KNOB && control !== NONE_U8 ? `${knobLabel(control)} ` : '';
}

/**
 * A chain control as a parameter of node 0. The display name is the fake's
 * choice: the knob's label (K1) and its name.
 * @param {ChainControl} c @param {number} displayRow
 * @returns {FakeParam}
 */
function controlParam(c, displayRow) {
  let flags = 0;
  if (c.flags & ControlFlag.PRIMARY) flags |= ParamFlag.PRIMARY;
  if (c.flags & ControlFlag.ENUM_WRAPS) flags |= ParamFlag.ENUM_WRAPS;
  if (c.flags & ControlFlag.REVERSED) flags |= ParamFlag.REVERSED;
  return {
    id: c.id, name: c.name, displayName: `${controlLabel(c.binding, c.control)}${c.name}`, kind: c.kind,
    min: c.min, max: c.max, defaultValue: c.defaultValue, step: c.step, flags, displayRow,
    binding: c.binding, control: c.control, macroRole: c.macroRole,
    options: c.kind === ParamKind.ENUM ? c.options.map((o) => o.label || o.display) : undefined,
    modeToggle: c.kind === ParamKind.TIME ? c.modeToggle : undefined,
  };
}

/**
 * Refuses a chain whose blocks break the chain record's rules (version 20):
 * a split has two sides and no split inside them, and only a split's side
 * may be an empty series block.
 * @param {ChainRecord['nodes']} nodes
 */
function checkTree(nodes) {
  /** @type {boolean[]} */
  const inSplit = [];
  nodes.forEach((n, i) => {
    if (i === 0 ? n.parent !== NONE_U8 : n.parent >= i || nodes[n.parent].kind === ChainNodeKind.EFFECT) throw new Error(`node ${i}: its parent is not an earlier block`);
    const side = i > 0 && nodes[n.parent].kind === ChainNodeKind.SPLIT;
    inSplit.push(i > 0 && (side || inSplit[n.parent]));
    const children = nodes.filter((x, k) => k > 0 && x.parent === i).length;
    if (n.kind === ChainNodeKind.EFFECT) return;
    if (n.kind === ChainNodeKind.SPLIT) {
      if (inSplit[i]) throw new Error(`node ${i}: a split inside a split`);
      if (children !== 2) throw new Error(`node ${i}: a split with ${children} sides`);
    } else if (!children && !(side && n.kind === ChainNodeKind.SERIES)) throw new Error(`node ${i}: an empty block`);
  });
}

/**
 * @typedef {object} InstanceNode
 * @property {number} node
 * @property {number} parent
 * @property {number} routing
 * @property {number} schemaVersion
 * @property {string} key
 * @property {string} name
 * @property {FakeParam[]} params
 */

/** One entry of the effect list (a single effect or a chain), with its current values. */
export class EffectInstance {
  /**
   * @param {Readonly<Record<string, FakeEffectType>>} types
   * @param {ConfigEntry} entry
   * @throws {Error} If it uses an effect type the pedal does not have
   */
  constructor(types, entry) {
    this.key = entry.key;
    /** @type {ChainRecord | null} */
    this.chain = entry.kind === 'chain' ? entry.chain : null;
    /** @type {InstanceNode[]} */
    this.nodes = [];
    /** (node, id) of parameters the chain sets. @type {Set<string>} */
    this.derived = new Set();
    /** @type {Map<string, number>} */
    this.defaults = new Map();

    if (!this.chain) {
      const type = types[entry.key];
      if (!type) throw new Error(`unknown effect type ${entry.key}`);
      this.name = type.name;
      this.schemaVersion = type.schemaVersion;
      this.nodes.push({
        node: 0, parent: NONE_U8, routing: Routing.PRIMITIVE, schemaVersion: type.schemaVersion,
        key: type.key, name: type.name, params: type.params,
      });
    } else {
      const c = this.chain;
      this.name = c.name;
      this.schemaVersion = c.schemaVersion;
      checkTree(c.nodes);
      const usedRows = c.controls.map((x) => x.displayRow).filter((r) => r < NEXT_FREE_ROW);
      let nextRow = usedRows.length ? Math.max(...usedRows) + 1 : 0;
      c.nodes.forEach((n, i) => {
        if (i === 0) {
          if (n.kind === ChainNodeKind.EFFECT) throw new Error('node 0 of a chain must be a block');
          // The row after the highest in use, or hidden once that reaches the
          // row limit (version 17; before it, the display rows).
          const auto = () => (nextRow < DEMO_PANEL.rowLimit ? nextRow++ : NONE_U8);
          const params = c.controls.map((ctl) => controlParam(ctl, ctl.displayRow === NEXT_FREE_ROW ? auto() : ctl.displayRow));
          this.nodes.push({
            node: 0, parent: NONE_U8, routing: n.kind, schemaVersion: c.schemaVersion, key: c.key, name: c.name, params,
          });
        } else if (n.kind === ChainNodeKind.EFFECT) {
          const type = types[n.key ?? ''];
          if (!type) throw new Error(`unknown effect type ${n.key}`);
          this.nodes.push({
            node: i, parent: n.parent, routing: Routing.PRIMITIVE, schemaVersion: type.schemaVersion,
            key: type.key, name: type.name, params: type.params,
          });
        } else {
          // Choice: the protocol document does not say what key and name a
          // block node reports; the fake uses made-up ones.
          const [key, name] = n.kind === ChainNodeKind.SPLIT ? ['demo_split', 'Split']
            : n.kind === ChainNodeKind.PARALLEL ? ['demo_parallel', 'Parallel block'] : ['demo_series', 'Series block'];
          this.nodes.push({
            node: i, parent: n.parent, routing: n.kind, schemaVersion: 1,
            key, name, params: [],
          });
        }
      });
      for (const f of c.fixed) if (f.node > 0 && f.id < FIRST_BLOCK_SETTING) this.derived.add(keyOf(f.node, f.id));
      for (const m of c.mappings) this.derived.add(keyOf(m.node, m.id));
    }

    /** Parameters in description order. @type {{ node: number, param: FakeParam }[]} */
    this.params = [];
    for (const n of this.nodes) for (const param of n.params) this.params.push({ node: n.node, param });
    for (const { node, param } of this.params) this.defaults.set(keyOf(node, param.id), Math.fround(param.defaultValue));
    // Starting values (chain record format 2) become the parameters' defaults.
    // Choice: the fake does not check them as the firmware does.
    for (const s of this.chain?.starts ?? []) {
      const p = this.param(s.node, s.id);
      if (p) this.defaults.set(keyOf(s.node, s.id), applyRange(p, s.value));
    }
    /** @type {Map<string, number>} */
    this.values = new Map();
    this.resetToDefaults();
  }

  get isChain() {
    return this.chain !== null;
  }

  /** Every parameter to its default, then the chain's fixed values and mappings. */
  resetToDefaults() {
    this.values = new Map(this.defaults);
    for (const f of this.chain?.fixed ?? []) if (this.param(f.node, f.id)) this.set(f.node, f.id, f.value);
    this.update();
  }

  /** Applies the chain's mappings, in order, as the chain's Update() does. */
  update() {
    for (const m of this.chain?.mappings ?? []) {
      if (m.conditionControl !== NONE_U8 && this.get(0, m.conditionControl) !== m.conditionOption) continue;
      if (!this.param(m.node, m.id)) continue; // a block setting
      const v = this.get(0, m.control);
      if (m.kind === MappingKind.RECIPROCAL) {
        if (v === 0) continue;
        this.set(m.node, m.id, m.offset + m.scale / v);
      } else {
        this.set(m.node, m.id, m.offset + m.scale * v);
      }
    }
  }

  /** @param {number} node @param {number} id */
  param(node, id) {
    return this.params.find((p) => p.node === node && p.param.id === id)?.param;
  }

  /** @param {number} node @param {number} id */
  isDerived(node, id) {
    return this.derived.has(keyOf(node, id));
  }

  /** @param {number} node @param {number} id */
  get(node, id) {
    return /** @type {number} */ (this.values.get(keyOf(node, id)));
  }

  /** @param {number} node @param {number} id */
  defaultOf(node, id) {
    return /** @type {number} */ (this.defaults.get(keyOf(node, id)));
  }

  /**
   * Sets a parameter, clamped and rounded. Does not apply mappings.
   * @param {number} node @param {number} id @param {number} value
   * @returns {number} The value applied
   */
  set(node, id, value) {
    const p = this.param(node, id);
    if (!p) throw new Error(`no parameter ${node}:${id}`);
    const applied = applyRange(p, value);
    this.values.set(keyOf(node, id), applied);
    return applied;
  }

  /** @returns {DescriptionRecord[]} */
  descriptionRecords() {
    /** @type {DescriptionRecord[]} */
    const records = [];
    for (const n of this.nodes) {
      records.push({
        tag: RecordTag.NODE, node: n.node, parent: n.parent, routing: n.routing,
        schemaVersion: n.schemaVersion, key: n.key, name: n.name,
      });
      for (const p of n.params) {
        records.push({
          tag: RecordTag.PARAM,
          node: n.node,
          id: p.id,
          kind: p.kind,
          flags: (p.flags ?? 0) | (this.isDerived(n.node, p.id) ? ParamFlag.DERIVED : 0),
          displayRow: p.displayRow ?? NONE_U8,
          binding: p.binding ?? Binding.NONE,
          control: p.control ?? NONE_U8,
          macroRole: p.macroRole ?? 0,
          min: p.min, max: p.max, defaultValue: this.defaultOf(n.node, p.id),
          value: this.get(n.node, p.id),
          step: p.step,
          name: p.name,
          displayName: p.displayName,
          options: p.options,
          modeToggle: p.modeToggle ?? NONE_U8,
        });
      }
    }
    return records;
  }

  /** @returns {ValueEntry[]} */
  valueEntries() {
    return this.params.map(({ node, param }) => ({ node, id: param.id, value: this.get(node, param.id) }));
  }

  snapshot() {
    return new Map(this.values);
  }

  /**
   * What a sound saved now holds: every parameter of node 0, then the
   * editable inner parameters that differ from their defaults, while there is
   * room.
   * @returns {ValueEntry[]}
   */
  capture() {
    const all = this.valueEntries();
    const own = all.filter((e) => e.node === 0);
    const inner = all.filter((e) => e.node > 0 && !this.isDerived(e.node, e.id) && e.value !== this.defaultOf(e.node, e.id));
    return [...own, ...inner].slice(0, MAX_SOUND_VALUES);
  }

  /**
   * Why a sound's values do not fit this effect; empty if they do.
   * @param {Sound} sound
   * @returns {string[]}
   */
  soundProblems(sound) {
    const problems = [];
    const seen = new Set();
    for (const v of sound.values) {
      const p = this.param(v.node, v.id);
      const k = keyOf(v.node, v.id);
      if (!p) problems.push(`no parameter ${k}`);
      else if (this.isDerived(v.node, v.id)) problems.push(`${k} is derived`);
      else if (!fits(p, v.value)) problems.push(`${k}: ${v.value} does not fit`);
      if (seen.has(k)) problems.push(`${k} repeated`);
      seen.add(k);
    }
    return problems;
  }

  /** The effect types it uses, once per use. */
  typeKeys() {
    return this.isChain ? this.nodes.filter((n) => n.routing === Routing.PRIMITIVE).map((n) => n.key) : [this.key];
  }

  /** Whether each effect, in typeKeys()'s order, runs one channel inside a split. @returns {boolean[]} */
  monoFlags() {
    /** @type {boolean[]} */
    const inSplit = [];
    for (const n of this.nodes) inSplit.push(n.parent !== NONE_U8 && (inSplit[n.parent] || this.nodes[n.parent].routing === Routing.SPLIT));
    return this.nodes.flatMap((n, i) => (n.routing === Routing.PRIMITIVE ? [inSplit[i]] : []));
  }
}

/**
 * @typedef {object} FakePedalOptions
 * @property {number} [protocolVersion] Reported in INFO; default the app's version
 * @property {number | null} [oldestAppVersion] The oldest app version INFO reports; default its own protocol version, null for none
 * @property {Uint8Array} [futureTail] Bytes added to the end of every message the fake sends but LOG and PONG, as a later firmware's new fields would be
 * @property {number} [platform] Default stereo
 * @property {number} [bootloader] Default v6.1 or later
 * @property {string} [firmwareName] Default 'FakePedal'
 * @property {string} [firmwareVersion] Default 'v0.0.0-fake'
 * @property {import('../model/panel.js').Panel} [panel] In INFO; default DaisyFX's (6 knobs, 2 encoders, 4 footswitches, 8 rows shown of a row limit of 32, roles on K1 to K5); a panel without a row limit gets 32
 * @property {Readonly<Record<string, FakeEffectType>>} [types] Primitive effect types
 * @property {Configuration} [configuration] The built-in configuration
 * @property {Sound[]} [sounds] A stored sound list; default none, so the configuration's sounds are used
 * @property {number} [maxItemsPerPage] Cap on entries per paged message, to test paging
 * @property {number} [maxBytesPerPage] Cap on record bytes per byte page, to test paging
 * @property {number} [logBufferSize] Log messages kept while not connected; default 16
 * @property {boolean} [expressionPedalIn] Whether an expression pedal is plugged in; default not
 * @property {number} [bootloaderDelayMs] Time from ACK to disconnect; default 10
 * @property {number} [restartDelayMs] Time from PUT_CONFIGURATION's or RESTORE_DEFAULTS's ACK to restarting; default 10
 * @property {() => number} [listVersionStart] Where the sound list version starts at each start-up; default a random value, as the firmware's (protocol version 16)
 * @property {() => number} [now] Clock in milliseconds
 */

export class FakePedal {
  /**
   * @param {import('../transport/memory.js').MemoryTransport} transport The pedal end
   * @param {FakePedalOptions} [options]
   */
  constructor(transport, options = {}) {
    this.protocolVersion = options.protocolVersion ?? APP_PROTOCOL_VERSION;
    this.oldestAppVersion = options.oldestAppVersion === undefined ? this.protocolVersion : options.oldestAppVersion;
    this.futureTail = options.futureTail ?? new Uint8Array(0);
    this.platform = options.platform ?? Platform.STEREO;
    this.bootloader = options.bootloader ?? Bootloader.V6_1_OR_LATER;
    this.firmwareName = options.firmwareName ?? 'FakePedal';
    this.firmwareVersion = options.firmwareVersion ?? 'v0.0.0-fake';
    this.panel = options.panel ? { rowLimit: DEMO_PANEL.rowLimit, ...options.panel } : { ...DEMO_PANEL, roleKnobs: [...DEMO_PANEL.roleKnobs] };
    this.types = options.types ?? DEMO_TYPES;
    this.builtIn = options.configuration ?? DEMO_CONFIGURATION;
    this.maxItemsPerPage = Math.min(255, options.maxItemsPerPage ?? 255);
    this.maxBytesPerPage = options.maxBytesPerPage ?? Infinity;
    this.logBufferSize = options.logBufferSize ?? 16;
    this.bootloaderDelayMs = options.bootloaderDelayMs ?? 10;
    this.restartDelayMs = options.restartDelayMs ?? 10;
    this.now = options.now ?? (() => Date.now());
    this.startTime = this.now();
    this.maxPayload = MAX_PAYLOAD;

    this.connected = false;
    this.inBootloader = false;
    this.restartPending = false;
    this.logLevel = LogLevel.INFO;
    /** @type {{ level: number, time: number, dropped: number, text: string }[]} */
    this.logBuffer = [];
    this.dropped = 0;

    /** Stored configuration records: the newest and the one before. */
    this.stored = { current: /** @type {Uint8Array | null} */ (null), previous: /** @type {Uint8Array | null} */ (null) };
    /** The stored sound list, or null for none. @type {Sound[] | null} */
    this.storedSounds = options.sounds ? structuredClone(options.sounds) : null;
    this.listVersionStart = options.listVersionStart ?? (() => Math.floor(Math.random() * 0x10000));
    this.listVersion = this.listVersionStart() & 0xffff;

    this.settings = demoSettings(this.platform === Platform.AMP);
    /** @type {Map<number, number>} */
    this.settingValues = new Map(this.settings.map((s) => [s.id, Math.fround(s.defaultValue)]));
    this.settingsChangedOnPedal = false;
    /**
     * The settings menu (version 19): the row E1 has selected, the row at the
     * top of the view, whether E2 is editing (or, on the expression pedal's
     * row, it is being swept), and knobs waiting to be picked up.
     */
    this.menu = { row: 0, first: 0, editing: false, armed: /** @type {Set<number>} */ (new Set()) };
    this.lastSoundIndex = 0;
    /** Cab impulse responses by slot (version 23), kept by both builds. @type {(import('../link/records.js').CabIr | null)[]} */
    this.cabIrs = Array(CAB_IR_SLOTS).fill(null);
    /** The slot the PUT_CAB_IR in progress is for. */
    this.cabIrSlot = 0;

    this.mode = Mode.PLAYING;
    this.bypassed = false;
    this.metronome = false;
    /** The display row E1 has selected, while playing (version 13). */
    this.selectedRow = 0;
    /** The row at the top of the display's view (version 17). */
    this.firstRow = 0;
    /** Whether E2 is editing the selected row. */
    this.editing = false;
    /** Knob indices waiting to be picked up. @type {Set<number>} */
    this.armed = new Set();
    this.expressionVolume = false;
    /** Whether an expression pedal is plugged in (version 21). */
    this.expressionPedalIn = options.expressionPedalIn ?? false;
    /** What the tuner hears: a reading without its reference, or null for no note. @type {{ note: number, octave: number, cents: number, frequency: number } | null} */
    this.tunerNote = null;
    /** The TUNER message sent last since the tuner opened, and when. @type {{ key: string, time: number } | null} */
    this.lastTuner = null;
    this.soundMenuOpen = false;

    this.subscribed = false;
    /** @type {ReturnType<FakePedal['stateFields']> | null} */
    this.lastState = null;
    /** @type {Map<string, number> | null} */
    this.lastValues = null;
    this.lastValuesEffect = NO_EFFECT;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.ticker = null;
    /** Uploads in progress, by message type. @type {Map<number, { total: number, bytes: number[] }>} */
    this.uploads = new Map();

    /**
     * Faults to inject, for tests: drop the next n replies, corrupt the next
     * reply, fail flash writes, or fail to build the next stored configuration
     * at startup (as if it ran out of heap).
     */
    this.faults = { dropReplies: 0, corruptNextReply: false, storageFails: false, nextBuildFails: false };
    /** Every message sent, decoded, for tests to inspect. @type {(Message & { seq: number })[]} */
    this.sent = [];

    this.start();
    /** @type {import('../transport/memory.js').MemoryTransport} */
    this.transport = transport;
    this.reader = new FrameReader();
    this.attach(transport);
  }

  /**
   * Restarts as the other build, as after a firmware update that switched it
   * (DaisyFX docs/firmware-update.md, "Switching builds"): the stored sounds
   * and configuration are kept, and the settings by ID; a setting the new
   * build has and the old did not starts from its default. (A real stereo
   * build keeps the cab settings stored until it next writes; this one drops
   * them at once.)
   * @param {number} platform
   */
  setPlatform(platform) {
    if (platform === this.platform) return;
    this.platform = platform;
    this.settings = demoSettings(platform === Platform.AMP);
    const old = this.settingValues;
    this.settingValues = new Map(this.settings.map((s) => [s.id, old.get(s.id) ?? Math.fround(s.defaultValue)]));
  }

  /**
   * Connects the pedal to a transport, as after it restarts and its port comes
   * back.
   * @param {import('../transport/memory.js').MemoryTransport} transport The pedal end
   */
  attach(transport) {
    this.transport = transport;
    this.reader = new FrameReader();
    this.connected = false;
    transport.onData = (chunk) => this.receive(chunk);
    transport.onClose = () => this.goneAway();
  }

  // ------------------------------------------------------------ startup

  /**
   * Builds the effect list as the pedal does at startup: the newest stored
   * configuration, else the one stored before it, else the built-in one; then
   * the sound list, and the sound to start on.
   */
  start() {
    /** @type {{ cfg: Configuration, source: number }[]} */
    const candidates = [];
    if (this.stored.current) candidates.push({ cfg: decodeConfiguration(this.stored.current), source: ConfigSource.STORED });
    if (this.stored.previous) candidates.push({ cfg: decodeConfiguration(this.stored.previous), source: ConfigSource.PREVIOUS });
    let fail = this.faults.nextBuildFails;
    this.faults.nextBuildFails = false;
    /** @type {EffectInstance[] | null} */
    let built = null;
    for (const c of candidates) {
      if (fail) {
        fail = false;
        this.log(LogLevel.ERROR, `Configuration "${c.cfg.name}" could not be built in full; trying the one before.`);
        continue;
      }
      built = this.buildAll(c.cfg);
      if (built) {
        this.configuration = c.cfg;
        this.configSource = c.source;
        break;
      }
    }
    if (!built) {
      this.configuration = this.builtIn;
      this.configSource = candidates.length ? ConfigSource.BUILT_IN_FALLBACK : ConfigSource.BUILT_IN;
      built = /** @type {EffectInstance[]} */ (this.buildAll(this.builtIn));
    }
    this.instances = built;
    this.effectKeys = built.map((i) => i.key);

    // Version 22: the configuration's own sounds are not stored until they change
    this.sounds = this.storedSounds ?? structuredClone(this.configuration.sounds.slice(0, MAX_SOUNDS));
    this.sounds.forEach((s, i) => {
      if (this.soundEffect(s) < 0) this.log(LogLevel.WARNING, `Sound ${i + 1} (${s.chain}): invalid`);
    });
    const startOnLast = this.settingValues.get(7) === 1;
    this.soundIndex = NO_EFFECT;
    this.effectIndex = NO_EFFECT;
    /** Values of the current sound as applied, to tell when they are edited. @type {Map<string, number> | null} */
    this.appliedValues = null;
    this.selectSound(startOnLast && this.lastSoundIndex < this.sounds.length ? this.lastSoundIndex : 0);
  }

  /** @param {Configuration} cfg @returns {EffectInstance[] | null} */
  buildAll(cfg) {
    try {
      return cfg.chains.map((e) => new EffectInstance(this.types, e));
    } catch (err) {
      this.log(LogLevel.ERROR, `Configuration "${cfg.name}": ${/** @type {Error} */ (err).message}`);
      return null;
    }
  }

  /** Restarts the pedal: the port goes away and the configuration is built again. */
  restart() {
    this.transport.disconnect();
    this.goneAway();
    this.boot();
  }

  /**
   * Starts the firmware, as after a restart or after leaving update mode with
   * new firmware written (the demo's simulated update).
   */
  boot() {
    this.inBootloader = false;
    this.restartPending = false;
    this.mode = Mode.PLAYING;
    this.soundMenuOpen = false;
    this.bypassed = false;
    this.logLevel = LogLevel.INFO;
    this.uploads.clear();
    // Version 16: the list version starts somewhere new, so one read before
    // the restart says nothing about the list after it.
    this.listVersion = this.listVersionStart() & 0xffff;
    this.startTime = this.now();
    this.start();
  }

  // ------------------------------------------------------------ link

  /** @param {Uint8Array} chunk */
  receive(chunk) {
    if (this.inBootloader) return;
    for (const ev of this.reader.push(chunk)) {
      if (ev.kind === 'error') {
        // Errors for unreadable frames are sent only while connected.
        if (this.connected) {
          const code = ev.reason === 'tooLong' ? ErrorCode.TOO_LONG : ErrorCode.BAD_FRAME;
          this.send(MsgType.ERROR, 0, { code, requestType: 0 });
        }
        continue;
      }
      this.handleFrame(ev.frame);
    }
  }

  /** @param {import('../link/frame.js').Frame} frame */
  handleFrame({ type, seq, payload }) {
    this.connected = true;
    if (!isKnownRequestType(type)) {
      this.reply(seq, MsgType.ERROR, { code: ErrorCode.UNKNOWN_TYPE, requestType: type });
      return;
    }
    let req;
    try {
      req = decodeRequest(type, payload);
    } catch (err) {
      if (!(err instanceof DecodeError)) throw err;
      this.reply(seq, MsgType.ERROR, { code: ErrorCode.BAD_PAYLOAD, requestType: type });
      return;
    }
    try {
      this.dispatch(req, seq);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      this.reply(seq, MsgType.ERROR, { code: err.code, requestType: type });
    }
  }

  /**
   * Sends a reply, unless a fault says to drop it.
   * @param {number} seq @param {number} type @param {Record<string, any>} fields
   */
  reply(seq, type, fields) {
    if (this.faults.dropReplies > 0) {
      this.faults.dropReplies--;
      return;
    }
    this.send(type, seq, fields);
  }

  /** @param {number} type @param {number} seq @param {Record<string, any>} fields */
  send(type, seq, fields) {
    this.sendRaw(type, seq, encodePedalMessage({ type, ...fields }), fields);
  }

  /**
   * Sends a message of a type the app may not know, as a later firmware's new
   * notification would be, with the future tail too (DaisyFX v1.0.0's rules).
   * @param {number} type A pedal message type, 0x80-0xFE
   * @param {Uint8Array} payload
   */
  sendUnknown(type, payload) {
    this.sendRaw(type, 0, payload, { payload });
  }

  /** @param {number} type @param {number} seq @param {Uint8Array} body @param {Record<string, any>} fields */
  sendRaw(type, seq, body, fields) {
    // LOG's text and PONG's data run to the end, so they never gain fields
    const grows = this.futureTail.length && type !== MsgType.LOG && type !== MsgType.PONG;
    const payload = grows ? Uint8Array.of(...body, ...this.futureTail) : body;
    if (!this.transport.isOpen || !this.transport.peerOpen) {
      // Nothing is reading: the pedal treats the app as gone.
      this.goneAway();
      return;
    }
    this.sent.push({ type, seq, ...fields });
    const bytes = encodeFrame({ type, seq, payload }, this.maxPayload);
    if (this.faults.corruptNextReply && seq !== 0) {
      this.faults.corruptNextReply = false;
      // Byte 1 is the type (byte 0 is the COBS code); changing it breaks the CRC.
      bytes[1] = bytes[1] ^ 0x01 || 0x02;
    }
    this.transport.write(bytes).catch(() => this.goneAway());
  }

  /** The app has gone: stop notifications, buffer logs again, back to the info log level. */
  goneAway() {
    this.connected = false;
    this.subscribed = false;
    this.logLevel = LogLevel.INFO;
  }

  // ------------------------------------------------------------ logs

  /**
   * Logs a message: sent now if connected, otherwise buffered until HELLO.
   * @param {number} level 0 error to 3 debug
   * @param {string} text
   */
  log(level, text) {
    if (level > this.logLevel) return;
    const time = (this.now() - this.startTime) >>> 0;
    if (this.connected && this.transport?.isOpen && this.transport.peerOpen) {
      this.send(MsgType.LOG, 0, { level, time, dropped: this.dropped, text });
      this.dropped = 0;
    } else if (this.logBuffer.length < this.logBufferSize) {
      this.logBuffer.push({ level, time, dropped: this.dropped, text });
      this.dropped = 0;
    } else {
      this.dropped = Math.min(0xffff, this.dropped + 1);
    }
  }

  flushLogs() {
    const buffered = this.logBuffer;
    this.logBuffer = [];
    for (const entry of buffered) this.send(MsgType.LOG, 0, entry);
  }

  // ------------------------------------------------------------ sounds and state

  current() {
    return this.effectIndex === NO_EFFECT ? null : this.instances[this.effectIndex] ?? null;
  }

  /**
   * The effect a sound plays, or -1 if it is invalid: its chain is not built,
   * its values were saved with another schema version (a sound with no
   * values fits any), or, from version 15, its values do not fit the chain
   * (as a configuration can store).
   * @param {Sound} sound
   */
  soundEffect(sound) {
    const index = this.effectKeys.indexOf(sound.chain);
    if (index < 0) return -1;
    if (sound.values.length && sound.schemaVersion !== this.instances[index].schemaVersion) return -1;
    if (this.instances[index].soundProblems(sound).length) return -1;
    return index;
  }

  /**
   * Selects a sound, as the footswitches do: its chain, then every parameter
   * to its default and the sound's values.
   * @param {number} index
   */
  selectSound(index) {
    this.soundIndex = index;
    this.lastSoundIndex = index;
    const sound = this.sounds[index];
    const effect = this.soundEffect(sound);
    if (effect < 0) {
      this.appliedValues = null;
      this.switchEffect(NO_EFFECT);
      return;
    }
    const inst = this.instances[effect];
    inst.resetToDefaults();
    for (const v of sound.values) {
      if (inst.param(v.node, v.id) && !inst.isDerived(v.node, v.id)) inst.set(v.node, v.id, v.value);
      else this.log(LogLevel.WARNING, `Sound ${index + 1}: no editable parameter ${v.node}:${v.id}.`);
    }
    inst.update();
    this.appliedValues = inst.snapshot();
    // Selecting a sound re-arms every knob with a parameter, and the
    // selection goes to the first row; editing ends.
    this.armed = new Set(this.knobParams(inst).map((p) => p.control));
    this.selectedRow = this.rows(inst)[0] ?? NONE_U8;
    this.firstRow = 0;
    this.scrollToSelected();
    this.editing = false;
    if (effect === this.effectIndex) return; // same chain: VALUES_CHANGED follows from tick()
    this.switchEffect(effect);
  }

  /** Whether the values differ from the saved sound (the pedal shows `*`). */
  edited() {
    const inst = this.current();
    if (!inst || !this.appliedValues) return false;
    for (const [k, v] of inst.values) if (this.appliedValues.get(k) !== v) return true;
    return false;
  }

  stateFields() {
    let flags = 0;
    if (this.bypassed) flags |= StateFlag.BYPASSED;
    if (this.effectIndex === NO_EFFECT) flags |= StateFlag.INVALID_SOUND;
    if (this.metronome) flags |= StateFlag.METRONOME;
    if (this.expressionVolume) flags |= StateFlag.EXPRESSION_VOLUME;
    if (this.edited()) flags |= StateFlag.EDITED;
    if (this.editing && this.selectionShown()) flags |= StateFlag.EDITING;
    if (this.soundMenuOpen) flags |= StateFlag.SOUND_MENU;
    const menu = this.mode === Mode.SETTINGS ? this.menu : null; // version 19
    if (menu?.editing) flags |= StateFlag.EDITING;
    return {
      mode: this.mode, effectIndex: this.effectIndex, soundIndex: this.soundIndex, flags, soundCount: this.sounds.length,
      selectedRow: menu ? menu.row : this.selectionShown() ? this.selectedRow : NONE_U8,
      pickup: [...(menu ?? this).armed].reduce((bits, k) => bits | (1 << k), 0),
      // Kept in the tuner; 0 with no current effect.
      firstRow: menu ? menu.first : this.current() ? this.firstRow : 0,
      functions: (this.makesClick() ? FunctionBit.CLICK : 0) | (this.expressionPedalIn ? FunctionBit.PEDAL_IN : 0)
        | (this.usesExpressionPedal() ? FunctionBit.PEDAL_USED : 0),
    };
  }

  /**
   * Whether the current sound clicks: it has a time whose tempo mode is on, as
   * a delay's, or it is a chain with a tempo control and no such effect.
   */
  makesClick() {
    const inst = this.current();
    if (!inst) return false;
    const hasToggle = (/** @type {{ kind: number, modeToggle?: number }} */ p) => p.kind === ParamKind.TIME
      && (p.modeToggle ?? NONE_U8) !== NONE_U8;
    if (inst.chain && inst.chain.tempoControl !== NONE_U8
      && !inst.nodes.slice(1).some((node) => node.params.some(hasToggle))) return true;
    return inst.nodes.some((node, i) => node.params.some((p) => hasToggle(p)
      && inst.get(i, /** @type {number} */ (p.modeToggle)) === 1));
  }

  usesExpressionPedal() {
    return !!this.current()?.nodes.some((node) => node.params.some((p) => p.binding === Binding.EXPRESSION));
  }

  /** SET_FUNCTION, under the document's rules. @param {number} fn @param {boolean} on */
  setFunction(fn, on) {
    const playing = this.mode === Mode.PLAYING;
    const refuseUnless = (/** @type {boolean} */ ok) => { if (!ok) throw refuse(ErrorCode.BAD_STATE); };
    if (fn === PedalFunction.TUNER) {
      if (this.mode === Mode.TUNER) {
        if (!on) this.setMode(Mode.PLAYING);
        return;
      }
      refuseUnless(playing && (!on || !this.soundMenuOpen));
      if (on) this.setMode(Mode.TUNER);
    } else if (fn === PedalFunction.METRONOME) {
      refuseUnless(playing && !!this.current());
      this.metronome = on;
    } else if (fn === PedalFunction.VOLUME) {
      refuseUnless(playing && (!on || this.expressionVolume
        || (!!this.current() && this.expressionPedalIn && !this.usesExpressionPedal())));
      this.expressionVolume = on;
    } else {
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
  }

  /** Sends TUNER while the tuner is open, when the reading changed, at most every 100 ms. */
  tickTuner() {
    if (this.mode !== Mode.TUNER) {
      this.lastTuner = null;
      return;
    }
    const time = this.now();
    if (this.lastTuner && time - this.lastTuner.time < 100) return;
    const reading = { ...(this.tunerNote ?? { note: NONE_U8, octave: 0, cents: 0, frequency: 0 }), reference: this.settingValues.get(0) ?? 440 };
    const key = JSON.stringify(reading);
    if (key === this.lastTuner?.key) return;
    this.send(MsgType.TUNER, 0, reading);
    this.lastTuner = { key, time };
  }

  /** Whether the display shows a selection: playing a valid sound, menu closed. */
  selectionShown() {
    return this.mode === Mode.PLAYING && !this.soundMenuOpen && !!this.current();
  }

  /** Node 0's parameters on a knob. @param {EffectInstance} inst */
  knobParams(inst) {
    return inst.nodes[0].params.filter((p) => p.binding === Binding.KNOB && p.control !== NONE_U8);
  }

  /** Node 0's display rows in use, in order. @param {EffectInstance} inst */
  rows(inst) {
    // A parameter with no row given is hidden, as with 255
    return inst.nodes[0].params.map((p) => p.displayRow ?? NONE_U8).filter((r) => r !== NONE_U8).sort((a, b) => a - b);
  }

  /** Sends STATE as a reply; notifications then need not repeat it. @param {number} seq */
  replyState(seq) {
    const s = this.stateFields();
    this.lastState = s;
    this.reply(seq, MsgType.STATE, s);
  }

  /** Requests that change sounds are refused in the tuner, in settings and with the sound menu open. */
  requirePlaying() {
    if (this.mode !== Mode.PLAYING || this.soundMenuOpen) throw refuse(ErrorCode.BAD_STATE);
  }

  // ------------------------------------------------------------ requests

  /** @param {Message} req @param {number} seq */
  dispatch(req, seq) {
    switch (req.type) {
      case MsgType.HELLO:
        // Always INFO, whatever version the app gives; then the buffered logs.
        this.reply(seq, MsgType.INFO, {
          protocolVersion: this.protocolVersion, platform: this.platform, bootloader: this.bootloader,
          maxPayload: this.maxPayload, firmwareName: this.firmwareName, firmwareVersion: this.firmwareVersion,
          // Version 13's counts; the fake leaves them out when told to speak an older version.
          panel: this.panel, oldestAppVersion: this.oldestAppVersion,
        });
        this.flushLogs();
        return;

      case MsgType.PING:
        this.reply(seq, MsgType.PONG, { data: req.data });
        return;

      case MsgType.ENTER_BOOTLOADER:
        if (this.bootloader === Bootloader.NONE) throw refuse(ErrorCode.NOT_SUPPORTED);
        this.reply(seq, MsgType.ACK, {});
        this.inBootloader = true;
        setTimeout(() => this.transport.disconnect(), this.bootloaderDelayMs);
        return;

      case MsgType.SET_LOG_LEVEL:
        if (req.level > LogLevel.DEBUG) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.logLevel = req.level;
        this.reply(seq, MsgType.ACK, {});
        return;

      case MsgType.GET_STATE:
        this.replyState(seq);
        return;

      case MsgType.LIST_EFFECTS:
        this.listEffects(seq, req.start);
        return;

      case MsgType.DESCRIBE_EFFECT:
        this.describeEffect(seq, req.effectIndex, req.start);
        return;

      case MsgType.GET_VALUES:
        this.getValues(seq, req.effectIndex, req.start);
        return;

      case MsgType.GET_CHAIN: {
        const inst = this.instances[req.effectIndex];
        if (!inst) throw refuse(ErrorCode.BAD_PAYLOAD);
        if (!inst.chain) throw refuse(ErrorCode.NOT_SUPPORTED);
        const bytes = encodeChainRecord(inst.chain);
        this.bytePage(seq, MsgType.CHAIN, { effectIndex: req.effectIndex }, bytes, req.start, this.maxPayload - 7);
        return;
      }

      case MsgType.GET_SOUNDS:
        this.bytePage(seq, MsgType.SOUNDS, { listVersion: this.listVersion }, encodeSoundList(this.sounds), req.start, 500);
        return;

      case MsgType.GET_CONFIGURATION:
        this.bytePage(seq, MsgType.CONFIGURATION, { source: this.configSource }, this.runningConfiguration(), req.start, 501);
        return;

      case MsgType.GET_LIMITS:
        // The keep level ends LIMITS from version 18
        this.reply(seq, MsgType.LIMITS, { ...DEMO_LIMITS, ...(this.platform === Platform.AMP ? DEMO_AMP_LEVELS : {}) });
        return;

      case MsgType.GET_COSTS:
        this.getCosts(seq, req.table, req.start);
        return;

      case MsgType.DESCRIBE_TYPE:
        this.describeType(seq, req.key, req.start);
        return;

      case MsgType.GET_SETTINGS:
        this.settingsPage(seq, req.start);
        return;

      case MsgType.SET_PARAMETER:
        this.setParameter(seq, req);
        return;

      case MsgType.SELECT_EFFECT: {
        if (req.effectIndex >= this.instances.length) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.requirePlaying();
        if (req.effectIndex !== this.effectIndex) {
          const key = this.effectKeys[req.effectIndex];
          const index = this.sounds.findIndex((s) => s.chain === key && this.soundEffect(s) === req.effectIndex);
          if (index < 0) throw refuse(ErrorCode.BAD_STATE);
          this.selectSound(index);
        }
        this.replyState(seq);
        return;
      }

      case MsgType.SET_BYPASS:
        if (this.mode !== Mode.PLAYING) throw refuse(ErrorCode.BAD_STATE);
        this.bypassed = req.bypassed;
        this.replyState(seq);
        return;

      case MsgType.SET_FUNCTION:
        this.setFunction(req.function, req.on);
        this.replyState(seq);
        return;

      case MsgType.SUBSCRIBE:
        this.subscribed = req.on;
        this.lastTuner = null;
        this.lastValues = null;
        this.replyState(seq);
        this.resnapshotValues();
        return;

      case MsgType.SELECT_SOUND:
        if (req.soundIndex >= this.sounds.length) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.requirePlaying();
        this.selectSound(req.soundIndex);
        this.replyState(seq);
        return;

      case MsgType.SET_SETTING:
        this.setSetting(seq, req);
        return;

      case MsgType.SAVE_SOUND: {
        this.requirePlaying();
        if (!this.current()) throw refuse(ErrorCode.BAD_STATE);
        if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
        this.storeCurrentSound();
        this.reply(seq, MsgType.ACK, {});
        return;
      }

      case MsgType.PUT_SOUNDS:
        // Version 15: every page names the list version it replaces.
        if (req.listVersion !== this.listVersion) {
          this.uploads.delete(req.type);
          this.log(LogLevel.WARNING, 'Sounds: upload refused, the list changed since it was read');
          throw refuse(ErrorCode.CHANGED);
        }
        this.requirePlaying();
        this.upload(seq, req, (bytes) => this.replaceSounds(bytes));
        return;

      case MsgType.PUT_CONFIGURATION:
        this.requirePlaying();
        if (this.restartPending) throw refuse(ErrorCode.BAD_STATE);
        // Version 16: the last page's list version is compared once the
        // record is complete, and only if the configuration has sounds.
        this.upload(seq, req, (bytes) => this.replaceConfiguration(bytes, req.listVersion));
        return;

      case MsgType.RESTORE_DEFAULTS:
        this.requirePlaying();
        if (this.restartPending) throw refuse(ErrorCode.BAD_STATE);
        this.restoreDefaults();
        this.reply(seq, MsgType.ACK, {});
        return;

      case MsgType.GET_CAB_IRS:
        this.reply(seq, MsgType.CAB_IRS, {
          maxSamples: CAB_IR_MAX_SAMPLES, playing: this.cabPlaying(),
          slots: this.cabIrs.map((ir) => ({ samples: ir?.samples.length ?? 0, name: ir?.name ?? '' })),
        });
        return;

      case MsgType.PUT_CAB_IR:
        // A page for another slot than the record in progress does not continue it
        if (req.start === 0) this.cabIrSlot = req.slot;
        if (req.slot >= CAB_IR_SLOTS || req.slot !== this.cabIrSlot) {
          this.uploads.delete(req.type);
          throw refuse(ErrorCode.BAD_PAYLOAD);
        }
        this.upload(seq, req, (bytes) => this.storeCabIr(req.slot, bytes));
        return;

      case MsgType.DELETE_CAB_IR:
        if (req.slot >= CAB_IR_SLOTS) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.requirePlaying();
        if (this.restartPending) throw refuse(ErrorCode.BAD_STATE);
        if (this.cabIrs[req.slot] && this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
        this.cabIrs[req.slot] = null;
        this.reply(seq, MsgType.ACK, {});
        return;

      default:
        throw refuse(ErrorCode.UNKNOWN_TYPE);
    }
  }

  /**
   * How many items fit in a page, given their encoded sizes.
   * @param {number[]} sizes Sizes of the items from start onwards
   * @param {number} budget Bytes available
   */
  fit(sizes, budget) {
    let used = 0;
    let n = 0;
    for (const size of sizes) {
      if (n >= this.maxItemsPerPage || used + size > budget) break;
      used += size;
      n++;
    }
    return n;
  }

  /**
   * Replies with one page of a record sent in byte pages.
   * @param {number} seq @param {number} type @param {Record<string, any>} head
   * @param {Uint8Array} record @param {number} start @param {number} budget
   */
  bytePage(seq, type, head, record, start, budget) {
    // Choice: start equal to the total is allowed (an empty page); past it is not.
    if (start > record.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const n = Math.min(budget, this.maxBytesPerPage, record.length - start);
    this.reply(seq, type, { ...head, total: record.length, start, bytes: record.slice(start, start + n) });
  }

  /** @param {number} seq @param {number} start */
  listEffects(seq, start) {
    const total = this.instances.length;
    if (start > total) throw refuse(ErrorCode.BAD_PAYLOAD);
    const all = this.instances.map((inst) => ({
      key: inst.key, name: inst.name,
      flags: (inst.nodes.length > 1 ? 1 : 0) | (inst.isChain ? 2 : 0), schemaVersion: inst.schemaVersion,
    }));
    const rest = all.slice(start);
    const n = this.fit(rest.map((e) => 5 + utf8Length(e.key) + utf8Length(e.name)), this.maxPayload - 3);
    this.reply(seq, MsgType.EFFECT_LIST, { total, start, entries: rest.slice(0, n) });
  }

  /** @param {number} seq @param {number} index @param {number} start */
  describeEffect(seq, index, start) {
    const inst = this.instances[index];
    if (!inst) throw refuse(ErrorCode.BAD_PAYLOAD);
    const records = inst.descriptionRecords();
    if (start > records.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const rest = records.slice(start);
    const n = this.fit(rest.map((r) => encodeDescriptionRecord(r).length), this.maxPayload - 6);
    this.reply(seq, MsgType.EFFECT_DESCRIPTION, {
      effectIndex: index, total: records.length, start, records: rest.slice(0, n),
    });
  }

  /**
   * An effect type's description by key (protocol version 12): one instance
   * at its defaults, built here only to describe it (the real pedal keeps
   * records captured at startup, and claims no buffer).
   * @param {number} seq @param {string} key @param {number} start
   */
  describeType(seq, key, start) {
    if (key.length < 1 || key.length > MAX_KEY_LENGTH || !Object.hasOwn(this.types, key)) throw refuse(ErrorCode.BAD_PAYLOAD);
    const records = new EffectInstance(this.types, { kind: 'effect', key }).descriptionRecords();
    if (start > records.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const rest = records.slice(start);
    const n = this.fit(rest.map((r) => encodeDescriptionRecord(r).length), this.maxPayload - 6 - utf8Length(key));
    this.reply(seq, MsgType.TYPE_DESCRIPTION, { key, total: records.length, start, records: rest.slice(0, n) });
  }

  /** @param {number} seq @param {number} index @param {number} start */
  getValues(seq, index, start) {
    const inst = this.instances[index];
    if (!inst) throw refuse(ErrorCode.BAD_PAYLOAD);
    const entries = inst.valueEntries();
    if (start > entries.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const rest = entries.slice(start);
    const n = this.fit(rest.map(() => 6), this.maxPayload - 6);
    this.reply(seq, MsgType.VALUES, { effectIndex: index, total: entries.length, start, entries: rest.slice(0, n) });
  }

  /** @param {number} seq @param {Message} req */
  setParameter(seq, req) {
    // Choice: any effect index other than the current one, including one that
    // does not exist, is BAD_STATE, as the document words it.
    const inst = this.current();
    if (this.mode !== Mode.PLAYING || this.soundMenuOpen || !inst || req.effectIndex !== this.effectIndex) {
      throw refuse(ErrorCode.BAD_STATE);
    }
    if (!inst.nodes[req.node] || !inst.param(req.node, req.id) || !Number.isFinite(req.value)) {
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (inst.isDerived(req.node, req.id)) throw refuse(ErrorCode.NOT_SUPPORTED);
    const applied = inst.set(req.node, req.id, req.value);
    inst.update();
    // A knob whose parameter the app set waits to be picked up again.
    const p = inst.param(req.node, req.id);
    if (req.node === 0 && p?.binding === Binding.KNOB && p.control !== NONE_U8) this.armed.add(p.control);
    // No notification for this parameter: the reply carries it.
    if (this.lastValues && this.lastValuesEffect === this.effectIndex) this.lastValues.set(keyOf(req.node, req.id), applied);
    this.reply(seq, MsgType.VALUES_CHANGED, {
      effectIndex: this.effectIndex, entries: [{ node: req.node, id: req.id, value: applied }],
    });
  }

  /** The running configuration with the current sounds in place of its own. */
  runningConfiguration() {
    const keys = new Set(this.configuration.chains.map((c) => c.key));
    const sounds = this.sounds.filter((s, i) => {
      if (keys.has(s.chain)) return true;
      this.log(LogLevel.WARNING, `Sound ${i + 1} is on ${s.chain}, which the configuration does not have; left out.`);
      return false;
    });
    return encodeConfiguration({ name: this.configuration.name, chains: this.configuration.chains, sounds });
  }

  /** Uses of each effect type in the running configuration. */
  typeUses() {
    /** @type {Map<string, number>} */
    const uses = new Map();
    for (const inst of this.instances) for (const k of inst.typeKeys()) uses.set(k, (uses.get(k) ?? 0) + 1);
    return uses;
  }

  /** @param {number} seq @param {number} table @param {number} start */
  getCosts(seq, table, start) {
    /** @type {Record<string, any>[]} */
    let entries;
    /** @type {number[]} */
    let sizes;
    if (table === CostTable.EFFECT_TYPES) {
      const uses = this.typeUses();
      entries = Object.keys(this.types).sort().map((key) => {
        const t = this.types[key];
        return { key, limit: t.poolLimit, used: uses.get(key) ?? 0, ...t.cost, ...(this.platform === Platform.AMP ? { monoDefaultCost: t.cost.defaultCost, monoMaxCost: t.cost.maxCost } : {}) };
      });
      sizes = entries.map((e) => 19 + utf8Length(e.key));
    } else if (table === CostTable.CHAINS) {
      entries = this.instances.map((inst) => {
        const total = inst.isChain ? { ...DEMO_CHAIN_OVERHEAD } : { heap: 0, external: 0, defaultCost: 0, maxCost: 0 };
        const mono = this.platform === Platform.AMP ? [] : inst.monoFlags(); // on amp every figure is mono
        for (const [i, k] of inst.typeKeys().entries()) {
          const c = this.types[k].cost;
          total.heap += c.heap;
          total.external += c.external;
          total.defaultCost += mono[i] ? c.monoDefaultCost : c.defaultCost;
          total.maxCost += mono[i] ? c.monoMaxCost : c.maxCost;
        }
        return total;
      });
      sizes = entries.map(() => 12);
    } else {
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (start > entries.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const n = this.fit(sizes.slice(start), this.maxPayload - 4);
    this.reply(seq, MsgType.COSTS, { table, total: entries.length, start, entries: entries.slice(start, start + n) });
  }

  /** @returns {DescriptionRecord[]} */
  settingRecords() {
    return this.settings.map((s) => ({
      tag: RecordTag.PARAM, node: 0, id: s.id, kind: s.kind, flags: s.flags ?? 0,
      displayRow: s.displayRow ?? NONE_U8, binding: s.binding ?? Binding.NONE, control: s.control ?? NONE_U8,
      macroRole: 0, min: s.min, max: s.max, defaultValue: s.defaultValue,
      value: /** @type {number} */ (this.settingValues.get(s.id)), step: s.step,
      name: s.name, displayName: s.displayName, options: s.options, modeToggle: NONE_U8,
    }));
  }

  /** @param {number} seq @param {number} start */
  settingsPage(seq, start) {
    const records = this.settingRecords();
    if (start > records.length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const rest = records.slice(start);
    const n = this.fit(rest.map((r) => encodeDescriptionRecord(r).length), this.maxPayload - 3);
    this.reply(seq, MsgType.SETTINGS, { total: records.length, start, records: rest.slice(0, n) });
  }

  /** @param {number} seq @param {Message} req */
  setSetting(seq, req) {
    // Choice: payload checks come before the pedal's state; the document does not order them.
    const s = this.settings.find((x) => x.id === req.id);
    if (!s || !Number.isFinite(req.value)) throw refuse(ErrorCode.BAD_PAYLOAD);
    const value = applyRange(s, req.value);
    if (req.id === 9 || req.id === 10) {
      const heel = req.id === 9 ? value : /** @type {number} */ (this.settingValues.get(9));
      const toe = req.id === 10 ? value : /** @type {number} */ (this.settingValues.get(10));
      if (Math.abs(toe - heel) < 0.2) throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    const sweeping = this.mode === Mode.SETTINGS && this.menu.editing && (req.id === 9 || req.id === 10)
      && s.displayRow === this.menu.row;
    if (this.mode === Mode.TUNER || this.restartPending || sweeping) throw refuse(ErrorCode.BAD_STATE);
    this.settingValues.set(req.id, value);
    if (s.binding === Binding.KNOB && s.control !== undefined) this.menu.armed.add(s.control);
    this.settingsPage(seq, 0);
  }

  /**
   * One page of PUT_SOUNDS, PUT_CONFIGURATION or PUT_CAB_IR. Pages must continue the
   * upload in progress; the last one is checked and stored.
   * @param {number} seq @param {Message} req
   * @param {(record: Uint8Array) => void} complete Checks and stores the whole record
   */
  upload(seq, req, complete) {
    let up = this.uploads.get(req.type);
    if (req.start === 0) {
      up = { total: req.total, bytes: [] };
      this.uploads.set(req.type, up);
    }
    if (!up || req.start !== up.bytes.length || req.total !== up.total || req.start + req.bytes.length > up.total) {
      this.uploads.delete(req.type);
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    up.bytes.push(...req.bytes);
    if (up.bytes.length < up.total) {
      this.reply(seq, MsgType.ACK, {});
      return;
    }
    this.uploads.delete(req.type);
    complete(Uint8Array.from(up.bytes));
    this.reply(seq, MsgType.ACK, {});
  }

  /** @param {Uint8Array} bytes */
  replaceSounds(bytes) {
    /** @type {Sound[]} */
    let sounds;
    try {
      sounds = decodeSoundList(bytes).sounds;
    } catch (err) {
      if (!(err instanceof DecodeError)) throw err;
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (sounds.length < 1 || sounds.length > MAX_SOUNDS) throw refuse(ErrorCode.BAD_PAYLOAD);
    for (const s of sounds) {
      if (soundProblems(s).length) throw refuse(ErrorCode.BAD_PAYLOAD);
      // A sound on a chain not built, or with another schema version, is kept as invalid.
      const index = this.effectKeys.indexOf(s.chain);
      if (index >= 0 && s.schemaVersion === this.instances[index].schemaVersion && this.instances[index].soundProblems(s).length) {
        throw refuse(ErrorCode.BAD_PAYLOAD);
      }
    }
    if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
    this.storedSounds = sounds;
    this.sounds = sounds;
    this.listVersion = (this.listVersion + 1) & 0xffff;
    // The sound at the same position, or the last; edits are dropped.
    this.selectSound(Math.min(this.soundIndex === NO_EFFECT ? 0 : this.soundIndex, sounds.length - 1));
  }

  /** @param {Uint8Array} bytes @param {number} listVersion From the last page */
  replaceConfiguration(bytes, listVersion) {
    /** @type {Configuration} */
    let cfg;
    try {
      cfg = decodeConfiguration(bytes);
    } catch (err) {
      if (!(err instanceof DecodeError)) throw err;
      this.log(LogLevel.ERROR, `Configuration upload refused: ${err.message}`);
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    const problem = this.configurationProblem(cfg);
    if (problem) {
      this.log(LogLevel.ERROR, `Configuration upload refused: ${problem}`);
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (cfg.sounds.length && listVersion !== this.listVersion) {
      this.log(LogLevel.WARNING, `Configuration "${cfg.name}": upload refused, the sound list changed since it was read`);
      throw refuse(ErrorCode.CHANGED);
    }
    if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
    this.stored.previous = this.stored.current;
    this.stored.current = bytes;
    if (cfg.sounds.length) {
      this.storedSounds = cfg.sounds;
      this.listVersion = (this.listVersion + 1) & 0xffff;
    } else {
      // The list stays as it is, so one not stored yet is stored now
      this.storedSounds ??= this.sounds;
    }
    this.restartPending = true;
    this.log(LogLevel.INFO, `Configuration "${cfg.name}" stored; restarting to build it.`);
    setTimeout(() => this.restart(), this.restartDelayMs);
  }

  /** What the cab plays: 0 the filters (or, on stereo, nothing), else a slot from 1. */
  cabPlaying() {
    const chosen = this.settingValues.get(11) ?? 0;
    return chosen > 0 && this.cabIrs[chosen - 1] ? chosen : 0;
  }

  /** @param {number} slot @param {Uint8Array} bytes */
  storeCabIr(slot, bytes) {
    let ir;
    try {
      ir = decodeCabIr(bytes);
    } catch (err) {
      if (!(err instanceof DecodeError)) throw err;
      this.log(LogLevel.WARNING, `Cab IR ${slot + 1}: upload refused, the record is not a usable IR`);
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (ir.samples.length > CAB_IR_MAX_SAMPLES) throw refuse(ErrorCode.BAD_PAYLOAD);
    this.requirePlaying();
    if (this.restartPending) throw refuse(ErrorCode.BAD_STATE);
    if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
    this.cabIrs[slot] = ir;
    this.log(LogLevel.INFO, `Cab IR ${slot + 1}: stored ${ir.name}, ${ir.samples.length} samples`);
  }

  /** Deletes the stored sounds and configuration, and restarts (version 22). */
  restoreDefaults() {
    if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
    this.storedSounds = null;
    this.stored = { current: null, previous: null };
    this.restartPending = true;
    this.log(LogLevel.INFO, 'Defaults restored: the stored sounds and configuration are deleted; restarting.');
    setTimeout(() => this.restart(), this.restartDelayMs);
  }

  /**
   * What the pedal checks before storing a configuration, without building it.
   * @param {Configuration} cfg
   * @returns {string | null}
   */
  configurationProblem(cfg) {
    if (cfg.chains.length === 0) return 'no chains';
    /** @type {Map<string, number>} */
    const uses = new Map();
    for (const e of cfg.chains) {
      const keys = e.kind === 'effect' ? [e.key] : e.chain.nodes.filter((n) => n.kind === ChainNodeKind.EFFECT).map((n) => n.key ?? '');
      for (const k of keys) {
        if (!this.types[k]) return `this firmware has no effect ${k}`;
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
    for (const [k, n] of uses) {
      const limit = this.types[k].poolLimit;
      if (limit !== NONE_U8 && n > limit) return `${n} uses of ${k}, but its pool holds ${limit}`;
    }
    // Version 13: a chain's controls are on a knob the pedal has, or none.
    for (const e of cfg.chains) {
      if (e.kind !== 'chain') continue;
      for (const c of e.chain.controls) {
        if (c.binding === Binding.NONE ? c.control !== NONE_U8 : c.binding !== Binding.KNOB || c.control >= this.panel.knobs) {
          return `chain ${e.key}, control ${c.id}: binding ${c.binding}, control ${c.control} is not a knob this pedal has, or none`;
        }
        if (c.displayRow < NEXT_FREE_ROW && c.displayRow >= this.panel.rowLimit) {
          return `chain ${e.key}, control ${c.id}: display row ${c.displayRow} is not below this pedal's row limit, ${this.panel.rowLimit}`;
        }
      }
    }
    const keys = new Set(cfg.chains.map((c) => c.key));
    const stray = cfg.sounds.find((s) => !keys.has(s.chain));
    if (stray) return `a sound is on ${stray.chain}, which the configuration does not have`;
    return null;
  }

  // ------------------------------------------------------------ notifications

  /**
   * Changes the current effect. The values of the new effect are noted now,
   * so later changes are notified but the switch itself is not.
   * @param {number} index
   */
  switchEffect(index) {
    if (index === this.effectIndex) return;
    this.effectIndex = index;
    this.resnapshotValues();
  }

  resnapshotValues() {
    const inst = this.current();
    this.lastValues = inst ? inst.snapshot() : null;
    this.lastValuesEffect = this.effectIndex;
  }

  /**
   * Checks for changes and sends notifications, as the pedal does about
   * every 33 ms. Tests call it directly; demo mode runs it on a timer.
   */
  tick() {
    if (!this.subscribed || !this.connected) return;
    const s = this.stateFields();
    const l = this.lastState;
    if (!l || l.mode !== s.mode || l.effectIndex !== s.effectIndex || l.soundIndex !== s.soundIndex
      || l.flags !== s.flags || l.soundCount !== s.soundCount || l.selectedRow !== s.selectedRow || l.pickup !== s.pickup
      || l.firstRow !== s.firstRow || l.functions !== s.functions) {
      this.send(MsgType.STATE, 0, s);
      this.lastState = s;
    }
    this.tickTuner();
    if (this.settingsChangedOnPedal) {
      this.settingsChangedOnPedal = false;
      const records = this.settingRecords();
      const n = this.fit(records.map((r) => encodeDescriptionRecord(r).length), this.maxPayload - 3);
      this.send(MsgType.SETTINGS, 0, { total: records.length, start: 0, records: records.slice(0, n) });
    }
    const inst = this.current();
    if (!inst || !this.lastValues || this.lastValuesEffect !== this.effectIndex) {
      // No VALUES_CHANGED for an effect switch: the app reads the new effect.
      this.resnapshotValues();
      return;
    }
    const last = this.lastValues;
    const changed = inst.valueEntries().filter((e) => last.get(keyOf(e.node, e.id)) !== e.value);
    const perMessage = Math.min(this.maxItemsPerPage, Math.floor((this.maxPayload - 2) / 6));
    for (let i = 0; i < changed.length; i += perMessage) {
      this.send(MsgType.VALUES_CHANGED, 0, { effectIndex: this.effectIndex, entries: changed.slice(i, i + perMessage) });
    }
    this.resnapshotValues();
  }

  /** Runs tick() on a timer, for demo mode. @param {number} [ms] */
  startTicking(ms = 33) {
    this.stopTicking();
    this.ticker = setInterval(() => this.tick(), ms);
  }

  stopTicking() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  // ------------------------------------------------------------ simulated controls

  /**
   * Turns a knob on the pedal: sets every node 0 parameter bound to it (two
   * may share a knob, from version 13). The fake has no pickup and sets each
   * to the value given, within its range.
   * @param {number} control Knob index from 0
   * @param {number} value
   * @returns {number} The value applied to the first
   */
  turnKnob(control, value) {
    const inst = this.current();
    if (!inst || this.mode !== Mode.PLAYING || this.soundMenuOpen) throw new Error('the knobs do nothing now');
    const ps = inst.nodes[0].params.filter((q) => q.binding === Binding.KNOB && q.control === control);
    if (!ps.length) throw new Error(`no parameter on knob ${control}`);
    const applied = ps.map((p) => inst.set(0, p.id, value));
    inst.update();
    this.armed.delete(control); // picked up: the fake has no pickup to wait for
    return applied[0];
  }

  /**
   * Turns E1: moves the selection to the next or previous row in use,
   * wrapping, and the view just far enough to show it (version 17); in the
   * settings menu, among the settings (version 19). Does nothing while
   * editing, as on the pedal.
   * @param {number} step 1 or -1
   */
  turnE1(step) {
    if (this.mode === Mode.SETTINGS) {
      const m = this.menu;
      if (m.editing) return;
      const used = [...new Set(this.settings.map((s) => s.displayRow ?? NONE_U8))].filter((r) => r !== NONE_U8).sort((a, b) => a - b);
      const i = used.indexOf(m.row);
      m.row = used[(i + step + used.length) % used.length];
      const visible = this.panel.displayRows;
      if (m.row < m.first) m.first = m.row;
      else if (m.row >= m.first + visible) m.first = m.row - visible + 1;
      return;
    }
    const inst = this.current();
    if (!inst || !this.selectionShown() || this.editing) return;
    const rows = [...new Set(this.rows(inst))];
    if (!rows.length) return;
    const at = rows.indexOf(this.selectedRow);
    this.selectedRow = rows[((at < 0 ? 0 : at + step) % rows.length + rows.length) % rows.length];
    this.scrollToSelected();
  }

  /** Moves the view just far enough to show the selected row (version 17). */
  scrollToSelected() {
    const row = this.selectedRow;
    const visible = this.panel.displayRows;
    if (row === NONE_U8) return;
    if (row < this.firstRow) this.firstRow = row;
    else if (row >= this.firstRow + visible) this.firstRow = row - visible + 1;
  }

  /**
   * Presses E1: starts or ends editing the selected row. On the expression
   * pedal's row in the settings menu it starts or ends a sweep; the fake
   * takes the sweep to have gone from 0.05 to 0.95.
   */
  pushE1() {
    if (this.mode === Mode.SETTINGS) {
      this.menu.editing = !this.menu.editing;
      if (!this.menu.editing && this.menuSettings().some((s) => s.id === 9)) {
        this.changeSettingOnPedal(9, 0.05);
        this.changeSettingOnPedal(10, 0.95);
      }
      return;
    }
    if (this.selectionShown() && this.selectedRow !== NONE_U8) this.editing = !this.editing;
  }

  /** The settings on the menu's selected row: one, or the heel and toe. */
  menuSettings() {
    return this.settings.filter((s) => s.displayRow === this.menu.row);
  }

  /**
   * Turns E2 in the settings menu: changes the selected setting while editing
   * (version 19); a list wraps. False if nothing changed.
   * @param {number} steps
   */
  turnE2(steps) {
    const [s] = this.menuSettings();
    if (this.mode !== Mode.SETTINGS || !this.menu.editing || !s || s.id === 9) return false;
    const now = /** @type {number} */ (this.settingValues.get(s.id));
    const n = s.max - s.min + 1;
    const to = s.kind === ParamKind.ENUM ? s.min + (((now - s.min + steps) % n) + n) % n : now + steps * (s.step ?? 1);
    this.changeSettingOnPedal(s.id, to);
    if (s.binding === Binding.KNOB && s.control !== undefined) this.menu.armed.add(s.control);
    return this.settingValues.get(s.id) !== now;
  }

  /**
   * Steps through the sounds, as footswitches 1 (next) and 2 (previous) do,
   * wrapping. Does nothing in the tuner, in settings or with the sound menu open.
   * @param {number} step 1 or -1
   */
  stepSound(step) {
    if (this.mode !== Mode.PLAYING || this.soundMenuOpen) return;
    const n = this.sounds.length;
    const from = this.soundIndex === NO_EFFECT ? 0 : this.soundIndex;
    this.selectSound((from + step + n) % n);
  }

  /** Stores the current values in the current sound, as SAVE_SOUND and the sound menu's Save do. */
  storeCurrentSound() {
    const inst = this.current();
    if (!inst) return;
    const sound = this.sounds[this.soundIndex];
    sound.values = inst.capture();
    sound.schemaVersion = inst.schemaVersion;
    this.storedSounds = this.sounds;
    this.listVersion = (this.listVersion + 1) & 0xffff;
    this.appliedValues = inst.snapshot();
  }

  /**
   * Saves the current sound from the pedal's sound menu. As on the pedal, the
   * count stays the same, so no notification says the list changed.
   */
  saveOnPedal() {
    if (this.mode !== Mode.PLAYING || !this.current()) return false;
    this.storeCurrentSound();
    return true;
  }

  /** @param {number} mode */
  setMode(mode) {
    if (mode === Mode.SETTINGS && this.mode !== mode) {
      const knobs = this.settings.filter((s) => s.binding === Binding.KNOB && s.control !== undefined).map((s) => /** @type {number} */ (s.control));
      this.menu = { row: 0, first: 0, editing: false, armed: new Set(knobs) };
    }
    this.mode = mode;
  }

  /** @param {boolean} open */
  setSoundMenuOpen(open) {
    this.soundMenuOpen = open;
  }

  /** @param {boolean} on */
  setMetronome(on) {
    this.metronome = on;
  }

  /**
   * Changes a setting from the pedal's settings menu; the next tick sends a
   * SETTINGS notification, as the pedal does while the menu is open.
   * @param {number} id @param {number} value
   */
  changeSettingOnPedal(id, value) {
    const s = this.settings.find((x) => x.id === id);
    if (!s) throw new Error(`no setting ${id}`);
    this.settingValues.set(id, applyRange(s, value));
    this.settingsChangedOnPedal = true;
  }
}
