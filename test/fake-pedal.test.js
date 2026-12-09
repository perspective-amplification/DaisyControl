// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PedalError } from '../src/link/client.js';
import { ErrorCode, LogLevel, Mode, MsgType, NO_EFFECT, PresetStatus } from '../src/link/protocol.js';
import { describeEffect } from '../src/link/paging.js';
import { collect, connect, settle } from './helpers.js';

/** @param {Promise<unknown>} p @param {number} code */
function refusedWith(p, code) {
  return assert.rejects(p, (err) => err instanceof PedalError && err.code === code);
}

const preset = (fields = {}) => ({
  effectKey: 'demo_delay', schemaVersion: 1, name: 'Slapback', entries: [{ node: 0, id: 1, value: 0.25 }], ...fields,
});

test('silent until a valid frame, then INFO followed by buffered logs', async () => {
  const { client, fake, pedal } = await connect({ pedal: { logBufferSize: 2 } });
  fake.log(LogLevel.INFO, 'one');
  fake.log(LogLevel.INFO, 'two');
  fake.log(LogLevel.INFO, 'three'); // dropped: buffer full
  fake.log(LogLevel.DEBUG, 'hidden'); // below the default level
  pedal.inject(Uint8Array.of(0x13, 0x37, 0x00)); // garbage arriving at the pedal before connecting
  await settle();
  assert.equal(fake.sent.length, 0, 'nothing sent before a valid frame');

  const logs = collect(client, 'log');
  await client.hello();
  await settle();
  assert.deepEqual(logs.map((l) => [l.text, l.dropped]), [['one', 0], ['two', 0]]);
  fake.log(LogLevel.WARNING, 'live');
  await settle();
  assert.deepEqual(logs.at(-1).text, 'live');
  assert.equal(logs.at(-1).dropped, 1, 'the dropped message is counted on the next one');
});

test('BAD_FRAME errors with sequence 0 once connected', async () => {
  const { client, app } = await connect();
  await client.hello();
  const errs = collect(client, 'pedalError');
  // A frame the pedal cannot read: valid COBS, bad CRC.
  app.write(Uint8Array.of(0x05, 0x10, 0x01, 0x02, 0x03, 0x00));
  await settle();
  assert.deepEqual(errs.map((e) => [e.seq, e.codeName, e.requestType]), [[0, 'BAD_FRAME', 0]]);
});

test('an older pedal replies UNKNOWN_TYPE to newer messages', async () => {
  const { client } = await connect({ pedal: { protocolVersion: 3 } });
  const info = await client.hello();
  assert.equal(info.features.presets, false);
  await refusedWith(client.getPreset(0), ErrorCode.UNKNOWN_TYPE);
  const state = await client.getState();
  assert.equal(state.mode, Mode.EFFECT);
});

test('requests naming something that does not exist are BAD_PAYLOAD', async () => {
  const { client } = await connect();
  await client.hello();
  await refusedWith(client.selectEffect(9), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.describeEffectPage(9, 0), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.describeEffectPage(0, 999), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getPreset(16), ErrorCode.BAD_PAYLOAD);
});

test('SET_PARAMETER clamps, rounds and refuses as the document says', async () => {
  const { client, fake } = await connect();
  await client.hello();
  const reply = await client.setParameter(0, 0, 1, 7); // Mix 0..1
  assert.deepEqual(reply.entries, [{ node: 0, id: 1, value: 1 }]);
  const rounded = await client.setParameter(0, 0, 4, 1.6); // enum
  assert.equal(rounded.entries[0].value, 2);

  await refusedWith(client.setParameter(1, 0, 1, 0.5), ErrorCode.BAD_STATE); // not the current effect
  await refusedWith(client.setParameter(0, 0, 99, 0.5), ErrorCode.BAD_PAYLOAD); // unknown ID
  await refusedWith(client.setParameter(0, 0, 1, NaN), ErrorCode.BAD_PAYLOAD);

  await client.selectEffect(2);
  await refusedWith(client.setParameter(2, 1, 1, 0.5), ErrorCode.NOT_SUPPORTED); // a child's parameter
  await refusedWith(client.setParameter(2, 9, 1, 0.5), ErrorCode.BAD_PAYLOAD); // no such node

  fake.setMode(Mode.TUNER);
  await refusedWith(client.setParameter(2, 0, 1, 0.5), ErrorCode.BAD_STATE);
});

test('notifications follow knobs, compounds and presets, without repeating replies', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectEffect(2); // demo_chain
  const notes = collect(client, 'notification');
  await client.subscribe(true);

  fake.turnKnob(0, 0.8); // chain Mix: derives both delays' Mix
  fake.tick();
  await settle();
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0].entries.map((e) => [e.node, e.id]), [[0, 1], [3, 1], [4, 1]]);

  // The app's own change is in the reply; only the derived children are notified.
  await client.setParameter(2, 0, 2, 0.9); // Depth: derives tremolo depth
  fake.tick();
  await settle();
  assert.deepEqual(notes[1].entries.map((e) => [e.node, e.id]), [[1, 1]]);

  // Effect switch: STATE, and no VALUES_CHANGED for the switch itself.
  fake.selectEffectOnPedal(0);
  fake.tick();
  await settle();
  assert.equal(notes.length, 3);
  assert.equal(notes[2].name, 'STATE');
  assert.equal(notes[2].effectIndex, 0);

  // A reply STATE is not repeated as a notification.
  await client.setBypass(true);
  fake.tick();
  await settle();
  assert.equal(notes.length, 3);
});

test('notifications stop when the app goes away', async () => {
  const { client, fake, app } = await connect();
  await client.hello();
  await client.subscribe(true);
  await app.close();
  fake.turnKnob(0, 0.1);
  fake.tick();
  assert.equal(fake.subscribed, false);
  fake.log(LogLevel.ERROR, 'buffered again');
  assert.equal(fake.logBuffer.length, 1);
});

test('modes: select, bypass and load preset follow the document', async () => {
  const { client, fake } = await connect();
  await client.hello();
  fake.presets[3] = preset();

  await client.setParameter(0, 0, 2, 0.1);
  let s = await client.loadPreset(3);
  assert.equal(s.mode, Mode.PRESET);
  assert.equal(s.effectIndex, 0);
  assert.equal(s.presetEmptyOrInvalid, false);
  assert.equal(fake.instances[0].get(0, 1), 0.25, 'preset value');
  assert.equal(fake.instances[0].get(0, 2), Math.fround(0.4), 'not in the preset: default');

  s = await client.loadPreset(4); // empty slot
  assert.equal(s.presetEmptyOrInvalid, true);
  assert.equal(s.effectIndex, NO_EFFECT);

  s = await client.setBypass(true);
  assert.equal(s.bypassed, true);

  s = await client.selectEffect(0); // leaves preset mode, restoring values
  assert.equal(s.mode, Mode.EFFECT);
  assert.equal(fake.instances[0].get(0, 2), Math.fround(0.1));

  fake.setMode(Mode.SETTINGS);
  await refusedWith(client.selectEffect(1), ErrorCode.BAD_STATE);
  await refusedWith(client.loadPreset(0), ErrorCode.BAD_STATE);
  await refusedWith(client.setBypass(false), ErrorCode.BAD_STATE);
  fake.setMode(Mode.EFFECT);
  fake.setPresetMenuOpen(true);
  await refusedWith(client.selectEffect(1), ErrorCode.BAD_STATE);
});

test('presets: put, get, delete and the checks on PUT_PRESET', async () => {
  const { client, fake } = await connect();
  await client.hello();
  let p = await client.getPreset(0);
  assert.equal(p.status, PresetStatus.EMPTY);

  await client.putPreset(0, preset());
  p = await client.getPreset(0);
  assert.equal(p.status, PresetStatus.VALID);
  assert.deepEqual(p.record, preset());

  const bad = [
    preset({ effectKey: 'no_such' }),
    preset({ schemaVersion: 2 }),
    preset({ entries: [{ node: 1, id: 1, value: 0.5 }] }),
    preset({ entries: [{ node: 0, id: 42, value: 0.5 }] }),
    preset({ entries: [{ node: 0, id: 1, value: 0.5 }, { node: 0, id: 1, value: 0.6 }] }),
    preset({ entries: [{ node: 0, id: 1, value: 2 }] }),
    preset({ entries: [{ node: 0, id: 4, value: 1.5 }] }),
  ];
  for (const rec of bad) await refusedWith(client.putPreset(1, rec), ErrorCode.BAD_PAYLOAD);
  assert.equal((await client.getPreset(1)).status, PresetStatus.EMPTY, 'nothing written');

  fake.faults.storageFails = true;
  await refusedWith(client.putPreset(0, preset({ name: 'New' })), ErrorCode.STORAGE_FAILED);
  assert.equal((await client.getPreset(0)).record.name, 'Slapback', 'previous contents kept');
  fake.faults.storageFails = false;

  fake.setPresetMenuOpen(true);
  await refusedWith(client.deletePreset(0), ErrorCode.BAD_STATE);
  fake.setPresetMenuOpen(false);
  await client.deletePreset(0);
  assert.equal((await client.getPreset(0)).status, PresetStatus.EMPTY);
});

test('an invalid preset is returned as stored', async () => {
  const { client, fake } = await connect();
  await client.hello();
  fake.presets[5] = preset({ effectKey: 'demo_gone', schemaVersion: 9 });
  const p = await client.getPreset(5);
  assert.equal(p.status, PresetStatus.INVALID);
  assert.equal(p.record.effectKey, 'demo_gone');
});

test('PUT_PRESET on the slot in use reloads it', async () => {
  const { client, fake } = await connect();
  await client.hello();
  fake.presets[2] = preset();
  await client.loadPreset(2);
  await client.putPreset(2, preset({ entries: [{ node: 0, id: 1, value: 0.75 }] }));
  assert.equal(fake.instances[0].get(0, 1), 0.75);
});

test('ENTER_BOOTLOADER: ACK then the port goes away; NOT_SUPPORTED without a bootloader', async () => {
  const { client } = await connect({ pedal: { bootloaderDelayMs: 5 } });
  await client.hello();
  const closes = collect(client, 'close');
  const ack = await client.enterBootloader();
  assert.equal(ack.type, MsgType.ACK);
  await settle(20);
  assert.deepEqual(closes.map((c) => c.reason), ['disconnected']);

  const other = await connect({ pedal: { bootloader: 0 } });
  await other.client.hello();
  await refusedWith(other.client.enterBootloader(), ErrorCode.NOT_SUPPORTED);
});

test('fault injection: dropped and corrupted replies', async () => {
  const { client, fake } = await connect({ timeoutMs: 30 });
  await client.hello();
  fake.faults.dropReplies = 1;
  await assert.rejects(client.getState(), /no reply/);
  fake.faults.corruptNextReply = true;
  await assert.rejects(client.getState(), /no reply/);
  assert.equal(client.stats.badFrames, 1);
  assert.equal((await client.getState()).mode, Mode.EFFECT);
});

test('description records reflect current values and flags', async () => {
  const { client } = await connect();
  await client.hello();
  await client.selectEffect(2);
  await client.setParameter(2, 0, 1, 0.6);
  const recs = await describeEffect(client, 2);
  const chainMix = recs.find((r) => r.tag === 2 && r.node === 0 && r.id === 1);
  const childMix = recs.find((r) => r.tag === 2 && r.node === 3 && r.id === 1);
  assert.equal(chainMix.value, Math.fround(0.6));
  assert.equal(chainMix.derived, false);
  assert.equal(childMix.derived, true);
  assert.equal(childMix.value, Math.fround(0.6));
  const time = recs.find((r) => r.tag === 2 && r.node === 3 && r.id === 3);
  assert.equal(time.modeToggle, 5);
  const shape = recs.find((r) => r.tag === 2 && r.node === 1 && r.id === 3);
  assert.equal(shape.encoderReversed, true);
});
