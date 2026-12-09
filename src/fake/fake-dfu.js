// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { APP_ADDRESS, FirmwareError, MAX_APP_SIZE, STORAGE_BASE, checkWriteRange } from '../firmware/checks.js';

/** @typedef {import('../firmware/dfu.js').DfuPort} DfuPort */
/** @typedef {import('../firmware/checks.js').MemorySegment} MemorySegment */

/**
 * A made-up memory map for the fake update-mode device: internal flash (not
 * writable here, standing in for the bootloader's own area), then external
 * flash in 4 KB sectors up to the storage area, then the storage area. It is
 * NOT the real Daisy bootloader's descriptor, which this app has not seen.
 * @type {{ segments: MemorySegment[] }}
 */
export const FAKE_MEMORY_MAP = {
  segments: [
    { start: 0x08000000, end: 0x08020000, sectorSize: 0x20000, writable: false, erasable: false },
    { start: 0x90000000, end: STORAGE_BASE, sectorSize: 4096, writable: true, erasable: true },
    { start: STORAGE_BASE, end: 0x90800000, sectorSize: 4096, writable: true, erasable: true },
  ],
};

/**
 * @typedef {object} FakeDfuOptions
 * @property {boolean} [allowed] Whether the browser is already allowed to use the device (default true)
 * @property {boolean} [present] Whether the device appears at all (default true)
 * @property {number} [appearAfterMs] How soon it appears (default 0)
 * @property {number} [stepMs] Time per progress step while writing (default 0)
 * @property {'access' | 'write' | null} [fail] Make opening or writing fail
 * @property {{ segments: MemorySegment[] }} [map]
 */

/**
 * A DfuPort that writes nothing: for tests and the demo. It applies the same
 * range check as the real writer, and records what it was asked to write.
 * @param {FakeDfuOptions} [options]
 */
export function createFakeDfu(options = {}) {
  const device = /** @type {USBDevice} */ (/** @type {unknown} */ ({ vendorId: 0x0483, productId: 0xdf11, productName: 'Fake DFU' }));
  const state = {
    allowed: options.allowed ?? true,
    present: options.present ?? true,
    /** @type {{ address: number, bytes: Uint8Array }[]} */
    writes: [],
    requests: 0,
  };
  const appear = () => new Promise((r) => setTimeout(r, options.appearAfterMs ?? 0));
  /** @type {DfuPort & { state: typeof state }} */
  const port = {
    state,
    available: () => true,
    async findAllowed() {
      return state.allowed && state.present && !(options.appearAfterMs) ? device : null;
    },
    async request() {
      state.requests++;
      if (!state.present) throw new DOMException('No device selected.', 'NotFoundError');
      state.allowed = true;
      return device;
    },
    async waitForAllowed(signal) {
      await appear();
      if (signal.aborted) throw new DOMException('Stopped.', 'AbortError');
      if (state.allowed && state.present) return device;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Stopped.', 'AbortError')));
      });
    },
    async write(d, bytes, report) {
      if (d !== device) throw new FirmwareError('Unknown device.');
      if (options.fail === 'access') {
        throw Object.assign(new FirmwareError('The browser could not open the pedal in update mode (Access denied). On Windows this usually means the WinUSB driver is not installed.'), { driver: true });
      }
      if (bytes.length === 0 || bytes.length > MAX_APP_SIZE) throw new FirmwareError('Refusing to write: bad firmware size.');
      checkWriteRange(options.map ?? FAKE_MEMORY_MAP, bytes.length);
      report.log('Fake update device: nothing is really written.');
      const steps = 20;
      for (let i = 1; i <= steps; i++) {
        if (options.stepMs) await new Promise((r) => setTimeout(r, options.stepMs));
        if (options.fail === 'write' && i === steps / 2) throw new FirmwareError('Fake write failure.');
        report.progress(Math.round((bytes.length * i) / steps), bytes.length);
      }
      state.writes.push({ address: APP_ADDRESS, bytes: bytes.slice() });
    },
  };
  return port;
}
