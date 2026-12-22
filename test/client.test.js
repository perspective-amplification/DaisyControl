// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConnectionClosedError, DEFAULT_TIMEOUT_MS, FLASH_WRITE_TIMEOUT_MS, PedalClient, PedalError, ProtocolError, TimeoutError,
} from '../src/link/client.js';
import { encodeFrame, FrameReader } from '../src/link/frame.js';
import { encodePedalMessage } from '../src/link/messages.js';
import { APP_PROTOCOL_VERSION, ErrorCode, LogLevel, MsgType } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { collect, connect, settle } from './helpers.js';

/**
 * A pedal end that answers with whatever the test says, to provoke faults the
 * fake pedal does not produce.
 */
async function scripted(respond, timeoutMs = 100) {
  const { app, pedal } = createMemoryPair();
  await app.open();
  await pedal.open();
  const reader = new FrameReader();
  const received = [];
  /** @param {number} type @param {number} seq @param {object} fields */
  const send = (type, seq, fields = {}) =>
    pedal.write(encodeFrame({ type, seq, payload: encodePedalMessage({ type, ...fields }) }));
  /** @param {number} type @param {number} seq @param {Uint8Array} payload */
  const raw = (type, seq, payload) => pedal.write(encodeFrame({ type, seq, payload }));
  pedal.onData = (chunk) => {
    for (const ev of reader.push(chunk)) {
      if (ev.kind === 'frame') {
        received.push(ev.frame);
        respond(ev.frame, send, raw);
      }
    }
  };
  return { app, pedal, client: new PedalClient(app, { timeoutMs }), received, send };
}

test('hello returns INFO and the features of the pedal version', async () => {
  const { client } = await connect();
  const info = await client.hello();
  assert.equal(info.protocolVersion, APP_PROTOCOL_VERSION);
  assert.equal(info.firmwareName, 'FakePedal');
  assert.deepEqual(info.features, { version: 22, supported: true, older: false, newer: false });
  assert.equal(info.oldestAppVersion, 22);
});

test('works when bytes arrive one at a time', async () => {
  const { client } = await connect({ chunkSize: 1 });
  const info = await client.hello();
  assert.equal(info.firmwareVersion, 'v0.0.0-fake');
  const pong = await client.ping(Uint8Array.of(1, 2, 3));
  assert.deepEqual([...pong.data], [1, 2, 3]);
});

test('sequence numbers run 1 to 255 and wrap to 1, never 0', async () => {
  const { client, received } = await scripted((f, send) => send(MsgType.PONG, f.seq, { data: new Uint8Array(0) }));
  for (let i = 0; i < 257; i++) await client.ping();
  const seqs = received.map((f) => f.seq);
  assert.equal(seqs[0], 1);
  assert.equal(seqs[254], 255);
  assert.equal(seqs[255], 1);
  assert.equal(seqs[256], 2);
  assert.ok(!seqs.includes(0));
});

test('ERROR reply becomes a PedalError', async () => {
  const { client } = await connect();
  await client.hello();
  await assert.rejects(client.setLogLevel(9), (err) => {
    assert.ok(err instanceof PedalError);
    assert.equal(err.code, ErrorCode.BAD_PAYLOAD);
    assert.equal(err.codeName, 'BAD_PAYLOAD');
    assert.equal(err.requestType, MsgType.SET_LOG_LEVEL);
    return true;
  });
});

test('timeout when no reply, and a late reply is counted as unmatched', async () => {
  let late;
  const { client, send } = await scripted((f) => { late = f; }, 30);
  const unmatched = collect(client, 'unmatched');
  await assert.rejects(client.ping(), TimeoutError);
  await send(MsgType.PONG, late.seq, { data: new Uint8Array(0) });
  await settle();
  assert.equal(unmatched.length, 1);
  assert.equal(client.stats.unmatched, 1);
});

test('a reply of the wrong type is a ProtocolError', async () => {
  const { client } = await scripted((f, send) => send(MsgType.ACK, f.seq));
  await assert.rejects(client.getState(), ProtocolError);
});

test('an undecodable reply is a ProtocolError', async () => {
  // A STATE three bytes short, answering the request.
  const { client } = await scripted((f, send, raw) => raw(MsgType.STATE, f.seq, Uint8Array.of(0, 1)));
  await assert.rejects(client.getState(), ProtocolError);
  assert.equal(client.stats.undecodable, 1);
});

test('logs and notifications arrive separately while a request is in flight', async () => {
  const { client } = await scripted((f, s) => {
    s(MsgType.LOG, 0, { level: LogLevel.INFO, time: 5, dropped: 0, text: 'hi' });
    s(MsgType.VALUES_CHANGED, 0, { effectIndex: 0, entries: [{ node: 0, id: 1, value: 0.5 }] });
    s(MsgType.ERROR, 0, { code: ErrorCode.BAD_FRAME, requestType: 0 });
    s(MsgType.STATE, f.seq, { mode: 0, effectIndex: 0, soundIndex: 0, flags: 0, soundCount: 1 });
  });
  const logs = collect(client, 'log');
  const notes = collect(client, 'notification');
  const pedalErrors = collect(client, 'pedalError');
  const state = await client.getState();
  assert.equal(state.mode, 0);
  assert.equal(logs[0].text, 'hi');
  assert.equal(notes[0].name, 'VALUES_CHANGED');
  assert.equal(notes[0].seq, 0);
  assert.equal(pedalErrors[0].codeName, 'BAD_FRAME');
});

test('requests are sent one at a time', async () => {
  let inFlight = 0;
  let most = 0;
  const { client } = await scripted((f, send) => {
    inFlight++;
    most = Math.max(most, inFlight);
    setTimeout(() => {
      inFlight--;
      send(MsgType.PONG, f.seq, { data: new Uint8Array(0) });
    }, 2);
  });
  await Promise.all([client.ping(), client.ping(), client.ping(), client.ping()]);
  assert.equal(most, 1);
});

test('a bad frame from the pedal is counted and reading carries on', async () => {
  const { client, app } = await connect();
  const frameErrors = collect(client, 'frameError');
  app.inject(Uint8Array.of(0x13, 0x37, 0x00));
  const info = await client.hello();
  assert.equal(info.protocolVersion, APP_PROTOCOL_VERSION);
  assert.equal(frameErrors.length, 1);
  assert.equal(client.stats.badFrames, 1);
});

test('a message type a later version added is ignored, not reported as a problem', async () => {
  const { client, app } = await connect();
  const frameErrors = collect(client, 'frameError');
  const notifications = collect(client, 'notification');
  app.inject(encodeFrame({ type: 0xb7, seq: 0, payload: Uint8Array.of(1, 2, 3) }));
  const info = await client.hello();
  assert.equal(info.protocolVersion, APP_PROTOCOL_VERSION);
  assert.deepEqual([frameErrors.length, notifications.length, client.stats.unknownTypes], [0, 0, 1]);
});

test('disconnect rejects the waiting request and reports close', async () => {
  const { client, app } = await scripted(() => {}, 1000);
  const closes = collect(client, 'close');
  const p = client.ping();
  await settle();
  app.disconnect();
  await assert.rejects(p, (err) => err instanceof ConnectionClosedError && err.reason === 'disconnected');
  assert.deepEqual(closes.map((c) => c.reason), ['disconnected']);
});

test('writing to a closed transport rejects', async () => {
  const { client } = await connect();
  await client.close();
  await assert.rejects(client.ping());
});

test('timeouts follow the document: 1 s, and 5 s for flash writes', async () => {
  const { app } = createMemoryPair();
  assert.equal(new PedalClient(app).timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(DEFAULT_TIMEOUT_MS, 1000);
  assert.equal(FLASH_WRITE_TIMEOUT_MS, 5000);
  const client = new PedalClient(app);
  const seen = [];
  client.request = (msg, options = {}) => {
    seen.push([msg.type, options.timeoutMs]);
    return Promise.resolve(msg);
  };
  await client.saveSound();
  await client.putPage(MsgType.PUT_SOUNDS, 0, 2, Uint8Array.of(1), false, 3);
  await client.putPage(MsgType.PUT_SOUNDS, 1, 2, Uint8Array.of(1), true, 3);
  await client.putPage(MsgType.PUT_CONFIGURATION, 0, 1, Uint8Array.of(1), true, 3);
  await client.restoreDefaults();
  await client.selectSound(0);
  assert.deepEqual(seen, [
    [MsgType.SAVE_SOUND, 5000], [MsgType.PUT_SOUNDS, undefined], [MsgType.PUT_SOUNDS, 5000],
    [MsgType.PUT_CONFIGURATION, 5000], [MsgType.RESTORE_DEFAULTS, 5000], [MsgType.SELECT_SOUND, undefined],
  ]);
  assert.throws(() => client.putPage(MsgType.SAVE_SOUND, 0, 1, Uint8Array.of(1), true), RangeError);
  assert.throws(() => client.putPage(MsgType.PUT_SOUNDS, 0, 1, Uint8Array.of(1), true), RangeError, 'no list version');
});

test('SETTINGS with sequence number 0 is a notification', async () => {
  const { client, pedal } = await scripted(() => {});
  const notes = collect(client, 'notification');
  await pedal.write(encodeFrame({ type: MsgType.SETTINGS, seq: 0, payload: encodePedalMessage({ type: MsgType.SETTINGS, total: 0, start: 0, records: [] }) }));
  await settle();
  assert.deepEqual(notes.map((n) => [n.name, n.seq]), [['SETTINGS', 0]]);
});
