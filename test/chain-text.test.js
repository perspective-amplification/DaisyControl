// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockSetting, describeChain, effectFromTypes, formula, nodeNames, setByNotes } from '../src/model/chain-text.js';
import { TypeCatalogue } from '../src/model/type-catalogue.js';
import { describeType } from '../src/link/paging.js';
import { connect } from './helpers.js';
import { buildEffect } from '../src/model/effect.js';
import { EffectInstance } from '../src/fake/fake-pedal.js';
import { DEMO_CHAIN, DEMO_CONFIGURATION, DEMO_TYPES } from '../src/fake/fake-effects.js';
import { MappingKind, NONE_U8 } from '../src/link/protocol.js';

/** The demo chain's description, as the fake pedal sends it. */
function demoChainEffect() {
  const entry = DEMO_CONFIGURATION.chains.find((e) => e.key === 'demo_chain');
  const records = new EffectInstance(DEMO_TYPES, entry).descriptionRecords()
    .map((r) => (r.tag === 2 ? { ...r, derived: (r.flags & 1) !== 0 } : r));
  return buildEffect(2, records);
}

const map = (o) => ({ control: 1, node: 3, id: 1, kind: MappingKind.LINEAR, scale: 1, offset: 0, conditionControl: NONE_U8, conditionOption: 0, ...o });

test('node names come from the description; effects sharing a name are numbered', () => {
  assert.deepEqual(nodeNames(DEMO_CHAIN, demoChainEffect()),
    ['Demo Chain', 'Demo Tremolo', 'Parallel block', 'Demo Delay 1', 'Demo Delay 2']);
});

test('the structure: blocks with their settings, effects with their keys', () => {
  const { structure } = describeChain(DEMO_CHAIN, demoChainEffect());
  assert.equal(structure.text, 'Demo Chain, a series chain');
  assert.deepEqual(structure.children.map((c) => c.text), ['Demo Tremolo (demo_tremolo)', 'Parallel block']);
  assert.deepEqual(structure.children[1].settings, ['Dry level 1']);
  assert.deepEqual(structure.children[1].children.map((c) => c.text), ['Demo Delay 1 (demo_delay)', 'Demo Delay 2 (demo_delay)']);
});

test('block settings by ID: dry level, branch gains and wet only, counted from 1', () => {
  assert.equal(blockSetting(128, Math.fround(0.4)), 'Dry level 0.4');
  assert.equal(blockSetting(145, 0.5), 'Branch 2 gain 0.5');
  assert.equal(blockSetting(176, 1), 'Branch 1 wet only');
  assert.equal(blockSetting(177, 0), 'Branch 2 not wet only');
  assert.equal(blockSetting(130, 2), 'Setting 130 is 2');
});

test('fixed values, starting values, controls and the LED, in plain words', () => {
  const t = describeChain(DEMO_CHAIN, demoChainEffect());
  assert.deepEqual(t.fixed, [
    'Demo Tremolo › Shape is fixed at Triangle.',
    'Demo Delay 1 › Feedback is fixed at 0.3.',
    'Demo Delay 2 › Feedback is fixed at 0.3.',
  ]);
  assert.deepEqual(t.starts, ['Demo Delay 2 › Repeat limit starts at 4.']);
  assert.deepEqual(t.controls, [
    'Mix: 0 to 1; default 0.5; Knob K1, linear curve; Mix role (primary); display row 1.',
    'Depth: 0 to 1; default 0.3; Knob K2, squared curve; Depth role (primary); display row 2.',
    'Time: 100 to 1000 ms; default 300 ms; display row 3.',
    'Spread: one of Narrow, Wide; default Narrow; on the display row after the last in use; wraps round.',
  ]);
  assert.deepEqual(t.other, ['The LED shows the envelope of Demo Tremolo.']);
});

test('mappings as formulas, with conditions by option label', () => {
  const t = describeChain(DEMO_CHAIN, demoChainEffect());
  assert.deepEqual(t.mappings, [
    'Demo Delay 1 › Mix = Mix.',
    'Demo Delay 2 › Mix = 0.5 × Mix.',
    'Demo Tremolo › Depth = Depth.',
    'Demo Tremolo › Rate = 1000 ÷ Time (skipped while it is 0).',
    'Demo Delay 1 › Time = Time.',
    'Demo Delay 2 › Time = 1.5 × Time, while Spread is Narrow.',
    'Demo Delay 2 › Time = 2 × Time, while Spread is Wide.',
  ]);
});

test('formulas: scale, reciprocal and offsets', () => {
  assert.equal(formula(map({}), 'Mix'), 'Mix');
  assert.equal(formula(map({ scale: 2, offset: 0.5 }), 'Mix'), '2 × Mix + 0.5');
  assert.equal(formula(map({ offset: -1 }), 'Mix'), 'Mix − 1');
  assert.equal(formula(map({ kind: MappingKind.RECIPROCAL, scale: 60000 }), 'Tempo'), '60000 ÷ Tempo');
  assert.equal(formula(map({ kind: 7 }), 'Mix'), 'mapping kind 7 of Mix');
});

test('what sets each derived parameter', () => {
  const effect = demoChainEffect();
  const notes = setByNotes(DEMO_CHAIN, effect);
  assert.equal(notes.get('1:3'), 'Fixed at Triangle.');
  assert.equal(notes.get('3:1'), 'Set by Mix.');
  assert.equal(notes.get('4:1'), 'Set by Mix: 0.5 × Mix.');
  assert.equal(notes.get('1:2'), 'Set by Time: 1000 ÷ Time.');
  assert.equal(notes.get('4:3'), 'Set by Time: 1.5 × Time, while Spread is Narrow. Set by Time: 2 × Time, while Spread is Wide.');
  for (const p of effect.params.values()) {
    if (p.node > 0 && p.derived) assert.ok(notes.has(p.key), `${p.key} has a note`);
    if (p.node > 0 && !p.derived) assert.ok(!notes.has(p.key), `${p.key} is free`);
  }
});

test('a record that names unknown nodes or parameters still reads', () => {
  const effect = demoChainEffect();
  const record = {
    ...DEMO_CHAIN,
    fixed: [{ node: 3, id: 99, value: 2 }],
    mappings: [map({ control: 50, node: 9, id: 1 })],
    starts: [],
    tempoControl: 3,
    pulseNode: 4,
  };
  const t = describeChain(record, effect);
  assert.deepEqual(t.fixed, ['Demo Delay 1 › parameter 99 is fixed at 2.']);
  assert.deepEqual(t.mappings, ['Node 9 › parameter 1 = control 50.']);
  assert.deepEqual(t.other, [
    'Time holds the chain’s tempo, in beats per minute.',
    'The LED shows the envelope of Demo Tremolo.',
    'The LED shows the tempo pulse of Demo Delay 2.',
  ]);
});

test('a chain described from its effect types reads as the pedal’s own description of it', async () => {
  const { client } = await connect();
  const catalogue = new TypeCatalogue((key) => describeType(client, key));
  catalogue.setFirmware(await client.hello());
  await catalogue.getAll(['demo_delay', 'demo_tremolo']);
  const fromTypes = describeChain(DEMO_CHAIN, effectFromTypes(DEMO_CHAIN, DEMO_CHAIN.name, catalogue.types));
  const fromPedal = describeChain(DEMO_CHAIN, demoChainEffect());
  assert.deepEqual(fromTypes.structure, fromPedal.structure);
  assert.deepEqual(fromTypes.fixed, fromPedal.fixed);
  assert.deepEqual(fromTypes.starts, fromPedal.starts);
  assert.deepEqual(fromTypes.mappings, fromPedal.mappings);
  assert.deepEqual(fromTypes.other, fromPedal.other);
  // Controls are named from the record here, and from the pedal's description there.
  assert.deepEqual(fromTypes.controls, fromPedal.controls);
  const bare = describeChain(DEMO_CHAIN, effectFromTypes(DEMO_CHAIN, DEMO_CHAIN.name, new Map()));
  assert.equal(bare.structure.children[0].text, 'demo_tremolo', 'a type not described yet is named by its key');
});

test('a split reads as its two sides, a dry one said so', async () => {
  const { compileChain } = await import('../src/model/chain-json.js');
  const { effectFromTypes } = await import('../src/model/chain-text.js');
  const { record } = compileChain({
    key: 's', name: 'S', format: 2, tree: { series: [{ split: [{ series: [] }, { effect: 'demo_delay' }], as: 'x' }] },
    fixed: [{ node: 'x', id: 129, value: 1 }, { node: 'x', id: 144, value: 0.5 }],
    controls: [{ id: 0, name: 'Right', min: 0, max: 1, default: 1, map: [{ to: 'x', id: 145 }] }],
  });
  const t = describeChain(record, effectFromTypes(record, 'S', new Map()));
  assert.equal(t.structure.children[0].text, 'Split');
  assert.deepEqual(t.structure.children[0].settings, ['mixed to mono', 'Left level 0.5']);
  assert.deepEqual(t.structure.children[0].children.map((c) => c.text), ['Left: dry (empty)', 'Right: demo_delay']);
  assert.deepEqual(t.mappings, ['Split › Right level = Right.']);
});
