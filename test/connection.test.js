// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection, describeVersion, explainError } from '../src/model/connection.js';
import { TimeoutError } from '../src/link/client.js';
import { FEATURE_VERSIONS, featuresFor, hasFeature, LogLevel, MsgType, Platform } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { createDemoLink, demoFirmware } from '../src/fake/demo.js';
import { settle } from './helpers.js';

/**
 * A factory making a fresh memory link to a fake pedal each time, keeping the
 * latest pedal for the test to inspect.
 * @param {import('../src/fake/fake-pedal.js').FakePedalOptions} [pedalOptions]
 */
function fakeFactory(pedalOptions) {
  const made = { fake: /** @type {FakePedal | null} */ (null), pedalEnd: null, count: 0 };
  const factory = async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal, pedalOptions);
    made.pedalEnd = pedal;
    made.count++;
    return { transport: app };
  };
  return { factory, made };
}

/** @param {Connection} conn */
function record(conn) {
  const states = [];
  const logs = [];
  conn.on('state', (s) => states.push(s.state));
  conn.on('log', (l) => logs.push(l));
  return { states, logs };
}

const fast = { heartbeatMs: 20, timeoutMs: 15, helloTimeoutMs: 15 };

test('connects: HELLO, INFO, the chosen log level, then connected', async () => {
  const conn = new Connection({ ...fast, logLevel: LogLevel.DEBUG });
  const { states, logs } = record(conn);
  const { factory, made } = fakeFactory();
  const info = await conn.connect(factory, 'demo');
  assert.equal(info.firmwareName, 'FakePedal');
  assert.deepEqual(states, ['connecting', 'connected']);
  assert.equal(conn.message, null, 'nothing to warn about for version 4');
  assert.equal(made.fake.logLevel, LogLevel.DEBUG);
  assert.ok(logs.some((l) => l.source === 'app' && /Connected to FakePedal/.test(l.text)));
  await conn.disconnect();
});

test('pedal logs buffered before connecting arrive as log entries', async () => {
  const conn = new Connection(fast);
  const { logs } = record(conn);
  const { made } = fakeFactory();
  const factory = async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal);
    made.fake.log(LogLevel.WARNING, 'early');
    return { transport: app };
  };
  await conn.connect(factory, 'demo');
  await settle();
  const pedalLogs = logs.filter((l) => l.source === 'pedal');
  assert.deepEqual(pedalLogs.map((l) => [l.level, l.text, l.dropped]), [[LogLevel.WARNING, 'early', 0]]);
  assert.equal(typeof pedalLogs[0].time, 'number');
  await conn.disconnect();
});

test('an older pedal connects, with a message to update its firmware', async () => {
  const conn = new Connection(fast);
  await conn.connect(fakeFactory({ protocolVersion: 4 }).factory, 'demo');
  assert.equal(conn.state, 'connected');
  assert.match(conn.message, /version 4, and this app needs version 17 or later\. Update the firmware/);
  await conn.disconnect();
});

test('describeVersion: from version 17 on, unless the pedal needs a newer app', () => {
  const v = (n, oldest) => describeVersion({ protocolVersion: n, features: featuresFor(n, oldest) });
  assert.deepEqual(v(17), { supported: true, text: null, note: null });
  assert.deepEqual(v(17, null), { supported: true, text: null, note: null }, 'no oldest app version (DaisyFX v0.10.0): 17');
  assert.deepEqual(v(18), { supported: true, text: null, note: null });
  const newer = v(19);
  assert.equal(newer.supported, true, 'a newer firmware works, as far as the app knows it');
  assert.equal(newer.text, null);
  assert.match(newer.note, /version 19, newer than this app knows \(version 18\)/);
  const tooOld = v(19, 19);
  assert.equal(tooOld.supported, false);
  assert.match(tooOld.text, /needs a newer DaisyControl: it works with apps for protocol version 19 or later/);
  assert.equal(v(16).supported, false);
  assert.match(v(16).text, /needs version 17 or later\. Update the firmware/);
  assert.equal(v(0).supported, false);
});

test('features: on from the version that added them, only for a supported pedal', () => {
  const f = featuresFor(17);
  assert.deepEqual([f.version, f.supported, f.older, f.newer, f.appTooOld, f.oldestAppVersion], [17, true, false, false, false, 17]);
  assert.throws(() => hasFeature(f, 'no such feature'), /unknown feature/);
  assert.deepEqual(FEATURE_VERSIONS, { keepLevel: 18 });
  assert.equal(hasFeature(f, 'keepLevel'), false, 'not on a version 17 pedal');
  assert.equal(hasFeature(featuresFor(18), 'keepLevel'), true);
  assert.equal(hasFeature(featuresFor(19), 'keepLevel'), true, 'nor off on a newer one');
  assert.equal(hasFeature(featuresFor(18, 19), 'keepLevel'), false, 'nor on a pedal that needs a newer app');
});

test('a pedal that never answers: back to disconnected with a reason', async () => {
  const conn = new Connection(fast);
  const { states } = record(conn);
  const silent = async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open(); // open, but nothing answers
    return { transport: app };
  };
  await assert.rejects(conn.connect(silent, 'serial', { patienceMs: 40 }), TimeoutError);
  assert.equal(states[0], 'connecting');
  assert.equal(states.at(-1), 'disconnected');
  assert.ok(states.slice(1, -1).every((s) => s === 'connecting'), 'only "waiting" messages in between');
  assert.match(conn.message, /did not answer/);
});

test('a pedal that is still starting: HELLO is sent again until it answers', async () => {
  const conn = new Connection(fast);
  const messages = [];
  conn.on('state', (s) => messages.push(s.message));
  const { factory, made } = fakeFactory();
  const slow = async () => {
    const link = await factory();
    made.fake.faults.dropReplies = 3; // the first three HELLOs go unanswered
    return link;
  };
  await conn.connect(slow, 'serial', { patienceMs: 1000 });
  assert.equal(conn.state, 'connected');
  assert.equal(made.fake.sent.filter((m) => m.type === MsgType.INFO).length, 1);
  assert.ok(messages.some((m) => /still be starting/.test(m ?? '')));
  await conn.disconnect();
});

test('Disconnect while waiting for the pedal cancels the attempt', async () => {
  const conn = new Connection(fast);
  const silent = async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    return { transport: app };
  };
  const attempt = conn.connect(silent, 'serial', { patienceMs: 5000 });
  await settle(30);
  assert.equal(conn.state, 'connecting');
  const started = Date.now();
  await conn.disconnect();
  assert.equal(await attempt, null, 'a cancelled attempt ends with no INFO');
  assert.ok(Date.now() - started < 500, 'did not wait out the patience');
  assert.equal(conn.state, 'disconnected');
});

test('a connection that fails shows the error once, without a doubled full stop', async () => {
  const conn = new Connection(fast);
  const { factory } = fakeFactory();
  let link;
  await conn.connect(async () => (link = await factory()), 'serial');
  link.transport.onClose('error', new Error('Something broke.'));
  assert.equal(conn.state, 'lost');
  assert.equal(conn.message, 'The connection failed: Something broke.');
});

test('a port that cannot be opened is explained', async () => {
  const conn = new Connection(fast);
  const busy = async () => ({
    transport: {
      isOpen: false,
      onData() {}, onClose() {},
      async open() { const e = new Error('Failed to open serial port.'); e.name = 'NetworkError'; throw e; },
      async write() {}, async close() {},
    },
  });
  await assert.rejects(conn.connect(busy, 'serial'));
  assert.equal(conn.state, 'disconnected');
  assert.match(conn.message, /in use by another program/);
});

test('pedal unplugged: lost; reconnect makes a new link and sends HELLO and the level again', async () => {
  const conn = new Connection({ ...fast, logLevel: LogLevel.WARNING });
  const { states } = record(conn);
  const { factory, made } = fakeFactory();
  await conn.connect(factory, 'serial');
  made.pedalEnd.disconnect();
  assert.equal(conn.state, 'lost');
  assert.match(conn.message, /disconnected/);

  await conn.reconnect();
  assert.equal(made.count, 2);
  assert.equal(conn.state, 'connected');
  assert.equal(made.fake.logLevel, LogLevel.WARNING);
  assert.deepEqual(states, ['connecting', 'connected', 'lost', 'connecting', 'connected']);
  await conn.disconnect();
});

test('missed pings: unresponsive, then connected again with HELLO resent', async () => {
  const conn = new Connection(fast);
  const { states } = record(conn);
  const { factory, made } = fakeFactory();
  await conn.connect(factory, 'serial');
  made.fake.faults.dropReplies = 1000;
  await settle(150);
  assert.equal(conn.state, 'unresponsive');
  const hellosBefore = made.fake.sent.filter((m) => m.type === MsgType.INFO).length;
  made.fake.faults.dropReplies = 0;
  await settle(100);
  assert.equal(conn.state, 'connected');
  assert.ok(made.fake.sent.filter((m) => m.type === MsgType.INFO).length > hellosBefore, 'HELLO sent again');
  assert.deepEqual(states.slice(0, 4), ['connecting', 'connected', 'unresponsive', 'connected']);
  await conn.disconnect();
});

test('disconnect stops the heartbeat and is not reported as lost', async () => {
  const conn = new Connection(fast);
  const { states } = record(conn);
  const { factory, made } = fakeFactory();
  await conn.connect(factory, 'serial');
  await settle(50);
  await conn.disconnect();
  const sent = made.fake.sent.length;
  await settle(60);
  assert.equal(made.fake.sent.length, sent, 'no more pings');
  assert.deepEqual(states, ['connecting', 'connected', 'disconnected']);
});

test('setLogLevel sends the level when connected and keeps it otherwise', async () => {
  const conn = new Connection(fast);
  await conn.setLogLevel(LogLevel.ERROR);
  const { factory, made } = fakeFactory();
  await conn.connect(factory, 'serial');
  assert.equal(made.fake.logLevel, LogLevel.ERROR);
  await conn.setLogLevel(LogLevel.DEBUG);
  assert.equal(made.fake.logLevel, LogLevel.DEBUG);
  await conn.disconnect();
});

test('demo link: connects, and disposing stops the fake pedal', async () => {
  const conn = new Connection(fast);
  const { logs } = record(conn);
  let link;
  await conn.connect(async () => (link = await createDemoLink({ logEveryMs: 10 })), 'demo');
  await settle(40);
  assert.ok(logs.some((l) => l.source === 'pedal' && /Demo pedal started/.test(l.text)));
  assert.ok(link.fake.ticker !== null);
  await conn.disconnect();
  assert.equal(link.fake.ticker, null);
});

test('the demo pedal starts its new firmware after a simulated update, on the build written', async () => {
  const saved = { ...demoFirmware };
  const conn = new Connection({ ...fast, heartbeatMs: 0 });
  /** @type {any} */
  let fake;
  const factory = async () => {
    const link = await createDemoLink({ fake, logEveryMs: 1e6 });
    fake = link.fake;
    return link;
  };
  try {
    await conn.connect(factory, 'demo');
    assert.equal(conn.info.platform, Platform.STEREO);
    fake.settingValues.set(0, 432);
    await conn.client.enterBootloader();
    await settle(300);
    assert.equal(fake.inBootloader, true);
    demoFirmware.version = 'v9.9.9';
    demoFirmware.platform = Platform.AMP;
    await conn.reconnect();
    assert.equal(conn.state, 'connected');
    assert.equal(conn.info.firmwareVersion, 'v9.9.9');
    assert.equal(conn.info.platform, Platform.AMP);
    // Settings kept by ID; the amp build's cab settings from their defaults
    assert.equal(fake.settingValues.get(0), 432);
    assert.ok(fake.settings.some((s) => s.id === 4));
  } finally {
    Object.assign(demoFirmware, saved);
    await conn.disconnect();
  }
});

test('explainError', () => {
  assert.match(explainError(new TimeoutError(1, 5)), /did not answer/);
  assert.match(explainError(new Error('boom')), /boom/);
});

test('a request that times out makes the connection greet the pedal and start again', async () => {
  const conn = new Connection({ ...fast, heartbeatMs: 0 });
  const { factory, made } = fakeFactory();
  await conn.connect(factory, 'demo');
  const states = [];
  conn.on('state', (s) => states.push(s.state));
  made.fake.faults.dropReplies = 1;
  await assert.rejects(conn.client.getState(), TimeoutError);
  await settle(30);
  assert.equal(made.fake.sent.filter((m) => m.type === MsgType.INFO).length, 2, 'HELLO again');
  assert.deepEqual(states, ['connected'], 'reported connected again, so everything is read again');
  await conn.disconnect();
});
