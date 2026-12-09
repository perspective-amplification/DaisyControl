// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { DecodeError } from './bytes.js';
import { FrameReader, encodeFrame } from './frame.js';
import { decodePedalMessage, encodeRequest } from './messages.js';
import {
  APP_PROTOCOL_VERSION, MsgType, REPLY_TYPES, errorName, featuresFor, isPedalType, typeName,
} from './protocol.js';

/** @typedef {import('./messages.js').Message} Message */
/** @typedef {import('./messages.js').PresetRecord} PresetRecord */
/** @typedef {import('../transport/transport.js').Transport} Transport */
/** @typedef {import('../transport/transport.js').CloseReason} CloseReason */

/** The pedal answered a request with ERROR. */
export class PedalError extends Error {
  /** @param {number} code @param {number} requestType */
  constructor(code, requestType) {
    super(`pedal refused ${typeName(requestType)}: ${errorName(code)}`);
    this.name = 'PedalError';
    this.code = code;
    this.codeName = errorName(code);
    this.requestType = requestType;
  }
}

/** No reply arrived in time. */
export class TimeoutError extends Error {
  /** @param {number} requestType @param {number} ms */
  constructor(requestType, ms) {
    super(`no reply to ${typeName(requestType)} within ${ms} ms`);
    this.name = 'TimeoutError';
    this.requestType = requestType;
  }
}

/** The connection closed while a request was waiting. */
export class ConnectionClosedError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(`connection ${reason}`);
    this.name = 'ConnectionClosedError';
    this.reason = reason;
  }
}

/** The pedal's reply broke the protocol: wrong type or undecodable. */
export class ProtocolError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ProtocolError';
  }
}

/**
 * Events:
 * - `log` (Message LOG)
 * - `notification` (Message STATE or VALUES_CHANGED that does not answer the
 *   request in flight; `seq` is 0 for a notification proper)
 * - `pedalError` (Message ERROR with sequence number 0: a frame the pedal could not read)
 * - `frameError` ({ reason, message }: a frame the app could not read)
 * - `unmatched` (Message: a reply that answers no request, for example after a timeout)
 * - `close` ({ reason, error })
 * @typedef {'log' | 'notification' | 'pedalError' | 'frameError' | 'unmatched' | 'close'} ClientEvent
 */

/**
 * @typedef {object} Pending
 * @property {number} seq
 * @property {number} type
 * @property {(m: Message) => void} resolve
 * @property {(e: Error) => void} reject
 * @property {ReturnType<typeof setTimeout>} timer
 */

/**
 * The request layer. Sends one request at a time (the protocol does not say a
 * pedal accepts more), numbers them 1 to 255 wrapping, matches replies by
 * sequence number and type, and delivers logs and notifications separately.
 */
export class PedalClient {
  /**
   * @param {Transport} transport An open or about-to-be-opened transport
   * @param {{ timeoutMs?: number }} [options] Default reply timeout: 500 ms,
   *   the app's choice since the protocol gives none
   */
  constructor(transport, options = {}) {
    this.transport = transport;
    this.timeoutMs = options.timeoutMs ?? 500;
    this.reader = new FrameReader();
    this.lastSeq = 0;
    /** @type {Pending | null} */
    this.pending = null;
    /** @type {Promise<unknown>} */
    this.queue = Promise.resolve();
    /** @type {Map<ClientEvent, Set<(arg: any) => void>>} */
    this.listeners = new Map();
    /** Counts of things that went wrong without failing a request. */
    this.stats = { badFrames: 0, tooLong: 0, undecodable: 0, unmatched: 0 };
    /** The pedal's INFO, after hello(). @type {Message | null} */
    this.info = null;

    transport.onData = (chunk) => this.receive(chunk);
    transport.onClose = (reason, error) => this.handleClose(reason, error);
  }

  /**
   * @param {ClientEvent} event
   * @param {(arg: any) => void} fn
   * @returns {() => void} Call to remove the listener
   */
  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** @param {ClientEvent} event @param {any} arg */
  emit(event, arg) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(arg);
      } catch (err) {
        console.error(`DaisyControl: ${event} listener failed`, err);
      }
    }
  }

  nextSeq() {
    this.lastSeq = this.lastSeq >= 255 ? 1 : this.lastSeq + 1;
    return this.lastSeq;
  }

  /**
   * Sends a request and waits for its reply. Requests are queued and sent one
   * at a time.
   * @param {Message} msg
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<Message>} The decoded reply
   */
  request(msg, options = {}) {
    const run = () => this.send(msg, options.timeoutMs ?? this.timeoutMs);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  /**
   * @param {Message} msg
   * @param {number} timeoutMs
   * @returns {Promise<Message>}
   */
  send(msg, timeoutMs) {
    const payload = encodeRequest(msg);
    const seq = this.nextSeq();
    const bytes = encodeFrame({ type: msg.type, seq, payload });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.seq === seq) this.pending = null;
        reject(new TimeoutError(msg.type, timeoutMs));
      }, timeoutMs);
      this.pending = { seq, type: msg.type, resolve, reject, timer };
      this.transport.write(bytes).catch((err) => {
        if (this.pending?.seq !== seq) return;
        clearTimeout(timer);
        this.pending = null;
        reject(err);
      });
    });
  }

  /** @param {Uint8Array} chunk */
  receive(chunk) {
    for (const ev of this.reader.push(chunk)) {
      if (ev.kind === 'error') {
        if (ev.reason === 'tooLong') this.stats.tooLong++;
        else this.stats.badFrames++;
        this.emit('frameError', { reason: ev.reason, message: ev.message });
        continue;
      }
      this.handleFrame(ev.frame);
    }
  }

  /** @param {import('./frame.js').Frame} frame */
  handleFrame({ type, seq, payload }) {
    const p = this.pending;
    const answers = p !== null && seq !== 0 && seq === p.seq;

    /** @type {Message} */
    let msg;
    try {
      if (!isPedalType(type)) throw new DecodeError(`pedal sent app message type ${typeName(type)}`);
      msg = decodePedalMessage(type, payload);
    } catch (err) {
      if (!(err instanceof DecodeError)) throw err;
      this.stats.undecodable++;
      if (answers) {
        this.settle(p, new ProtocolError(`reply to ${typeName(p.type)}: ${err.message}`));
      } else {
        this.emit('frameError', { reason: 'undecodable', message: err.message });
      }
      return;
    }
    msg.seq = seq;

    if (answers) {
      if (type === MsgType.ERROR) {
        this.settle(p, new PedalError(msg.code, msg.requestType));
      } else if ((REPLY_TYPES[p.type] ?? []).includes(type)) {
        this.settle(p, null, msg);
      } else {
        this.settle(p, new ProtocolError(`${typeName(p.type)} answered with ${typeName(type)}`));
      }
      return;
    }

    if (type === MsgType.LOG) {
      this.emit('log', msg);
    } else if (type === MsgType.STATE || type === MsgType.VALUES_CHANGED) {
      // Whether or not it answers anything, it says how the pedal is now.
      if (seq !== 0) this.stats.unmatched++;
      this.emit('notification', msg);
    } else if (type === MsgType.ERROR && seq === 0) {
      this.emit('pedalError', msg);
    } else {
      this.stats.unmatched++;
      this.emit('unmatched', msg);
    }
  }

  /**
   * @param {Pending} p
   * @param {Error | null} err
   * @param {Message} [msg]
   */
  settle(p, err, msg) {
    clearTimeout(p.timer);
    if (this.pending === p) this.pending = null;
    if (err) p.reject(err);
    else p.resolve(/** @type {Message} */ (msg));
  }

  /** @param {CloseReason} reason @param {Error} [error] */
  handleClose(reason, error) {
    this.reader.reset();
    const p = this.pending;
    if (p) this.settle(p, new ConnectionClosedError(reason));
    this.emit('close', { reason, error });
  }

  /** Closes the transport. */
  close() {
    return this.transport.close();
  }

  // ------------------------------------------------------------ requests

  /**
   * Sends HELLO and returns INFO with the features of the pedal's protocol
   * version. Send it each time the port is opened.
   * @param {number} [version]
   */
  async hello(version = APP_PROTOCOL_VERSION) {
    const info = await this.request({ type: MsgType.HELLO, version });
    this.info = info;
    return { ...info, features: featuresFor(info.protocolVersion) };
  }

  /** @param {Uint8Array} [data] */
  ping(data = new Uint8Array(0)) {
    return this.request({ type: MsgType.PING, data });
  }

  /** @param {number} level 0 error, 1 warning, 2 info, 3 debug */
  setLogLevel(level) {
    return this.request({ type: MsgType.SET_LOG_LEVEL, level });
  }

  getState() {
    return this.request({ type: MsgType.GET_STATE });
  }

  /** One page of the effect list. See paging.js for the whole list. @param {number} start */
  listEffectsPage(start) {
    return this.request({ type: MsgType.LIST_EFFECTS, start });
  }

  /** @param {number} effectIndex @param {number} start */
  describeEffectPage(effectIndex, start) {
    return this.request({ type: MsgType.DESCRIBE_EFFECT, effectIndex, start });
  }

  /** @param {number} effectIndex @param {number} start */
  getValuesPage(effectIndex, start) {
    return this.request({ type: MsgType.GET_VALUES, effectIndex, start });
  }

  /**
   * Sets a parameter of node 0 of the current effect. The reply holds the
   * value the pedal applied, which may be clamped or rounded.
   * @param {number} effectIndex @param {number} node @param {number} id @param {number} value
   */
  setParameter(effectIndex, node, id, value) {
    return this.request({ type: MsgType.SET_PARAMETER, effectIndex, node, id, value });
  }

  /** @param {number} effectIndex */
  selectEffect(effectIndex) {
    return this.request({ type: MsgType.SELECT_EFFECT, effectIndex });
  }

  /** @param {boolean} bypassed */
  setBypass(bypassed) {
    return this.request({ type: MsgType.SET_BYPASS, bypassed });
  }

  /** @param {number} slot */
  loadPreset(slot) {
    return this.request({ type: MsgType.LOAD_PRESET, slot });
  }

  /** @param {boolean} on */
  subscribe(on) {
    return this.request({ type: MsgType.SUBSCRIBE, on });
  }

  /** @param {number} slot */
  getPreset(slot) {
    return this.request({ type: MsgType.GET_PRESET, slot });
  }

  // The three requests below change or erase something on the pedal. Call
  // them only in response to an explicit user action with a confirmation that
  // says what will change; never on load, reconnect or a timer.

  /**
   * Replaces a preset slot. Writing takes up to about 100 ms, during which the
   * pedal passes the signal through dry.
   * @param {number} slot @param {PresetRecord} record
   */
  putPreset(slot, record) {
    return this.request({ type: MsgType.PUT_PRESET, slot, record });
  }

  /** Empties a preset slot. @param {number} slot */
  deletePreset(slot) {
    return this.request({ type: MsgType.DELETE_PRESET, slot });
  }

  /** Restarts the pedal into its bootloader's update mode; the port then goes away. */
  enterBootloader() {
    return this.request({ type: MsgType.ENTER_BOOTLOADER });
  }
}
