// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EffectError, applyValues, bindingPhrases, buildEffect, displayOrder, formatValue, paramKey, routingName,
} from '../src/model/effect.js';
import { EffectInstance } from '../src/fake/fake-pedal.js';
import { DEMO_CONFIGURATION, DEMO_TYPES } from '../src/fake/fake-effects.js';
import { ParamKind } from '../src/link/protocol.js';

/** Description records of a demo effect, as the fake pedal would send them. */
const records = (key) => new EffectInstance(DEMO_TYPES, DEMO_CONFIGURATION.chains.find((e) => e.key === key)).descriptionRecords()
  .map((r) => (r.tag === 2 ? { ...r, derived: (r.flags & 1) !== 0, primary: (r.flags & 2) !== 0, enumWraps: (r.flags & 4) !== 0, reversed: (r.flags & 8) !== 0 } : r));

const node = (n, parent, name = `n${n}`) => ({ tag: 1, node: n, parent, routing: 0, schemaVersion: 1, key: name, name });
const param = (n, id, extra = {}) => ({
  tag: 2, node: n, id, kind: ParamKind.VALUE, flags: 0, derived: false, displayRow: 255, binding: 0, control: 255,
  macroRole: 0, min: 0, max: 1, defaultValue: 0, value: 0, step: 0.01, name: `p${id}`, displayName: `p${id}`, ...extra,
});

test('builds the nested chain tree in pre-order', () => {
  const e = buildEffect(2, records('demo_chain'));
  assert.equal(e.index, 2);
  assert.equal(e.root.name, 'Demo Chain');
  assert.equal(routingName(e.root.routing), 'Series');
  assert.deepEqual(e.root.children.map((c) => c.key), ['demo_tremolo', 'demo_parallel']);
  assert.deepEqual(e.root.children[1].children.map((c) => c.node), [3, 4]);
  assert.equal(routingName(e.root.children[1].routing), 'Parallel');
  assert.equal(e.params.size, 19);
  assert.equal(e.params.get(paramKey(0, 1)).editable, true);
  assert.equal(e.params.get(paramKey(3, 1)).editable, false, 'derived: the chain sets it');
  assert.equal(e.params.get(paramKey(3, 6)).editable, true, 'a free inner parameter');
});

test('rejects malformed descriptions with a plain error', () => {
  assert.throws(() => buildEffect(0, []), /no nodes/);
  assert.throws(() => buildEffect(0, [node(1, 255)]), EffectError);
  assert.throws(() => buildEffect(0, [node(0, 3)]), /parent/);
  assert.throws(() => buildEffect(0, [node(0, 255), node(1, 1)]), /parent/);
  assert.throws(() => buildEffect(0, [node(0, 255), param(1, 1)]), /not after its node/);
  assert.throws(() => buildEffect(0, [node(0, 255), param(0, 1), param(0, 1)]), /twice/);
  assert.throws(() => buildEffect(0, [node(0, 255), param(0, 1, { min: 2, max: 1 })]), /minimum/);
  assert.throws(() => buildEffect(0, [node(0, 255), param(0, 1, { value: NaN })]), /not a number/);
  assert.throws(() => buildEffect(0, [node(0, 255), param(0, 1, { kind: ParamKind.ENUM, options: [] })]), /no options/);
});

test('an unknown parameter kind is shown but not editable', () => {
  const e = buildEffect(0, [node(0, 255), param(0, 1, { kind: 9 })]);
  assert.equal(e.params.get('0:1').editable, false);
});

test('applyValues changes known parameters only and reports which', () => {
  const e = buildEffect(0, records('demo_delay'));
  const changed = applyValues(e, [
    { node: 0, id: 1, value: 0.9 },
    { node: 0, id: 2, value: e.params.get('0:2').value }, // unchanged
    { node: 7, id: 1, value: 1 }, // unknown
    { node: 0, id: 3, value: NaN },
  ]);
  assert.deepEqual(changed, ['0:1']);
  assert.equal(e.params.get('0:1').value, 0.9);
});

test('display order: by display row, hidden ones last', () => {
  const ps = [param(0, 1, { displayRow: 2 }), param(0, 2), param(0, 3, { displayRow: 0 }), param(0, 4, { displayRow: 2 })];
  const { shown, hidden } = displayOrder(ps);
  assert.deepEqual(shown.map((p) => p.id), [3, 1, 4]);
  assert.deepEqual(hidden.map((p) => p.id), [2]);
});

test('binding phrases use the pedal’s labels and count rows from 1', () => {
  const e = buildEffect(0, records('demo_delay'));
  assert.deepEqual(bindingPhrases(e.params.get('0:1')), ['Knob K1', 'Mix role (primary)', 'Display row 1']);
  assert.deepEqual(bindingPhrases(e.params.get('0:5')), ['Display row 5'], 'the tempo mode is on E2’s push, not a binding');
  assert.deepEqual(bindingPhrases(e.params.get('0:6')), ['Not on the display']);
  const t = buildEffect(1, records('demo_tremolo'));
  assert.deepEqual(bindingPhrases(t.params.get('0:3')), ['E2 edits it reversed', 'Display row 3']);
  // Settings only, but shown as they are if an effect had them.
  assert.deepEqual(bindingPhrases({ ...t.params.get('0:3'), binding: 2, control: 1, reversed: false }), ['Encoder E2', 'Display row 3']);
  assert.deepEqual(bindingPhrases({ ...t.params.get('0:3'), binding: 3, control: 0, reversed: false }), ['E1’s push', 'Display row 3']);
  assert.deepEqual(bindingPhrases({ ...t.params.get('0:3'), binding: 4, control: 0, reversed: false }), ['Expression pedal', 'Display row 3']);
});

test('values as text', () => {
  const e = buildEffect(0, records('demo_delay'));
  assert.equal(formatValue(e.params.get('0:1'), Math.fround(0.35)), '0.35');
  // The step arrives as a 32-bit float; 0.01 must still mean two decimals.
  assert.equal(formatValue({ ...e.params.get('0:1'), step: Math.fround(0.01) }, 0.50123), '0.5');
  assert.equal(formatValue({ ...e.params.get('0:1'), step: Math.fround(0.01) }, 0.5163), '0.52');
  assert.equal(formatValue(e.params.get('0:3'), 400.4), '400 ms');
  assert.equal(formatValue(e.params.get('0:4'), 2), 'Dotted 1/8');
  assert.equal(formatValue(e.params.get('0:4'), 9), 'Option 9');
  assert.equal(formatValue(e.params.get('0:6'), 3), '3');
});
