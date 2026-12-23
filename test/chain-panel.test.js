// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ParamKind } from '../src/link/protocol.js';
import { compileChain } from '../src/model/chain-json.js';
import { chainProblems, sharedKnobWarnings } from '../src/model/chain-model.js';
import {
  LAST_PANEL_KEY, cannotControl, controlFromParam, displayList, effectiveRows, knobUse, putOnKnob, recalledPanel,
  rememberPanel, setDisplayOrder, suggestControls,
} from '../src/model/chain-panel.js';

const PANEL = { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, rowLimit: 32, roleKnobs: [0, 1, 2, 3, 4] };

const chain = () => ({
  key: 'pd',
  name: 'Parallel delay',
  tree: { parallel: [{ effect: 'demo_delay', as: 'left' }, { series: [{ effect: 'demo_tremolo', as: 'trem' }, { effect: 'demo_delay', as: 'right' }], as: 'branch' }] },
  fixed: [{ node: 'right', id: 2, value: 0.5 }],
  start: [{ node: 'left', id: 2, value: 0.3 }],
  controls: [
    { id: 0, name: 'Mix', min: 0, max: 1, default: 0.5, knob: { index: 0, curve: 'log' }, map: [{ to: 'left', id: 1 }, { to: 'right', id: 1 }] },
    { id: 1, name: 'Mode', kind: 'enum', options: ['Free', 'Sync'], default: 0, row: 'hidden' },
    { id: 2, name: 'Depth', min: 0, max: 1, default: 0.5, row: 5, map: [{ to: 'trem', id: 1 }] },
    { id: 3, name: 'Rate', min: 0.1, max: 12, default: 4 },
  ],
});

/** Compiles, so every edit stays a chain the pedal takes. */
const valid = (c) => {
  const { record, problems } = compileChain(c);
  assert.deepEqual(problems.map((p) => p.text), []);
  assert.ok(record);
  return record;
};

/** A parameter record as DESCRIBE_TYPE gives it. */
const param = (over) => ({
  tag: 2, node: 0, id: 2, kind: ParamKind.VALUE, flags: 0, displayRow: 1, binding: 1, control: 1, macroRole: 0,
  min: 0, max: 0.95, defaultValue: 0.4, value: 0.4, step: 0.01, name: 'Feedback', displayName: 'K2 Feedback', ...over,
});

test('the last pedal’s panel is remembered, checked, and survives a broken store', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(recalledPanel(storage), null);
  rememberPanel(storage, PANEL);
  assert.deepEqual(recalledPanel(storage), PANEL);
  store.set(LAST_PANEL_KEY, JSON.stringify({ ...PANEL, rowLimit: undefined }));
  assert.equal(recalledPanel(storage)?.rowLimit, 8, 'one remembered before version 17 does not scroll');
  store.set(LAST_PANEL_KEY, '{"knobs": 99}');
  assert.equal(recalledPanel(storage), null, 'out of range or incomplete');
  store.set(LAST_PANEL_KEY, 'not json');
  assert.equal(recalledPanel(storage), null);
  assert.doesNotThrow(() => rememberPanel({ setItem: () => { throw new Error('full'); } }, PANEL));
});

test('rows as the pedal places them: explicit, auto after the highest, hidden', () => {
  const c = chain();
  assert.deepEqual([...effectiveRows(c, 8)], [[0, 6], [1, null], [2, 5], [3, 7]]);
  assert.deepEqual([...effectiveRows(c, 7)], [[0, 6], [1, null], [2, 5], [3, null]], 'no room for the second auto row');
  assert.deepEqual(displayList(c, 8), { shown: [{ id: 2, row: 5 }, { id: 0, row: 6 }, { id: 3, row: 7 }], hidden: [1] });
});

test('ordering the display gives explicit rows from 0 and hides the rest', () => {
  const c = setDisplayOrder(chain(), [3, 0]);
  assert.deepEqual(c.controls.map((x) => x.row), [1, 'hidden', 'hidden', 0]);
  assert.deepEqual(displayList(c, 8), { shown: [{ id: 3, row: 0 }, { id: 0, row: 1 }], hidden: [1, 2] });
  valid(c);
  assert.equal(chain().controls[2].row, 5, 'the old chain is untouched');
  assert.throws(() => setDisplayOrder(chain(), [0, 0]), /twice/);
  assert.throws(() => setDisplayOrder(chain(), [9]), /no control 9/);
});

test('a control goes on a knob, keeps its curve, shares a knob with a warning, and comes off', () => {
  let c = putOnKnob(chain(), 0, 2);
  assert.deepEqual(c.controls[0].knob, { index: 2, curve: 'log' });
  c = putOnKnob(c, 2, 2);
  assert.deepEqual([...knobUse(c)], [[2, [0, 2]]]);
  valid(c);
  assert.equal(sharedKnobWarnings(c).length, 1);
  c = putOnKnob(c, 0, null);
  assert.equal('knob' in c.controls[0], false);
  assert.match(chainProblems(putOnKnob(c, 3, 6), { panel: PANEL }).map((p) => p.text).join(), /K7/, 'K7 is not on this pedal');
  assert.throws(() => putOnKnob(chain(), 9, 0), /no control 9/);
  assert.throws(() => putOnKnob(chain(), 0, 255), /out of range/);
});

test('a control made from a parameter copies it and maps to it one to one', () => {
  const { chain: c, id } = controlFromParam(chain(), 'trem', param({ id: 2, name: 'Rate', min: 0.1, max: 12, defaultValue: 4, step: 0.1 }), 4);
  assert.equal(id, 4);
  assert.deepEqual(c.controls.at(-1), { id: 4, name: 'Rate', min: 0.1, max: 12, default: 4, step: 0.1, knob: { index: 4 }, map: [{ to: 'trem', id: 2 }] });
  assert.equal(effectiveRows(c, 8).get(4), null, 'auto, after row 7, so hidden with a row limit of 8');
  assert.equal(effectiveRows(c, 32).get(4), 8, 'version 17: row 9, reached by scrolling');
  valid(c);

  const e = controlFromParam(chain(), 'trem', param({
    id: 3, name: 'Shape with a very long name indeed', kind: ParamKind.ENUM, min: 0, max: 2, defaultValue: 1, enumWraps: true, reversed: true,
    options: ['Sine', 'Triangle wave, smoothed', 'Squäre'],
  }), null).chain.controls.at(-1);
  assert.deepEqual(e, {
    id: 4, name: 'Shape with a very long', kind: 'enum', options: ['Sine', 'Triangle wave,', 'Squre'], default: 1, wrap: true, reversed: true, map: [{ to: 'trem', id: 3 }],
  });
  valid(controlFromParam(chain(), 'trem', param({ id: 3, kind: ParamKind.ENUM, max: 1, defaultValue: 0, options: ['A', 'B'] }), null).chain);

  const t = controlFromParam(chain(), 'left', param({ id: 3, name: 'Time', kind: ParamKind.TIME, min: 20, max: 1500, defaultValue: 400, step: 10 }), 1).chain.controls.at(-1);
  assert.deepEqual([t.kind, t.min, t.max, t.default], ['time', 20, 1500, 400]);
});

test('a parameter with more options than a control can have gives those around its default', () => {
  const options = Array.from({ length: 25 }, (_, i) => `${i - 12}`);
  const from = (/** @type {number} */ defaultValue) => {
    const made = controlFromParam(chain(), 'trem', param({ id: 3, kind: ParamKind.ENUM, max: 24, defaultValue, options }), 0).chain;
    valid(made);
    return made.controls.at(-1);
  };
  const up = from(16);
  assert.equal(up.options.length, 16);
  assert.equal(up.options[up.default], '4');
  assert.equal(up.wrap, false);
  assert.deepEqual(up.map, [{ to: 'trem', id: 3, offset: 8 }]);
  assert.equal(options[up.default + 8], '4', 'the mapping gives the effect the option shown');
  assert.deepEqual([from(0).default, from(0).map[0].offset], [0, undefined]);
  assert.deepEqual([from(24).default, from(24).options.at(-1), from(24).map[0].offset], [15, '12', 9]);
});

test('a parameter the chain already sets, or cannot set, gets no control', () => {
  const c = chain();
  assert.match(cannotControl(c, 'right', param({ id: 2 })), /fixes/);
  assert.match(cannotControl(c, 'left', param({ id: 2 })), /starting value/);
  assert.match(cannotControl(c, 'trem', param({ id: 1, name: 'Depth' })), /Depth already sets Depth/);
  assert.match(cannotControl(c, 'trem', param({ id: 9, derived: true })), /set by the effect/);
  assert.match(cannotControl(c, 'trem', param({ id: 9, kind: 4 })), /internal/);
  assert.equal(cannotControl(c, 'trem', param({ id: 2 })), null);
  assert.throws(() => controlFromParam(c, 'right', param({ id: 2 }), 0), /fixes/);
  assert.throws(() => controlFromParam(c, 'branch', param({ id: 2 }), 0), /no effect called branch/);
  assert.throws(() => controlFromParam(c, 'trem', param({ id: 3, kind: ParamKind.ENUM, options: ['Only'] }), 0), /fewer than two/);
});

test('Suggest controls puts each role’s control on the pedal’s knob for it', () => {
  const c = {
    key: 'sc', name: 'Suggest',
    tree: { series: [{ effect: 'demo_tremolo', as: 'trem' }, { effect: 'demo_delay', as: 'dly' }] },
    controls: [
      { id: 0, name: 'Level', min: 0, max: 1, default: 1, knob: { index: 0 } },
      { id: 1, name: 'Mix', min: 0, max: 1, default: 0.5, macro: 'mix', knob: { index: 2, curve: 'log' }, map: [{ to: 'dly', id: 1 }] },
      { id: 2, name: 'Echo fb', min: 0, max: 0.9, default: 0.3, macro: 'feedback', primary: false, map: [{ to: 'dly', id: 2 }] },
      { id: 3, name: 'Main fb', min: 0, max: 0.9, default: 0.3, macro: 'feedback', knob: { index: 5 } },
      { id: 4, name: 'Wobble', min: 0, max: 1, default: 0.5, knob: { index: 1 }, map: [{ to: 'trem', id: 1 }] },
    ],
  };
  // As DESCRIBE_TYPE gives them: the tremolo's Depth has the depth role.
  const types = new Map([['demo_tremolo', { params: new Map([[1, param({ id: 1, name: 'Depth', macroRole: 2 })], [2, param({ id: 2, name: 'Rate', macroRole: 3 })]]) }]]);
  const r = suggestControls(c, PANEL, types);
  assert.equal(r.changed, true);
  assert.deepEqual(r.lines, [
    'Mix: “Mix” put on K1 (it was on K3).',
    'Depth: “Wobble” is already on K2, taking the role from what it maps to.',
    'Rate: no control has it.',
    'Feedback: “Main fb” put on K4 (it was on K6).',
    'Subdivision: no control has it.',
    '“Level” taken off K1.',
  ]);
  assert.deepEqual(r.chain.controls.map((x) => [x.name, x.knob ?? null, x.macro ?? 'none']), [
    ['Level', null, 'none'],
    ['Mix', { index: 0, curve: 'log' }, 'mix'],
    ['Echo fb', null, 'feedback'],
    ['Main fb', { index: 3 }, 'feedback'],
    ['Wobble', { index: 1 }, 'depth'],
  ]);
  valid(r.chain);
  assert.deepEqual(sharedKnobWarnings(r.chain), []);
  assert.equal(c.controls[1].knob.index, 2, 'the old chain is untouched');

  const again = suggestControls(r.chain, PANEL, types);
  assert.equal(again.changed, false, 'a second time changes nothing');
  assert.equal(again.chain, r.chain);

  const none = suggestControls(c, { ...PANEL, roleKnobs: [] }, types);
  assert.deepEqual([none.changed, none.lines[0]], [false, 'Mix: the pedal gives it no knob.']);
  assert.equal(suggestControls(c, PANEL, new Map()).chain.controls[4].macro, undefined, 'no role taken from an undescribed type');
});
