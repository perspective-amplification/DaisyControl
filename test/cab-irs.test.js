// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PedalError } from '../src/link/client.js';
import { putCabIr } from '../src/link/paging.js';
import { ErrorCode, Mode, MsgType, Platform } from '../src/link/protocol.js';
import { encodeCabIr } from '../src/link/records.js';
import { CabIrStore } from '../src/model/cab-irs.js';
import { Connection } from '../src/model/connection.js';
import { PedalSession } from '../src/model/session.js';
import { SettingsStore } from '../src/model/settings.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { lengthText, playingText } from '../src/ui/cab-panel.js';
import { connect, settle } from './helpers.js';

const long = (name = 'Long') => ({ name, gain: 0.5, samples: new Float32Array(2048).fill(0.25) });

async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

async function setup(pedalOptions = { platform: Platform.AMP }) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const settings = new SettingsStore(conn, session, { editIntervalMs: 5 });
  const store = new CabIrStore(conn, session, settings);
  const messages = [];
  store.on('message', (m) => { if (m) messages.push(m); });
  let fake = /** @type {FakePedal} */ (/** @type {unknown} */ (null));
  await conn.connect(async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    fake = new FakePedal(pedal, pedalOptions);
    return { transport: app };
  }, 'demo');
  await until(() => store.slots !== null && settings.settings !== null && session.state !== null);
  return { conn, session, settings, store, messages, fake };
}

test('fake pedal: storing, listing and deleting', async () => {
  const { client, fake } = await connect({ pedal: { platform: Platform.AMP } });
  await client.hello();
  const progress = [];
  await putCabIr(client, 2, encodeCabIr(long()), (sent, total) => progress.push([sent, total]));
  assert.equal(progress.length, Math.ceil(progress[0][1] / 503), 'pages filled');
  let m = await client.getCabIrs();
  assert.deepEqual([m.slots.length, m.maxSamples, m.playing], [8, 2048, 0]);
  assert.deepEqual(m.slots[2], { samples: 2048, name: 'Long' });
  await client.setSetting(11, 3);
  assert.equal((await client.getCabIrs()).playing, 3);
  await client.deleteCabIr(2);
  m = await client.getCabIrs();
  assert.deepEqual([m.playing, m.slots[2].samples, fake.settingValues.get(11)], [0, 0, 3], 'the setting stays');
});

test('fake pedal: refusals', async () => {
  const { client, fake } = await connect({ pedal: { platform: Platform.AMP } });
  await client.hello();
  const refused = (p, code) => assert.rejects(p, (e) => e instanceof PedalError && e.code === code);
  const record = encodeCabIr(long());
  const page = (slot, start, n = 10) => client.putCabIrPage(slot, start, record.length, record.subarray(start, start + n), false);
  await refused(page(8, 0), ErrorCode.BAD_PAYLOAD);
  await page(0, 0);
  await refused(page(1, 10), ErrorCode.BAD_PAYLOAD);
  await refused(page(0, 10), ErrorCode.BAD_PAYLOAD); // The other slot's page ended it
  await refused(client.deleteCabIr(8), ErrorCode.BAD_PAYLOAD);
  await refused(putCabIr(client, 0, record.slice(0, 100)), ErrorCode.BAD_PAYLOAD);
  await refused(putCabIr(client, 0, encodeCabIr({ ...long(), samples: new Float32Array(2049).fill(1) })), ErrorCode.BAD_PAYLOAD);
  for (const mode of [Mode.TUNER, Mode.SETTINGS]) {
    fake.setMode(mode);
    await refused(putCabIr(client, 0, record), ErrorCode.BAD_STATE);
    await refused(client.deleteCabIr(0), ErrorCode.BAD_STATE);
  }
  fake.setMode(Mode.PLAYING);
  fake.faults.storageFails = true;
  await refused(putCabIr(client, 0, record), ErrorCode.STORAGE_FAILED);
  assert.deepEqual(fake.cabIrs, Array(8).fill(null));
});

test('the store lists, stores, uses and deletes', async () => {
  const { conn, settings, store, messages, fake } = await setup();
  assert.deepEqual([store.slots.length, store.maxSamples, store.hasCab, store.chosen, store.canChange], [8, 2048, true, 0, true]);
  const storing = store.store(1, long('Greenback'));
  assert.equal(store.canChange, false, 'one at a time');
  assert.equal(await storing, true);
  assert.deepEqual([store.slots[1].name, store.canChange], ['Greenback', true]);
  assert.deepEqual(messages.at(-1), { text: 'Stored “Greenback” in slot 2.', kind: 'notice' });
  assert.equal(store.chosen, 0, 'storing one does not choose it');
  store.use(1);
  await until(() => store.chosen === 2);
  assert.equal(fake.cabPlaying(), 2);
  // Changed on the pedal
  let changes = 0;
  store.on('change', () => changes++);
  fake.changeSettingOnPedal(11, 0);
  fake.connected = true;
  fake.subscribed = true;
  fake.tick();
  await until(() => settings.get(11).value === 0);
  assert.ok(changes > 0);
  assert.equal(await store.remove(1), true);
  assert.deepEqual([store.slots[1].samples, messages.at(-1).text], [0, 'Deleted “Greenback” from slot 2.']);
  await conn.disconnect();
  assert.equal(store.slots, null);
  assert.equal(await store.store(0, long()), false, 'nothing is sent when not connected');
});

test('a failure is explained, and the slots are as the pedal has them', async () => {
  const { conn, store, messages, fake } = await setup();
  await store.store(0, long('Old'));
  fake.faults.storageFails = true;
  assert.equal(await store.store(0, long('New')), false);
  assert.match(messages.at(-1).text, /could not write to its memory.*keeps what it had/);
  assert.deepEqual([store.slots[0].name, store.busy], ['Old', false]);
  await conn.disconnect();
});

test('connecting sends nothing that changes the pedal', async () => {
  const seen = [];
  const handle = FakePedal.prototype.handleFrame;
  FakePedal.prototype.handleFrame = function (f) { seen.push(f.type); return handle.call(this, f); };
  try {
    const { conn } = await setup();
    await conn.disconnect();
  } finally {
    FakePedal.prototype.handleFrame = handle;
  }
  assert.ok(seen.includes(MsgType.GET_CAB_IRS));
  for (const t of [MsgType.PUT_CAB_IR, MsgType.DELETE_CAB_IR, MsgType.SET_SETTING]) assert.ok(!seen.includes(t));
});

test('the stereo build keeps them, without a cab or its setting', async () => {
  const { conn, store, fake } = await setup({ platform: Platform.STEREO });
  assert.deepEqual([store.hasCab, store.available, store.chosen], [false, false, null]);
  assert.equal(await store.store(7, long()), true);
  fake.setPlatform(Platform.AMP);
  assert.equal(fake.cabIrs[7].name, 'Long', 'switching builds keeps them');
  await conn.disconnect();
});

test('they are offered only while an amp-build pedal is connected', async () => {
  const { conn, store } = await setup();
  assert.equal(store.available, true);
  /** What a listener sees at each change: the page shows and hides the tab by it. */
  let seen = true;
  store.on('change', () => { seen = store.available; });
  conn.setState('unresponsive');
  assert.equal(seen, true, 'a pedal slow to answer is still connected');
  conn.setState('lost');
  assert.equal(seen, false, 'lost after a silence, which the session does not report');
  await conn.reconnect();
  await until(() => seen);
  await conn.disconnect();
  assert.equal(seen, false);
});

test('what the panel says is playing', () => {
  const slots = [{ samples: 2048, name: 'Greenback' }, { samples: 0, name: '' }];
  assert.equal(playingText(null, slots), '');
  assert.match(playingText(0, slots), /through its filters/);
  assert.equal(playingText(1, slots), 'The cab is playing through “Greenback” (slot 1).');
  assert.match(playingText(2, slots), /Slot 2 is chosen but empty/);
  assert.deepEqual(slots.map(lengthText), ['43 ms', '']);
});
