// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession } from '../src/model/session.js';
import {
  SoundStore, describeChanges, draftOps, invalidReason, nameProblem, shownName, valuesProblem,
} from '../src/model/sounds.js';
import { buildEffect } from '../src/model/effect.js';
import { describeEffect } from '../src/link/paging.js';
import { Mode, MsgType } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { settle } from './helpers.js';

const EFFECTS = [
  { index: 0, key: 'demo_delay', name: 'Demo Delay', flags: 0, schemaVersion: 1, chain: false },
  { index: 1, key: 'demo_tremolo', name: 'Demo Tremolo', flags: 0, schemaVersion: 2, chain: false },
  { index: 2, key: 'demo_chain', name: 'Demo Chain', flags: 0, schemaVersion: 1, chain: true },
];
const sound = (chain, name = '', values = [], schemaVersion = 1) => ({ chain, name, flags: 0, schemaVersion, values });

/** A connection, session and sound store over a fresh fake pedal. */
async function setup(pedalOptions) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const store = new SoundStore(conn, session);
  const made = { fake: /** @type {FakePedal} */ (/** @type {unknown} */ (null)) };
  const messages = [];
  store.on('message', (m) => { if (m) messages.push(m); });
  await conn.connect(async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal, pedalOptions);
    return { transport: app };
  }, 'demo');
  await until(() => store.sounds !== null && !store.busy && session.effect !== null);
  const tick = async () => { made.fake.tick(); await settle(); };
  return { conn, session, store, made, messages, tick };
}

async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

test('validity follows the document: missing chain, or values saved for another schema version', () => {
  assert.equal(invalidReason(sound('demo_delay'), EFFECTS), null);
  assert.match(invalidReason(sound('demo_gone'), EFFECTS), /no chain “demo_gone”/);
  const v = [{ node: 0, id: 1, value: 0.5 }];
  assert.match(invalidReason(sound('demo_tremolo', '', v, 1), EFFECTS), /version 1 of Demo Tremolo; this pedal has version 2/);
  assert.equal(invalidReason(sound('demo_tremolo', '', [], 1), EFFECTS), null, 'no values fit any schema version');
});

test('shown name: the sound’s own, else its chain’s, else its key', () => {
  assert.equal(shownName(sound('demo_delay', 'Slapback'), EFFECTS), 'Slapback');
  assert.equal(shownName(sound('demo_delay'), EFFECTS), 'Demo Delay');
  assert.equal(shownName(sound('demo_gone'), EFFECTS), 'demo_gone');
});

test('names: at most 23 printable ASCII characters', () => {
  assert.equal(nameProblem(''), null);
  assert.equal(nameProblem('x'.repeat(23)), null);
  assert.match(nameProblem('x'.repeat(24)), /23/);
  assert.match(nameProblem('Café'), /ASCII/);
});

test('draft operations return new lists and keep within 1 to 64 sounds', () => {
  const d = [0, 1, 2].map((i) => ({ origin: i, sound: sound('demo_delay', `S${i}`) }));
  assert.deepEqual(draftOps.move(d, 0, 1).map((x) => x.origin), [1, 0, 2]);
  assert.equal(draftOps.move(d, 0, -1), d, 'nothing above the first');
  const dup = draftOps.duplicate(d, 1);
  assert.deepEqual(dup.map((x) => x.origin), [0, 1, null, 2]);
  assert.notEqual(dup[2].sound, d[1].sound, 'a copy');
  assert.deepEqual(draftOps.remove(d, 1).map((x) => x.origin), [0, 2]);
  assert.equal(draftOps.remove([d[0]], 0).length, 1, 'never empty');
  assert.equal(draftOps.rename(d, 2, 'New')[2].sound.name, 'New');
  assert.equal(d[2].sound.name, 'S2', 'the old list is left alone');
  const added = draftOps.add(d, EFFECTS[1]);
  assert.deepEqual(added[3], { origin: null, sound: sound('demo_tremolo', '', [], 2) });
  const full = Array.from({ length: 64 }, (_, i) => ({ origin: i, sound: sound('demo_delay') }));
  assert.equal(draftOps.add(full, EFFECTS[0]), full);
  assert.equal(draftOps.duplicate(full, 0), full);
});

test('the changes, in plain words', () => {
  const before = [sound('demo_delay'), sound('demo_delay', 'Slapback'), sound('demo_tremolo', '', [], 2)];
  let d = before.map((s, origin) => ({ origin, sound: { ...s } }));
  d = draftOps.rename(d, 1, 'Slap');
  d = draftOps.move(d, 2, -1);
  d = draftOps.remove(d, 0);
  d = draftOps.add(d, EFFECTS[2]);
  assert.deepEqual(describeChanges(before, d, EFFECTS), [
    'Delete sound 1, “Demo Delay”.',
    'Move “Demo Tremolo” from position 3 to 1.',
    'Rename sound 2 from “Slapback” to “Slap”.',
    'Add “Demo Chain” at position 3.',
  ]);
  const one = draftOps.move(draftOps.move(before.map((x, origin) => ({ origin, sound: x })), 2, -1), 1, -1);
  assert.deepEqual(describeChanges(before, one, EFFECTS), ['Move “Demo Tremolo” from position 3 to 1.'], 'only the sound moved');
  const up = draftOps.move(before.map((x, origin) => ({ origin, sound: x })), 2, -1);
  assert.deepEqual(describeChanges(before, up, EFFECTS), ['Move “Demo Tremolo” from position 3 to 2.'], 'the sound moved up');
  const restored = [{ origin: null, sound: sound('demo_delay') }];
  assert.deepEqual(describeChanges(before, restored, EFFECTS, 'backup.json'),
    ['Replace the pedal’s 3 sounds with the 1 from backup.json.']);
});

test('values are checked against the chain’s description, as PUT_SOUNDS does', async () => {
  const { conn } = await setup();
  const chain = buildEffect(2, await describeEffect(conn.client, 2));
  const ok = (values) => valuesProblem(sound('demo_chain', '', values), chain);
  assert.equal(ok([{ node: 0, id: 1, value: 0.5 }, { node: 3, id: 6, value: 2 }]), null);
  assert.match(ok([{ node: 9, id: 1, value: 0 }]), /node 9 parameter 1/);
  assert.match(ok([{ node: 0, id: 1, value: 0.1 }, { node: 0, id: 1, value: 0.2 }]), /two values/);
  assert.match(ok([{ node: 3, id: 1, value: 0.2 }]), /sets itself/);
  assert.match(ok([{ node: 0, id: 1, value: 2 }]), /outside 0 to 1/);
  assert.match(ok([{ node: 0, id: 4, value: 0.5 }]), /whole number/);
  assert.match(ok([{ node: 0, id: 1, value: NaN }]), /not a number/);
  await conn.disconnect();
});

test('the list is read on connecting, and again when the count changes', async () => {
  const { store, made, tick, conn } = await setup();
  assert.equal(store.sounds.length, 5);
  assert.equal(store.sounds[1].name, 'Slapback');
  made.fake.sounds.push(sound('demo_delay', 'Extra'));
  await tick();
  await until(() => store.sounds.length === 6);
  await conn.disconnect();
  assert.equal(store.sounds, null);
});

test('a save on the pedal sends no notification, so the list is out of date until refreshed', async () => {
  const { store, made, tick, conn } = await setup();
  const before = store.listVersion;
  made.fake.turnKnob(0, 0.9);
  assert.equal(made.fake.saveOnPedal(), true);
  await tick();
  await settle(20);
  assert.equal(store.listVersion, before);
  await store.refresh();
  assert.notEqual(store.listVersion, before);
  await conn.disconnect();
});

test('saving the current sound reads the list back; refusals are explained', async () => {
  const { store, session, made, messages, conn } = await setup();
  await session.selectSound(1);
  made.fake.turnKnob(0, 0.9);
  assert.equal(await store.save(), true);
  assert.equal(store.sounds[1].values.find((v) => v.node === 0 && v.id === 1).value, Math.fround(0.9));

  made.fake.faults.storageFails = true;
  assert.equal(await store.save(), false);
  assert.match(messages.at(-1), /could not write to its memory/);
  made.fake.faults.storageFails = false;

  made.fake.setSoundMenuOpen(true);
  assert.equal(await store.save(), false);
  assert.match(messages.at(-1), /sound menu is open/);
  await conn.disconnect();
});

test('a draft is written whole, then read back; the pedal keeps the same position', async () => {
  const { store, session, made, conn } = await setup();
  conn.client.info.maxPayload = 40; // small pages
  await session.selectSound(1);
  store.edit((d) => draftOps.rename(d, 1, 'Slap'));
  store.edit((d) => draftOps.remove(d, 0));
  store.edit((d) => draftOps.add(d, EFFECTS[1]));
  assert.equal(store.dirty, true);
  const plan = await store.prepareWrite();
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.listChanged, false);
  assert.ok(plan.changes.length >= 3);
  const progress = [];
  assert.equal(await store.write((sent, total) => progress.push([sent, total])), true);
  assert.equal(store.draft, null);
  assert.deepEqual(store.sounds.map((s) => s.name), ['Slap', '', '', 'Wide wobble', '']);
  assert.equal(made.fake.sounds.length, 5);
  assert.ok(progress.length > 1, 'written in pages');
  assert.equal(session.state?.soundIndex ?? 1, 1);
  await conn.disconnect();
});

test('a change on the pedal since the draft was made is reported before writing', async () => {
  const { store, made, conn } = await setup();
  store.edit((d) => draftOps.rename(d, 0, 'Mine'));
  made.fake.saveOnPedal();
  const plan = await store.prepareWrite();
  assert.equal(plan.listChanged, true);
  await conn.disconnect();
});

test('sounds the pedal would refuse block the write; invalid sounds are kept', async () => {
  const { store, conn } = await setup();
  store.restore([
    sound('demo_delay', 'Too much', [{ node: 0, id: 1, value: 5 }]),
    sound('demo_gone', 'Old favourite', [{ node: 0, id: 1, value: 5 }]),
  ], 'old.json');
  const plan = await store.prepareWrite();
  assert.equal(plan.problems.length, 1);
  assert.match(plan.problems[0], /^Sound 1, “Too much”: Mix is 5, outside 0 to 1\./);
  assert.deepEqual(plan.changes, ['Replace the pedal’s 5 sounds with the 2 from old.json.']);
  store.edit((d) => draftOps.remove(d, 0));
  assert.deepEqual((await store.prepareWrite()).problems, []);
  assert.equal(await store.write(), true);
  assert.deepEqual(store.sounds.map((s) => s.chain), ['demo_gone']);
  await conn.disconnect();
});

test('writing is refused in the tuner and explained', async () => {
  const { store, session, made, tick, messages, conn } = await setup();
  store.edit((d) => draftOps.rename(d, 0, 'Mine'));
  made.fake.setMode(Mode.TUNER);
  await tick();
  assert.equal(session.canAct, false);
  const acks = () => made.fake.sent.filter((m) => m.type === MsgType.ACK).length;
  const before = acks();
  assert.equal(await store.write(), false, 'not sent at all');
  assert.equal(acks(), before);
  made.fake.setMode(Mode.PLAYING);
  await tick();
  await store.prepareWrite();
  made.fake.setSoundMenuOpen(true); // while the confirmation is open
  assert.equal(await store.write(), false);
  assert.match(messages.at(-1), /sound menu is open/);
  assert.notEqual(store.draft, null, 'the draft is kept');
  assert.equal(store.canAct, false, 'nothing more until the menu closes');
  await store.prepareWrite();
  assert.equal(await store.write(), false, 'not sent with the menu known to be open');
  assert.match(messages.at(-1), /sound menu is open/, 'and the page says why');
  await conn.disconnect();
});

test('writing needs the version read before the confirmation', async () => {
  const { store, made, conn } = await setup();
  store.edit((d) => draftOps.rename(d, 0, 'Mine'));
  const before = made.fake.sent.length;
  assert.equal(await store.write(), false, 'no confirmation, nothing sent');
  assert.equal(made.fake.sent.length, before);
  await conn.disconnect();
});

test('a change on the pedal during the confirmation is refused with CHANGED; the draft is kept', async () => {
  const { store, made, messages, conn } = await setup();
  store.edit((d) => draftOps.rename(d, 0, 'Mine'));
  const plan = await store.prepareWrite();
  assert.equal(plan.listChanged, false);
  made.fake.saveOnPedal(); // while the confirmation is open
  const onPedal = structuredClone(made.fake.sounds);
  assert.equal(await store.write(), false);
  assert.match(messages.at(-1), /changed after they were read/);
  assert.deepEqual(made.fake.sounds, onPedal, 'nothing written');
  assert.notEqual(store.draft, null, 'the draft is kept');
  assert.equal(store.listVersion, made.fake.listVersion, 'the list is read again');
  // Asked again, the write goes through.
  assert.equal((await store.prepareWrite()).listChanged, true);
  assert.equal(await store.write(), true);
  assert.equal(made.fake.sounds[0].name, 'Mine');
  await conn.disconnect();
});

test('version 16: list versions held for a write are forgotten when the pedal goes away', async () => {
  const { store, conn } = await setup();
  store.edit((d) => draftOps.rename(d, 0, 'Mine'));
  await store.prepareWrite();
  assert.notEqual(store.writeBase, null);
  assert.notEqual(store.draftBase, null);
  await conn.disconnect();
  assert.equal(store.writeBase, null, 'a version from before a restart says nothing');
  assert.equal(store.draftBase, null);
  assert.equal(await store.write(), false, 'nothing is written without asking again');
});

test('discarding the draft goes back to the pedal’s list', async () => {
  const { store, conn } = await setup();
  store.edit((d) => draftOps.remove(d, 0));
  assert.equal(store.draftOrList().length, 4);
  store.discard();
  assert.equal(store.draft, null);
  assert.equal(store.draftOrList().length, 5);
  await conn.disconnect();
});
