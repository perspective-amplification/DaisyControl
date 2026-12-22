// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession } from '../src/model/session.js';
import { SettingsStore, explainSettingError, heelToeProblem, toSettings } from '../src/model/settings.js';
import { PedalError } from '../src/link/client.js';
import { ErrorCode, Mode, MsgType, ParamKind, Platform } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { settle } from './helpers.js';

/** A connection, session and settings store over a fresh fake pedal. */
async function setup(pedalOptions) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const store = new SettingsStore(conn, session, { editIntervalMs: 5 });
  const made = { fake: /** @type {FakePedal} */ (/** @type {unknown} */ (null)) };
  const messages = [];
  store.on('message', (m) => { if (m) messages.push(m); });
  await conn.connect(async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal, pedalOptions);
    return { transport: app };
  }, 'demo');
  await until(() => store.settings !== null && session.state !== null);
  const tick = async () => { made.fake.tick(); await settle(); };
  return { conn, session, store, made, messages, tick };
}

async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

const rec = (id, over = {}) => ({
  tag: 2, node: 0, id, kind: ParamKind.VALUE, flags: 0, derived: false, displayRow: 255, binding: 0, control: 255,
  macroRole: 0, min: 0, max: 1, defaultValue: 0, value: 0, step: 0.01, name: `s${id}`, displayName: `s${id}`, ...over,
});

test('settings are in settings menu order, hidden ones last; unknown kinds are not editable', () => {
  const s = toSettings([rec(1, { displayRow: 2 }), rec(2), rec(3, { displayRow: 0 }), rec(4, { kind: 9, displayRow: 1 })]);
  assert.deepEqual(s.map((x) => x.id), [3, 4, 1, 2]);
  assert.deepEqual(s.map((x) => x.editable), [true, false, true, true]);
  assert.equal(s[0].key, 'setting:3');
});

test('heel and toe must stay at least 0.2 apart', () => {
  const s = toSettings([rec(9, { value: 0.1 }), rec(10, { value: 0.9 })]);
  assert.equal(heelToeProblem(s, 9, 0.7), null);
  assert.match(heelToeProblem(s, 9, 0.75), /at least 0.2 apart, and the toe is 0.9/);
  assert.match(heelToeProblem(s, 10, 0.2), /the heel is 0.1/);
  assert.equal(heelToeProblem(s, 10, 5), null, 'clamped to 1 first');
  assert.equal(heelToeProblem(s, 1, 0), null, 'other settings are not checked');
});

test('refusals explained', () => {
  const bad = (code) => new PedalError(code, MsgType.SET_SETTING);
  assert.match(explainSettingError(bad(ErrorCode.BAD_STATE), 0), /tuner is open.*about to restart/);
  assert.match(explainSettingError(bad(ErrorCode.BAD_PAYLOAD), 9), /heel and toe/);
  assert.match(explainSettingError(bad(ErrorCode.BAD_PAYLOAD), 0), /did not accept/);
});

test('read on connecting: the stereo build lists no cab settings, the amp build does', async () => {
  const stereo = await setup();
  assert.deepEqual(stereo.store.settings.map((s) => s.id).sort((a, b) => a - b), [0, 1, 2, 3, 7, 9, 10]);
  await stereo.conn.disconnect();
  assert.equal(stereo.store.settings, null, 'cleared on disconnecting');
  const amp = await setup({ platform: Platform.AMP });
  assert.deepEqual(amp.store.settings.map((s) => s.id).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
  await amp.conn.disconnect();
});

test('a change shows the pedal’s value; rapid changes are merged', async () => {
  const { store, made, conn } = await setup();
  store.set(0, 500); // tuner reference 420-460: clamped
  await until(() => !store.isPending('setting:0'));
  assert.equal(store.get(0).value, 460);
  const before = made.fake.sent.filter((m) => m.type === MsgType.SETTINGS).length;
  for (let i = 0; i < 40; i++) store.set(1, i / 40);
  await until(() => !store.isPending('setting:1'));
  const sent = made.fake.sent.filter((m) => m.type === MsgType.SETTINGS).length - before;
  assert.ok(sent < 10, `${sent} SET_SETTING for 40 moves`);
  assert.equal(store.get(1).value, Math.fround(39 / 40));
  assert.equal(made.fake.settingValues.get(1), Math.fround(39 / 40));
  await conn.disconnect();
});

test('a heel too near the toe is not sent', async () => {
  const { store, made, messages, conn } = await setup();
  const before = made.fake.sent.length;
  store.set(9, 0.9); // toe is 1
  await settle(20);
  assert.equal(made.fake.sent.length, before);
  assert.match(messages.at(-1), /at least 0.2 apart/);
  await conn.disconnect();
});

test('no changes in the tuner, with a note saying why', async () => {
  const { store, made, tick, conn } = await setup();
  assert.equal(store.canEdit, true);
  made.fake.setMode(Mode.TUNER);
  await tick();
  assert.equal(store.canEdit, false);
  assert.match(store.note, /tuner mode/);
  const before = made.fake.sent.length;
  store.set(0, 441);
  await settle(20);
  assert.equal(made.fake.sent.length, before, 'nothing sent');
  made.fake.setMode(Mode.PLAYING);
  await tick();
  assert.equal(store.note, null);
  await conn.disconnect();
});

test('with the pedal\'s settings menu open, changes go both ways and its selection is followed', async () => {
  const { store, made, tick, conn } = await setup();
  assert.equal(store.menuSelection, null);
  made.fake.setMode(Mode.SETTINGS);
  await tick();
  assert.equal(store.canEdit, true);
  assert.match(store.note, /settings menu is open/);
  assert.deepEqual(store.menuSelection, { row: 0, editing: false });
  store.set(0, 441);
  await until(() => !store.isPending('setting:0'));
  assert.equal(made.fake.settingValues.get(0), 441);
  made.fake.turnE1(1);
  made.fake.turnE1(1);
  made.fake.pushE1();
  made.fake.turnE2(2);
  await tick();
  await until(() => store.get(0).value === 443);
  assert.deepEqual(store.menuSelection, { row: store.get(0).displayRow, editing: true });
  made.fake.setMode(Mode.PLAYING);
  await tick();
  assert.equal(store.menuSelection, null);
  await conn.disconnect();
});

test('notifications faster than their pages are read end on the latest value', async () => {
  const { store, made, tick, conn } = await setup({ maxItemsPerPage: 3 });
  for (let i = 1; i <= 20; i++) {
    made.fake.changeSettingOnPedal(10, 0.3 + i * 0.03);
    made.fake.tick();
  }
  await tick();
  await until(() => !store.following);
  assert.equal(store.get(10).value, Math.fround(0.3 + 20 * 0.03));
  await conn.disconnect();
});

test('a change made on the pedal arrives as a notification, across pages', async () => {
  const { store, made, tick, conn } = await setup({ maxItemsPerPage: 3 });
  const changed = [];
  store.on('values', (keys) => changed.push(...keys));
  made.fake.changeSettingOnPedal(10, 0.8); // toe, on the last page
  await tick();
  await until(() => store.get(10).value === Math.fround(0.8));
  assert.ok(changed.includes('setting:10'));
  await conn.disconnect();
});

test('a refusal from the pedal is shown, and the pedal’s value kept', async () => {
  const { store, made, messages, conn } = await setup();
  made.fake.restartPending = true;
  store.set(0, 445);
  await until(() => !store.isPending('setting:0'));
  assert.match(messages.at(-1), /about to restart/);
  assert.equal(store.get(0).value, 440);
  made.fake.restartPending = false;
  await conn.disconnect();
});
