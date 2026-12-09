// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Writing firmware over WebUSB DFU, with the vendored webdfu
 * (vendor/webdfu/dfu.js and dfuse.js, loaded by index.html as plain scripts
 * that define the globals `dfu` and `dfuse`). Ported from DaisyFX
 * tools/link-test/dfu-update.js. The safety checks are in checks.js and are
 * applied here again just before writing, whatever the caller checked.
 */

import { APP_ADDRESS, DFU_USB, FirmwareError, MAX_APP_SIZE, checkWriteRange, chooseInterface } from './checks.js';

/**
 * What the updater needs from WebUSB, so tests can give it a fake.
 * @typedef {object} DfuPort
 * @property {() => boolean} available
 * @property {() => Promise<USBDevice | null>} findAllowed A device the browser may already use, if present
 * @property {() => Promise<USBDevice>} request Opens the browser's chooser; needs a click
 * @property {(signal: AbortSignal) => Promise<USBDevice>} waitForAllowed
 * @property {(device: USBDevice, bytes: Uint8Array, report: DfuReport) => Promise<void>} write
 */

/**
 * @typedef {object} DfuReport
 * @property {(text: string) => void} log
 * @property {(done: number, total: number) => void} progress
 */

/** @returns {any} */
function webdfu() {
  const g = /** @type {any} */ (globalThis);
  if (!g.dfu || !g.dfuse) throw new FirmwareError('The firmware writer (webdfu) did not load.');
  return { dfu: g.dfu, dfuse: g.dfuse };
}

/** @param {USBDevice} d */
const isDfuDevice = (d) => d.vendorId === DFU_USB.vendorId && d.productId === DFU_USB.productId;

/** @returns {USB | null} */
function usb() {
  return typeof navigator !== 'undefined' && 'usb' in navigator ? navigator.usb : null;
}

/**
 * Turns an error from WebUSB or webdfu (which throws strings) into an Error,
 * with a hint when it looks like the Windows driver is missing.
 * @param {unknown} err
 */
export function usbError(err) {
  const e = err instanceof Error ? err : new Error(String(err));
  if (e.name === 'SecurityError' || /access denied|unable to claim|failed to open/i.test(e.message)) {
    return Object.assign(new FirmwareError(`The browser could not open the pedal in update mode (${e.message}). On Windows this usually means the WinUSB driver is not installed.`), { driver: true });
  }
  return e;
}

/** The WebUSB implementation of DfuPort. @type {DfuPort} */
export const webUsbDfu = {
  available: () => usb() !== null,

  async findAllowed() {
    const u = usb();
    if (!u) return null;
    return (await u.getDevices()).find(isDfuDevice) ?? null;
  },

  async request() {
    const u = usb();
    if (!u) throw new FirmwareError('This browser has no WebUSB, so it cannot update firmware. Use Chrome or Edge.');
    return u.requestDevice({ filters: [DFU_USB] });
  },

  waitForAllowed(signal) {
    const u = usb();
    return new Promise((resolve, reject) => {
      if (!u) {
        reject(new FirmwareError('This browser has no WebUSB.'));
        return;
      }
      /** @type {ReturnType<typeof setInterval> | undefined} */
      let timer;
      /** @param {USBDevice | null} device @param {Error} [error] */
      const finish = (device, error) => {
        clearInterval(timer);
        u.removeEventListener('connect', onConnect);
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(/** @type {USBDevice} */ (device));
      };
      const onConnect = (/** @type {USBConnectionEvent} */ e) => { if (isDfuDevice(e.device)) finish(e.device); };
      const onAbort = () => finish(null, new DOMException('Stopped waiting for the pedal.', 'AbortError'));
      if (signal.aborted) {
        onAbort();
        return;
      }
      u.addEventListener('connect', onConnect);
      signal.addEventListener('abort', onAbort);
      // Also poll: catches a device that is already present.
      timer = setInterval(async () => {
        const d = await webUsbDfu.findAllowed().catch(() => null);
        if (d) finish(d);
      }, 100);
    });
  },

  async write(usbDevice, bytes, report) {
    const { dfu, dfuse } = webdfu();
    if (bytes.length === 0 || bytes.length > MAX_APP_SIZE) throw new FirmwareError('Refusing to write: bad firmware size.');
    try {
      let interfaces = dfu.findDeviceDfuInterfaces(usbDevice);
      if (interfaces.length === 0) throw new FirmwareError('The device has no DFU interface.');
      // Some platforms do not report interface names; read them directly.
      if (interfaces.some((/** @type {any} */ i) => i.name === null)) {
        const probe = new dfu.Device(usbDevice, interfaces[0]);
        await probe.device_.open();
        const names = await probe.readInterfaceNames();
        for (const intf of interfaces) {
          const conf = intf.configuration.configurationValue;
          intf.name = names[conf]?.[intf.interface.interfaceNumber]?.[intf.alternate.alternateSetting] ?? null;
        }
      }
      const { item: settings, name } = chooseInterface(interfaces.map((/** @type {any} */ i) => {
        let map = null;
        try { map = i.name ? dfuse.parseMemoryDescriptor(i.name) : null; } catch { map = null; }
        return { name: i.name, map, item: i };
      }));
      report.log(`Update interface: ${name}`);

      const device = new dfuse.Device(usbDevice, settings);
      // webdfu erases and writes using its own parse of the same descriptor;
      // check that parse, the one actually used.
      checkWriteRange(device.memoryInfo, bytes.length);
      device.startAddress = APP_ADDRESS;
      device.logDebug = () => {};
      device.logInfo = (/** @type {string} */ t) => report.log(t);
      device.logWarning = (/** @type {string} */ t) => report.log(t);
      device.logError = (/** @type {string} */ t) => report.log(t);
      device.logProgress = (/** @type {number} */ done, /** @type {number} */ total) => report.progress(done, total);

      await device.open();
      try {
        let transferSize = 1024;
        try {
          const config = dfu.parseConfigurationDescriptor(await device.readConfigurationDescriptor(0));
          for (const d of config.descriptors) if (d.bDescriptorType === 0x21 && d.wTransferSize) transferSize = d.wTransferSize;
        } catch { /* keep the default */ }
        let status = await device.getStatus();
        if (status.state === dfu.dfuERROR) {
          await device.clearStatus();
          status = await device.getStatus();
        }
        if (status.state !== dfu.dfuIDLE) await device.abortToIdle();
        if (device.startAddress !== APP_ADDRESS) throw new FirmwareError('Refusing to write: wrong start address.');
        await device.do_download(transferSize, bytes.slice().buffer, true);
      } finally {
        await device.close().catch(() => {});
      }
    } catch (err) {
      throw usbError(err);
    }
  },
};
