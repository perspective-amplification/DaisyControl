// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PedalClient, PedalError } from '../src/link/client.js';
import { encodeFrame } from '../src/link/frame.js';
import {
  ConfigSource, CostTable, ErrorCode, LogLevel, Mode, MsgType, NO_EFFECT, PedalFunction, Platform, StateFlag,
} from '../src/link/protocol.js';
import {
  describeEffect, getConfiguration, getCosts, getSettings, getSounds, putConfiguration, putSounds,
} from '../src/link/paging.js';
import { encodeConfiguration, encodeSoundList } from '../src/link/records.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { collect, connect, settle } from './helpers.js';

/** @param {Promise<unknown>} p @param {number} code */
function refusedWith(p, code) {
  return assert.rejects(p, (err) => err instanceof PedalError && err.code === code);
}

// The fake pedal's built-in sounds (fake-effects.js): 0 demo_delay, 1
// Slapback (demo_delay), 2 demo_tremolo, 3 demo_chain, 4 Wide wobble
// (demo_chain). Effects: 0 demo_delay, 1 demo_tremolo, 2 demo_chain.

const sound = (fields = {}) => ({ chain: 'demo_delay', name: '', flags: 0, schemaVersion: 1, values: [], ...fields });

/** Connects a new app end to a fake pedal whose port came back. */
async function reattach(fake) {
  const { app, pedal } = createMemoryPair();
  await app.open();
  await pedal.open();
  fake.attach(pedal);
  return new PedalClient(app, { timeoutMs: 200 });
}

test('silent until a valid frame, then INFO followed by buffered logs', async () => {
  const { client, fake, pedal } = await connect({ pedal: { logBufferSize: 2 } });
  fake.logBuffer = [];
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

test('INFO says whether the app supports the pedal version', async () => {
  const older = await connect({ pedal: { protocolVersion: 4 } });
  const pick = ({ supported, older, newer }) => ({ supported, older, newer });
  assert.deepEqual(pick((await older.client.hello()).features), { supported: false, older: true, newer: false });
  const same = await connect();
  assert.deepEqual(pick((await same.client.hello()).features), { supported: true, older: false, newer: false });
  const later = await connect({ pedal: { protocolVersion: 23 } });
  assert.deepEqual(pick((await later.client.hello()).features), { supported: false, older: false, newer: true });
});

test('the old preset messages are unknown types', async () => {
  const { client, app } = await connect();
  await client.hello();
  const unmatched = collect(client, 'unmatched');
  for (const type of [0x23, 0x30, 0x31, 0x32]) await app.write(encodeFrame({ type, seq: 200, payload: Uint8Array.of(0) }));
  await settle();
  assert.deepEqual(unmatched.map((m) => [m.codeName, m.requestType]), [
    ['UNKNOWN_TYPE', 0x23], ['UNKNOWN_TYPE', 0x30], ['UNKNOWN_TYPE', 0x31], ['UNKNOWN_TYPE', 0x32],
  ]);
});

test('requests naming something that does not exist are BAD_PAYLOAD', async () => {
  const { client } = await connect();
  await client.hello();
  await refusedWith(client.selectEffect(9), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.selectSound(5), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.describeEffectPage(9, 0), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.describeEffectPage(0, 999), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getChainPage(9, 0), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getChainPage(2, 9999), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getSoundsPage(9999), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getCostsPage(2, 0), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.getSettingsPage(99), ErrorCode.BAD_PAYLOAD);
});

test('GET_CHAIN is NOT_SUPPORTED for an effect that is not a chain', async () => {
  const { client } = await connect();
  await client.hello();
  await refusedWith(client.getChainPage(0, 0), ErrorCode.NOT_SUPPORTED);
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

  await client.selectSound(3); // demo_chain
  await refusedWith(client.setParameter(2, 1, 1, 0.5), ErrorCode.NOT_SUPPORTED); // set by a mapping
  await refusedWith(client.setParameter(2, 3, 2, 0.5), ErrorCode.NOT_SUPPORTED); // a fixed value
  await refusedWith(client.setParameter(2, 9, 1, 0.5), ErrorCode.BAD_PAYLOAD); // no such node
  const inner = await client.setParameter(2, 3, 6, 5.4); // an editable inner parameter
  assert.deepEqual(inner.entries, [{ node: 3, id: 6, value: 5 }]);

  fake.setSoundMenuOpen(true);
  await refusedWith(client.setParameter(2, 0, 1, 0.5), ErrorCode.BAD_STATE);
  fake.setSoundMenuOpen(false);
  fake.setMode(Mode.TUNER);
  await refusedWith(client.setParameter(2, 0, 1, 0.5), ErrorCode.BAD_STATE);
});

test('a chain applies its fixed values, mappings and starting values', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectSound(3);
  const chain = fake.instances[2];
  const f = Math.fround;
  // Defaults: Mix 0.5, Depth 0.3, Time 300, Spread Narrow.
  assert.equal(chain.get(3, 1), 0.5);
  assert.equal(chain.get(4, 1), 0.25);
  assert.equal(chain.get(1, 1), f(0.3));
  assert.equal(chain.get(1, 2), f(1000 / 300), 'reciprocal mapping');
  assert.equal(chain.get(4, 3), 450, 'Narrow: 1.5 x Time');
  assert.equal(chain.get(1, 3), 1, 'fixed shape');
  assert.equal(chain.get(4, 6), 4, 'starting value');

  await client.setParameter(2, 0, 4, 1); // Spread: Wide
  assert.equal(chain.get(4, 3), 600, 'Wide: 2 x Time');
  await client.setParameter(2, 0, 3, 1000);
  assert.equal(chain.get(4, 3), 1500, 'clamped to the delay time range');
  assert.equal(chain.get(1, 2), 1);

  const recs = await describeEffect(client, 2);
  const param = (node, id) => recs.find((r) => r.tag === 2 && r.node === node && r.id === id);
  assert.equal(param(4, 6).defaultValue, 4, 'a starting value is the default');
  assert.equal(param(3, 6).defaultValue, 0);
  assert.equal(param(4, 6).derived, false);
  assert.equal(param(4, 3).derived, true);
  assert.equal(param(1, 3).derived, true);
  assert.equal(param(0, 4).displayRow, 3, 'next free row');
  assert.deepEqual(param(0, 4).options, ['Narrow', 'Wide']);
  assert.equal(param(0, 1).displayName, 'K1 Mix');
  assert.deepEqual(recs.filter((r) => r.tag === 1).map((r) => [r.node, r.routing, r.key]), [
    [0, 1, 'demo_chain'], [1, 0, 'demo_tremolo'], [2, 2, 'demo_parallel'], [3, 0, 'demo_delay'], [4, 0, 'demo_delay'],
  ]);
});

test('notifications follow knobs, chains and sounds, without repeating replies', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectSound(3); // demo_chain
  const notes = collect(client, 'notification');
  await client.subscribe(true);

  fake.turnKnob(0, 0.8); // Mix: maps to both delays' Mix
  fake.tick();
  await settle();
  const values = notes.filter((n) => n.name === 'VALUES_CHANGED');
  assert.deepEqual(values[0].entries.map((e) => [e.node, e.id]), [[0, 1], [3, 1], [4, 1]]);
  assert.equal(notes.find((n) => n.name === 'STATE')?.edited, true, 'the knob turn edits the sound');

  // The app's own change is in the reply; only the mapped parameters are notified.
  notes.length = 0;
  await client.setParameter(2, 0, 2, 0.9); // Depth: maps to the tremolo's depth
  fake.tick();
  await settle();
  assert.deepEqual(notes.filter((n) => n.name === 'VALUES_CHANGED')[0].entries.map((e) => [e.node, e.id]), [[1, 1]]);

  // Another sound on the same chain: STATE and VALUES_CHANGED for the values it sets.
  notes.length = 0;
  fake.stepSound(1);
  fake.tick();
  await settle();
  const state = notes.find((n) => n.name === 'STATE');
  assert.equal(state.soundIndex, 4);
  assert.equal(state.edited, false);
  assert.ok(notes.some((n) => n.name === 'VALUES_CHANGED'));

  // Another chain: STATE, and no VALUES_CHANGED for the switch itself.
  notes.length = 0;
  fake.stepSound(1); // wraps to sound 0, demo_delay
  fake.tick();
  await settle();
  assert.deepEqual(notes.map((n) => [n.name, n.effectIndex, n.soundIndex]), [['STATE', 0, 0]]);

  // A reply STATE is not repeated as a notification.
  notes.length = 0;
  await client.setBypass(true);
  fake.tick();
  await settle();
  assert.equal(notes.length, 0);
});

test('notifications stop and the log level resets when the app goes away', async () => {
  const { client, fake, app } = await connect();
  await client.hello();
  await client.setLogLevel(LogLevel.DEBUG);
  await client.subscribe(true);
  await app.close();
  fake.turnKnob(0, 0.1);
  fake.tick();
  assert.equal(fake.subscribed, false);
  assert.equal(fake.logLevel, LogLevel.INFO);
  fake.log(LogLevel.ERROR, 'buffered again');
  assert.equal(fake.logBuffer.at(-1).text, 'buffered again');
});

test('sounds: select, bypass and SELECT_EFFECT follow the document', async () => {
  const { client, fake } = await connect();
  await client.hello();
  let s = await client.getState();
  assert.deepEqual([s.mode, s.effectIndex, s.soundIndex, s.soundCount, s.invalidSound], [Mode.PLAYING, 0, 0, 5, false]);

  s = await client.selectSound(1); // Slapback
  assert.equal(s.effectIndex, 0);
  assert.equal(fake.instances[0].get(0, 3), 120);
  assert.equal(fake.instances[0].get(0, 2), Math.fround(0.4), 'not in the sound: default');

  s = await client.selectEffect(2); // the first valid sound on demo_chain
  assert.deepEqual([s.effectIndex, s.soundIndex], [2, 3]);
  s = await client.selectSound(4);
  s = await client.selectEffect(2); // already playing: stays on the sound
  assert.equal(s.soundIndex, 4);

  s = await client.setBypass(true);
  assert.equal(s.bypassed, true);
  fake.setSoundMenuOpen(true);
  s = await client.setBypass(false); // allowed with the sound menu open
  assert.equal(s.bypassed, false);
  await refusedWith(client.selectSound(0), ErrorCode.BAD_STATE);
  await refusedWith(client.selectEffect(0), ErrorCode.BAD_STATE);
  fake.setSoundMenuOpen(false);

  fake.setMode(Mode.SETTINGS);
  await refusedWith(client.selectSound(0), ErrorCode.BAD_STATE);
  await refusedWith(client.setBypass(false), ErrorCode.BAD_STATE);
});

test('SELECT_EFFECT with no valid sound on that chain is BAD_STATE', async () => {
  const { client } = await connect({ pedal: { sounds: [sound(), sound({ chain: 'demo_chain' })] } });
  await client.hello();
  await refusedWith(client.selectEffect(1), ErrorCode.BAD_STATE);
});

test('an invalid sound passes audio through: no effect, flagged, nothing to edit', async () => {
  const sounds = [sound(), sound({ chain: 'demo_gone' }), sound({ schemaVersion: 9, values: [{ node: 0, id: 1, value: 0.5 }] })];
  const { client } = await connect({ pedal: { sounds } });
  await client.hello();
  for (const i of [1, 2]) {
    const s = await client.selectSound(i);
    assert.equal(s.effectIndex, NO_EFFECT);
    assert.equal(s.invalidSound, true);
  }
  await refusedWith(client.setParameter(0, 0, 1, 0.5), ErrorCode.BAD_STATE);
  await refusedWith(client.saveSound(), ErrorCode.BAD_STATE);
});

test('SAVE_SOUND stores the controls and the inner parameters that differ', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectSound(3);
  await client.setParameter(2, 3, 6, 5);
  assert.equal((await client.getState()).edited, true);
  const before = (await getSounds(client)).listVersion;
  await client.saveSound();
  assert.equal((await client.getState()).edited, false);
  const after = await getSounds(client);
  assert.notEqual(after.listVersion, before);
  assert.deepEqual(after.sounds[3].values.map((v) => [v.node, v.id, v.value]), [
    [0, 1, 0.5], [0, 2, Math.fround(0.3)], [0, 3, 300], [0, 4, 0], [3, 6, 5],
  ]);
  assert.equal(fake.sounds[3].values.length, 5, 'delay 2 is at its starting value, so not saved');

  fake.faults.storageFails = true;
  await refusedWith(client.saveSound(), ErrorCode.STORAGE_FAILED);
  fake.faults.storageFails = false;
  fake.setSoundMenuOpen(true);
  await refusedWith(client.saveSound(), ErrorCode.BAD_STATE);
});

test('PUT_SOUNDS replaces the list and checks it as the document says', async () => {
  const { client, fake } = await connect({ pedal: { maxBytesPerPage: 8 } });
  await client.hello();
  client.info.maxPayload = 12; // small pages, to send several
  await client.selectSound(4);
  const list = [
    sound({ name: 'One' }),
    sound({ chain: 'demo_chain', name: 'Two', values: [{ node: 3, id: 6, value: 3 }] }),
    sound({ chain: 'demo_gone', name: 'Kept invalid', values: [{ node: 0, id: 1, value: 9 }] }),
    sound({ schemaVersion: 7, name: 'Other schema', values: [{ node: 0, id: 99, value: 1 }] }),
  ];
  await putSounds(client, encodeSoundList(list), fake.listVersion);
  assert.ok(fake.sent.filter((m) => m.type === MsgType.ACK).length > 1, 'sent in several pages');
  assert.deepEqual(fake.sounds.map((s) => s.name), ['One', 'Two', 'Kept invalid', 'Other schema']);
  assert.equal(fake.soundIndex, 3, 'the last sound, as the list is shorter');
  assert.equal((await getSounds(client)).sounds.length, 4);

  const bad = [
    [sound({ values: [{ node: 0, id: 99, value: 1 }] })], // unknown ID
    [sound({ values: [{ node: 0, id: 1, value: 2 }] })], // out of range
    [sound({ values: [{ node: 0, id: 4, value: 0.5 }] })], // not whole for an enum
    [sound({ chain: 'demo_chain', values: [{ node: 4, id: 3, value: 300 }] })], // derived
  ];
  for (const l of bad) await refusedWith(putSounds(client, encodeSoundList(l), fake.listVersion), ErrorCode.BAD_PAYLOAD);
  await refusedWith(putSounds(client, Uint8Array.of(1, 0), fake.listVersion), ErrorCode.BAD_PAYLOAD); // empty list
  assert.equal(fake.sounds.length, 4, 'nothing replaced');

  // A page that does not continue the upload in progress.
  await client.putPage(MsgType.PUT_SOUNDS, 0, 10, Uint8Array.of(1, 1, 0), false, fake.listVersion);
  await refusedWith(client.putPage(MsgType.PUT_SOUNDS, 4, 10, Uint8Array.of(0), false, fake.listVersion), ErrorCode.BAD_PAYLOAD);

  fake.faults.storageFails = true;
  await refusedWith(putSounds(client, encodeSoundList([sound()]), fake.listVersion), ErrorCode.STORAGE_FAILED);
  fake.faults.storageFails = false;
  assert.equal(fake.sounds.length, 4);
  fake.setMode(Mode.TUNER);
  await refusedWith(putSounds(client, encodeSoundList([sound()]), fake.listVersion), ErrorCode.BAD_STATE);
});

test('PUT_SOUNDS is refused with CHANGED when the list version is not the pedal’s (version 15)', async () => {
  const { client, fake } = await connect();
  await client.hello();
  client.info.maxPayload = 12; // several pages
  const before = structuredClone(fake.sounds);
  const version = fake.listVersion;
  await refusedWith(putSounds(client, encodeSoundList([sound({ name: 'Stale' })]), version - 1), ErrorCode.CHANGED);
  assert.deepEqual(fake.sounds, before, 'first page: nothing written');

  // A change on the pedal partway through: the next page is refused, and
  // the upload is discarded.
  const record = encodeSoundList([sound({ name: 'A' }), sound({ name: 'B' })]);
  await client.putPage(MsgType.PUT_SOUNDS, 0, record.length, record.subarray(0, 6), false, version);
  fake.saveOnPedal();
  await refusedWith(client.putPage(MsgType.PUT_SOUNDS, 6, record.length, record.subarray(6), true, version), ErrorCode.CHANGED);
  assert.equal(fake.listVersion, version + 1);
  await refusedWith(client.putPage(MsgType.PUT_SOUNDS, 6, record.length, record.subarray(6), true, fake.listVersion), ErrorCode.BAD_PAYLOAD,
    'the upload in progress was discarded');
  assert.notEqual(fake.sounds[0].name, 'A');

  await putSounds(client, record, fake.listVersion);
  assert.deepEqual(fake.sounds.map((s) => s.name), ['A', 'B']);
});

test('STATE flag bit 6 says the sound menu is open (version 15)', async () => {
  const { client, fake } = await connect();
  await client.hello();
  assert.equal((await client.getState()).soundMenu, false);
  fake.setSoundMenuOpen(true);
  const st = await client.getState();
  assert.equal(st.soundMenu, true);
  assert.equal(st.flags & StateFlag.SOUND_MENU, StateFlag.SOUND_MENU);
  assert.equal(st.mode, Mode.PLAYING);
  await refusedWith(client.selectSound(0), ErrorCode.BAD_STATE);
});

test('a stored sound whose values do not fit its chain is invalid at start-up (version 15)', async () => {
  const unfit = sound({ name: 'Too much', values: [{ node: 0, id: 1, value: 5 }] });
  const { client, fake } = await connect({ pedal: { sounds: [unfit, sound({ name: 'Fine' })] } });
  await client.hello();
  const st = await client.getState();
  assert.equal(st.soundIndex, 0);
  assert.equal(st.invalidSound, true);
  assert.equal(st.effectIndex, NO_EFFECT);
  assert.ok(fake.sent.some((m) => m.type === MsgType.LOG && /Sound 1 \(demo_delay\): invalid/.test(m.text)), 'logged');
  assert.equal((await client.selectSound(1)).invalidSound, false);
});

test('GET_CONFIGURATION is the running configuration with the current sounds', async () => {
  const { client } = await connect({ pedal: { sounds: [sound({ name: 'Mine' }), sound({ chain: 'demo_gone' })] } });
  await client.hello();
  const { source, configuration } = await getConfiguration(client);
  assert.equal(source, ConfigSource.BUILT_IN);
  assert.deepEqual(configuration.chains.map((c) => [c.kind, c.key]), [
    ['effect', 'demo_delay'], ['effect', 'demo_tremolo'], ['chain', 'demo_chain'],
  ]);
  assert.deepEqual(configuration.sounds.map((s) => s.name), ['Mine'], 'a sound on a chain it does not have is left out');
});

test('PUT_CONFIGURATION stores, restarts and builds the new configuration', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const cfg = {
    name: 'Smaller',
    chains: configuration.chains.filter((c) => c.key !== 'demo_tremolo'),
    sounds: [sound({ name: 'Only' }), sound({ chain: 'demo_chain', name: 'Chain' })],
  };
  const closes = collect(client, 'close');
  await putConfiguration(client, encodeConfiguration(cfg), (await client.getSoundsPage(0)).listVersion);
  await settle(20);
  assert.deepEqual(closes.map((c) => c.reason), ['disconnected'], 'the port goes away');

  const again = await reattach(fake);
  await again.hello();
  const read = await getConfiguration(again);
  assert.equal(read.source, ConfigSource.STORED);
  assert.equal(read.configuration.name, 'Smaller');
  assert.deepEqual(read.configuration.chains.map((c) => c.key), ['demo_delay', 'demo_chain']);
  assert.deepEqual((await getSounds(again)).sounds.map((s) => s.name), ['Only', 'Chain']);
  const s = await again.getState();
  assert.deepEqual([s.soundIndex, s.soundCount], [0, 2]);
});

test('RESTORE_DEFAULTS goes back to the built-in configuration and its sounds', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  await client.hello();
  const builtIn = await getConfiguration(client);
  assert.equal(fake.storedSounds, null, 'nothing is stored at the first startup');
  await client.setSetting(0, 432);
  await client.saveSound();
  assert.ok(fake.storedSounds);

  // One without sounds leaves the list as it is
  await putConfiguration(client, encodeConfiguration({ ...builtIn.configuration, name: 'Mine', sounds: [] }), 0);
  await settle(20);
  const mine = await reattach(fake);
  await mine.hello();
  assert.equal((await getSounds(mine)).sounds.length, builtIn.configuration.sounds.length);

  await mine.restoreDefaults();
  await refusedWith(mine.restoreDefaults(), ErrorCode.BAD_STATE);
  await settle(20);
  const again = await reattach(fake);
  await again.hello();
  const read = await getConfiguration(again);
  assert.equal(read.source, ConfigSource.BUILT_IN);
  assert.deepEqual([...read.bytes], [...builtIn.bytes], 'the saved sound is gone too');
  assert.deepEqual([fake.stored.current, fake.stored.previous, fake.storedSounds], [null, null, null]);
  assert.equal(fake.settingValues.get(0), 432, 'the settings stay');
});

test('an upload without sounds keeps a list that was never stored', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  await client.hello();
  const { configuration } = await getConfiguration(client);
  await putConfiguration(client, encodeConfiguration({ ...configuration, name: 'Mine', sounds: [] }), 0);
  await settle(20);
  const again = await reattach(fake);
  await again.hello();
  assert.deepEqual((await getSounds(again)).sounds, configuration.sounds);
});

test('RESTORE_DEFAULTS is refused when the pedal is busy, and when it cannot write', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.saveSound();
  for (const mode of [Mode.TUNER, Mode.SETTINGS]) {
    fake.setMode(mode);
    await refusedWith(client.restoreDefaults(), ErrorCode.BAD_STATE);
  }
  fake.setMode(Mode.PLAYING);
  fake.soundMenuOpen = true;
  await refusedWith(client.restoreDefaults(), ErrorCode.BAD_STATE);
  fake.soundMenuOpen = false;
  fake.faults.storageFails = true;
  await refusedWith(client.restoreDefaults(), ErrorCode.STORAGE_FAILED);
  assert.ok(fake.storedSounds);
});

test('PUT_CONFIGURATION refuses what the pedal checks before storing', async () => {
  const { client, fake } = await connect();
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const chainEntry = configuration.chains[2];
  const copy = (key) => ({ ...chainEntry, key, chain: { ...chainEntry.chain, key } });
  const bad = [
    { name: 'Empty', chains: [], sounds: [] },
    { name: 'Unknown', chains: [{ kind: 'effect', key: 'demo_gone' }], sounds: [] },
    { name: 'Too many', chains: [copy('a'), copy('b'), copy('c')], sounds: [] }, // 6 delays, pool of 4
    { name: 'Stray', chains: [{ kind: 'effect', key: 'demo_delay' }], sounds: [sound({ chain: 'demo_chain' })] },
    // Version 13: a chain's controls are on a knob the pedal has, or none.
    ...[{ binding: 2, control: 0 }, { binding: 3, control: 0 }, { binding: 4, control: 0 }, { binding: 1, control: 6 }, { binding: 0, control: 0 }].map((b) => ({
      name: 'Binding', sounds: [],
      chains: [{ ...chainEntry, chain: { ...chainEntry.chain, controls: chainEntry.chain.controls.map((c, i) => (i ? c : { ...c, ...b })) } }],
    })),
  ];
  for (const cfg of bad) await refusedWith(putConfiguration(client, encodeConfiguration(cfg), (await client.getSoundsPage(0)).listVersion), ErrorCode.BAD_PAYLOAD);
  assert.equal(fake.stored.current, null, 'nothing stored');

  fake.setSoundMenuOpen(true);
  await refusedWith(putConfiguration(client, encodeConfiguration({ ...configuration, name: 'X' }), (await client.getSoundsPage(0)).listVersion), ErrorCode.BAD_STATE);
});

test('version 16: a configuration with sounds is refused if the sound list changed since it was read', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const read = (await client.getSoundsPage(0)).listVersion;
  fake.saveOnPedal();
  const withSounds = encodeConfiguration({ ...configuration, name: 'Late', sounds: [sound({ name: 'Mine' })] });
  await refusedWith(putConfiguration(client, withSounds, read), ErrorCode.CHANGED);
  assert.equal(fake.stored.current, null, 'nothing stored, the configuration included');
  assert.equal(fake.restartPending, false, 'no restart');
  await settle(5);
  assert.ok(fake.sent.some((m) => m.type === MsgType.LOG && /upload refused, the sound list changed/.test(m.text)), 'logged');
  // The same upload with the version as it is now goes through.
  await putConfiguration(client, withSounds, (await client.getSoundsPage(0)).listVersion);
  assert.ok(fake.stored.current, 'stored');
});

test('version 16: a configuration without sounds is not compared', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const read = (await client.getSoundsPage(0)).listVersion;
  fake.saveOnPedal();
  await putConfiguration(client, encodeConfiguration({ ...configuration, name: 'No sounds', sounds: [] }), read);
  assert.ok(fake.stored.current, 'stored whatever the list did');
});

test('version 16: the sound list version starts afresh at each start-up', async () => {
  const starts = [500, 9000];
  const { client, fake } = await connect({ pedal: { restartDelayMs: 1, listVersionStart: () => starts.shift() ?? 0 } });
  await client.hello();
  assert.equal((await client.getSoundsPage(0)).listVersion, 500);
  const { configuration } = await getConfiguration(client);
  await putConfiguration(client, encodeConfiguration({ ...configuration, sounds: [] }), 500);
  await settle(10);
  const again = await reattach(fake);
  await again.hello();
  assert.equal((await again.getSoundsPage(0)).listVersion, 9000);
});

test('a configuration that cannot be built falls back to the one before, then the built-in one', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 1 } });
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const upload = async (c, name) => {
    await putConfiguration(c, encodeConfiguration({ ...configuration, name, sounds: [] }), (await c.getSoundsPage(0)).listVersion);
    await settle(10);
    const next = await reattach(fake);
    await next.hello();
    return next;
  };
  let c = await upload(client, 'First');
  assert.equal((await getConfiguration(c)).source, ConfigSource.STORED);

  fake.faults.nextBuildFails = true;
  c = await upload(c, 'Second');
  let read = await getConfiguration(c);
  assert.deepEqual([read.source, read.configuration.name], [ConfigSource.PREVIOUS, 'First']);

  // Only one stored copy that cannot be built: the built-in configuration.
  const other = await connect({ pedal: { restartDelayMs: 1 } });
  await other.client.hello();
  other.fake.faults.nextBuildFails = true;
  await putConfiguration(other.client, encodeConfiguration({ ...configuration, name: 'Only', sounds: [] }), (await other.client.getSoundsPage(0)).listVersion);
  await settle(10);
  c = await reattach(other.fake);
  await c.hello();
  read = await getConfiguration(c);
  assert.deepEqual([read.source, read.configuration.name], [ConfigSource.BUILT_IN_FALLBACK, 'Demo']);
});

test('LIMITS and COSTS', async () => {
  const { client } = await connect({ pedal: { maxItemsPerPage: 1 } });
  await client.hello();
  const limits = await client.getLimits();
  assert.equal(limits.maxSounds, 64);
  assert.equal(limits.keep, 920, 'LIMITS ends with the keep level');
  const types = await getCosts(client, CostTable.EFFECT_TYPES);
  assert.deepEqual(types.map((t) => [t.key, t.limit, t.used]), [['demo_delay', 4, 3], ['demo_tremolo', 255, 2]]);
  const chains = await getCosts(client, CostTable.CHAINS);
  assert.equal(chains.length, 3);
  assert.equal(chains[2].heap, 2 * types[0].heap + types[1].heap + 300, 'its effects and the chain itself');
});

test('settings: read, set, checks and notifications', async () => {
  const { client, fake } = await connect({ pedal: { maxItemsPerPage: 3 } });
  await client.hello();
  let settings = await getSettings(client);
  assert.deepEqual(settings.map((s) => s.id), [0, 1, 2, 3, 7, 9, 10], 'no cab settings on the stereo build');
  const amp = await connect({ pedal: { platform: Platform.AMP } });
  await amp.client.hello();
  assert.equal((await getSettings(amp.client)).length, 10);

  const reply = await client.setSetting(0, 500); // tuner reference, 420-460
  assert.equal(reply.start, 0);
  settings = await getSettings(client, reply);
  assert.equal(settings.find((s) => s.id === 0).value, 460);

  await refusedWith(client.setSetting(8, 0), ErrorCode.BAD_PAYLOAD); // internal
  await refusedWith(client.setSetting(4, 3000), ErrorCode.BAD_PAYLOAD); // amp only
  await refusedWith(client.setSetting(1, NaN), ErrorCode.BAD_PAYLOAD);
  await refusedWith(client.setSetting(10, 0.1), ErrorCode.BAD_PAYLOAD); // heel 0, toe 0.1
  fake.setMode(Mode.TUNER);
  await refusedWith(client.setSetting(1, 0.2), ErrorCode.BAD_STATE);
  fake.setMode(Mode.PLAYING);

  const notes = collect(client, 'notification');
  await client.subscribe(true);
  fake.changeSettingOnPedal(3, 1);
  fake.tick();
  await settle();
  const note = notes.find((n) => n.name === 'SETTINGS');
  assert.equal(note.seq, 0);
  assert.equal(note.start, 0);
  const all = await getSettings(client, note);
  assert.equal(all.find((s) => s.id === 3).value, 1);
});

test('the settings menu is open to the app: select, edit, sweep, and SET_SETTING while it is open', async () => {
  const { client, fake } = await connect({ pedal: { platform: Platform.AMP } });
  await client.hello();
  fake.setMode(Mode.SETTINGS);
  const look = async () => { const s = await client.getState(); return [s.selectedRow, s.firstRow, s.editing, s.pickup]; };
  assert.deepEqual(await look(), [0, 0, false, 0b11111]);
  fake.turnE1(-1); // wraps to the ninth row, which scrolls
  assert.deepEqual(await look(), [8, 1, false, 0b11111]);
  fake.pushE1();
  assert.deepEqual(await look(), [8, 1, true, 0b11111], 'the expression pedal is being swept');
  await refusedWith(client.setSetting(9, 0.1), ErrorCode.BAD_STATE);
  await client.setSetting(0, 442);
  assert.equal(fake.settingValues.get(0), 442);
  fake.turnE1(1);
  assert.equal((await client.getState()).selectedRow, 8, 'locked while editing');
  fake.pushE1();
  assert.equal(fake.settingValues.get(10), Math.fround(0.95));
  for (let i = 0; i < 3; i++) fake.turnE1(1);
  assert.equal(fake.turnE2(1), false, 'not editing');
  fake.pushE1();
  assert.equal(fake.turnE2(1), true);
  assert.equal(fake.settingValues.get(0), 443);
  fake.setMode(Mode.PLAYING);
  assert.deepEqual((await look()).slice(0, 3), [0, 0, false], 'the sound\'s own selection again');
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
  assert.equal((await client.getState()).mode, Mode.PLAYING);
});

test('INFO gives the panel, and a knob moves every control on it', async () => {
  const { client, fake } = await connect({ pedal: { restartDelayMs: 5 } });
  const info = await client.hello();
  assert.deepEqual(info.panel, { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, roleKnobs: [0, 1, 2, 3, 4], rowLimit: 32 });
  const { configuration } = await getConfiguration(client);
  const entry = configuration.chains[2];
  const controls = entry.chain.controls.map((c) => (c.id === 2 ? { ...c, binding: 1, control: 0 } : c)); // Depth on K1 with Mix
  await putConfiguration(client, encodeConfiguration({ ...configuration, chains: [{ ...entry, chain: { ...entry.chain, controls } }], sounds: [] }), (await client.getSoundsPage(0)).listVersion);
  await settle(20);
  const again = await reattach(fake);
  await again.hello();
  await again.selectSound(fake.sounds.findIndex((s) => s.chain === entry.key));
  fake.turnKnob(0, 0.75);
  assert.deepEqual([1, 2].map((id) => fake.current().get(0, id)), [0.75, 0.75]);
});

test('STATE: the selected row, E2 editing and the knobs waiting for pickup', async () => {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectSound(0); // demo_delay: Mix on K1, Feedback on K2, rows 0 to 4
  let s = await client.getState();
  assert.deepEqual([s.selectedRow, s.editing, s.pickup], [0, false, 0b11], 'a sound re-arms its knobs');
  const notes = collect(client, 'notification');
  await client.subscribe(true);
  fake.tick();
  notes.length = 0;

  fake.turnKnob(0, 0.5);
  fake.turnE1(1);
  fake.pushE1();
  fake.tick();
  await settle();
  s = notes.filter((n) => n.name === 'STATE').at(-1);
  assert.deepEqual([s.selectedRow, s.editing, s.pickup], [1, true, 0b10], 'K1 picked up; row 2 selected and being edited');

  await client.setParameter(s.effectIndex, 0, 1, 0.2); // Mix, on K1
  s = await client.getState();
  assert.equal(s.pickup, 0b11, 'the app set K1’s parameter, so K1 waits again');

  fake.setSoundMenuOpen(true);
  s = await client.getState();
  assert.deepEqual([s.selectedRow, s.editing], [255, false], 'no selection with the sound menu open');
});

test('a chain control at or past the row limit is refused', async () => {
  const { client, fake } = await connect();
  await client.hello();
  const { configuration } = await getConfiguration(client);
  const entry = configuration.chains[2];
  const controls = entry.chain.controls.map((c, i) => (i ? c : { ...c, displayRow: 32 }));
  await refusedWith(putConfiguration(client, encodeConfiguration({ ...configuration, chains: [{ ...entry, chain: { ...entry.chain, controls } }], sounds: [] }), (await client.getSoundsPage(0)).listVersion), ErrorCode.BAD_PAYLOAD);
  assert.equal(fake.stored.current, null);
});

test('a split chain: described with routing 3, and costed at its effects’ mono figures', async () => {
  const { compileChain } = await import('../src/model/chain-json.js');
  const build = (/** @type {any} */ tree) => ({ format: 1, name: 'Split', sounds: [{ chain: 's', name: '', flags: 0, schemaVersion: 1, values: [] }], chains: [{ kind: 'chain', key: 's', chain: compileChain({ key: 's', name: 'S', format: 2, tree }).record }] });
  const configuration = build({ series: [{ effect: 'demo_tremolo' }, { split: [{ series: [] }, { effect: 'demo_delay' }] }] });
  const { client } = await connect({ pedal: { configuration } });
  await client.hello();
  const records = await describeEffect(client, 0);
  assert.deepEqual(records.filter((r) => r.tag === 1).map((r) => [r.parent, r.routing]), [[255, 1], [0, 0], [0, 3], [2, 1], [2, 0]]);
  const types = await getCosts(client, CostTable.EFFECT_TYPES);
  const [chain] = await getCosts(client, CostTable.CHAINS);
  assert.equal(chain.maxCost, types[1].maxCost + types[0].monoMaxCost + 4, 'its effects and the chain itself');
  assert.ok(types[0].monoMaxCost < types[0].maxCost);
});

test('the pedal carries out SET_FUNCTION under the document’s rules', async () => {
  const { client, fake } = await connect();
  await client.hello();
  let s = await client.setFunction(PedalFunction.METRONOME, true);
  assert.equal(s.metronome, true);
  await refusedWith(client.setFunction(PedalFunction.VOLUME, true), ErrorCode.BAD_STATE); // nothing plugged in
  assert.equal((await client.setFunction(PedalFunction.VOLUME, false)).expressionVolume, false);
  fake.expressionPedalIn = true;
  assert.equal((await client.setFunction(PedalFunction.VOLUME, true)).expressionVolume, true);
  await refusedWith(client.setFunction(3, true), ErrorCode.BAD_PAYLOAD);
  fake.setSoundMenuOpen(true);
  await refusedWith(client.setFunction(PedalFunction.TUNER, true), ErrorCode.BAD_STATE);
  assert.equal((await client.setFunction(PedalFunction.METRONOME, false)).metronome, false);
  fake.setSoundMenuOpen(false);
  assert.equal((await client.setFunction(PedalFunction.TUNER, true)).mode, Mode.TUNER);
  await refusedWith(client.setFunction(PedalFunction.METRONOME, true), ErrorCode.BAD_STATE);
  assert.equal((await client.setFunction(PedalFunction.TUNER, false)).mode, Mode.PLAYING);
});
