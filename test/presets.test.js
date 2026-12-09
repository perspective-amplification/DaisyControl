// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession } from '../src/model/session.js';
import {
  PresetStore, presetNameProblem, recordProblem, recordsEqual, recordFromEffect, statusName,
} from '../src/model/presets.js';
import { BackupError, backupFileName, makeBackup, parseBackup, planRestore } from '../src/model/backup.js';
import { MsgType, PresetStatus } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { settle } from './helpers.js';

const wobble = { effectKey: 'demo_tremolo', schemaVersion: 2, name: 'Wobble', entries: [{ node: 0, id: 1, value: Math.fround(0.9) }] };
const echo = { effectKey: 'demo_delay', schemaVersion: 1, name: 'Echo', entries: [{ node: 0, id: 1, value: Math.fround(0.25) }, { node: 0, id: 4, value: 2 }] };
const stale = { effectKey: 'demo_delay', schemaVersion: 7, name: 'Old', entries: [] };

/**
 * A connection, session and preset store over a fresh fake pedal, with slot
 * 1 (index 0) holding Wobble, slot 3 Echo and slot 5 an invalid preset.
 */
async function setup(pedalOptions) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const store = new PresetStore(conn, session);
  const made = { fake: /** @type {FakePedal} */ (/** @type {unknown} */ (null)), pedal: null };
  const messages = [];
  store.on('message', (m) => { if (m) messages.push(m); });
  await conn.connect(async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal, pedalOptions);
    made.fake.presets[0] = structuredClone(wobble);
    made.fake.presets[2] = structuredClone(echo);
    made.fake.presets[4] = structuredClone(stale);
    made.pedal = pedal;
    return { transport: app };
  }, 'demo');
  if (conn.info.features.presets) await until(() => store.slots?.every(Boolean) && !store.reading && session.effect);
  return { conn, session, store, made, messages };
}

async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

const sent = (fake, type) => fake.sent.filter((m) => m.type === type).length;

test('preset names', () => {
  assert.equal(presetNameProblem('Slapback'), null);
  assert.equal(presetNameProblem(''), null);
  assert.equal(presetNameProblem('x'.repeat(23)), null);
  assert.match(presetNameProblem('x'.repeat(24)), /At most 23/);
  assert.match(presetNameProblem('Café'), /“é”/);
  assert.match(presetNameProblem('a\tb'), /plain letters/);
  assert.equal(statusName(PresetStatus.INVALID), 'Invalid');
});

test('records compare as 32-bit floats, in any order', () => {
  const a = { ...echo, entries: [{ node: 0, id: 4, value: 2 }, { node: 0, id: 1, value: 0.25 }] };
  assert.equal(recordsEqual(echo, a), true);
  assert.equal(recordsEqual(echo, { ...a, name: 'Other' }), false);
  assert.equal(recordsEqual(null, null), true);
  assert.equal(recordsEqual(echo, null), false);
});

test('reads all 16 slots on connecting, invalid ones as stored', async () => {
  const { store, made } = await setup();
  assert.equal(sent(made.fake, MsgType.PRESET), 16);
  assert.equal(store.slots[0].status, PresetStatus.VALID);
  assert.equal(store.slots[0].record.name, 'Wobble');
  assert.equal(store.slots[1].status, PresetStatus.EMPTY);
  assert.equal(store.slots[4].status, PresetStatus.INVALID);
  assert.equal(store.slots[4].record.schemaVersion, 7);
  assert.equal(store.effectName('demo_tremolo'), 'Demo Tremolo');
  assert.deepEqual(made.fake.presets.slice(0, 5), [wobble, null, echo, null, stale], 'nothing written');
});

test('a pedal before protocol version 4 has no presets and is not asked', async () => {
  const { store, made } = await setup({ protocolVersion: 3 });
  await settle(10);
  assert.equal(store.slots, null);
  assert.equal(store.supported, false);
  assert.equal(sent(made.fake, MsgType.PRESET), 0);
});

test('save the current effect, then read the slot back', async () => {
  const { store, session, made } = await setup();
  session.setParameter(1, 0.6);
  await until(() => !session.isPending('0:1'));
  assert.equal(await store.saveCurrent(1, 'Mine'), true);
  const rec = made.fake.presets[1];
  assert.equal(rec.effectKey, 'demo_delay');
  assert.equal(rec.name, 'Mine');
  assert.equal(rec.entries.length, 6);
  assert.equal(rec.entries.find((e) => e.id === 1).value, Math.fround(0.6));
  assert.equal(store.slots[1].status, PresetStatus.VALID);
  assert.equal(store.slots[1].record.name, 'Mine');
});

test('a bad name is refused before anything is sent', async () => {
  const { store, made, messages } = await setup();
  const before = made.fake.sent.length;
  assert.equal(await store.saveCurrent(1, 'Ünïcode'), false);
  assert.equal(await store.rename(0, 'x'.repeat(30)), false);
  assert.equal(made.fake.sent.length, before);
  assert.equal(messages.length, 2);
});

test('rename keeps the values; an invalid preset cannot be renamed', async () => {
  const { store, made, messages } = await setup();
  assert.equal(await store.rename(2, 'Echo two'), true);
  assert.deepEqual(made.fake.presets[2], { ...echo, name: 'Echo two' });
  assert.equal(store.slots[2].record.name, 'Echo two');
  assert.equal(await store.rename(4, 'New'), false);
  assert.match(messages.at(-1), /no longer holds a valid preset/);
  assert.equal(made.fake.presets[4].name, 'Old');
});

test('delete empties the slot', async () => {
  const { store, made } = await setup();
  assert.equal(await store.remove(0), true);
  assert.equal(made.fake.presets[0], null);
  assert.equal(store.slots[0].status, PresetStatus.EMPTY);
});

test('refusals: edit menu open and storage failure, slot unchanged', async () => {
  const { store, made, messages } = await setup();
  made.fake.setPresetMenuOpen(true);
  assert.equal(await store.remove(0), false);
  assert.match(messages.at(-1), /preset edit menu is open/);
  made.fake.setPresetMenuOpen(false);
  made.fake.faults.storageFails = true;
  assert.equal(await store.saveCurrent(0, 'X'), false);
  assert.match(messages.at(-1), /could not write to its memory/);
  assert.equal(store.slots[0].record.name, 'Wobble');
});

test('saving over the slot the pedal is playing reloads it', async () => {
  const { store, session, made } = await setup();
  await session.loadPreset(2);
  await until(() => session.effect?.index === 0 && session.state.presetSlot === 2);
  assert.equal(session.state.presetEmptyOrInvalid, false);
  assert.equal(await store.remove(2), true);
  made.fake.tick();
  await until(() => session.state.presetEmptyOrInvalid);
  assert.equal(store.slots[2].status, PresetStatus.EMPTY);
});

test('records from the effect, and checks against its description', async () => {
  const { session } = await setup();
  const effect = session.effect;
  const rec = recordFromEffect(effect, 'A');
  assert.equal(recordProblem(rec, effect), null);
  assert.match(recordProblem(rec, null), /no effect “demo_delay”/);
  assert.match(recordProblem({ ...rec, schemaVersion: 2 }, effect), /version 2/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 1, id: 1, value: 0 }] }, effect), /node 1/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 0, id: 9, value: 0 }] }, effect), /parameter 9/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 0, id: 1, value: 0 }, { node: 0, id: 1, value: 0 }] }, effect), /two values/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 0, id: 2, value: 0.99 }] }, effect), /outside 0 to 0.95/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 0, id: 4, value: 1.5 }] }, effect), /whole number/);
  assert.match(recordProblem({ ...rec, entries: [{ node: 0, id: 6, value: NaN }] }, effect), /not a number/);
});

test('backup file: round trip keeps every slot exactly', async () => {
  const { store, conn } = await setup();
  const text = makeBackup(store.slots, conn.info, (k) => store.effectName(k), new Date('2026-12-09T12:00:00Z'));
  const file = JSON.parse(text);
  assert.equal(file.format, 'daisycontrol-presets');
  assert.equal(file.version, 1);
  assert.equal(file.slots.length, 16);
  assert.deepEqual(file.slots[1], { slot: 2, status: 'empty' });
  assert.equal(file.slots[0].slot, 1);
  assert.equal(file.slots[0].effectName, 'Demo Tremolo');
  assert.equal(file.slots[4].status, 'invalid');
  const back = parseBackup(text);
  assert.equal(back.created, '2026-12-09T12:00:00.000Z');
  for (let i = 0; i < 16; i++) {
    const s = store.slots[i];
    assert.ok(recordsEqual(s.status === PresetStatus.EMPTY ? null : s.record, back.slots[i].record), `slot ${i + 1}`);
    assert.equal(back.slots[i].problem, null);
  }
  assert.equal(backupFileName(new Date(2026, 11, 9)), 'daisycontrol-presets-2026-12-09.json');
});

test('backup file: unusable files and malformed slots', () => {
  const ok = { format: 'daisycontrol-presets', version: 1, slots: [] };
  assert.throws(() => parseBackup('not json'), BackupError);
  assert.throws(() => parseBackup('{"format":"other"}'), /not a DaisyControl/);
  assert.throws(() => parseBackup(JSON.stringify({ ...ok, version: 2 })), /newer DaisyControl/);
  assert.throws(() => parseBackup(JSON.stringify({ ...ok, slots: [{ slot: 0, status: 'empty' }] })), /numbered 1 to 16/);
  assert.throws(() => parseBackup(JSON.stringify({ ...ok, slots: [{ slot: 3, status: 'empty' }, { slot: 3, status: 'empty' }] })), /twice/);
  const parsed = parseBackup(JSON.stringify({
    ...ok,
    extra: 'ignored',
    slots: [
      { slot: 1, status: 'valid', effectKey: 'Bad Key', schemaVersion: 1, name: 'x', values: [] },
      { slot: 2, status: 'valid', effectKey: 'demo_delay', schemaVersion: 1, name: 'x', values: [{ node: 0, id: 1 }] },
      { slot: 3, status: 'maybe' },
      { slot: 4, status: 'valid', effectKey: 'demo_delay', schemaVersion: 1, name: 'ok', values: [], future: true },
    ],
  }));
  assert.match(parsed.slots[0].problem, /Malformed: effect key/);
  assert.match(parsed.slots[1].problem, /malformed/);
  assert.match(parsed.slots[2].problem, /status/);
  assert.equal(parsed.slots[3].problem, null);
});

test('restore preview: what is ticked, and what cannot be restored', async () => {
  const { store, made } = await setup();
  const backup = parseBackup(makeBackup(store.slots, null, () => null));
  // Change the pedal after the backup.
  made.fake.presets[0] = { ...wobble, name: 'Changed' };
  made.fake.presets[1] = structuredClone(echo);
  made.fake.presets[2] = null;
  await store.readAll();
  const rows = await planRestore(backup, store.slots, store.effectReader());
  const row = (n) => rows[n - 1];
  assert.equal(row(1).selected, true, 'changed on the pedal: ticked');
  assert.equal(row(2).selectable, true, 'empty in the file: offered…');
  assert.equal(row(2).selected, false, '…but not ticked');
  assert.equal(row(3).selected, true, 'deleted on the pedal: ticked');
  assert.equal(row(4).same, true);
  assert.equal(row(4).selectable, false);
  assert.match(row(5).problem, /version 7/, 'invalid preset cannot be restored');
  assert.equal(sent(made.fake, MsgType.EFFECT_DESCRIPTION) > 0, true);
});

test('restore writes the chosen slots and carries on after a refusal', async () => {
  const { store, made } = await setup();
  const backup = parseBackup(makeBackup(store.slots, null, () => null));
  made.fake.presets[0] = null;
  made.fake.presets[2] = null;
  await store.readAll();
  const progress = [];
  // Slot 1 is refused (storage fails once), slot 3 succeeds.
  let fails = 1;
  const real = made.fake.writeSlot.bind(made.fake);
  made.fake.writeSlot = (slot, rec) => {
    made.fake.faults.storageFails = fails-- > 0;
    return real(slot, rec);
  };
  const results = await store.restore(
    [{ slot: 0, record: backup.slots[0].record }, { slot: 2, record: backup.slots[2].record }, { slot: 7, record: null }],
    (slot, r) => progress.push([slot, r.outcome]),
  );
  assert.equal(results.get(0).outcome, 'refused');
  assert.match(results.get(0).text, /could not write/);
  assert.equal(results.get(2).outcome, 'written');
  assert.equal(results.get(7).outcome, 'written');
  assert.deepEqual(made.fake.presets[2], echo);
  assert.equal(made.fake.presets[0], null);
  assert.equal(store.slots[2].record.name, 'Echo');
  assert.deepEqual(progress.map(([s, o]) => `${s}:${o}`), ['0:writing', '0:refused', '2:writing', '2:written', '7:writing', '7:written']);
});

test('restore stops when the connection is lost, and says which slots were not written', async () => {
  const { store, made } = await setup();
  const writes = [0, 1, 2].map((slot) => ({ slot, record: { ...echo, name: `R${slot}` } }));
  const results = await store.restore(writes, (slot, r) => {
    if (slot === 1 && r.outcome === 'writing') made.pedal.disconnect();
  });
  assert.equal(results.get(0).outcome, 'written');
  assert.equal(results.get(1).outcome, 'unknown');
  assert.equal(results.get(2).outcome, 'not written');
  assert.match(results.get(2).text, /stopped/);
  assert.equal(made.fake.presets[2].name, 'Echo');
});

test('writes are not allowed while not connected', async () => {
  const { conn, store } = await setup();
  await conn.disconnect();
  assert.equal(store.slots, null);
  assert.equal(store.canWrite, false);
  assert.equal(await store.remove(0), false);
});

test('preset text for the page', async () => {
  const { presetPhrase, restoreSummary, suggestName } = await import('../src/ui/presets-panel.js');
  const name = (k) => (k === 'demo_delay' ? 'Demo Delay' : null);
  assert.equal(presetPhrase(echo, name, PresetStatus.VALID), '“Echo” (Demo Delay)');
  assert.equal(presetPhrase(null, name), 'Empty');
  assert.equal(presetPhrase({ ...echo, name: '' }, name), '(no name) (Demo Delay)');
  assert.equal(presetPhrase(wobble, name, PresetStatus.INVALID), '“Wobble” (demo_tremolo, not on this pedal, invalid)');
  assert.equal(suggestName('Crème brûlée with extra long name'), 'Creme brulee with extra');
  assert.deepEqual(restoreSummary([
    { slot: 0, current: { slot: 0, status: PresetStatus.VALID, record: echo }, incoming: { slot: 0, record: null, effectName: null } },
    { slot: 1, current: { slot: 1, status: PresetStatus.EMPTY, record: null }, incoming: { slot: 1, record: echo, effectName: null } },
    { slot: 2, current: { slot: 2, status: PresetStatus.VALID, record: echo }, incoming: { slot: 2, record: { ...echo, name: 'New' }, effectName: null } },
  ], name), [
    'Slot 1: empty it (now “Echo” (Demo Delay)).',
    'Slot 2: save “Echo” (Demo Delay).',
    'Slot 3: replace “Echo” (Demo Delay) with “New” (Demo Delay).',
  ]);
});
