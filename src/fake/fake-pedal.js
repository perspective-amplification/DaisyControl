// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { DecodeError, utf8Length } from '../link/bytes.js';
import { FrameReader, MAX_PAYLOAD, encodeFrame } from '../link/frame.js';
import {
  decodeRequest, encodeDescriptionRecord, encodePedalMessage, presetRecordProblems,
} from '../link/messages.js';
import {
  APP_PROTOCOL_VERSION, Binding, Bootloader, ErrorCode, INTRODUCED_IN, LogLevel, Mode, MsgType,
  NO_EFFECT, NONE_U8, ParamFlag, ParamKind, Platform, PRESET_SLOTS, PresetStatus, RecordTag, StateFlag,
} from '../link/protocol.js';
import { DEMO_EFFECTS, DEMO_TYPES } from './fake-effects.js';

/** @typedef {import('./fake-effects.js').FakeEffectType} FakeEffectType */
/** @typedef {import('./fake-effects.js').FakeParam} FakeParam */
/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/messages.js').PresetRecord} PresetRecord */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */
/** @typedef {import('../link/messages.js').DescriptionRecord} DescriptionRecord */

/**
 * A pedal that lives in memory, implementing the pedal side of the protocol
 * document over a transport (normally the pedal end of createMemoryPair). It
 * is used by the tests and by the app's demo mode. It follows the document,
 * not the DaisyFX firmware; where the document leaves something open, the
 * choice made here is noted in a comment.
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

/** One selectable effect with its tree of nodes and current values. */
export class EffectInstance {
  /**
   * @param {Record<string, FakeEffectType>} types
   * @param {string} key
   */
  constructor(types, key) {
    this.types = types;
    this.type = types[key];
    if (!this.type) throw new Error(`unknown fake effect type ${key}`);
    /** Nodes in pre-order. @type {{ node: number, parent: number, type: FakeEffectType }[]} */
    this.nodes = [];
    this.build(key, NONE_U8);
    /** Parameters in description order. @type {{ node: number, param: FakeParam }[]} */
    this.params = [];
    for (const n of this.nodes) for (const param of n.type.params) this.params.push({ node: n.node, param });
    /** @type {Map<string, number>} */
    this.values = new Map();
    this.resetToDefaults();
  }

  /** @param {string} key @param {number} parent */
  build(key, parent) {
    const type = this.types[key];
    const node = this.nodes.length;
    this.nodes.push({ node, parent, type });
    for (const child of type.children ?? []) this.build(child, node);
  }

  resetToDefaults() {
    for (const { node, param } of this.params) this.values.set(keyOf(node, param.id), Math.fround(param.defaultValue));
    this.derive();
  }

  /** @param {number} node @param {number} id */
  param(node, id) {
    return this.params.find((p) => p.node === node && p.param.id === id)?.param;
  }

  /** @param {number} node @param {number} id */
  get(node, id) {
    return /** @type {number} */ (this.values.get(keyOf(node, id)));
  }

  /**
   * Sets a parameter, clamped and rounded. Does not derive children.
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

  /** A compound sets its descendants from its own parameters. */
  derive() {
    const d = this.type.derive;
    if (!d) return;
    for (const { node, id, value } of d((id) => this.get(0, id))) this.set(node, id, value);
  }

  /** @returns {DescriptionRecord[]} */
  descriptionRecords() {
    /** @type {DescriptionRecord[]} */
    const records = [];
    for (const n of this.nodes) {
      records.push({
        tag: RecordTag.NODE, node: n.node, parent: n.parent, routing: n.type.routing,
        schemaVersion: n.type.schemaVersion, key: n.type.key, name: n.type.name,
      });
      for (const p of n.type.params) {
        records.push({
          tag: RecordTag.PARAM,
          node: n.node,
          id: p.id,
          kind: p.kind,
          flags: (p.flags ?? 0) | (n.node !== 0 ? ParamFlag.DERIVED : 0),
          displayRow: p.displayRow ?? NONE_U8,
          binding: p.binding ?? Binding.NONE,
          control: p.control ?? NONE_U8,
          macroRole: p.macroRole ?? 0,
          min: p.min, max: p.max, defaultValue: p.defaultValue,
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

  /** @param {Map<string, number>} snap */
  restore(snap) {
    this.values = new Map(snap);
  }
}

/**
 * @typedef {object} FakePedalOptions
 * @property {number} [protocolVersion] Default: the app's version
 * @property {number} [platform] Default stereo
 * @property {number} [bootloader] Default v6.1 or later
 * @property {string} [firmwareName] Default 'FakePedal'
 * @property {string} [firmwareVersion] Default 'v0.0.0-fake'
 * @property {Record<string, FakeEffectType>} [types]
 * @property {readonly string[]} [effects] Selectable effect keys, in index order
 * @property {number} [maxItemsPerPage] Cap on entries per paged message, to test paging
 * @property {number} [logBufferSize] Log messages kept while not connected; default 16
 * @property {number} [bootloaderDelayMs] Time from ACK to disconnect; default 10
 * @property {() => number} [now] Clock in milliseconds
 */

export class FakePedal {
  /**
   * @param {import('../transport/memory.js').MemoryTransport} transport The pedal end
   * @param {FakePedalOptions} [options]
   */
  constructor(transport, options = {}) {
    this.transport = transport;
    this.protocolVersion = options.protocolVersion ?? APP_PROTOCOL_VERSION;
    this.platform = options.platform ?? Platform.STEREO;
    this.bootloader = options.bootloader ?? Bootloader.V6_1_OR_LATER;
    this.firmwareName = options.firmwareName ?? 'FakePedal';
    this.firmwareVersion = options.firmwareVersion ?? 'v0.0.0-fake';
    this.types = options.types ?? DEMO_TYPES;
    this.effectKeys = options.effects ?? DEMO_EFFECTS;
    this.maxItemsPerPage = Math.min(255, options.maxItemsPerPage ?? 255);
    this.logBufferSize = options.logBufferSize ?? 16;
    this.bootloaderDelayMs = options.bootloaderDelayMs ?? 10;
    this.now = options.now ?? (() => Date.now());
    this.startTime = this.now();
    this.maxPayload = MAX_PAYLOAD;

    this.reader = new FrameReader();
    this.connected = false;
    this.inBootloader = false;
    this.logLevel = LogLevel.INFO;
    /** @type {{ level: number, time: number, dropped: number, text: string }[]} */
    this.logBuffer = [];
    this.dropped = 0;

    this.instances = this.effectKeys.map((k) => new EffectInstance(this.types, k));
    this.mode = Mode.EFFECT;
    this.effectIndex = this.instances.length ? 0 : NO_EFFECT;
    this.presetSlot = 0;
    this.bypassed = false;
    this.metronome = false;
    this.expressionVolume = false;
    this.presetMenuOpen = false;
    /** Effect and values from before preset mode. @type {{ effectIndex: number, values: Map<string, number>[] } | null} */
    this.saved = null;
    /** @type {(PresetRecord | null)[]} */
    this.presets = new Array(PRESET_SLOTS).fill(null);

    this.subscribed = false;
    /** @type {ReturnType<FakePedal['stateFields']> | null} */
    this.lastState = null;
    /** @type {Map<string, number> | null} */
    this.lastValues = null;
    this.lastValuesEffect = NO_EFFECT;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.ticker = null;

    /** Faults to inject, for tests. */
    this.faults = { dropReplies: 0, corruptNextReply: false, storageFails: false };
    /** Every message sent, decoded, for tests to inspect. @type {(Message & { seq: number })[]} */
    this.sent = [];

    transport.onData = (chunk) => this.receive(chunk);
    transport.onClose = () => this.goneAway();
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
    const introduced = /** @type {Record<number, number>} */ (INTRODUCED_IN)[type];
    if (introduced === undefined || introduced > this.protocolVersion) {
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
    const payload = encodePedalMessage({ type, ...fields });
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

  /** The app has gone: stop notifications and buffer logs again. */
  goneAway() {
    this.connected = false;
    this.subscribed = false;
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
    if (this.connected && this.transport.isOpen && this.transport.peerOpen) {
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

  // ------------------------------------------------------------ state

  current() {
    return this.effectIndex === NO_EFFECT ? null : this.instances[this.effectIndex] ?? null;
  }

  stateFields() {
    let flags = 0;
    if (this.bypassed) flags |= StateFlag.BYPASSED;
    if (this.mode === Mode.PRESET && this.presetStatus(this.presetSlot) !== PresetStatus.VALID) {
      flags |= StateFlag.PRESET_EMPTY_OR_INVALID;
    }
    if (this.metronome) flags |= StateFlag.METRONOME;
    if (this.expressionVolume) flags |= StateFlag.EXPRESSION_VOLUME;
    return { mode: this.mode, effectIndex: this.effectIndex, presetSlot: this.presetSlot, flags };
  }

  /** Sends STATE as a reply; notifications then need not repeat it. @param {number} seq */
  replyState(seq) {
    const s = this.stateFields();
    this.lastState = s;
    this.reply(seq, MsgType.STATE, s);
  }

  /** @param {number} slot */
  presetStatus(slot) {
    const rec = this.presets[slot];
    if (!rec) return PresetStatus.EMPTY;
    const index = this.effectKeys.indexOf(rec.effectKey);
    if (index < 0 || this.instances[index].type.schemaVersion !== rec.schemaVersion) return PresetStatus.INVALID;
    return PresetStatus.VALID;
  }

  /** Loads the selected slot, in preset mode. */
  applyPreset() {
    const rec = this.presets[this.presetSlot];
    if (!rec || this.presetStatus(this.presetSlot) !== PresetStatus.VALID) {
      // An empty or invalid slot mutes the effect. Choice: no effect selected.
      this.switchEffect(NO_EFFECT);
      return;
    }
    const index = this.effectKeys.indexOf(rec.effectKey);
    const inst = this.instances[index];
    inst.resetToDefaults();
    for (const e of rec.entries) inst.set(0, e.id, e.value);
    inst.derive();
    this.switchEffect(index);
  }

  leavePresetMode() {
    if (this.saved) {
      this.saved.values.forEach((snap, i) => this.instances[i].restore(snap));
      this.switchEffect(this.saved.effectIndex);
    }
    this.saved = null;
    this.mode = Mode.EFFECT;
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

      case MsgType.SET_PARAMETER:
        this.setParameter(seq, req);
        return;

      case MsgType.SELECT_EFFECT:
        if (req.effectIndex >= this.instances.length) throw refuse(ErrorCode.BAD_PAYLOAD);
        if (this.mode === Mode.TUNER || this.mode === Mode.SETTINGS || this.presetMenuOpen) {
          throw refuse(ErrorCode.BAD_STATE);
        }
        if (this.mode === Mode.PRESET) this.leavePresetMode();
        this.switchEffect(req.effectIndex);
        this.replyState(seq);
        return;

      case MsgType.SET_BYPASS:
        if (this.mode !== Mode.EFFECT && this.mode !== Mode.PRESET) throw refuse(ErrorCode.BAD_STATE);
        this.bypassed = req.bypassed;
        this.replyState(seq);
        return;

      case MsgType.LOAD_PRESET:
        if (req.slot >= PRESET_SLOTS) throw refuse(ErrorCode.BAD_PAYLOAD);
        if (this.mode === Mode.TUNER || this.mode === Mode.SETTINGS || this.presetMenuOpen) {
          throw refuse(ErrorCode.BAD_STATE);
        }
        if (this.mode === Mode.EFFECT) {
          this.saved = { effectIndex: this.effectIndex, values: this.instances.map((i) => i.snapshot()) };
          this.mode = Mode.PRESET;
        }
        this.presetSlot = req.slot;
        this.applyPreset();
        this.replyState(seq);
        return;

      case MsgType.SUBSCRIBE:
        this.subscribed = req.on;
        this.lastValues = null;
        this.replyState(seq);
        this.resnapshotValues();
        return;

      case MsgType.GET_PRESET: {
        if (req.slot >= PRESET_SLOTS) throw refuse(ErrorCode.BAD_PAYLOAD);
        const status = this.presetStatus(req.slot);
        this.reply(seq, MsgType.PRESET, { slot: req.slot, status, record: this.presets[req.slot] });
        return;
      }

      case MsgType.PUT_PRESET:
        if (req.slot >= PRESET_SLOTS) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.checkPresetRecord(req.record);
        this.writeSlot(req.slot, structuredClone(req.record));
        this.reply(seq, MsgType.ACK, {});
        return;

      case MsgType.DELETE_PRESET:
        if (req.slot >= PRESET_SLOTS) throw refuse(ErrorCode.BAD_PAYLOAD);
        this.writeSlot(req.slot, null);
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

  /** @param {number} seq @param {number} start */
  listEffects(seq, start) {
    const total = this.instances.length;
    // Choice: start equal to total is allowed (an empty page); past it is not.
    if (start > total) throw refuse(ErrorCode.BAD_PAYLOAD);
    const all = this.instances.map((inst) => ({
      key: inst.type.key, name: inst.type.name,
      flags: inst.nodes.length > 1 ? 1 : 0, schemaVersion: inst.type.schemaVersion,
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
    if (this.mode !== Mode.EFFECT || req.effectIndex !== this.effectIndex) throw refuse(ErrorCode.BAD_STATE);
    const inst = /** @type {EffectInstance} */ (this.current());
    if (!inst.nodes[req.node] || !inst.param(req.node, req.id) || !Number.isFinite(req.value)) {
      throw refuse(ErrorCode.BAD_PAYLOAD);
    }
    if (req.node !== 0) throw refuse(ErrorCode.NOT_SUPPORTED);
    const applied = inst.set(0, req.id, req.value);
    inst.derive();
    // No notification for this parameter: the reply carries it.
    if (this.lastValues && this.lastValuesEffect === this.effectIndex) this.lastValues.set(keyOf(0, req.id), applied);
    this.reply(seq, MsgType.VALUES_CHANGED, { effectIndex: this.effectIndex, entries: [{ node: 0, id: req.id, value: applied }] });
  }

  /** @param {PresetRecord} rec */
  checkPresetRecord(rec) {
    if (presetRecordProblems(rec).length) throw refuse(ErrorCode.BAD_PAYLOAD);
    const index = this.effectKeys.indexOf(rec.effectKey);
    if (index < 0) throw refuse(ErrorCode.BAD_PAYLOAD);
    const inst = this.instances[index];
    if (inst.type.schemaVersion !== rec.schemaVersion) throw refuse(ErrorCode.BAD_PAYLOAD);
    const seen = new Set();
    for (const e of rec.entries) {
      const p = inst.param(e.node, e.id);
      if (e.node !== 0 || !p || seen.has(e.id) || !Number.isFinite(e.value)) throw refuse(ErrorCode.BAD_PAYLOAD);
      if (e.value < Math.fround(p.min) || e.value > Math.fround(p.max)) throw refuse(ErrorCode.BAD_PAYLOAD);
      if ((p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) && !Number.isInteger(e.value)) {
        throw refuse(ErrorCode.BAD_PAYLOAD);
      }
      seen.add(e.id);
    }
  }

  /** @param {number} slot @param {PresetRecord | null} rec */
  writeSlot(slot, rec) {
    if (this.presetMenuOpen) throw refuse(ErrorCode.BAD_STATE);
    if (this.faults.storageFails) throw refuse(ErrorCode.STORAGE_FAILED);
    this.presets[slot] = rec;
    if (this.mode === Mode.PRESET && this.presetSlot === slot) this.applyPreset();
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
    if (!l || l.mode !== s.mode || l.effectIndex !== s.effectIndex || l.presetSlot !== s.presetSlot || l.flags !== s.flags) {
      this.send(MsgType.STATE, 0, s);
      this.lastState = s;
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
   * Turns a knob on the pedal: sets the node 0 parameter bound to it.
   * @param {number} control Knob index from 0
   * @param {number} value
   * @returns {number} The value applied
   */
  turnKnob(control, value) {
    const inst = this.current();
    if (!inst) throw new Error('no current effect');
    const p = inst.type.params.find((q) => q.binding === Binding.KNOB && q.control === control);
    if (!p) throw new Error(`no parameter on knob ${control}`);
    const applied = inst.set(0, p.id, value);
    inst.derive();
    return applied;
  }

  /** Presses footswitch-style effect selection on the pedal. @param {number} index */
  selectEffectOnPedal(index) {
    if (this.mode === Mode.PRESET) this.leavePresetMode();
    this.switchEffect(index);
  }

  /** @param {number} mode */
  setMode(mode) {
    if (this.mode === Mode.PRESET && mode !== Mode.PRESET) this.leavePresetMode();
    this.mode = mode;
  }

  /** @param {boolean} open */
  setPresetMenuOpen(open) {
    this.presetMenuOpen = open;
  }

  /** @param {boolean} on */
  setMetronome(on) {
    this.metronome = on;
  }
}
