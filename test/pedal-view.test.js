// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeEffect } from '../src/link/paging.js';
import { Binding, Mode } from '../src/link/protocol.js';
import { buildEffect } from '../src/model/effect.js';
import { knobText, pedalView } from '../src/model/pedal-view.js';
import { DEMO_PANEL } from '../src/fake/fake-effects.js';
import { connect } from './helpers.js';

/** The fake pedal's current effect and STATE after selecting a sound. */
async function current(sound) {
  const { client, fake } = await connect();
  await client.hello();
  await client.selectSound(sound);
  const state = await client.getState();
  const effect = buildEffect(state.effectIndex, await describeEffect(client, state.effectIndex));
  return { client, fake, state, effect };
}

test('knobs, rows, selection and pickup for the demo delay', async () => {
  const { state, effect } = await current(0); // demo_delay
  const v = pedalView({ panel: DEMO_PANEL, effect, state });
  assert.equal(v.playing, true);
  assert.equal(v.title, 'Demo Delay');
  assert.deepEqual(v.knobs.map(knobText), [
    'K1, K1 Mix 0.35, waiting: turn it to the value to take over',
    'K2, K2 Feedback 0.4, waiting: turn it to the value to take over',
    'K3, nothing in this sound', 'K4, nothing in this sound', 'K5, nothing in this sound', 'K6, nothing in this sound',
  ]);
  assert.deepEqual(v.rows.map((r) => [r.row, r.param.displayName, r.param.value, r.selected, r.editing]), [
    [0, 'K1 Mix', '0.35', true, false],
    [1, 'K2 Feedback', '0.4', false, false],
    [2, 'Time', '400 ms', false, false],
    [3, 'Subdivision', '1/4', false, false],
    [4, 'Tempo mode', 'Free', false, false],
  ]);
  assert.deepEqual(v.offPanel.map((p) => p.name), ['Repeat limit'], 'on no knob, row or pedal');
  assert.equal(v.innerCount, 0);
  assert.deepEqual(v.expression, []);
  assert.deepEqual(v.footswitches.map((f) => [f.label, f.short, f.press, f.lit]), [
    ['B1', 'Up', 'Next sound', false], ['B2', 'Dn', 'Previous sound', false],
    ['B3', 'BP', 'Bypass', false], ['B4', 'TT', 'Tap tempo', false],
  ]);
  assert.deepEqual(v.encoders.map((e) => e.label), ['E1', 'E2']);
});

test('the view follows the pedal: E1, editing, a knob picked up, bypass', async () => {
  const { client, fake, effect } = await current(0);
  fake.turnKnob(0, 0.5);
  fake.turnE1(1);
  fake.turnE1(1);
  fake.pushE1();
  await client.setBypass(true);
  const state = await client.getState();
  effect.params.get('0:1').value = 0.5; // as VALUES_CHANGED would set it
  const v = pedalView({ panel: DEMO_PANEL, effect, state });
  assert.equal(knobText(v.knobs[0]), 'K1, K1 Mix 0.5');
  assert.deepEqual(v.rows.filter((r) => r.selected).map((r) => [r.param.name, r.editing]), [['Time', true]]);
  assert.equal(v.footswitches[2].lit, true);
  assert.equal(v.edited, true);
});

test('a shared knob, the expression pedal, rows past the display, a chain’s inner parameters', async () => {
  const { state, effect } = await current(0);
  const p = (id) => effect.params.get(`0:${id}`);
  Object.assign(p(3), { binding: Binding.KNOB, control: 0 }); // Time on K1 with Mix
  Object.assign(p(6), { binding: Binding.EXPRESSION, control: 0 });
  const v = pedalView({ panel: { ...DEMO_PANEL, displayRows: 3, rowLimit: 3 }, effect, state });
  assert.equal(knobText(v.knobs[0]), 'K1, K1 Mix 0.35 and Time 400 ms, waiting: turn it to a value to take over');
  assert.deepEqual(v.expression.map((x) => x.name), ['Repeat limit']);
  assert.deepEqual(v.rows.map((r) => r.row), [0, 1, 2], 'only the rows the pedal has');
  assert.deepEqual(v.offPanel.map((x) => x.name), ['Subdivision', 'Tempo mode'], 'past the row limit, so only the app reaches them');
  assert.equal(v.scroll, null);

  const chain = await current(3); // a demo_chain sound
  assert.ok(chain.effect.nodes.length > 1, 'sound 4 is the demo chain');
  const inner = chain.effect.nodes.slice(1).flatMap((n) => n.params).filter((x) => x.editable).length;
  assert.ok(inner > 0);
  assert.equal(pedalView({ panel: DEMO_PANEL, effect: chain.effect, state: chain.state }).innerCount, inner);
});

test('nothing to show but the footswitches outside playing a valid sound', () => {
  const base = { invalidSound: false, bypassed: false, metronome: true, edited: false, editing: false, selectedRow: 255, pickup: 0 };
  for (const state of [null, { ...base, mode: Mode.TUNER }, { ...base, mode: Mode.PLAYING, invalidSound: true }]) {
    const v = pedalView({ panel: DEMO_PANEL, effect: null, state });
    assert.equal(v.playing, false);
    assert.deepEqual([v.rows, v.offPanel, v.expression], [[], [], []]);
    assert.ok(v.knobs.every((k) => !k.params.length && !k.waiting));
    assert.equal(v.footswitches.length, 4);
  }
  assert.equal(pedalView({ panel: DEMO_PANEL, effect: null, state: { ...base, mode: Mode.TUNER } }).footswitches[3].lit, true, 'the metronome is on');
});

test('version 17: the display scrolls with E1, and the view shows where it is', async () => {
  const panel = { ...DEMO_PANEL, displayRows: 3 };
  const { client, fake } = await connect({ pedal: { panel } });
  await client.hello();
  await client.selectSound(0); // demo_delay: rows 0 to 4
  const read = async () => {
    const state = await client.getState();
    const effect = buildEffect(state.effectIndex, await describeEffect(client, state.effectIndex));
    return { state, v: pedalView({ panel, effect, state }) };
  };
  let { state, v } = await read();
  assert.equal(state.firstRow, 0);
  assert.deepEqual(v.rows.map((r) => r.row), [0, 1, 2]);
  assert.deepEqual(v.scroll, { first: 0, visible: 3, total: 5 });
  assert.deepEqual(v.offView.map((p) => p.name), ['Subdivision', 'Tempo mode'], 'reached by scrolling');
  assert.deepEqual(v.offPanel.map((p) => p.name), ['Repeat limit']);

  for (let i = 0; i < 3; i++) fake.turnE1(1); // to row 3: the view moves one row
  ({ state, v } = await read());
  assert.deepEqual([state.selectedRow, state.firstRow], [3, 1]);
  assert.deepEqual(v.rows.map((r) => [r.row, r.selected]), [[1, false], [2, false], [3, true]]);
  fake.turnE1(1);
  fake.turnE1(1); // past row 4, back to the top
  ({ state, v } = await read());
  assert.deepEqual([state.selectedRow, state.firstRow], [0, 0], 'wrapping brings the view back to the top');
  fake.turnE1(-1);
  ({ state } = await read());
  assert.deepEqual([state.selectedRow, state.firstRow], [4, 2], 'and back again to the bottom');

  await client.selectSound(1);
  await client.selectSound(0);
  ({ state } = await read());
  assert.deepEqual([state.selectedRow, state.firstRow], [0, 0], 'a new sound starts at the top');

  // A first row that makes no sense is not trusted.
  v = pedalView({ panel, effect: (await read()).v && buildEffect(0, await describeEffect(client, 0)), state: { ...state, firstRow: 200 } });
  assert.equal(v.firstRow, 0);
});

test('a time in tempo mode shows BPM, as on the pedal', async () => {
  const { state, effect } = await current(0);
  const p = (id) => effect.params.get(`0:${id}`);
  const row = (more) => {
    const { param } = pedalView({ panel: DEMO_PANEL, effect, state, ...more }).rows[2];
    return [param.displayName, param.value];
  };
  assert.deepEqual(row(), ['Time', '400 ms']);
  p(5).value = 1; // its mode toggle
  assert.deepEqual(row(), ['Tempo', '150.0'], 'the time is a beat');
  Object.assign(p(6), { name: 'Tempo BPM', value: 96 });
  assert.deepEqual(row(), ['Tempo', '96.0'], 'a delay follows its own tempo');

  effect.nodes.push(effect.root); // as a chain
  const control = { id: 3, tempoModeName: 'BPM', tempoLink: 255 };
  assert.deepEqual(row(), ['Time', '150.0'], 'its record not read yet');
  assert.deepEqual(row({ chain: { controls: [control] } }), ['BPM', '150.0']);
  assert.deepEqual(row({ chain: { controls: [{ ...control, tempoLink: 6 }] } }), ['BPM', '96.0']);
});
