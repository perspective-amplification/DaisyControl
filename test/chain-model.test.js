// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addControl, blockNode, blockSettings, chainProblems, dropPlace, effectNode, insertNode, moveControl, moveNode,
  nextControlId, nodeAt, nodeNumberChanges, removeControl, removeNode, renameNode, renumberSound, replaceControl,
  setBlockKind, setBlockSetting, setValue, removeValue, typeKeys, unwrapNode, walk, withNames, wrapNode,
  isInsideSplit, splitNode, splitSettings, whyNotSplit, withFileFormat,
  changeControlKind, controlProblems, mappingRange, moveMapping, newControl, removeMapping, setMapping, sharedKnobWarnings,
} from '../src/model/chain-model.js';
import { TypeCatalogue, TypeUnavailableError, effectTypeFrom, valueFits } from '../src/model/type-catalogue.js';
import { describeType } from '../src/link/paging.js';
import { PedalError } from '../src/link/client.js';
import { ErrorCode, MsgType, ParamKind, RecordTag } from '../src/link/protocol.js';
import { connect } from './helpers.js';

/** Root parallel block of a delay and a series of tremolo then delay. */
const chain = () => ({
  key: 'pd',
  name: 'Parallel delay',
  tree: { parallel: [{ effect: 'demo_delay', as: 'left' }, { series: [{ effect: 'demo_tremolo', as: 'trem' }, { effect: 'demo_delay', as: 'right' }], as: 'branch' }] },
  envelope: 'trem',
  fixed: [{ node: 'root', id: 128, value: 0.5 }, { node: 'root', id: 144, value: 0.8 }, { node: 'root', id: 145, value: 0.6 }, { node: 'right', id: 2, value: 1 }],
  start: [{ node: 'left', id: 1, value: 300 }],
  controls: [
    { id: 0, name: 'Mix', min: 0, max: 1, default: 0.5, map: [{ to: 'left', id: 3 }, { to: 'right', id: 3 }] },
    { id: 1, name: 'Mode', kind: 'enum', options: ['Free', 'Sync'], default: 0 },
    { id: 2, name: 'Time', kind: 'time', min: 10, max: 1000, default: 300, modeToggle: 1, map: [{ to: 'trem', id: 1, when: { control: 1, option: 1 } }] },
  ],
});

const names = (c) => walk(c).map((e) => `${e.number}:${e.name}`);

test('walks the tree in record order and finds nodes by path', () => {
  assert.deepEqual(names(chain()), ['0:root', '1:left', '2:branch', '3:trem', '4:right']);
  assert.equal(nodeAt(chain(), [1, 0]).as, 'trem');
  assert.throws(() => nodeAt(chain(), [0, 0]), /no node/);
  assert.deepEqual([...typeKeys(chain())], ['demo_delay', 'demo_tremolo']);
});

test('names every node, keeping names it has', () => {
  const c = withNames({ key: 'x', name: 'X', tree: { series: [{ effect: 'a' }, { effect: 'a' }, { parallel: [{ effect: 'b', as: 'a_2' }] }] } });
  assert.deepEqual(names(c), ['0:root', '1:a', '2:a_3', '3:parallel_1', '4:a_2']);
});

test('inserting a node names it and moves later branch settings up', () => {
  const before = chain();
  const c = insertNode(before, [], 1, effectNode('demo_delay'));
  assert.deepEqual(names(c), ['0:root', '1:left', '2:demo_delay', '3:branch', '4:trem', '5:right']);
  assert.deepEqual(c.fixed.filter((f) => f.node === 'root').map((f) => f.id), [128, 144, 146], 'the branch settings follow the branch');
  assert.deepEqual(names(before), ['0:root', '1:left', '2:branch', '3:trem', '4:right'], 'the chain given is unchanged');
  const named = insertNode(c, [], 0, blockNode('series', [{ effect: 'demo_delay', as: 'left' }]));
  assert.equal(nodeAt(named, [0, 0]).as, 'demo_delay_2', 'a name already used is replaced');
});

test('removing a node drops what names it, and says so', () => {
  const { chain: c, dropped } = removeNode(chain(), [1]);
  assert.deepEqual(names(c), ['0:root', '1:left']);
  assert.deepEqual(dropped, [
    'the fixed value of right #2',
    'control “Mix”\'s mapping to right #3',
    'control “Time”\'s mapping to trem #1',
    'the LED\'s envelope node, trem',
    'the fixed value of root #145, a setting of the branch removed',
  ]);
  assert.deepEqual(c.fixed, [{ node: 'root', id: 128, value: 0.5 }, { node: 'root', id: 144, value: 0.8 }]);
  assert.equal(c.controls[2].map, undefined);
  assert.throws(() => removeNode(chain(), []), /root block cannot be removed/);
});

test('moving a branch within a parallel block takes its settings along', () => {
  const { chain: c, dropped } = moveNode(chain(), [1], [], 0);
  assert.deepEqual(names(c), ['0:root', '1:branch', '2:trem', '3:right', '4:left']);
  assert.deepEqual(dropped, []);
  const gains = Object.fromEntries(c.fixed.filter((f) => f.node === 'root' && f.id >= 144).map((f) => [f.id, f.value]));
  assert.deepEqual(gains, { 144: 0.6, 145: 0.8 });
});

test('moving a node out of its block, into another, or into itself', () => {
  const { chain: c, dropped } = moveNode(chain(), [0], [1], 2);
  assert.deepEqual(names(c), ['0:root', '1:branch', '2:trem', '3:right', '4:left']);
  assert.deepEqual(dropped, ['the fixed value of root #144, which belonged to the branch that moved out of its block']);
  assert.deepEqual(c.fixed.filter((f) => f.node === 'root').map((f) => f.id), [128, 144], 'the other branch is now branch 0');
  const down = moveNode(chain(), [1, 1], [], 0).chain;
  assert.deepEqual(names(down), ['0:root', '1:right', '2:left', '3:branch', '4:trem']);
  assert.throws(() => moveNode(chain(), [1], [1], 0), /cannot be moved into itself/);
  const within = moveNode(chain(), [1, 0], [1], 2).chain;
  assert.deepEqual(names(within), ['0:root', '1:left', '2:branch', '3:right', '4:trem']);
});

test('renaming a node renames what refers to it; a series block keeps no parallel settings', () => {
  const c = renameNode(chain(), [1, 0], 'wobble');
  assert.equal(c.envelope, 'wobble');
  assert.equal(c.controls[2].map[0].to, 'wobble');
  assert.throws(() => renameNode(chain(), [0], 'right'), /already used/);
  const { chain: s, dropped } = setBlockKind(chain(), [], 'series');
  assert.ok('series' in s.tree);
  assert.equal(dropped.length, 3);
  assert.deepEqual(s.fixed, [{ node: 'right', id: 2, value: 1 }]);
});

test('controls: add, renumber, reorder and remove with what refers to them', () => {
  assert.equal(nextControlId(chain()), 3);
  assert.throws(() => addControl(chain(), { id: 1, name: 'Dup' }), /already used/);
  const renumbered = replaceControl(chain(), 1, { ...chain().controls[1], id: 7 });
  assert.equal(renumbered.controls[2].modeToggle, 7);
  assert.equal(renumbered.controls[2].map[0].when.control, 7);
  assert.deepEqual(moveControl(chain(), 2, 0).controls.map((c) => c.id), [2, 0, 1]);
  const { chain: c, dropped } = removeControl(chain(), 1);
  assert.deepEqual(dropped, ['control “Time”\'s mode toggle', '1 of control “Time”\'s mappings, which applied on one of its options']);
  assert.equal(c.controls[1].modeToggle, undefined);
  assert.deepEqual(removeControl(chain(), 0).dropped, ['its mapping to left #3', 'its mapping to right #3']);
});

test('fixed and starting values are set and removed by parameter', () => {
  let c = setValue(chain(), 'start', 'left', 1, 250);
  assert.deepEqual(c.start, [{ node: 'left', id: 1, value: 250 }]);
  c = removeValue(c, 'start', 'left', 1);
  assert.equal(c.start, undefined);
});

test('a sound’s values follow their nodes; values on removed nodes and controls are dropped', () => {
  const before = chain();
  let after = insertNode(before, [], 0, effectNode('demo_tremolo'));
  after = removeNode(after, [2, 1]).chain; // right
  after = removeControl(after, 2).chain;
  const changes = nodeNumberChanges(before, after);
  assert.deepEqual([...changes], [[0, 0], [1, 2], [2, 3], [3, 4], [4, null]]);
  const sound = {
    chain: 'pd', name: 'S', flags: 0, schemaVersion: 1,
    values: [{ node: 0, id: 0, value: 0.3 }, { node: 0, id: 2, value: 500 }, { node: 1, id: 1, value: 200 }, { node: 4, id: 1, value: 1 }],
  };
  const out = renumberSound(sound, changes, new Set(after.controls.map((c) => c.id)));
  assert.equal(out.dropped, 2);
  assert.deepEqual(out.sound.values, [{ node: 0, id: 0, value: 0.3 }, { node: 2, id: 1, value: 200 }]);
});

/** A type description as TYPE_DESCRIPTION gives it. */
const describe = (key, params) => [
  { tag: RecordTag.NODE, node: 0, parent: 255, routing: 0, schemaVersion: 1, key, name: key.toUpperCase() },
  ...params.map(([id, kind, min, max]) => ({ tag: RecordTag.PARAM, node: 0, id, kind, min, max, name: `P${id}` })),
];

test('checks against effect descriptions, the pedal’s limits and its type keys', () => {
  const types = new Map([
    ['demo_delay', effectTypeFrom('demo_delay', describe('demo_delay', [[1, ParamKind.TIME, 10, 1000], [3, ParamKind.VALUE, 0, 1]]))],
    ['demo_tremolo', effectTypeFrom('demo_tremolo', describe('demo_tremolo', [[1, ParamKind.VALUE, 0, 1]]))],
  ]);
  const ctx = { types, limits: { maxNodes: 4, maxMappings: 64 }, knownKeys: new Set(['demo_delay']) };
  const c = chain();
  c.start.push({ node: 'trem', id: 1, value: 2 });
  c.fixed.push({ node: 'root', id: 177, value: 0.5 }, { node: 'root', id: 147, value: 1 }, { node: 'branch', id: 128, value: 1 });
  const texts = chainProblems(c, ctx).map((p) => p.text);
  assert.deepEqual(texts, [
    'Chain “pd”: it has 5 nodes; the pedal takes at most 4',
    'Chain “pd”: trem: the pedal has no effect type “demo_tremolo”',
    'Chain “pd”: the fixed value of right #2: DEMO_DELAY (right) has no parameter 2',
    'Chain “pd”: the fixed value of root #177: wet only is 0 or 1',
    'Chain “pd”: the fixed value of root #147: a parallel block has no setting 147',
    'Chain “pd”: the fixed value of branch #128: a series block has no setting 128',
    'Chain “pd”: the starting value of trem #1: the chain sets that parameter itself',
    'Chain “pd”: the starting value of trem #1: 2 is outside P1\'s range, 0 to 1',
  ]);
  assert.deepEqual(chainProblems(chain(), { types }).map((p) => p.text), ['Chain “pd”: the fixed value of right #2: DEMO_DELAY (right) has no parameter 2']);
  assert.deepEqual(chainProblems(chain()), [], 'nothing to check against without descriptions');
  assert.match(chainProblems({ ...chain(), tree: { series: [] } })[0].text, /needs at least one node/);
});

test('values fit a parameter’s range, and whole numbers for an enum or integer', () => {
  const p = { kind: ParamKind.INTEGER, min: 1, max: 8 };
  assert.ok(valueFits(p, 3));
  assert.ok(!valueFits(p, 3.5));
  assert.ok(!valueFits(p, 9));
  assert.ok(valueFits({ kind: ParamKind.VALUE, min: 0, max: 1 }, 0.25));
});

test('the catalogue describes each type once per firmware, from the fake pedal', async () => {
  const { client, fake } = await connect();
  const info = await client.hello();
  const catalogue = new TypeCatalogue((key) => describeType(client, key));
  catalogue.setFirmware(info);
  const count = () => fake.sent.filter((m) => m.type === MsgType.TYPE_DESCRIPTION).length;
  const delay = await catalogue.get('demo_delay');
  assert.equal(delay.key, 'demo_delay');
  assert.ok(delay.params.size >= 6);
  const n = count();
  await catalogue.get('demo_delay');
  assert.equal(count(), n, 'kept');
  catalogue.setFirmware(info);
  await catalogue.get('demo_delay');
  assert.equal(count(), n, 'same firmware, still kept');
  catalogue.setFirmware({ ...info, firmwareVersion: 'other' });
  assert.equal(catalogue.types.size, 0);
  await catalogue.get('demo_delay');
  assert.ok(count() > n, 'read again for other firmware');
  const all = await catalogue.getAll(['demo_tremolo', 'demo_fuzz']);
  assert.ok(all.types.has('demo_tremolo'));
  assert.ok(all.failed.get('demo_fuzz') instanceof PedalError);
});

test('a type the pedal could not build is reported as such, and tried again later', async () => {
  let calls = 0;
  const catalogue = new TypeCatalogue(async () => {
    calls++;
    throw new PedalError(ErrorCode.NOT_SUPPORTED, MsgType.DESCRIBE_TYPE);
  });
  await assert.rejects(catalogue.get('demo_delay'), (e) => e instanceof TypeUnavailableError && /could not build effect type “demo_delay”/.test(e.message));
  await assert.rejects(catalogue.get('demo_delay'), TypeUnavailableError);
  assert.equal(calls, 2);
  assert.throws(() => effectTypeFrom('a', describe('b', [])), /Asked to describe “a”, the pedal described “b”/);
});

const fixedOf = (c, node) => (c.fixed ?? []).filter((f) => f.node === node).map((f) => `${f.id}=${f.value}`);

test('wrapping a node or the root in a new block', () => {
  const w = wrapNode(chain(), [0], 'series');
  assert.equal(nodeAt(w, [0]).series[0].as, 'left');
  assert.ok(nodeAt(w, [0]).as, 'the new block has a name');
  assert.deepEqual(fixedOf(w, 'root'), ['128=0.5', '144=0.8', '145=0.6'], 'branch settings stay with the branch');
  const r = wrapNode(chain(), [], 'series');
  const old = r.tree.series[0].as;
  assert.equal(r.tree.series.length, 1);
  assert.ok(old && old !== 'root');
  assert.deepEqual(fixedOf(r, 'root'), []);
  assert.deepEqual(fixedOf(r, old), ['128=0.5', '144=0.8', '145=0.6'], 'what named the root follows the old root');
});

test('unwrapping a block, and the root when it holds one block', () => {
  const u = unwrapNode(chain(), [1]);
  assert.deepEqual(names(u.chain), ['0:root', '1:left', '2:trem', '3:right']);
  assert.deepEqual(fixedOf(u.chain, 'root'), ['128=0.5', '144=0.8'], 'the branch’s own setting goes');
  assert.equal(u.dropped.length, 1);
  assert.throws(() => unwrapNode(chain(), []), /single block/);
  assert.throws(() => unwrapNode(chain(), [0]), /not a block/);
  const back = unwrapNode(wrapNode(chain(), [], 'series'), []);
  assert.deepEqual(back.chain.tree, withNames(chain()).tree);
  assert.deepEqual(fixedOf(back.chain, 'root'), ['128=0.5', '144=0.8', '145=0.6']);
});

test('deleting the last node of a block deletes the block, but never the root', () => {
  const one = removeNode(chain(), [1, 0]).chain;
  const r = removeNode(one, [1, 0]);
  assert.deepEqual(names(r.chain), ['0:root', '1:left']);
  assert.ok(r.dropped.some((t) => /block branch, left empty/.test(t)), r.dropped.join('; '));
  assert.deepEqual(fixedOf(r.chain, 'root'), ['128=0.5', '144=0.8'], 'its branch setting goes with it');
  const last = removeNode(r.chain, [0]).chain;
  assert.deepEqual(last.tree, { parallel: [] }, 'the root stays, and shows as a problem');
});

test('a parallel block’s settings, defaults filled in; a default removes the fixed value', () => {
  assert.deepEqual(blockSettings(chain(), []), { dryLevel: 0.5, branches: [{ gain: 0.8, wetOnly: false }, { gain: 0.6, wetOnly: false }] });
  assert.equal(blockSettings(chain(), [1]), null);
  assert.equal(blockSettings(chain(), [0]), null);
  let c = setBlockSetting(chain(), [], 128, 1);
  assert.deepEqual(fixedOf(c, 'root'), ['144=0.8', '145=0.6']);
  c = setBlockSetting(c, [], 177, 1);
  assert.equal(blockSettings(c, []).branches[1].wetOnly, true);
  assert.throws(() => setBlockSetting(chain(), [], 144, 2.5), /outside 0 to 2/);
  assert.throws(() => setBlockSetting(chain(), [], 146, 1), /no setting 146/);
  assert.throws(() => setBlockSetting(chain(), [1], 128, 1), /only a parallel/);
  const inner = setBlockSetting(wrapNode(chain(), [0], 'parallel'), [0], 144, 1.5);
  assert.deepEqual(fixedOf(inner, nodeAt(inner, [0]).as), ['144=1.5'], 'an unnamed block is named for its setting');
});

test('where a dragged node lands', () => {
  const rows = [
    { path: [], kind: 'parallel', childCount: 2, top: 0, bottom: 30 },
    { path: [0], kind: 'effect', childCount: 0, top: 30, bottom: 60 },
    { path: [1], kind: 'series', childCount: 2, top: 60, bottom: 90 },
    { path: [1, 0], kind: 'effect', childCount: 0, top: 90, bottom: 120 },
    { path: [1, 1], kind: 'effect', childCount: 0, top: 120, bottom: 150 },
  ];
  assert.deepEqual(dropPlace(rows, 5, null), { parent: [], index: 2, row: 0, where: 'into' }, 'the root only takes nodes into it');
  assert.deepEqual(dropPlace(rows, 75, [0]), { parent: [1], index: 2, row: 2, where: 'into' });
  assert.deepEqual(dropPlace(rows, 62, null), { parent: [], index: 1, row: 2, where: 'before' });
  assert.equal(dropPlace(rows, 62, [0]), null, 'next to itself changes nothing');
  assert.equal(dropPlace(rows, 100, [1]), null, 'not inside itself');
  assert.equal(dropPlace(rows, 75, [1]), null, 'not into itself');
  assert.deepEqual(dropPlace(rows, 145, [0]), { parent: [1], index: 2, row: 4, where: 'after' });
  assert.deepEqual(dropPlace(rows, 500, null), { parent: [1], index: 2, row: 4, where: 'after' }, 'below the tree is after the last row');
  assert.equal(dropPlace([], 5, null), null);
});

test('one control’s problems, in plain words, checked in its place in the chain', () => {
  const c = chain();
  assert.deepEqual(controlProblems(c, c.controls[0]), []);
  assert.deepEqual(controlProblems(c, { id: 0, name: '', min: 2, max: 1, default: 0.5 }), ['needs min ≤ default ≤ max', 'its name is empty']);
  assert.deepEqual(controlProblems(c, { ...c.controls[0], id: 1 }, 0), ['its ID is used twice']);
  assert.deepEqual(controlProblems(c, { ...c.controls[0], tempoName: 'x' }), ['tempoName, modeToggle and tempoLink are for time controls only']);
  assert.deepEqual(controlProblems(c, { ...c.controls[0], map: [{ to: 'nowhere', id: 1 }] }), ['mapping 1: no node named “nowhere”']);
  assert.deepEqual(controlProblems(c, { ...c.controls[2], modeToggle: 0 }), ['its mode toggle must be an enum control with two options']);
  assert.deepEqual(controlProblems(c, { id: 9, name: 'New', min: 0, max: 1, default: 0, knob: { index: 255 } }), ['255 is not a usable knob index']);
});

test('new controls, and changing a control’s kind clears what the new kind may not have', () => {
  const c = chain();
  for (const kind of ['value', 'enum', 'time', 'integer']) {
    const n = newControl(c, kind);
    assert.equal(n.id, 3);
    assert.deepEqual(controlProblems(c, n), [], kind);
  }
  const toValue = changeControlKind(c.controls[2], 'value');
  assert.deepEqual(toValue.cleared, ['its mode toggle']);
  assert.equal('modeToggle' in toValue.control || 'kind' in toValue.control, false);
  const toEnum = changeControlKind(c.controls[0], 'enum');
  assert.deepEqual([toEnum.control.options.length, toEnum.control.default, 'min' in toEnum.control, toEnum.cleared], [2, 0, false, ['its range']]);
  assert.deepEqual(controlProblems(c, toEnum.control), []);
  const fromEnum = changeControlKind({ id: 1, name: 'Mode', kind: 'enum', options: ['a', 'b', 'c'], default: 2, wrap: false }, 'integer');
  assert.deepEqual(fromEnum.control, { id: 1, name: 'Mode', kind: 'integer', default: 2, min: 0, max: 2 });
  assert.deepEqual(changeControlKind({ id: 0, name: 'X', min: 0.5, max: 9.5, default: 3.7 }, 'integer').control, { id: 0, name: 'X', kind: 'integer', min: 1, max: 9, default: 4 });
});

test('mappings: set, add, move and remove in order, and what each writes', () => {
  const mix = chain().controls[0];
  let m = setMapping(mix, 2, { to: 'trem', id: 2, kind: 'reciprocal', scale: 60000 });
  m = moveMapping(m, 2, 0);
  assert.deepEqual(m.map.map((x) => x.to), ['trem', 'left', 'right']);
  m = setMapping(m, 1, { to: 'left', id: 4 });
  assert.equal(m.map[1].id, 4);
  m = removeMapping(removeMapping(removeMapping(m, 0), 0), 0);
  assert.equal('map' in m, false);
  assert.throws(() => removeMapping(m, 0), /no mapping 1/);
  assert.deepEqual(mix.map.length, 2, 'the control given is left alone');
  assert.deepEqual(mappingRange({ scale: -2, offset: 1 }, { min: 0, max: 1 }), { low: -1, high: 1 });
  assert.deepEqual(mappingRange({ kind: 'reciprocal', scale: 60000 }, { min: 100, max: 1000 }), { low: 60, high: 600 });
  assert.equal(mappingRange({ kind: 'reciprocal', scale: 1 }, { min: 0, max: 10 }), null);
  assert.deepEqual(mappingRange({ scale: 10 }, { kind: 'enum', options: ['a', 'b', 'c'] }), { low: 0, high: 20 });
});

test('deleting a mode toggle takes the tempo link that needs it', () => {
  const c = chain();
  c.controls[2].tempoLink = 0;
  const r = removeControl(c, 1);
  assert.equal('modeToggle' in r.chain.controls[1] || 'tempoLink' in r.chain.controls[1], false);
  assert.ok(r.dropped.some((t) => /tempo link/.test(t)), r.dropped.join('; '));
  assert.deepEqual(chainProblems(r.chain), []);
});

test('a knob the pedal does not have is a problem; a shared knob is a warning', () => {
  const c = chain();
  c.controls[0].knob = { index: 5 };
  c.controls[1].knob = { index: 6 };
  const panel = { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8 };
  assert.deepEqual(chainProblems(c, { panel }).map((p) => [p.text, p.control]),
    [['Chain “pd”: Mode: it is on K7, but the pedal has 6 knobs (K1 to K6)', 1]]);
  assert.deepEqual(chainProblems(c).map((p) => p.text), [], 'with no pedal, any knob');
  assert.deepEqual(sharedKnobWarnings(c), []);
  c.controls[1].knob = { index: 5 };
  c.controls[2].knob = { index: 5 };
  assert.deepEqual(sharedKnobWarnings(c), [
    'Chain “Parallel delay”: Mix, Mode and Time are all on K6. The pedal moves each, taking each up only when the knob reaches its value.',
  ]);
  c.controls[2].knob = { index: 0 };
  assert.match(sharedKnobWarnings(c)[0], /Mix and Mode are both on K6\./);
});

test('a display row at or past the pedal’s row limit is a problem; rows past the view are not', () => {
  const c = chain();
  c.controls[0].row = 32;
  const panel = { knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, rowLimit: 32 };
  assert.deepEqual(chainProblems(c, { panel }).map((p) => p.text), ['Chain “pd”: Mix: it is on display row 33, but the pedal has 32 rows of parameters']);
  c.controls[0].row = 31;
  assert.deepEqual(chainProblems(c, { panel }), [], 'version 17: reached by scrolling');
});

/** A tremolo, then a split: a delay on its own on the left, a series of two on the right. */
const split = () => ({
  key: 'sp', name: 'Split', format: 2,
  tree: { series: [{ effect: 'demo_tremolo', as: 'trem' }, { split: [{ effect: 'demo_delay', as: 'l' }, { series: [{ effect: 'demo_delay', as: 'r1' }, { effect: 'demo_tremolo', as: 'r2' }], as: 'right' }], as: 'sides' }] },
  fixed: [{ node: 'sides', id: 129, value: 1 }, { node: 'sides', id: 144, value: 0.5 }],
  controls: [{ id: 0, name: 'Balance', min: 0, max: 2, default: 1, map: [{ to: 'sides', id: 145 }] }],
});
const shape = (n) => (n.effect ? n.as : Object.fromEntries(['series', 'parallel', 'split'].filter((k) => k in n).map((k) => [k, n[k].map(shape)])));

test('a split takes nodes only inside its sides, and never a split', () => {
  assert.throws(() => insertNode(split(), [1], 2, effectNode('demo_delay')), /exactly two sides/);
  assert.throws(() => insertNode(split(), [1, 1], 0, splitNode()), /inside another split/);
  const c = insertNode(split(), [1, 0], 1, effectNode('demo_tremolo'));
  assert.deepEqual(shape(c.tree.series[1]), { split: [{ series: ['l', 'demo_tremolo'] }, { series: ['r1', 'r2'] }] }, 'an effect on its own becomes a series');
  const fresh = insertNode({ key: 'n', name: 'N', tree: { series: [{ effect: 'demo_delay', as: 'd' }] } }, [], 1, splitNode());
  assert.deepEqual(chainProblems(withFileFormat(fresh)), [], 'two empty sides are a whole split');
  assert.throws(() => moveNode(insertNode(split(), [], 0, splitNode()), [0], [2, 0], 1), /inside another split/);
  assert.equal(isInsideSplit(split(), [1]), false);
  assert.equal(isInsideSplit(split(), [1, 1, 0]), true);
});

test('what leaves a split’s side leaves it dry, at the same level', () => {
  const r = removeNode(split(), [1, 0]);
  assert.deepEqual(shape(r.chain.tree.series[1]), { split: [{ series: [] }, { series: ['r1', 'r2'] }] });
  assert.deepEqual(fixedOf(r.chain, 'sides'), ['129=1', '144=0.5']);
  assert.throws(() => removeNode(r.chain, [1, 0]), /stays, though it may be empty/);
  assert.throws(() => moveNode(r.chain, [1, 0], [], 0), /nothing to move/);
  assert.throws(() => wrapNode(r.chain, [1, 0], 'parallel'), /nothing to wrap/);
  const inner = removeNode(removeNode(split(), [1, 1, 0]).chain, [1, 1, 0]);
  assert.equal(nodeAt(inner.chain, [1, 1]).as, 'right', 'its series block stays');
  const out = moveNode(split(), [1, 0], [], 0);
  assert.deepEqual(shape(out.chain.tree), { series: ['l', 'trem', { split: [{ series: [] }, { series: ['r1', 'r2'] }] }] });
  const across = moveNode(split(), [1, 1, 0], [1, 0], 1);
  assert.deepEqual(shape(across.chain.tree.series[1]), { split: [{ series: ['l', 'r1'] }, { series: ['r2'] }] });
  const whole = moveNode(split(), [1, 1], [1, 0], 1);
  assert.deepEqual(shape(whole.chain.tree.series[1]), { split: [{ series: ['l', { series: ['r1', 'r2'] }] }, { series: [] }] });
  for (const c of [r, out, across, whole, inner]) assert.deepEqual(chainProblems(c.chain), []);
});

test('a split’s sides swap with their levels, and mappings to them follow', () => {
  for (const [from, to] of [[0, 2], [1, 0]]) {
    const { chain: c } = moveNode(split(), [1, from], [1], to);
    assert.deepEqual(shape(c.tree.series[1]), { split: [{ series: ['r1', 'r2'] }, 'l'] });
    assert.deepEqual(splitSettings(c, [1]), { levels: [1, 0.5], mixToMono: true });
    assert.equal(c.controls[0].map[0].id, 144);
  }
});

test('changing a block into a split and back', () => {
  const s = setBlockKind(chain(), [], 'split');
  assert.deepEqual(fixedOf(s.chain, 'root'), ['144=0.8', '145=0.6'], 'the gains are the levels');
  assert.equal(s.dropped.length, 1);
  assert.deepEqual(fixedOf(setBlockKind(s.chain, [], 'parallel').chain, 'root'), ['144=0.8', '145=0.6']);
  assert.match(whyNotSplit(insertNode(chain(), [], 0, effectNode('demo_delay')), []), /holds 3 nodes/);
  assert.match(whyNotSplit(split(), []), /inside another split/);
  assert.match(whyNotSplit(split(), [1, 1]), /inside another split/);
  const series = setBlockKind(split(), [1], 'series');
  assert.equal(series.chain.controls[0].map, undefined, 'a mapping to a level goes too');
  assert.equal(series.dropped.length, 3);
  const half = setBlockKind(setBlockSetting(removeNode(split(), [1, 0]).chain, [1], 145, 0.7), [1], 'parallel');
  assert.deepEqual(shape(half.chain.tree.series[1]), { parallel: [{ series: ['r1', 'r2'] }] });
  assert.deepEqual(fixedOf(half.chain, 'sides'), ['144=0.7'], 'the right side’s level moves to the only branch');
  assert.throws(() => setBlockKind(insertNode(chain(), [], 0, splitNode()), [0], 'series'), /both sides are empty/);
});

test('unwrapping a split leaves its effects; a side stays one node', () => {
  const u = unwrapNode(removeNode(split(), [1, 0]).chain, [1]);
  assert.deepEqual(shape(u.chain.tree), { series: ['trem', { series: ['r1', 'r2'] }] });
  assert.throws(() => unwrapNode(split(), [1, 1]), /must stay one node/);
  const one = unwrapNode(removeNode(split(), [1, 1, 0]).chain, [1, 1]);
  assert.deepEqual(shape(one.chain.tree.series[1]), { split: ['l', 'r2'] });
});

test('a split’s settings and their checks', () => {
  assert.equal(splitSettings(split(), []), null);
  assert.equal(blockSettings(split(), [1]), null);
  assert.throws(() => setBlockSetting(split(), [1], 128, 1), /a split block has no setting 128/);
  assert.throws(() => setBlockSetting(split(), [1], 176, 1), /a split block has no setting 176/);
  assert.deepEqual(fixedOf(setBlockSetting(split(), [1], 129, 0), 'sides'), ['144=0.5']);
  const bad = split();
  bad.fixed.push({ node: 'sides', id: 146, value: 1 }, { node: 'right', id: 144, value: 1 });
  bad.fixed[0].value = 0.5;
  const found = chainProblems(bad).map((p) => p.text).join(' | ');
  assert.match(found, /a split block has no setting 146/);
  assert.match(found, /a series block has no setting 144/);
  assert.match(found, /mix to mono is 0 or 1/);
});

test('where a node dragged to a split lands', () => {
  const rows = [
    { path: [], kind: 'series', childCount: 2, top: 0, bottom: 30 },
    { path: [0], kind: 'split', childCount: 2, top: 30, bottom: 60 },
    { path: [0, 0], kind: 'effect', childCount: 0, side: true, top: 60, bottom: 90 },
    { path: [0, 1], kind: 'series', childCount: 0, side: true, top: 90, bottom: 120 },
    { path: [1], kind: 'effect', childCount: 0, top: 120, bottom: 150 },
  ];
  assert.deepEqual(dropPlace(rows, 44, null), { parent: [], index: 0, row: 1, where: 'before' }, 'never into the split itself');
  assert.deepEqual(dropPlace(rows, 62, null), { parent: [0, 0], index: 0, row: 2, where: 'before' });
  assert.deepEqual(dropPlace(rows, 88, [1]), { parent: [0, 0], index: 1, row: 2, where: 'after' });
  assert.deepEqual(dropPlace(rows, 92, [1]), { parent: [0, 1], index: 0, row: 3, where: 'into' }, 'anywhere on a side that is a block');
  assert.equal(dropPlace(rows, 88, [0, 0]), null);
  assert.equal(dropPlace([{ path: [], kind: 'split', childCount: 2, top: 0, bottom: 30 }], 15, null), null);
});
