// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encoderLabel, footswitchLabel, knobIndex, knobLabel, panelFrom } from '../src/model/panel.js';

test('people see controls from 1; the protocol counts from 0', () => {
  assert.deepEqual([knobLabel(0), knobLabel(5), encoderLabel(1), footswitchLabel(3)], ['K1', 'K6', 'E2', 'B4']);
  assert.deepEqual([knobIndex('K1'), knobIndex(' k6 '), knobIndex('K0'), knobIndex('E1'), knobIndex('K')], [0, 5, null, null, null]);
});

test('INFO’s counts are checked before use', () => {
  const ok = { knobs: 6, encoders: 2, footswitches: 4, displayRows: 9 };
  assert.deepEqual(panelFrom(ok), ok);
  assert.equal(panelFrom({ ...ok, knobs: 200 }), null);
  assert.equal(panelFrom({ ...ok, displayRows: 1.5 }), null);
});
