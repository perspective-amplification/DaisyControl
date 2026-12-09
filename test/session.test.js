// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession, explainRefusal } from '../src/model/session.js';
import { PedalError } from '../src/link/client.js';
import { ErrorCode, Mode, MsgType } from '../src/link/protocol.js';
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
  await until(() => session.effect !== null || messages.length > 0 || !conn.info?.features.effects);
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
  assert.equal(session.state.mode, Mode.EFFECT);
  assert.equal(session.effect.index, 0);
  assert.equal(session.effect.root.key, 'demo_delay');
  assert.equal(made.fake.subscribed, true);
  assert.equal(session.canEdit, true);
});

test('follows the pedal: knob turns, effect changes and mode changes', async () => {
  const { session, made, tick } = await setup();
  const changes = [];
  session.on('values', (keys) => changes.push(keys));

  made.fake.turnKnob(0, 0.8);
  await tick();
  assert.deepEqual(changes.at(-1), ['0:1']);
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.8));

  made.fake.selectEffectOnPedal(2);
  await tick();
  await until(() => session.effect?.index === 2);
  assert.equal(session.effect.root.key, 'demo_chain');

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
  made.fake.selectEffectOnPedal(2);
  await tick();
  await until(() => session.effect?.index === 2);
  assert.ok(turned);
  assert.equal(session.effect.params.get('0:2').value, Math.fround(0.95));
  assert.equal(session.effect.params.get('1:1').value, Math.fround(0.95));
});

test('an edit shows the value the pedal applied', async () => {
  const { session } = await setup();
  session.setParameter(1, 5); // Mix 0..1: clamped
  await until(() => !session.isPending('0:1'));
  assert.equal(session.effect.params.get('0:1').value, 1);
  session.setParameter(4, 1.6); // enum: rounded
  await until(() => !session.isPending('0:4'));
  assert.equal(session.effect.params.get('0:4').value, 2);
});

test('dragging: rapid edits are merged and the last one wins', async () => {
  const { session, made } = await setup();
  const before = sentOf(made.fake, MsgType.VALUES_CHANGED).length;
  for (let i = 1; i <= 50; i++) session.setParameter(1, i / 100);
  await until(() => !session.isPending('0:1'));
  const sets = sentOf(made.fake, MsgType.VALUES_CHANGED).length - before;
  assert.ok(sets < 10, `${sets} SET_PARAMETER sent for 50 moves`);
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.5));
  assert.equal(made.fake.instances[0].get(0, 1), Math.fround(0.5));
});

test('a knob turned while an edit is in flight ends with the pedal truth', async () => {
  const { session, made, tick } = await setup();
  session.setParameter(1, 0.2); // Mix, via the app
  made.fake.turnKnob(1, 0.7); // Feedback, on the pedal, meanwhile
  await tick();
  await until(() => !session.isPending('0:1'));
  await tick();
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.2));
  assert.equal(session.effect.params.get('0:2').value, Math.fround(0.7));
});

test('compound: editing the parent updates its derived children', async () => {
  const { session, tick } = await setup();
  await session.selectEffect(2);
  await until(() => session.effect?.index === 2);
  session.setParameter(1, 0.6); // chain Mix sets both delays' Mix
  await until(() => !session.isPending('0:1'));
  await tick();
  assert.equal(session.effect.params.get('3:1').value, Math.fround(0.6));
  assert.equal(session.effect.params.get('4:1').value, Math.fround(0.3));
});

test('derived parameters cannot be edited', async () => {
  const { session, made } = await setup();
  await session.selectEffect(2);
  await until(() => session.effect?.index === 2);
  const before = made.fake.sent.length;
  session.setParameter(99, 1);
  await settle(20);
  assert.equal(made.fake.sent.length, before, 'nothing sent');
});

test('actions: select, bypass and preset, with refusals explained', async () => {
  const { session, made, messages } = await setup();
  made.fake.presets[0] = { effectKey: 'demo_tremolo', schemaVersion: 2, name: 'Wobble', entries: [{ node: 0, id: 1, value: 0.9 }] };

  assert.equal(await session.setBypass(true), true);
  assert.equal(session.state.bypassed, true);

  assert.equal(await session.loadPreset(0), true);
  assert.equal(session.state.mode, Mode.PRESET);
  await until(() => session.effect?.index === 1);
  assert.equal(session.effect.params.get('0:1').value, Math.fround(0.9));
  assert.equal(session.canEdit, false, 'no editing in preset mode');

  assert.equal(await session.selectEffect(0), true);
  assert.equal(session.state.mode, Mode.EFFECT);

  made.fake.setPresetMenuOpen(true);
  assert.equal(await session.selectEffect(1), false);
  assert.match(messages.at(-1), /preset edit menu/);
});

test('refusal messages name the mode', () => {
  const badState = new PedalError(ErrorCode.BAD_STATE, MsgType.SELECT_EFFECT);
  assert.equal(explainRefusal(badState, Mode.TUNER, 'change the effect'), 'The pedal is in tuner mode, so it cannot change the effect now.');
  assert.match(explainRefusal(badState, Mode.PRESET, 'change this parameter'), /preset mode/);
});

test('a version 2 pedal is read-only, without subscribing', async () => {
  const { session, made } = await setup({ protocolVersion: 2 });
  assert.equal(session.effect.root.key, 'demo_delay');
  assert.equal(made.fake.subscribed, false);
  assert.equal(session.canEdit, false);
  assert.equal(session.canAct, false);
  await session.refresh();
  assert.equal(session.effects.length, 3);
});

test('a version 1 pedal has no effects', async () => {
  const { session } = await setup({ protocolVersion: 1 });
  await settle(10);
  assert.equal(session.effects, null);
  assert.equal(session.effect, null);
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
