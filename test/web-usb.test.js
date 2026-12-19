// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

// The WebUSB transport (src/transport/web-usb.js), against a fake USBDevice
// shaped as the pedal's USB serial device is: a CDC communications interface
// and a CDC data interface with two bulk endpoints. The fake passes bytes to
// and from a memory transport, so a whole connection to the fake pedal runs
// over it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEDAL_USB, UsbStepError, WebUsbTransport, findCdcComm, findCdcData, knownPedalDevices, requestPedalDevice } from '../src/transport/web-usb.js';
import { TransportClosedError } from '../src/transport/transport.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { Connection, explainError } from '../src/model/connection.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { settle } from './helpers.js';

/** A configuration as a CDC ACM device describes itself. */
function cdcConfiguration({ dataInterface = 1, inEp = 1, outEp = 1 } = {}) {
  return {
    configurationValue: 1,
    interfaces: [
      { interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0x02, endpoints: [{ endpointNumber: 2, direction: 'in', type: 'interrupt', packetSize: 8 }] }] },
      { interfaceNumber: dataInterface, alternates: [{ alternateSetting: 0, interfaceClass: 0x0a, endpoints: [
        { endpointNumber: outEp, direction: 'out', type: 'bulk', packetSize: 64 },
        { endpointNumber: inEp, direction: 'in', type: 'bulk', packetSize: 64 },
      ] }] },
    ],
  };
}

/**
 * A fake USBDevice whose data endpoints carry bytes to `peer` (a memory
 * transport end) and back.
 */
function fakeDevice({ configuration = cdcConfiguration(), selected = true } = {}) {
  const { app, pedal } = createMemoryPair();
  /** @type {Uint8Array[]} */
  const incoming = [];
  /** @type {(() => void)[]} */
  const waiting = [];
  const wake = () => { for (const w of waiting.splice(0)) w(); };
  app.onData = (chunk) => { incoming.push(chunk); wake(); };
  const log = [];
  const device = {
    vendorId: PEDAL_USB.vendorId,
    productId: PEDAL_USB.productId,
    opened: false,
    configuration: selected ? configuration : null,
    configurations: [configuration],
    claimed: /** @type {number[]} */ ([]),
    gone: false,
    async open() { log.push('open'); this.opened = true; await app.open(); },
    async close() { log.push('close'); this.opened = false; wake(); },
    async selectConfiguration(v) { log.push(`config ${v}`); this.configuration = configuration; },
    async claimInterface(n) { log.push(`claim ${n}`); this.claimed.push(n); },
    async releaseInterface(n) { log.push(`release ${n}`); this.claimed = this.claimed.filter((x) => x !== n); wake(); },
    async selectAlternateInterface() {},
    async clearHalt() {},
    async transferIn(ep, length) {
      for (;;) {
        if (this.gone) throw Object.assign(new Error('The device was disconnected.'), { name: 'NotFoundError' });
        if (!this.opened || !this.claimed.length) throw Object.assign(new Error('The transfer was cancelled.'), { name: 'AbortError' });
        if (incoming.length) {
          const chunk = incoming.shift();
          const take = chunk.slice(0, length);
          if (chunk.length > length) incoming.unshift(chunk.slice(length));
          return { status: 'ok', data: new DataView(take.buffer, take.byteOffset, take.byteLength) };
        }
        await new Promise((r) => waiting.push(r));
      }
    },
    async transferOut(ep, data) {
      if (this.gone) throw Object.assign(new Error('The device was disconnected.'), { name: 'NotFoundError' });
      await app.write(data);
      return { status: 'ok', bytesWritten: data.length };
    },
    unplug() { this.gone = true; wake(); },
  };
  return { device, pedalEnd: pedal, log };
}

/** A fake navigator.usb holding the given devices. */
function fakeUsb(devices) {
  const listeners = new Map();
  return {
    requested: /** @type {object[]} */ ([]),
    async requestDevice(options) { this.requested.push(options); return devices[0]; },
    async getDevices() { return devices; },
    addEventListener(type, fn) { listeners.set(fn, type); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    emit(type, device) { for (const [fn, t] of listeners) if (t === type) fn({ device }); },
    get listenerCount() { return listeners.size; },
  };
}

test('the CDC data interface and its endpoints are read from the descriptors', () => {
  assert.deepEqual(findCdcData(cdcConfiguration()), { interfaceNumber: 1, alternateSetting: 0, inEndpoint: 1, outEndpoint: 1, packetSize: 64 });
  assert.deepEqual(findCdcData(cdcConfiguration({ dataInterface: 3, inEp: 5, outEp: 4 })), { interfaceNumber: 3, alternateSetting: 0, inEndpoint: 5, outEndpoint: 4, packetSize: 64 });
  // Update mode (DFU) has no data interface
  assert.equal(findCdcData({ configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xfe, endpoints: [] }] }] }), null);
  assert.equal(findCdcData(null), null);
});

test('the chooser lists only the pedal’s USB IDs, and known devices exclude update mode', async () => {
  const { device } = fakeDevice();
  const dfu = { ...device, productId: 0xdf11 };
  const usb = fakeUsb([device, dfu]);
  await requestPedalDevice(usb);
  assert.deepEqual(usb.requested, [{ filters: [{ vendorId: 0x0483, productId: 0x5740 }] }]);
  assert.deepEqual(await knownPedalDevices(usb), [device]);
});

test('open claims the data interface; bytes go both ways; close releases it', async () => {
  const { device, pedalEnd, log } = fakeDevice({ selected: false });
  await pedalEnd.open();
  const usb = fakeUsb([device]);
  const t = new WebUsbTransport(device, usb);
  const got = [];
  const reasons = [];
  t.onData = (c) => got.push(...c);
  t.onClose = (r) => reasons.push(r);
  await t.open();
  assert.deepEqual(log.slice(0, 3), ['open', 'config 1', 'claim 1']);
  assert.equal(usb.listenerCount, 1);

  const toPedal = [];
  pedalEnd.onData = (c) => toPedal.push(...c);
  await t.write(Uint8Array.of(1, 2, 3));
  await settle();
  assert.deepEqual(toPedal, [1, 2, 3]);
  await pedalEnd.write(Uint8Array.of(9, 8, 7));
  await settle();
  assert.deepEqual(got, [9, 8, 7]);

  await t.close();
  assert.deepEqual(reasons, ['closed']);
  assert.ok(log.includes('release 1') && log.at(-1) === 'close');
  assert.equal(usb.listenerCount, 0);
  await assert.rejects(t.write(Uint8Array.of(1)), TransportClosedError);
});

test('a device with no serial data interface is refused and closed', async () => {
  const { device, log } = fakeDevice({ configuration: { configurationValue: 1, interfaces: [] } });
  const t = new WebUsbTransport(device);
  await assert.rejects(t.open(), /Could not find a serial data interface/);
  assert.equal(log.at(-1), 'close');
  assert.equal(t.isOpen, false);
});

test('unplugging is reported as disconnected, once', async () => {
  const { device, pedalEnd } = fakeDevice();
  await pedalEnd.open();
  const usb = fakeUsb([device]);
  const t = new WebUsbTransport(device, usb);
  const reasons = [];
  t.onClose = (r) => reasons.push(r);
  await t.open();
  device.unplug();
  usb.emit('disconnect', device);
  await settle(10);
  assert.deepEqual(reasons, ['disconnected']);
  assert.equal(t.isOpen, false);
});

test('a whole connection to the fake pedal runs over WebUSB', async () => {
  const { device, pedalEnd } = fakeDevice();
  await pedalEnd.open();
  const fake = new FakePedal(pedalEnd, { firmwareName: 'DaisyFX', firmwareVersion: 'v1.1.0' });
  const usb = fakeUsb([device]);
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 500 });
  await conn.connect(() => ({ transport: new WebUsbTransport(device, usb) }), 'serial');
  assert.equal(conn.state, 'connected');
  assert.equal(conn.info.firmwareVersion, 'v1.1.0');
  assert.ok(fake.connected);
  await conn.disconnect();
  assert.equal(conn.state, 'disconnected');
  assert.deepEqual(device.claimed, []);
});

const browserError = (name, message) => Object.assign(new Error(message), { name });

test('a failed step is named, with the browser’s own words, and shown as such', async () => {
  const { device, log } = fakeDevice();
  device.open = async () => { throw browserError('SecurityError', 'Access denied.'); };
  const t = new WebUsbTransport(device);
  const err = await t.open().catch((e) => e);
  assert.ok(err instanceof UsbStepError);
  assert.equal(err.message, 'Could not open the pedal’s USB device: Access denied. (SecurityError)');
  assert.equal(explainError(err), err.message, 'not the general port wording');
  assert.deepEqual(log, []);
  // The general wording keeps the browser's message too
  assert.match(explainError(browserError('NetworkError', 'Unable to claim interface.')), /in use by another program.*The browser said: Unable to claim interface\./);
});

test('if the data interface will not be claimed alone, the communications interface is claimed first', async () => {
  assert.equal(findCdcComm(cdcConfiguration()), 0);
  const { device, pedalEnd, log } = fakeDevice();
  await pedalEnd.open();
  const claim = device.claimInterface.bind(device);
  device.claimInterface = async (n) => {
    if (n === 1 && !device.claimed.includes(0)) { log.push('refuse 1'); throw browserError('NetworkError', 'Unable to claim interface.'); }
    return claim(n);
  };
  const t = new WebUsbTransport(device);
  await t.open();
  assert.deepEqual(log, ['open', 'refuse 1', 'claim 0', 'claim 1']);
  await t.close();
  assert.ok(log.includes('release 1') && log.includes('release 0'));
  assert.deepEqual(device.claimed, []);
});

test('if neither claim works, the error says so and everything is let go', async () => {
  const { device, log } = fakeDevice();
  device.claimInterface = async (n) => { log.push(`refuse ${n}`); throw browserError('NetworkError', 'Unable to claim interface.'); };
  const t = new WebUsbTransport(device);
  const err = await t.open().catch((e) => e);
  assert.match(err.message, /^Could not claim the pedal’s serial interface \(interface 1; claiming the communications interface 0 first also failed\): Unable to claim interface\. \(NetworkError\)$/);
  assert.deepEqual(log, ['open', 'refuse 1', 'refuse 0', 'close']);
  assert.equal(t.isOpen, false);
});
