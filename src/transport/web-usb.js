// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { TransportClosedError } from './transport.js';

/** @typedef {import('./transport.js').CloseReason} CloseReason */

/**
 * The pedal's USB serial device (DaisyFX docs/protocol.md): STMicroelectronics'
 * IDs, which other devices also use, so HELLO confirms it is a pedal.
 */
export const PEDAL_USB = Object.freeze({ vendorId: 0x0483, productId: 0x5740 });

/** USB class codes: CDC communications, and CDC data. */
const CLASS_CDC_COMM = 0x02;
const CLASS_CDC_DATA = 0x0a;

/**
 * A step of opening the pedal over WebUSB that failed, with the browser's own
 * error, so the page can say which step and why (found needed on the tablet,
 * 2026-12-19, where the browser's NetworkError alone said too little).
 */
export class UsbStepError extends Error {
  /** @param {string} step What was being done @param {unknown} cause The browser's error */
  constructor(step, cause) {
    const c = /** @type {{ name?: string, message?: string }} */ (cause ?? {});
    const why = [c.message, c.name && c.name !== 'Error' ? `(${c.name})` : ''].filter(Boolean).join(' ');
    super(`Could not ${step}${why ? `: ${why}` : '.'}`);
    this.name = 'UsbStepError';
    this.step = step;
    this.cause = cause;
  }
}

/**
 * Runs one step of opening, turning its failure into a UsbStepError.
 * @template T @param {string} step @param {() => Promise<T>} fn @returns {Promise<T>}
 */
async function usbStep(step, fn) {
  try {
    return await fn();
  } catch (err) {
    throw err instanceof UsbStepError ? err : new UsbStepError(step, err);
  }
}

/**
 * The CDC communications interface's number, or null.
 * @param {UsbConfigurationLike | null | undefined} configuration
 */
export function findCdcComm(configuration) {
  for (const iface of configuration?.interfaces ?? []) {
    if ((iface.alternates ?? []).some((a) => a.interfaceClass === CLASS_CDC_COMM)) return iface.interfaceNumber;
  }
  return null;
}

/**
 * The parts of WebUSB's USBDevice this transport uses. Declared here because
 * WebUSB is not in the standard DOM type definitions.
 * @typedef {object} UsbEndpointLike
 * @property {number} endpointNumber
 * @property {'in' | 'out'} direction
 * @property {'bulk' | 'interrupt' | 'isochronous'} type
 * @property {number} packetSize
 *
 * @typedef {object} UsbAlternateLike
 * @property {number} alternateSetting
 * @property {number} interfaceClass
 * @property {UsbEndpointLike[]} endpoints
 *
 * @typedef {object} UsbInterfaceLike
 * @property {number} interfaceNumber
 * @property {UsbAlternateLike[]} alternates
 * @property {boolean} [claimed]
 *
 * @typedef {object} UsbConfigurationLike
 * @property {number} configurationValue
 * @property {UsbInterfaceLike[]} interfaces
 *
 * @typedef {object} UsbDeviceLike
 * @property {number} vendorId
 * @property {number} productId
 * @property {string} [productName]
 * @property {boolean} opened
 * @property {UsbConfigurationLike | null} configuration
 * @property {UsbConfigurationLike[]} configurations
 * @property {() => Promise<void>} open
 * @property {() => Promise<void>} close
 * @property {(value: number) => Promise<void>} selectConfiguration
 * @property {(n: number) => Promise<void>} claimInterface
 * @property {(n: number) => Promise<void>} releaseInterface
 * @property {(n: number, alt: number) => Promise<void>} selectAlternateInterface
 * @property {(ep: number, length: number) => Promise<{ status: string, data?: DataView }>} transferIn
 * @property {(ep: number, data: Uint8Array) => Promise<{ status: string, bytesWritten: number }>} transferOut
 * @property {(direction: 'in' | 'out', ep: number) => Promise<void>} clearHalt
 *
 * @typedef {object} UsbLike
 * @property {(options: { filters: object[] }) => Promise<UsbDeviceLike>} requestDevice
 * @property {() => Promise<UsbDeviceLike[]>} getDevices
 * @property {(type: string, listener: (event: { device: UsbDeviceLike }) => void) => void} addEventListener
 * @property {(type: string, listener: (event: { device: UsbDeviceLike }) => void) => void} removeEventListener
 */

/**
 * The browser's WebUSB object, or null if the browser has none.
 * @param {Navigator} [nav]
 * @returns {UsbLike | null}
 */
export function webUsb(nav = globalThis.navigator) {
  const usb = /** @type {{ usb?: UsbLike } | undefined} */ (nav)?.usb;
  return usb ?? null;
}

/**
 * Asks the user to choose the pedal, listing only devices with its USB IDs.
 * Must be called from a user gesture (a click).
 * @param {UsbLike} usb
 */
export function requestPedalDevice(usb) {
  return usb.requestDevice({ filters: [{ ...PEDAL_USB }] });
}

/**
 * Pedals the user has already allowed this site to use, in their serial mode
 * (not in update mode).
 * @param {UsbLike} usb
 */
export async function knownPedalDevices(usb) {
  const devices = await usb.getDevices();
  return devices.filter((d) => d.vendorId === PEDAL_USB.vendorId && d.productId === PEDAL_USB.productId);
}

/**
 * The CDC data interface and its bulk endpoints, read from a configuration's
 * descriptors, or null if it has none.
 * @param {UsbConfigurationLike | null | undefined} configuration
 * @returns {{ interfaceNumber: number, alternateSetting: number, inEndpoint: number, outEndpoint: number, packetSize: number } | null}
 */
export function findCdcData(configuration) {
  for (const iface of configuration?.interfaces ?? []) {
    for (const alt of iface.alternates ?? []) {
      if (alt.interfaceClass !== CLASS_CDC_DATA) continue;
      const bulkIn = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in');
      const bulkOut = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out');
      if (bulkIn && bulkOut) {
        return {
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alt.alternateSetting,
          inEndpoint: bulkIn.endpointNumber,
          outEndpoint: bulkOut.endpointNumber,
          packetSize: bulkIn.packetSize || 64,
        };
      }
    }
  }
  return null;
}

/**
 * Transport over the pedal's USB serial interface through WebUSB, for
 * browsers whose Web Serial offers no USB serial port (Chrome on Android).
 * The pedal ignores line settings and control lines (DaisyFX
 * docs/protocol.md), so only the data interface's bulk endpoints are used.
 */
export class WebUsbTransport {
  /**
   * @param {UsbDeviceLike} device A device the user has chosen
   * @param {UsbLike | null} [usb] For the browser's disconnect event
   */
  constructor(device, usb = null) {
    this.device = device;
    this.usb = usb;
    this.isOpen = false;
    /** @type {(chunk: Uint8Array) => void} */
    this.onData = () => {};
    /** @type {(reason: CloseReason, err?: Error) => void} */
    this.onClose = () => {};
    /** @type {ReturnType<typeof findCdcData>} */
    this.data = null;
    /** The communications interface, if it had to be claimed too. @type {number | null} */
    this.comm = null;
    /** @type {Promise<void> | null} */
    this.readLoopDone = null;
    this.closing = false;
    this.closed = false;
    /** @type {Promise<void>} */
    this.writeChain = Promise.resolve();
    /** @param {{ device: UsbDeviceLike }} event */
    this.handleDisconnect = (event) => {
      if (event.device === this.device) this.finish('disconnected');
    };
  }

  async open() {
    if (this.isOpen) return;
    const device = this.device;
    if (!device.opened) await usbStep('open the pedal’s USB device', () => device.open());
    try {
      if (!device.configuration) {
        const first = device.configurations[0];
        if (!first) throw new UsbStepError('use the USB device: it has no configuration', null);
        await usbStep('select the USB device’s configuration', () => device.selectConfiguration(first.configurationValue));
      }
      const data = findCdcData(device.configuration);
      if (!data) throw new UsbStepError('find a serial data interface: the device may not be a pedal, or may be in update mode', null);
      try {
        await device.claimInterface(data.interfaceNumber);
      } catch (first) {
        // Some systems let go of the serial data interface only once the
        // communications interface is claimed too: try that, then again.
        const comm = findCdcComm(device.configuration);
        if (comm === null) throw new UsbStepError(`claim the pedal’s serial interface (interface ${data.interfaceNumber})`, first);
        await usbStep(`claim the pedal’s serial interface (interface ${data.interfaceNumber}; claiming the communications interface ${comm} first also failed)`, () => device.claimInterface(comm));
        this.comm = comm;
        await usbStep(`claim the pedal’s serial interface (interface ${data.interfaceNumber}, after the communications interface ${comm})`, () => device.claimInterface(data.interfaceNumber));
      }
      if (data.alternateSetting !== 0) {
        await usbStep('select the serial interface’s setting', () => device.selectAlternateInterface(data.interfaceNumber, data.alternateSetting));
      }
      this.data = data;
    } catch (err) {
      this.data = null;
      await this.release();
      throw err;
    }
    this.isOpen = true;
    this.closing = false;
    this.closed = false;
    this.usb?.addEventListener('disconnect', this.handleDisconnect);
    this.readLoopDone = this.readLoop();
  }

  async readLoop() {
    const data = /** @type {NonNullable<ReturnType<typeof findCdcData>>} */ (this.data);
    // Several packets a read, so a burst of log lines arrives in few calls
    const length = data.packetSize * 16;
    while (!this.closing && !this.closed) {
      try {
        const result = await this.device.transferIn(data.inEndpoint, length);
        if (result.status === 'stall') {
          await this.device.clearHalt('in', data.inEndpoint);
          continue;
        }
        const view = result.data;
        if (view && view.byteLength) {
          this.onData(new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice());
        }
      } catch (err) {
        if (this.closing || this.closed) return;
        const e = /** @type {Error} */ (err);
        // A removed device, or one closed under us: Chrome's NotFoundError
        // ("The device was disconnected.") or NetworkError
        if (e.name === 'NotFoundError' || e.name === 'NetworkError' || e.name === 'AbortError') this.finish('disconnected');
        else this.finish('error', e);
        return;
      }
    }
  }

  /** @param {Uint8Array} bytes */
  write(bytes) {
    const next = this.writeChain.then(async () => {
      if (!this.isOpen || !this.data) throw new TransportClosedError();
      const result = await this.device.transferOut(this.data.outEndpoint, bytes);
      if (result.status === 'stall') {
        await this.device.clearHalt('out', this.data.outEndpoint);
        throw new Error('The pedal did not accept the data (USB stall).');
      }
    });
    this.writeChain = next.catch(() => {});
    return next;
  }

  async close() {
    if (!this.isOpen) return;
    this.closing = true;
    await this.writeChain;
    // Releasing the interface ends the read waiting in transferIn
    await this.release();
    await this.readLoopDone;
    this.finish('closed');
  }

  async release() {
    try {
      if (this.data) await this.device.releaseInterface(this.data.interfaceNumber);
    } catch { /* already gone */ }
    try {
      if (this.comm !== null) await this.device.releaseInterface(this.comm);
    } catch { /* already gone */ }
    this.comm = null;
    try {
      await this.device.close();
    } catch { /* already gone */ }
  }

  /** @param {CloseReason} reason @param {Error} [err] */
  finish(reason, err) {
    if (this.closed) return;
    this.closed = true;
    this.isOpen = false;
    this.usb?.removeEventListener('disconnect', this.handleDisconnect);
    if (reason !== 'closed') {
      // Let the device be opened again if it comes back
      this.closing = true;
      void this.release();
    }
    this.onClose(reason, err);
  }
}
