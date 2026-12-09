// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * The interface every transport implements: a byte pipe to the pedal. The
 * protocol code depends only on this, never on Web Serial or WebUSB.
 *
 * Received bytes are pushed to `onData` in chunks of any size; frames may be
 * split across chunks or several may arrive in one. `onClose` is called once
 * when the transport stops: 'closed' after close(), 'disconnected' when the
 * device went away, 'error' for a fatal read error.
 *
 * @typedef {'closed' | 'disconnected' | 'error'} CloseReason
 *
 * @typedef {object} Transport
 * @property {() => Promise<void>} open
 * @property {(bytes: Uint8Array) => Promise<void>} write Rejects if not open
 * @property {() => Promise<void>} close
 * @property {boolean} isOpen
 * @property {(chunk: Uint8Array) => void} onData Set by the user of the transport
 * @property {(reason: CloseReason, err?: Error) => void} onClose Set by the user of the transport
 */

/** Thrown when writing to a transport that is not open. */
export class TransportClosedError extends Error {
  constructor(message = 'transport is not open') {
    super(message);
    this.name = 'TransportClosedError';
  }
}

export {};
