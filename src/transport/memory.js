// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { TransportClosedError } from './transport.js';

/** @typedef {import('./transport.js').CloseReason} CloseReason */

/**
 * In-memory transport: two connected ends, one for the app and one for the
 * fake pedal. Bytes written at one end arrive at the other asynchronously, in
 * order, split into chunks of `chunkSize` bytes (default: as written) to test
 * reassembly. Used by the tests and by demo mode.
 */
export class MemoryTransport {
  /**
   * @param {string} label 'app' or 'pedal', for messages
   * @param {{ chunkSize?: number }} options
   */
  constructor(label, options) {
    this.label = label;
    this.chunkSize = options.chunkSize ?? 0;
    this.isOpen = false;
    /** @type {MemoryTransport | null} */
    this.peer = null;
    /** @type {(chunk: Uint8Array) => void} */
    this.onData = () => {};
    /** @type {(reason: CloseReason, err?: Error) => void} */
    this.onClose = () => {};
    /** Bytes written by this end, for tests to inspect. @type {Uint8Array[]} */
    this.written = [];
  }

  async open() {
    this.isOpen = true;
  }

  /** Whether the other end is open, i.e. something is reading. */
  get peerOpen() {
    return this.peer?.isOpen ?? false;
  }

  /** @param {Uint8Array} bytes */
  async write(bytes) {
    if (!this.isOpen) throw new TransportClosedError(`${this.label} transport is not open`);
    const copy = bytes.slice();
    this.written.push(copy);
    const peer = this.peer;
    if (!peer) return;
    const size = this.chunkSize > 0 ? this.chunkSize : copy.length;
    for (let i = 0; i < copy.length; i += size) {
      const chunk = copy.subarray(i, i + size);
      // Microtasks run in order, so chunks arrive in the order written.
      queueMicrotask(() => {
        if (peer.isOpen) peer.onData(chunk);
      });
    }
  }

  async close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.onClose('closed');
  }

  /**
   * Delivers bytes to this end as if received, for example garbage.
   * @param {Uint8Array} bytes
   */
  inject(bytes) {
    queueMicrotask(() => {
      if (this.isOpen) this.onData(bytes);
    });
  }

  /** Simulates the cable being pulled: both ends close as 'disconnected'. */
  disconnect() {
    for (const end of [this, this.peer]) {
      if (end && end.isOpen) {
        end.isOpen = false;
        end.onClose('disconnected');
      }
    }
  }
}

/**
 * Creates a connected pair of in-memory transports.
 * @param {{ chunkSize?: number }} [options]
 * @returns {{ app: MemoryTransport, pedal: MemoryTransport }}
 */
export function createMemoryPair(options = {}) {
  const app = new MemoryTransport('app', options);
  const pedal = new MemoryTransport('pedal', options);
  app.peer = pedal;
  pedal.peer = app;
  return { app, pedal };
}
