// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession, explainRefusal } from '../src/model/session.js';
import { PedalError } from '../src/link/client.js';
import { ErrorCode, Mode, MsgType, PedalFunction } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { settle } from './helpers.js';

/**
 * A connection and session over a fresh fake pedal. `tick()` runs the pedal's
 * notification check and lets the messages arrive.
 * @param {import('../src/fake/fake-pedal.js').FakePedalOptions} [pedalOptions]
 */
async function setup(pedalOptions) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const made = { fake: /** @type {FakePedal} */ (/** @type {unknown} */ (null)), pedal: null, count: 0 };
  const factory = async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    made.fake = new FakePedal(pedal, pedalOptions);
    made.pedal = pedal;
    made.count++;
    return { transport: app };
  };
  const messages = [];
  session.on('message', (m) => { if (m) messages.push(m); });
  await conn.connect(factory, 'demo');
  // Wait for the first effect, unless the pedal has none to give.
  await until(() => session.effect !== null || messages.length > 0 || !conn.info?.features.supported);
  const tick = async () => {
    made.fake.tick();
    await settle();
  };
  return { conn, session, made, messages, tick };
}

/** Waits until a condition holds, up to a second. */
async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

const sentOf = (fake, type) => fake.sent.filter((m) => m.type === type);

test('on connecting: effect list, state, subscription and the current effect', async () => {
  const { session, made } = await setup();
  assert.deepEqual(session.effects.map((e) => e.key), ['demo_delay', 'demo_tremolo', 'demo_chain']);
  assert.equal(session.state.mode, Mode.PLAYING);
  assert.equal(session.state.soundCount, 5);
  assert.equal(session.effect.index, 0);
  assert.equal(session.effect.root.key, 'demo_delay');
  assert.equal(made.fake.subscribed, true);
  assert.equal(session.canEdit, true);
});

test('follows the pedal: knob turns, sound changes and mode changes', async () => {
  const { session, made, tick } = await setup();
  const changes = [];
  session.on('values', (keys) => changes.push(keys));

  made.fake.turnKnob(0, 0.8);
  await tick();
  assert.deepEqual(changes.at(-1), ['0:1']);
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.8));

  made.fake.selectSound(3); // as if stepped to on the pedal
  await tick();
  await until(() => session.effect?.index === 2);
  assert.equal(session.effect.root.key, 'demo_chain');
  assert.equal(session.state.soundIndex, 3);

  made.fake.setMode(Mode.TUNER);
  await tick();
  assert.equal(session.state.mode, Mode.TUNER);
  assert.equal(session.canEdit, false);
  assert.equal(session.canAct, false);
});

test('values that change while a description is being read are not lost', async () => {
  const { session, made, tick } = await setup({ maxItemsPerPage: 2 });
  // Switch on the pedal; as soon as the app starts reading the new effect's
  // description (page by page), turn a knob of it.
  let turned = false;
  session.on('change', ({ what }) => {
    if (what !== 'loading' || turned) return;
    turned = true;
    assert.equal(session.loadingIndex, 2);
    made.fake.turnKnob(1, 0.95); // chain Depth, which also sets the tremolo's depth
    made.fake.tick();
  });
  made.fake.selectSound(3);
  await tick();
  await until(() => session.effect?.index === 2);
  assert.ok(turned);
  assert.equal(session.effect.params.get('0:2').value, Math.fround(0.95));
  assert.equal(session.effect.params.get('1:1').value, Math.fround(0.95));
});

test('an edit shows the value the pedal applied', async () => {
  const { session } = await setup();
  session.setParameter(0, 1, 5); // Mix 0..1: clamped
  await until(() => !session.isPending('0:1'));
  assert.equal(session.effect.params.get('0:1').value, 1);
  session.setParameter(0, 4, 1.6); // enum: rounded
  await until(() => !session.isPending('0:4'));
  assert.equal(session.effect.params.get('0:4').value, 2);
});

test('dragging: rapid edits are merged and the last one wins', async () => {
  const { session, made } = await setup();
  const before = sentOf(made.fake, MsgType.VALUES_CHANGED).length;
  for (let i = 1; i <= 50; i++) session.setParameter(0, 1, i / 100);
  await until(() => !session.isPending('0:1'));
  const sets = sentOf(made.fake, MsgType.VALUES_CHANGED).length - before;
  assert.ok(sets < 10, `${sets} SET_PARAMETER sent for 50 moves`);
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.5));
  assert.equal(made.fake.instances[0].get(0, 1), Math.fround(0.5));
});

test('a knob turned while an edit is in flight ends with the pedal truth', async () => {
  const { session, made, tick } = await setup();
  session.setParameter(0, 1, 0.2); // Mix, via the app
  made.fake.turnKnob(1, 0.7); // Feedback, on the pedal, meanwhile
  await tick();
  await until(() => !session.isPending('0:1'));
  await tick();
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.2));
  assert.equal(session.effect.params.get('0:2').value, Math.fround(0.7));
});

test('chain: editing a control updates the parameters it maps to', async () => {
  const { session, tick } = await setup();
  await session.selectSound(3); // the first sound on demo_chain
  await until(() => session.effect?.index === 2);
  session.setParameter(0, 1, 0.6); // chain Mix maps to both delays' Mix
  await until(() => !session.isPending('0:1'));
  await tick();
  assert.equal(session.effect.params.get('3:1').value, Math.fround(0.6));
  assert.equal(session.effect.params.get('4:1').value, Math.fround(0.3));
});

test('derived parameters cannot be edited', async () => {
  const { session, made } = await setup();
  await session.selectSound(3); // the first sound on demo_chain
  await until(() => session.effect?.index === 2);
  const before = made.fake.sent.length;
  session.setParameter(3, 1, 0.5); // delay 1's Mix, which the chain's Mix sets
  await settle(20);
  assert.equal(made.fake.sent.length, before, 'nothing sent');
});

test('actions: select and bypass, with refusals explained', async () => {
  const { session, made, messages } = await setup();

  assert.equal(await session.setBypass(true), true);
  assert.equal(session.state.bypassed, true);

  assert.equal(await session.selectSound(2), true); // on demo_tremolo
  assert.equal(session.state.soundIndex, 2);
  await until(() => session.effect?.index === 1);
  assert.equal(await session.selectSound(99), false, 'not sent: past the end');

  made.fake.setSoundMenuOpen(true);
  assert.equal(await session.selectSound(0), false);
  assert.match(messages.at(-1), /sound menu is open/, 'STATE read after the refusal names it');
  assert.equal(session.state.soundMenu, true);
  assert.equal(session.canEdit, false);
  assert.equal(session.canAct, true, 'bypass still works');

  // Once the pedal moves to another sound, the refusal is cleared.
  const cleared = [];
  session.on('message', (m) => cleared.push(m));
  made.fake.setSoundMenuOpen(false);
  made.fake.stepSound(1);
  made.fake.tick();
  await until(() => cleared.includes(null));
});

test('refusal messages name the mode', () => {
  const badState = new PedalError(ErrorCode.BAD_STATE, MsgType.SELECT_EFFECT);
  assert.equal(explainRefusal(badState, { mode: Mode.TUNER }, 'change the sound'), 'The pedal is in tuner mode, so it cannot change the sound now.');
  assert.match(explainRefusal(badState, { mode: Mode.PLAYING, soundMenu: true }, 'change this parameter'), /sound menu is open/);
  assert.equal(explainRefusal(badState, { mode: Mode.PLAYING, soundMenu: false }, 'change this parameter'), 'The pedal cannot change this parameter now.');
});

test('an invalid sound: no effect to show, nothing to edit, bypass still allowed', async () => {
  const sounds = [
    { chain: 'demo_delay', name: '', flags: 0, schemaVersion: 1, values: [] },
    { chain: 'demo_gone', name: 'Gone', flags: 0, schemaVersion: 1, values: [] },
  ];
  const { session, made, tick } = await setup({ sounds });
  made.fake.selectSound(1);
  await tick();
  await until(() => session.effect === null);
  assert.equal(session.state.invalidSound, true);
  assert.equal(session.canEdit, false);
  assert.equal(session.canAct, true);
});

for (const [what, options] of [
  ['protocol version 4', { protocolVersion: 4 }],
  ['protocol version 18', { protocolVersion: 18 }],
  ['a version that needs a newer app', { protocolVersion: 24 }],
]) {
  test(`a pedal on ${what} is not read`, async () => {
    const { session, made } = await setup(options);
    await settle(10);
    assert.equal(session.effects, null);
    assert.equal(session.effect, null);
    assert.equal(session.canAct, false);
    assert.equal(made.fake.subscribed, false);
  });
}

test('fields and messages the app does not know are ignored', async () => {
  // A new field at the end of every message, and
  // a new notification type
  const { conn, session, made, tick, messages } = await setup({ futureTail: Uint8Array.of(0xab, 0xcd, 0xef) });
  assert.equal(conn.info.features.supported, true);
  await until(() => session.effect !== null && made.fake.subscribed);
  assert.equal(session.canEdit, true);
  made.fake.sendUnknown(0xb7, Uint8Array.of(1, 2, 3));
  await settle(10);
  session.setParameter(0, 1, 0.2); // Mix, via the app
  await settle(20);
  assert.equal(made.fake.current().get(0, 1), Math.fround(0.2));
  made.fake.turnKnob(0, 0.9); // and on the pedal: VALUES_CHANGED with the new field
  await tick();
  assert.equal(session.effect.params.get("0:1").value, Math.fround(0.9));
  assert.equal(conn.state, 'connected');
  assert.ok(!messages.some((m) => /could not/i.test(m)), 'nothing reported as a problem');
});

test('after reconnecting it reads everything and subscribes again', async () => {
  const { conn, session, made } = await setup();
  made.pedal.disconnect();
  assert.equal(conn.state, 'lost');
  assert.equal(session.live, false);
  assert.equal(session.canEdit, false);
  await conn.reconnect();
  await until(() => session.live && session.effect !== null && made.fake.subscribed);
  assert.equal(made.count, 2);
  assert.equal(session.canEdit, true);
});

test('disconnecting clears everything', async () => {
  const { conn, session } = await setup();
  await conn.disconnect();
  assert.equal(session.effect, null);
  assert.equal(session.state, null);
  assert.equal(session.effects, null);
});

test('a chain’s free inner parameters are edited; the sound is marked edited', async () => {
  const { session, made, tick } = await setup();
  await session.selectSound(3); // demo_chain at its defaults
  await until(() => session.effect?.index === 2);
  assert.equal(session.effect.params.get('3:6').editable, true, 'repeat limit of delay 1 is free');
  assert.equal(session.effect.params.get('4:6').defaultValue, 4, 'a starting value is the default');
  session.setParameter(3, 6, 7);
  await until(() => !session.isPending('3:6'));
  assert.equal(session.effect.params.get('3:6').value, 7);
  assert.equal(made.fake.instances[2].get(3, 6), 7);
  await tick();
  assert.equal(session.state.edited, true);
});

test('a refusal of a derived parameter says the chain sets it', () => {
  const notSupported = new PedalError(ErrorCode.NOT_SUPPORTED, MsgType.SET_PARAMETER);
  assert.match(explainRefusal(notSupported, { mode: Mode.PLAYING }, 'change this parameter'), /chain sets this parameter itself/);
});

test('the chain record is read once per connection, and only for chains', async () => {
  const { session, made } = await setup();
  const reads = () => made.fake.sent.filter((m) => m.type === MsgType.CHAIN).length;
  assert.equal(session.chain, null, 'demo_delay is not a chain');
  assert.equal(reads(), 0);
  await session.selectSound(3);
  await until(() => session.chain !== null);
  assert.equal(session.chain.record.key, 'demo_chain');
  assert.equal(session.chain.problem, null);
  const once = reads();
  assert.ok(once >= 1);
  await session.selectSound(0);
  await until(() => session.effect?.index === 0);
  await session.selectSound(4); // another sound on the same chain
  await until(() => session.effect?.index === 2 && session.chain !== null);
  assert.equal(reads(), once, 'not read again');
});

test('a chain record that cannot be read leaves the effect usable', async () => {
  const { session, made } = await setup();
  // The fake sends its chain record in a format this app does not know.
  const bytePage = made.fake.bytePage.bind(made.fake);
  made.fake.bytePage = (seq, type, fields, bytes, start, budget) => {
    const out = type === MsgType.CHAIN ? Uint8Array.of(9, ...bytes.subarray(1)) : bytes;
    return bytePage(seq, type, fields, out, start, budget);
  };
  await session.selectSound(3);
  await until(() => session.chain !== null);
  assert.equal(session.chain.record, null);
  assert.match(session.chain.problem, /cannot read how the chain is built/);
  assert.equal(session.canEdit, true);
});

test('the session opens the tuner, follows it and leaves it', async () => {
  const { session, made } = await setup();
  const seen = [];
  session.on('tuner', (r) => seen.push(r?.note ?? null));
  assert.equal(await session.setFunction(PedalFunction.TUNER, true), true);
  assert.equal(session.canAct, false);
  assert.equal(await session.setFunction(PedalFunction.METRONOME, true), false, 'not sent in the tuner');
  made.fake.tunerNote = { note: 9, octave: 2, cents: 1, frequency: 110 };
  made.fake.tick();
  await until(() => session.tuner?.note === 9);
  assert.equal(session.tuner.reference, 440);
  assert.equal(await session.setFunction(PedalFunction.TUNER, false), true);
  assert.equal(session.tuner, null);
  assert.deepEqual(seen, [9, null]);
  made.fake.send(MsgType.TUNER, 0, { note: 1, octave: 1, cents: 0, frequency: 1, reference: 440 });
  await settle(10);
  assert.equal(session.tuner, null, 'a late reading is ignored');
});
