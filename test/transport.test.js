// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPair } from '../src/transport/memory.js';
import { WebSerialTransport } from '../src/transport/web-serial.js';
import { TransportClosedError } from '../src/transport/transport.js';
import { settle } from './helpers.js';

test('memory pair delivers in order and in chunks', async () => {
  const { app, pedal } = createMemoryPair({ chunkSize: 2 });
  await app.open();
  await pedal.open();
  const chunks = [];
  pedal.onData = (c) => chunks.push([...c]);
  await app.write(Uint8Array.of(1, 2, 3, 4, 5));
  await app.write(Uint8Array.of(6));
  await settle();
  assert.deepEqual(chunks, [[1, 2], [3, 4], [5], [6]]);
});

test('memory pair: writing when closed rejects, and disconnect closes both ends', async () => {
  const { app, pedal } = createMemoryPair();
  await assert.rejects(app.write(Uint8Array.of(1)), TransportClosedError);
  await app.open();
  await pedal.open();
  assert.equal(pedal.peerOpen, true);
  const reasons = [];
  app.onClose = (r) => reasons.push(['app', r]);
  pedal.onClose = (r) => reasons.push(['pedal', r]);
  app.disconnect();
  assert.deepEqual(reasons, [['app', 'disconnected'], ['pedal', 'disconnected']]);
});

/**
 * A stand-in for a Web Serial SerialPort built on web streams.
 */
function fakePort() {
  let controller;
  const written = [];
  const listeners = new Map();
  const port = {
    readable: null,
    writable: null,
    opened: false,
    async open() {
      this.opened = true;
      this.readable = new ReadableStream({ start: (c) => { controller = c; } });
      this.writable = new WritableStream({ write: (chunk) => { written.push([...chunk]); } });
    },
    async close() {
      this.opened = false;
      this.readable = null;
      this.writable = null;
    },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  return {
    port,
    written,
    receive: (bytes) => controller.enqueue(bytes),
    fail: (err) => controller.error(err),
    unplug() {
      listeners.get('disconnect')?.();
      controller.error(new Error('device lost'));
    },
  };
}

test('Web Serial transport reads, writes and closes', async () => {
  const f = fakePort();
  const t = new WebSerialTransport(f.port);
  const got = [];
  const reasons = [];
  t.onData = (c) => got.push([...c]);
  t.onClose = (r) => reasons.push(r);
  await t.open();
  f.receive(Uint8Array.of(1, 2));
  await t.write(Uint8Array.of(9, 8));
  await settle();
  assert.deepEqual(got, [[1, 2]]);
  assert.deepEqual(f.written, [[9, 8]]);
  await t.close();
  assert.deepEqual(reasons, ['closed']);
  assert.equal(f.port.opened, false);
  await assert.rejects(t.write(Uint8Array.of(1)), TransportClosedError);
});

test('Web Serial transport reports a pulled cable once', async () => {
  const f = fakePort();
  const t = new WebSerialTransport(f.port);
  const reasons = [];
  t.onClose = (r) => reasons.push(r);
  await t.open();
  f.unplug();
  await settle(5);
  assert.deepEqual(reasons, ['disconnected']);
});

test('Web Serial transport: a lost device (NetworkError) is a disconnect', async () => {
  const f = fakePort();
  const t = new WebSerialTransport(f.port);
  const reasons = [];
  t.onClose = (r) => reasons.push(r);
  await t.open();
  // As Chrome does: the read fails before any disconnect event.
  f.port.readable = null;
  const lost = new Error('The device has been lost.');
  lost.name = 'NetworkError';
  f.fail(lost);
  await settle(5);
  assert.deepEqual(reasons, ['disconnected']);
});

test('Web Serial transport reports a fatal read error', async () => {
  const f = fakePort();
  const t = new WebSerialTransport(f.port);
  const reasons = [];
  t.onClose = (r) => reasons.push(r);
  await t.open();
  // After an error this fake provides no new stream, so the loop ends.
  f.port.readable = null;
  f.fail(new Error('broken'));
  await settle(5);
  assert.deepEqual(reasons, ['error']);
});
