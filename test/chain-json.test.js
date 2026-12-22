// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  chainToJson, compileChain, compileConfiguration, configurationToJson, defaultNodeNames, shortestFloat,
} from '../src/model/chain-json.js';
import {
  decodeChainRecord, decodeConfiguration, encodeChainRecord, encodeConfiguration,
} from '../src/link/records.js';
import { daisyChains, daisyFx, skipWithoutDaisyChains, skipWithoutDaisyFx } from './helpers.js';

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const texts = (r) => r.problems.map((p) => p.text);

/** A small chain: one effect, one knob control with one mapping. */
const small = () => ({
  key: 't',
  name: 'T',
  tree: { series: [{ effect: 'ab', as: 'a' }] },
  controls: [{ id: 0, name: 'M', min: 0, max: 1, default: 0.5, knob: { index: 2 }, map: [{ to: 'a', id: 3, scale: 2 }] }],
});

test('a chain is written as chain-json.md lays it out, byte for byte', () => {
  const r = compileChain(small());
  assert.deepEqual(texts(r), []);
  const control = [
    0, 0, 0, 1, 2, 0, 0, 0xfe, // id, kind, flags, binding knob, index 2, curve, macro, row auto
    0, 0, 0, 0, 0, 0, 0x80, 0x3f, 0, 0, 0, 0x3f, // min 0, max 1, default 0.5
    0x0a, 0xd7, 0x23, 0x3c, 0, 0, 0x80, 0x3f, // step 0.01, scale 1
    1, 0x4d, 0, 0xff, 0xff, 0, // name "M", no tempo name, no toggle, no link, no options
  ];
  assert.equal(control.length, 34);
  const expected = [
    1, 1, 0x74, 1, 0x54, 1, 0, // format 1, key "t", name "T", schema 1
    0, 0xff, 0xff, 0xff, // flags, tempo, envelope, pulse
    2, 1, 0xff, 0, 0, 2, 0x61, 0x62, // root series; effect "ab" in node 0
    0, // no fixed values
    1, 34, 0, ...control,
    1, 0, 1, 3, 0, 0, 0, 0, 0x40, 0, 0, 0, 0, 0xff, 0, // mapping: control 0 to node 1 #3, linear, ×2, +0, always
  ];
  assert.equal(hex(encodeChainRecord(r.record)), hex(expected));
  assert.deepEqual([...r.names], [['root', 0], ['a', 1]]);
});

test('starting values make a format 2 record; truncated fields are cut toward zero', () => {
  const c = small();
  c.start = [{ node: 'a', id: 4.9, value: 0.25 }];
  c.fixed = [{ node: 'root', id: 128.7, value: 1 }];
  const r = compileChain(c);
  assert.deepEqual(texts(r), []);
  assert.equal(r.record.format, 2);
  assert.deepEqual(r.record.starts, [{ node: 1, id: 4, value: 0.25 }]);
  assert.deepEqual(r.record.fixed, [{ node: 0, id: 128, value: 1 }]);
});

test('controls: defaults, flags and the fields of other kinds', () => {
  const c = small();
  c.controls = [
    { id: 1, name: 'Mode', kind: 'enum', options: ['A', { display: 'B', label: 'Bee' }], default: 1, wrap: false, macro: 'mix' },
    { id: 2, name: 'Time', kind: 'time', min: 10, max: 1000, default: 300, step: 5, reversed: true,
      tempoName: 'Beat', modeToggle: 3, tempoLink: 4, row: 'hidden', scale: 0.001 },
    { id: 3, name: 'Sync', kind: 'enum', options: ['Off', 'On'], default: 0, knob: { index: 1 }, primary: false },
    { id: 4, name: 'BPM', min: 40, max: 240, default: 120, row: 2 },
  ];
  c.tempo = 4;
  const r = compileChain(c);
  assert.deepEqual(texts(r), []);
  const [mode, time, sync, bpm] = r.record.controls;
  assert.deepEqual([mode.min, mode.max, mode.flags, mode.binding, mode.control, mode.macroRole, mode.step], [0, 1, 1, 0, 255, 1, 0.01]);
  assert.deepEqual(mode.options, [{ display: 'A', label: '' }, { display: 'B', label: 'Bee' }]);
  assert.deepEqual([time.flags, time.binding, time.control, time.step, time.displayRow, time.displayScale], [4 | 8, 0, 255, 5, 255, 0.001]);
  assert.deepEqual([time.tempoModeName, time.modeToggle, time.tempoLink], ['Beat', 3, 4]);
  assert.deepEqual([sync.flags, sync.binding, sync.control], [2, 1, 1], 'wraps by default; primary only with a macro role');
  assert.deepEqual([bpm.displayRow, bpm.tempoModeName, bpm.modeToggle, bpm.tempoLink, bpm.options], [2, '', 255, 255, []]);
  assert.equal(r.record.tempoControl, 4);
});

test('every problem chainc.py finds is reported, in plain words', () => {
  const cases = [
    [(c) => { c.colour = 'red'; }, /chain: unknown field colour/],
    [(c) => { c.key = 'Bad-Key'; }, /key “Bad-Key” is not a type key/],
    [(c) => { c.name = 'x'.repeat(24); }, /longer than 23 characters/],
    [(c) => { c.schema = 0; }, /schema version must be a whole number from 1 to 65535/],
    [(c) => { c.tree = { effect: 'ab' }; }, /node 0 must be a series, parallel or split block/],
    [(c) => { c.tree = { series: [] }; }, /needs at least one node in it/],
    [(c) => { c.tree.series.push({ effect: 'cd', as: 'a' }); }, /the node name “a” is used twice/],
    [(c) => { c.tree.as = 'top'; }, /the root block is always called “root”/],
    [(c) => { c.tree = { series: [{ series: [{ series: [{ series: [{ series: [{ series: [{ series: [{ effect: 'ab' }] }] }] }] }] }] }] }; },
      /more than 6 levels deep/],
    [(c) => { c.tree = { parallel: Array.from({ length: 32 }, () => ({ effect: 'ab' })) }; }, /more than 32 nodes/],
    [(c) => { c.fixed = [{ node: 'nowhere', id: 1, value: 0 }]; }, /fixed value 1: no node named “nowhere”/],
    [(c) => { c.start = [{ node: 'root', id: 1, value: 0 }]; }, /a control's default is set on the control/],
    [(c) => { c.fixed = [{ node: 'a', id: 1, value: 0 }]; c.start = [{ node: 'a', id: 1, value: 0 }]; }, /a #1 is fixed/],
    [(c) => { c.start = [{ node: 'a', id: 1, value: 0 }, { node: 'a', id: 1, value: 1 }]; }, /a #1 is given twice/],
    [(c) => { c.controls[0].id = 128; }, /its ID must be a whole number from 0 to 127/],
    [(c) => { c.controls.push({ ...c.controls[0], map: [] }); }, /control 0: its ID is used twice/],
    [(c) => { c.controls[0].default = 2; }, /needs min ≤ default ≤ max/],
    [(c) => { c.controls[0].kind = 'integer'; }, /whole numbers only/],
    [(c) => { c.controls[0].encoder = { index: 0 }; }, /unknown field encoder/],
    [(c) => { c.controls[0].button = 1; }, /unknown field button/],
    [(c) => { c.controls[0].reversed = 1; }, /reversed must be true or false/],
    [(c) => { c.controls[0].knob = { index: 255 }; }, /255 is not a usable knob index/],
    [(c) => { c.controls[0].knob.curve = 'bendy'; }, /curve must be one of lin, log/],
    [(c) => { c.controls[0].tempoName = 'Beat'; }, /are for time controls only/],
    [(c) => { c.controls[0].options = ['A']; }, /only an enum has options/],
    [(c) => { c.controls[0].kind = 'enum'; c.controls[0].default = 0; c.controls[0].options = []; }, /an enum has 1 to 16 options/],
    [(c) => { c.controls[0].kind = 'time'; c.controls[0].modeToggle = 0; }, /mode toggle must be an enum control with two options/],
    [(c) => { c.controls[0].kind = 'time'; c.controls[0].tempoLink = 0; }, /tempo link must be a value control, and it needs a mode toggle/],
    [(c) => { c.controls[0].map[0].when = { control: 0, option: 0 }; }, /condition needs an enum control and one of its options/],
    [(c) => { c.controls[0].map[0].kind = 'cubic'; }, /kind is linear or reciprocal/],
    [(c) => { c.tempo = 9; }, /the tempo control must be a value control of this chain/],
    [(c) => { c.envelope = 'nowhere'; }, /envelope: no node named “nowhere”/],
    [(c) => { c.controls[0].map[0].id = 300; }, /id must be 0-255/],
    [(c) => { c.format = 3; }, /chain file format 3, newer than this app reads \(2\): update DaisyControl/],
    [(c) => { c.tree = { split: [{ effect: 'ab' }, { series: [] }] }; }, /a chain with a split block needs "format": 2/],
    [(c) => { c.format = 2; c.tree = { split: [{ effect: 'ab' }] }; }, /exactly two sides, left then right/],
    [(c) => { c.format = 2; c.tree = { split: [{ effect: 'ab' }, { effect: 'ab' }, { effect: 'ab' }] }; }, /exactly two sides, left then right/],
    [(c) => { c.format = 2; c.tree = { split: [{ effect: 'ab' }, { series: [{ split: [{ series: [] }, { series: [] }] }] }] }; }, /cannot stand inside another split/],
    [(c) => { c.format = 2; c.tree = { split: [{ effect: 'ab' }, { parallel: [] }] }; }, /a parallel block, needs at least one node/],
    [(c) => { c.format = 2; c.tree = { split: [{ effect: 'ab' }, { series: [{ series: [] }] }] }; }, /a series block, needs at least one node/],
    [(c) => { c.format = true; }, /format must be a whole number from 1/],
    [(c) => { c.author = ''; }, /author must be text of 1 to 100 characters/],
    [(c) => { c.author = 'a\u0007b'; }, /author has control characters/],
    [(c) => { c.licence = 'CC BY'; }, /licence must be an SPDX licence identifier/],
    [(c) => { c.requires = 'v1.1.0'; }, /requires must be a DaisyFX version such as 1.1.0, without a v/],
    [(c) => { c.requires = '1.1'; }, /requires must be a DaisyFX version/],
  ];
  for (const [change, pattern] of cases) {
    const c = small();
    change(c);
    const r = compileChain(c);
    assert.equal(r.record, null, String(pattern));
    assert.ok(texts(r).some((t) => pattern.test(t)), `${pattern}: ${texts(r).join(' | ')}`);
  }
});

test('a chain’s credits and versions are checked, and never reach the record', () => {
  const plain = compileChain(small());
  const credited = compileChain({ ...small(), format: 1, author: 'Zoë Example', licence: 'CC-BY-4.0', requires: '1.1.0' });
  assert.deepEqual(texts(credited), []);
  assert.equal(hex(encodeChainRecord(credited.record)), hex(encodeChainRecord(plain.record)));
});

test('a split: the bytes chainc.py writes for chain-json.md’s example, and back as format 2', () => {
  const c = {
    key: 'two_amps', name: 'Two Amps', format: 2,
    tree: { series: [{ effect: 'drive' }, { split: [{ effect: 'delay' }, { series: [{ effect: 'chorus' }, { effect: 'reverb' }] }], as: 'sides' }] },
    fixed: [{ node: 'sides', id: 145, value: 0.8 }],
  };
  const r = compileChain(c);
  assert.deepEqual(texts(r), []);
  assert.equal(hex(encodeChainRecord(r.record)), '010874776f5f616d70730854776f20416d7073010000ffffff'
    + '0701ff000005647269766503000002' + '0564656c617901020004' + '0663686f727573' + '0004' + '06726576657262' + '010291cdcc4c3f0000');
  const back = chainToJson(decodeChainRecord(encodeChainRecord(r.record)));
  assert.deepEqual(texts(back), []);
  assert.equal(back.json.format, 2);
  assert.equal(back.json.tree.series[1].as, 'split_1');
  assert.equal(hex(encodeChainRecord(compileChain(back.json).record)), hex(encodeChainRecord(r.record)));
  assert.equal('format' in chainToJson(compileChain(small()).record).json, false, 'a chain without a split says no format');
  assert.deepEqual(texts(compileChain({ ...small(), format: 2 })), [], 'format 2 without a split is accepted');
  const dry = compileChain({ key: 'd', name: 'D', format: 2, tree: { split: [{ series: [] }, { effect: 'delay' }] } });
  assert.deepEqual(texts(dry), []);
  assert.deepEqual(dry.record.nodes.map((n) => [n.kind, n.parent]), [[3, 255], [1, 0], [0, 0]]);
  assert.deepEqual(chainToJson(dry.record).json.tree.split[0], { series: [], as: 'series_1' });
});

test('several problems are reported at once, each pointing at its control', () => {
  const c = small();
  c.controls[0].default = 7;
  c.controls.push({ id: 5, name: '', min: 0, max: 1, default: 0 });
  const r = compileChain(c);
  assert.equal(r.problems.length, 2);
  assert.deepEqual(r.problems.map((p) => p.control), [0, 5]);
});

test('sounds: no values gives schema 0; a single effect’s values need a schema version', () => {
  const chain = small();
  const ok = compileConfiguration({
    name: 'Set',
    chains: [{ chain }, { effect: 'demo_delay' }],
    sounds: [
      { chain: 't', name: 'Plain', schema: 5 },
      { chain: 't', values: [{ id: 0, value: 0.2 }], useTempo: true },
      { chain: 'demo_delay', schema: 3, values: [{ node: 0.9, id: 1, value: 2 }] },
    ],
  });
  assert.deepEqual(texts(ok), []);
  const [plain, withValues, effect] = ok.configuration.sounds;
  assert.deepEqual([plain.schemaVersion, plain.name], [0, 'Plain']);
  assert.deepEqual([withValues.schemaVersion, withValues.flags, withValues.values], [1, 1, [{ node: 0, id: 0, value: 0.2 }]]);
  assert.deepEqual([effect.schemaVersion, effect.values[0].node], [3, 0]);

  const bad = compileConfiguration({
    name: 'Set',
    chains: [{ effect: 'demo_delay' }, { effect: 'demo_delay' }, { chain: 'sandman' }],
    sounds: [{ chain: 'demo_delay', values: [{ id: 1, value: 2 }] }, { chain: 'nope' }],
  });
  assert.equal(bad.configuration, null);
  const t = texts(bad).join('\n');
  assert.match(t, /a second chain with key “demo_delay”/);
  assert.match(t, /“sandman”, is named only by its key\. Write the chain out in full in the file\..*Add chain from file/);
  assert.match(t, /a sound with values on a single effect needs its schema version/);
  assert.match(t, /there is no chain “nope” in this configuration/);
});

test('a chain named only by its key is refused, as chainc.py refuses it', () => {
  const r = compileConfiguration({ name: 'Set', chains: [{ chain: 't' }] });
  assert.equal(r.configuration, null);
  assert.equal(texts(r).length, 1);
  assert.match(texts(r)[0], /^Chain 1, “t”, is named only by its key/);
});

test('a record comes back as JSON with every node named, and compiles to the same bytes', () => {
  const c = small();
  c.tree = { parallel: [{ effect: 'ab', as: 'a' }, { series: [{ effect: 'ab' }, { effect: 'cd' }] }] };
  c.fixed = [{ node: 'root', id: 145, value: 0.3 }];
  c.start = [{ node: 'a', id: 2, value: 0.7 }];
  const bytes = encodeChainRecord(compileChain(c).record);
  const r = chainToJson(decodeChainRecord(bytes));
  assert.deepEqual(texts(r), []);
  assert.deepEqual(r.json.tree, {
    parallel: [{ effect: 'ab', as: 'ab' }, { series: [{ effect: 'ab', as: 'ab_2' }, { effect: 'cd', as: 'cd' }], as: 'series_1' }],
  });
  assert.deepEqual(r.json.fixed, [{ node: 'root', id: 145, value: 0.3 }], '0.3, not 0.30000001192092896');
  assert.deepEqual(r.json.controls[0], { id: 0, name: 'M', min: 0, max: 1, default: 0.5, knob: { index: 2 }, map: [{ to: 'ab', id: 3, scale: 2 }] });
  assert.equal(hex(encodeChainRecord(compileChain(r.json).record)), hex(bytes));
});

test('a record the JSON form cannot express is refused, with the reason', () => {
  const rec = compileChain(small()).record;
  const cases = [
    [(r) => { r.flags = 1; }, /flags byte is 1/],
    [(r) => { r.controls[0].binding = 2; }, /binding 2 is not a knob or none/],
    [(r) => { r.controls[0].binding = 3; }, /binding 3 is not a knob or none/],
    [(r) => { r.controls[0].binding = 4; }, /binding 4 is not a knob or none/],
    [(r) => { r.controls[0].binding = 0; }, /a control index but no knob/],
    [(r) => { r.controls[0].flags = 1; }, /marked primary but has no macro role/],
    [(r) => { r.controls[0].displayScale = 2; }, /display scale but is not marked scaled/],
    [(r) => { r.controls[0].modeToggle = 3; }, /is not a time control/],
    [(r) => { r.mappings[0].conditionOption = 1; }, /always applies has a condition option/],
    [(r) => { r.nodes[0] = { kind: 0, parent: 255, key: 'ab' }; }, /node 0 is not a series, parallel or split block/],
    [(r) => { r.controls.push({ ...r.controls[0], id: 1 }); r.mappings.unshift({ ...r.mappings[0], control: 1 }); },
      /not in the order of their controls/],
    [(r) => { r.name = 'Ünïcode'; }, /outside printable ASCII \(as JSON\)/],
  ];
  for (const [change, pattern] of cases) {
    const r = structuredClone(rec);
    change(r);
    const out = chainToJson(r);
    assert.equal(out.json, null, String(pattern));
    assert.ok(texts(out).some((t) => pattern.test(t)), `${pattern}: ${texts(out).join(' | ')}`);
  }
});

test('shortest floats and default node names', () => {
  assert.equal(shortestFloat(Math.fround(0.1)), 0.1);
  assert.equal(shortestFloat(Math.fround(123.456)), 123.456);
  assert.equal(shortestFloat(3), 3);
  assert.deepEqual(defaultNodeNames([
    { kind: 1, parent: 255 }, { kind: 0, parent: 0, key: 'root' }, { kind: 2, parent: 0 }, { kind: 0, parent: 2, key: 'root' },
  ]), ['root', 'root_2', 'parallel_1', 'root_3']);
});

test('a configuration comes back as JSON, sounds and all', () => {
  const chain = small();
  const cfg = compileConfiguration({
    name: 'Set',
    chains: [{ chain }, { effect: 'demo_delay' }],
    sounds: [{ chain: 't', name: 'One', values: [{ node: 1, id: 3, value: 0.1 }] }, { chain: 'demo_delay', schema: 2, values: [{ id: 1, value: 2 }] }],
  }).configuration;
  const bytes = encodeConfiguration(cfg);
  const decoded = decodeConfiguration(bytes);
  decoded.sounds.push({ chain: 't', name: '', flags: 0, schemaVersion: 9, values: [] });
  const r = configurationToJson(decoded);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.notes, ['Sound 3 has no values, so its schema version is written as 0 (it fits any).']);
  assert.deepEqual(r.json.sounds[0], { chain: 't', name: 'One', values: [{ node: 1, id: 3, value: 0.1 }] }, 'the chain’s schema left out');
  assert.deepEqual(r.json.sounds[1], { chain: 'demo_delay', schema: 2, values: [{ node: 0, id: 1, value: 2 }] });
  decoded.sounds.pop();
  assert.equal(hex(encodeConfiguration(compileConfiguration(configurationToJson(decoded).json).configuration)), hex(bytes));
});

// ---------------------------------------------------------------- against DaisyFX

const skipNoFx = skipWithoutDaisyFx(path.join('tools', 'chains', 'chainc.py'));
const skipNoChains = skipNoFx || skipWithoutDaisyChains('chains');

/**
 * Python could not run chainc.py: skipped on a machine without Python, but a
 * failure where REQUIRE_DAISYFX is set (CI), so the comparison never passes
 * unnoticed there.
 */
function chaincDidNotRun(t, run) {
  const why = `python could not run chainc.py: ${run.error?.message ?? run.stderr}`;
  if (process.env.REQUIRE_DAISYFX) assert.fail(why);
  t.skip(why);
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** DaisyFX's standard chains, one to a file in the DaisyChains library, compiled here. */
function standardChains() {
  const chains = new Map();
  for (const f of fs.readdirSync(path.join(daisyChains, 'chains')).filter((n) => n.endsWith('.json'))) {
    const r = compileChain(readJson(path.join(daisyChains, 'chains', f)));
    assert.deepEqual(texts(r), [], f);
    chains.set(r.record.key, r.record);
  }
  return chains;
}

test('DaisyFX’s built-in configuration compiles to the bytes in its header', { skip: skipNoFx }, () => {
  const header = fs.readFileSync(path.join(daisyFx, 'effects', 'defaultconfiguration.h'), 'utf8');
  const body = header.slice(header.indexOf('kDefaultConfiguration[]'));
  const expected = Buffer.from([...body.matchAll(/0x([0-9A-F]{2})/g)].map((m) => parseInt(m[1], 16)));
  const r = compileConfiguration(readJson(path.join(daisyFx, 'configs', 'default.json')));
  assert.deepEqual(texts(r), []);
  assert.equal(hex(encodeConfiguration(r.configuration)), hex(expected));
});

test('each chain built into DaisyFX is DaisyChains’, and every chain there survives a round trip', { skip: skipNoChains }, () => {
  // And comes back from its record as JSON that compiles to the same bytes
  const r = compileConfiguration(readJson(path.join(daisyFx, 'configs', 'default.json')));
  const chains = standardChains();
  assert.ok(chains.size >= 5, 'the base set');
  const builtIn = new Map(r.configuration.chains.filter((e) => e.kind === 'chain').map((e) => [e.key, e.chain]));
  for (const key of ['fly', 'mysterious', 'parallel_delay', 'sandman', 'streets']) assert.ok(builtIn.has(key) && chains.has(key), key);
  for (const [key, rec] of chains) {
    // The library has chains the firmware does not
    if (builtIn.has(key)) assert.equal(hex(encodeChainRecord(builtIn.get(key))), hex(encodeChainRecord(rec)), `${key} as built in`);
    const back = chainToJson(rec);
    assert.deepEqual(texts(back), [], key);
    assert.equal(hex(encodeChainRecord(compileChain(back.json).record)), hex(encodeChainRecord(rec)), key);
  }
});

test('DaisyFX’s example configurations compile to the bytes chainc.py writes', { skip: skipNoFx }, (t) => {
  const dir = path.join(daisyFx, 'configs', 'examples');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'daisycontrol-chainc-'));
  try {
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const bin = path.join(out, f.replace(/\.json$/, '.bin'));
      const run = spawnSync('python', [path.join(daisyFx, 'tools', 'chains', 'chainc.py'), '--config', path.join(dir, f), '--out', bin], { encoding: 'utf8' });
      if (run.error || run.status !== 0) { chaincDidNotRun(t, run); return; }
      const expected = fs.readFileSync(bin);
      const r = compileConfiguration(readJson(path.join(dir, f)));
      assert.deepEqual(texts(r), [], f);
      assert.equal(hex(encodeConfiguration(r.configuration)), hex(expected), f);
      const back = configurationToJson(decodeConfiguration(expected));
      assert.deepEqual(back.problems, [], f);
      assert.equal(hex(encodeConfiguration(compileConfiguration(back.json).configuration)), hex(expected), `${f}, through JSON`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a chain built with the editor’s edits compiles to the bytes chainc.py writes', { skip: skipNoFx }, async (t) => {
  const m = await import('../src/model/chain-model.js');
  let c = { key: 'built', name: 'Built', tree: { series: [{ effect: 'delay', as: 'delay' }] } };
  c = m.insertNode(c, [], 0, m.effectNode('tremolo'));
  c = m.wrapNode(c, [1], 'parallel');
  c = m.insertNode(c, [1], 1, m.effectNode('chorus'));
  const block = m.nodeAt(c, [1]).as;
  c = m.setBlockSetting(c, [1], 128, 0.6);
  c = m.setBlockSetting(c, [1], 177, 1);
  c = m.insertNode(c, [], 0, m.splitNode());
  c = m.insertNode(c, [0, 0], 0, m.effectNode('drive'));
  c = m.setBlockSetting(c, [0], 129, 1);
  c = m.setBlockSetting(c, [0], 145, 0.7);
  c = m.withFileFormat(c);
  const mode = { ...m.newControl(c, 'enum'), name: 'Mode', options: ['Free', { display: 'Sync', label: 'Tempo sync' }] };
  c = m.addControl(c, mode);
  let time = m.newControl(c, 'time');
  time = { ...time, name: 'Time', step: 5, modeToggle: mode.id, tempoName: 'Note', row: 2 };
  time = m.setMapping(time, 0, { to: 'delay', id: 2 });
  time = m.setMapping(time, 1, { to: block, id: 128, scale: 0.001, when: { control: mode.id, option: 1 } });
  c = m.addControl(c, time);
  let mix = { ...m.newControl(c, 'value'), name: 'Mix', knob: { index: 0, curve: 'log' }, macro: 'mix', scale: 100 };
  mix = m.setMapping(mix, 0, { to: 'chorus', id: 0, kind: 'reciprocal', scale: 2, offset: 0.1 });
  c = m.addControl(c, mix);
  c = m.replaceControl(c, time.id, { ...m.changeControlKind(m.changeControlKind(time, 'value').control, 'time').control, map: time.map });
  c = m.setValue(c, 'start', 'tremolo', 1, 3);
  c = m.setValue(c, 'fixed', 'chorus', 2, 0.25);
  c = { ...c, tempo: mix.id };
  for (const ctl of c.controls) assert.deepEqual(m.controlProblems(c, ctl), [], ctl.name);
  const r = compileChain(c);
  assert.deepEqual(texts(r), []);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'daisycontrol-chainc-'));
  try {
    const json = path.join(out, 'built.json');
    const bin = path.join(out, 'built.bin');
    fs.writeFileSync(json, JSON.stringify({ name: 'Built', chains: [{ chain: c }] }));
    const run = spawnSync('python', [path.join(daisyFx, 'tools', 'chains', 'chainc.py'), '--config', json, '--out', bin], { encoding: 'utf8' });
    if (run.error || run.status !== 0) { chaincDidNotRun(t, run); return; }
    const mine = compileConfiguration({ name: 'Built', chains: [{ chain: c }] });
    assert.deepEqual(texts(mine), []);
    assert.equal(hex(encodeConfiguration(mine.configuration)), hex(fs.readFileSync(bin)));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
