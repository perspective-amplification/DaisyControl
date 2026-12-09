// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { TransportClosedError } from './transport.js';

/** @typedef {import('./transport.js').CloseReason} CloseReason */

/**
 * The parts of the Web Serial SerialPort this transport uses. Declared here
 * because Web Serial is not in the standard DOM type definitions.
 * @typedef {object} SerialPortLike
 * @property {(options: { baudRate: number }) => Promise<void>} open
 * @property {() => Promise<void>} close
 * @property {ReadableStream<Uint8Array> | null} readable
 * @property {WritableStream<Uint8Array> | null} writable
 * @property {(type: string, listener: () => void) => void} addEventListener
 * @property {(type: string, listener: () => void) => void} removeEventListener
 */

/**
 * @typedef {object} SerialLike
 * @property {(options?: object) => Promise<SerialPortLike>} requestPort
 * @property {() => Promise<SerialPortLike[]>} getPorts
 */

/**
 * The browser's Web Serial object, or null if the browser has none.
 * @param {Navigator} [nav]
 * @returns {SerialLike | null}
 */
export function webSerial(nav = globalThis.navigator) {
  const serial = /** @type {{ serial?: SerialLike } | undefined} */ (nav)?.serial;
  return serial ?? null;
}

/**
 * Asks the user to choose a serial port. Must be called from a user gesture
 * (a click). No device filter is applied: the protocol document does not give
 * the pedal's USB IDs.
 * @param {SerialLike} serial
 */
export function requestPort(serial) {
  return serial.requestPort();
}

/**
 * Ports the user has already allowed this site to use.
 * @param {SerialLike} serial
 */
export function knownPorts(serial) {
  return serial.getPorts();
}

/**
 * Transport over a Web Serial port the user has already chosen. The protocol
 * ignores baud rate and line settings, so any value works.
 */
export class WebSerialTransport {
  /**
   * @param {SerialPortLike} port
   * @param {{ baudRate?: number }} [options]
   */
  constructor(port, options = {}) {
    this.port = port;
    this.baudRate = options.baudRate ?? 115200;
    this.isOpen = false;
    /** @type {(chunk: Uint8Array) => void} */
    this.onData = () => {};
    /** @type {(reason: CloseReason, err?: Error) => void} */
    this.onClose = () => {};
    /** @type {ReadableStreamDefaultReader<Uint8Array> | null} */
    this.reader = null;
    /** @type {Promise<void> | null} */
    this.readLoopDone = null;
    this.closing = false;
    this.closed = false;
    /** @type {Promise<void>} */
    this.writeChain = Promise.resolve();
    this.handleDisconnect = () => this.finish('disconnected');
  }

  async open() {
    if (this.isOpen) return;
    await this.port.open({ baudRate: this.baudRate });
    this.isOpen = true;
    this.closing = false;
    this.closed = false;
    this.port.addEventListener('disconnect', this.handleDisconnect);
    this.readLoopDone = this.readLoop();
  }

  async readLoop() {
    /** @type {Error | undefined} */
    let fatal;
    // After a non-fatal error (such as a buffer overrun) the port provides a
    // new readable stream; carry on reading from it.
    while (this.port.readable && !this.closing) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) this.onData(value);
        }
      } catch (err) {
        fatal = /** @type {Error} */ (err);
      } finally {
        this.reader.releaseLock();
        this.reader = null;
      }
    }
    if (this.closing) return;
    // Chrome reports a removed device as a NetworkError ("The device has been
    // lost."), often before the port's disconnect event: that is a disconnect.
    if (!fatal || fatal.name === 'NetworkError') this.finish('disconnected');
    else this.finish('error', fatal);
  }

  /** @param {Uint8Array} bytes */
  write(bytes) {
    const next = this.writeChain.then(async () => {
      if (!this.isOpen || !this.port.writable) throw new TransportClosedError();
      const writer = this.port.writable.getWriter();
      try {
        await writer.write(bytes);
      } finally {
        writer.releaseLock();
      }
    });
    this.writeChain = next.catch(() => {});
    return next;
  }

  async close() {
    if (!this.isOpen) return;
    this.closing = true;
    try {
      await this.reader?.cancel();
    } catch { /* already gone */ }
    await this.readLoopDone;
    await this.writeChain;
    try {
      await this.port.close();
    } catch { /* the device may already have gone */ }
    this.finish('closed');
  }

  /** @param {CloseReason} reason @param {Error} [err] */
  finish(reason, err) {
    if (this.closed) return;
    this.closed = true;
    this.isOpen = false;
    this.port.removeEventListener('disconnect', this.handleDisconnect);
    if (reason !== 'closed') {
      // Release the port so it can be opened again if the device returns.
      // Best effort: not yet checked against a real device (roadmap phase 2).
      this.closing = true;
      void Promise.resolve(this.reader?.cancel()).catch(() => {})
        .then(() => this.readLoopDone)
        .then(() => this.port.close())
        .catch(() => {});
    }
    this.onClose(reason, err);
  }
}
