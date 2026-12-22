// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawingOfChain, drawingOfRecord } from '../src/model/chain-drawing.js';
import { compileChain } from '../src/model/chain-json.js';
import { withFileFormat, withNames } from '../src/model/chain-model.js';
import { giveKnob, knobChoices, noteChain, noteRecord, noteText, valueAtStart } from '../src/model/chain-notes.js';
import { effectFromTypes } from '../src/model/chain-text.js';

const param = (id, name, o = {}) => ({ id, name, kind: 0, min: 0, max: 1, defaultValue: 0.5, step: 0.01, displayRow: id, derived: false, reversed: false, options: [], ...o });
const TYPES = new Map([['delay', { key: 'delay', name: 'Delay', schemaVersion: 1, params: new Map([
  [0, param(0, 'Mix', { displayRow: 1 })],
  [1, param(1, 'Time', { kind: 2, min: 10, max: 1000, defaultValue: 300, displayRow: 0 })],
  [2, param(2, 'Tempo', { derived: true, displayRow: 255 })],
  [3, param(3, 'Damp', { displayRow: 255 })],
]) }]]);
const COSTS = [{ key: 'delay', defaultCost: 100, maxCost: 120, monoDefaultCost: 70, monoMaxCost: 65 }];
const control = (id, name, map, o = {}) => ({ id, name, min: 0, max: 1, default: 0.25, map, ...o });
const chain = withNames(withFileFormat({
  key: 'x', name: 'X',
  tree: { series: [{ effect: 'delay', as: 'd1' }, { split: [{ effect: 'delay', as: 'd2' }, { series: [] }] }, { parallel: [{ effect: 'odd', as: 'o' }, { effect: 'delay', as: 'd3' }] }] },
  fixed: [{ node: 'd2', id: 1, value: 450 }, { node: 'd1', id: 0, value: 0.8 }],
  start: [{ node: 'd3', id: 1, value: 200 }],
  controls: [
    control(0, 'Time', [{ to: 'd1', id: 1, scale: 400, offset: 50 }], { knob: { index: 2 } }),
    control(1, 'Blend', [{ to: 'd1', id: 3 }, { to: 'parallel_1', id: 128 }], { knob: { index: 0 } }),
    control(2, 'Spare', [{ to: 'd3', id: 0 }]),
  ],
}));
const notes = (root) => { const out = {}; const visit = (n) => { out[n.id] = n.note; n.children.forEach(visit); }; visit(root); return out; };

test('each block’s knobs, first value on its display, and cost, mono inside a split', () => {
  const n = notes(noteChain(drawingOfChain(chain, (k) => k), chain, { types: TYPES, costs: COSTS }));
  assert.deepEqual(n.d1, { knobs: ['K1', 'K3'], value: 'Time 150 ms', cost: '12%' });
  assert.deepEqual(n.d2, { knobs: [], value: 'Time 450 ms', cost: '7%' });
  assert.deepEqual(n.d3, { knobs: [], value: 'Time 200 ms', cost: '12%' }, 'a control on no knob has no badge');
  assert.deepEqual(n.o, { knobs: [], value: null, cost: null }, 'nothing made up for a type not described');
  assert.deepEqual(n.parallel_1, { knobs: ['K1'], value: null, cost: null });
  assert.equal(noteText(n.d1), ', on K1, K3, Time 150 ms, 12% of the processor');
  assert.equal(noteText(n.o), '');
});

test('the pedal’s record gives the same knobs', () => {
  const { record, problems } = compileChain(chain);
  assert.deepEqual(problems, []);
  const n = notes(noteRecord(drawingOfRecord(record, effectFromTypes(record, 'X', TYPES)), record));
  assert.deepEqual(n['1'].knobs, ['K1', 'K3']);
  assert.deepEqual(Object.values(n).filter((x) => x.knobs.length).length, 2);
});

test('a value at the start: limits, conditions, order and reciprocal mappings', () => {
  const time = TYPES.get('delay').params.get(1);
  const c = (controls) => ({ tree: { effect: 'delay', as: 'd' }, controls });
  const m = (o) => ({ to: 'd', id: 1, ...o });
  assert.equal(valueAtStart(c([control(0, 'A', [m({ scale: 9000 })])]), 'd', time), 1000);
  assert.equal(valueAtStart(c([control(0, 'A', [m({ kind: 'reciprocal', scale: 100 })])]), 'd', time), 400);
  const mode = { id: 1, name: 'Mode', kind: 'enum', options: ['x', 'y'], default: 1 };
  const two = control(0, 'A', [m({ scale: 400, when: { control: 1, option: 1 } }), m({ scale: 800, when: { control: 1, option: 0 } })]);
  assert.equal(valueAtStart(c([two, mode]), 'd', time), 100);
});

test('a knob on a block: what it can work, and what it takes the place of', () => {
  const at = (name, knob) => knobChoices(chain, name, TYPES, knob).map((c) => c.label);
  assert.deepEqual(at('d1', 2), ['Blend (sets Damp, now on K1)', 'Mix (fixed at 0.8 now)']);
  assert.deepEqual(at('d3', 1), ['Spare (sets Mix, on no knob now)', 'Time (starts at 200 ms now)', 'Damp']);
  assert.deepEqual(at('parallel_1', 0), ['Branch 1 gain', 'Branch 2 gain']);
  assert.deepEqual(at('split_1', 0), ['Left level', 'Right level']);
  assert.deepEqual(at('o', 0), []);

  const pick = (name, knob, i) => giveKnob(chain, name, knobChoices(chain, name, TYPES, knob)[i], knob);
  const fixed = pick('d1', 2, 1);
  assert.deepEqual(fixed.off, ['Time']);
  const made = fixed.chain.controls.at(-1);
  assert.deepEqual([made.name, made.default, made.knob, made.map], ['Mix', 0.8, { index: 2 }, [{ to: 'd1', id: 0 }]]);
  assert.ok(!fixed.chain.fixed.some((f) => f.node === 'd1'));
  assert.equal(fixed.chain.controls[0].knob, undefined);
  const start = pick('d3', 1, 1);
  assert.equal(start.chain.controls.at(-1).default, 200);
  assert.equal(start.chain.start, undefined);
  const moved = pick('d3', 1, 0);
  assert.deepEqual([moved.control, moved.chain.controls.length, moved.chain.controls[2].knob], ['Spare', 3, { index: 1 }]);
  const level = pick('split_1', 5, 0);
  assert.deepEqual(level.chain.controls.at(-1).map, [{ to: 'split_1', id: 144 }]);
  for (const r of [fixed, start, moved, level]) assert.deepEqual(compileChain(r.chain).problems, []);
});
