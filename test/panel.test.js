// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encoderLabel, footswitchLabel, knobIndex, knobLabel, panelFrom, roleKnob } from '../src/model/panel.js';

test('people see controls from 1; the protocol counts from 0', () => {
  assert.deepEqual([knobLabel(0), knobLabel(5), encoderLabel(1), footswitchLabel(3)], ['K1', 'K6', 'E2', 'B4']);
  assert.deepEqual([knobIndex('K1'), knobIndex(' k6 '), knobIndex('K0'), knobIndex('E1'), knobIndex('K')], [0, 5, null, null, null]);
});

test('INFO’s counts are checked before use', () => {
  const ok = { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8 };
  assert.deepEqual(panelFrom(ok), { ...ok, rowLimit: 8, roleKnobs: [] }, 'no role knobs before version 14, no scrolling before 17');
  assert.equal(panelFrom({ ...ok, rowLimit: 32 })?.rowLimit, 32);
  assert.equal(panelFrom({ ...ok, rowLimit: 7 }), null, 'fewer rows than the display shows');
  assert.equal(panelFrom({ ...ok, rowLimit: 255 }), null, 'rows 254 and 255 are auto and hidden');
  const roles = panelFrom({ ...ok, roleKnobs: [0, 1, 255, 9, 4, 2.5] });
  assert.deepEqual(roles.roleKnobs, [0, 1, 255, 255, 4, 255], 'a knob the pedal lacks is none');
  assert.deepEqual([roleKnob(roles, 1), roleKnob(roles, 3), roleKnob(roles, 5), roleKnob(roles, 9)], [0, null, 4, null]);
  assert.equal(panelFrom({ ...ok, knobs: 200 }), null);
  assert.equal(panelFrom({ ...ok, displayRows: 1.5 }), null);
});
