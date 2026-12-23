// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DraftHistory, addChain, addChainFile, addEffect, capacity, chainFile, chainsByKey, draftBytes, draftFromConfiguration, draftJson,
  draftProblems, duplicateEntry, editChain, soundFitWarnings, entryKey, followEntry, freeKey, missingEffects, moveEntry, newDraft, openFile, removeEntry, renameEntry, setName,
} from '../src/model/config-draft.js';
import { compileChain } from '../src/model/chain-json.js';
import { removeControl, removeNode, renameNode, replaceControl, setValue, wrapNode } from '../src/model/chain-model.js';
import { decodeConfiguration, encodeChainRecord, encodeConfiguration } from '../src/link/records.js';
import { getConfiguration } from '../src/link/paging.js';
import { connect, daisyChains, daisyFx, skipWithoutDaisyChains, skipWithoutDaisyFx } from './helpers.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keys = (d) => d.entries.map(entryKey);
const utf8 = (s) => new TextEncoder().encode(s);

/** A configuration in JSON: a delay, a chain, and three sounds. */
const sample = () => ({
  name: 'Sample',
  chains: [
    { effect: 'demo_delay' },
    { chain: { key: 'pair', name: 'Pair', tree: { series: [{ effect: 'demo_tremolo', as: 't' }, { effect: 'demo_delay', as: 'd' }] },
      controls: [{ id: 0, name: 'Mix', min: 0, max: 1, default: 0.5, map: [{ to: 'd', id: 3 }] }] } },
  ],
  sounds: [
    { chain: 'demo_delay', name: 'Slap', schema: 2, values: [{ id: 1, value: 120 }] },
    { chain: 'pair', name: 'Soft', values: [{ node: 0, id: 0, value: 0.25 }] },
    { chain: 'pair' },
  ],
});
const open = () => openFile('sample.json', utf8(JSON.stringify(sample()))).draft;

test('opens JSON keeping chains as written, and .bin through the JSON form', () => {
  const d = open();
  assert.deepEqual(keys(d), ['demo_delay', 'pair']);
  assert.deepEqual(d.entries[1].json, sample().chains[1].chain);
  assert.equal(d.sounds.length, 3);
  const bytes = draftBytes(d).bytes;
  const fromBin = openFile('sample.bin', bytes).draft;
  assert.deepEqual(keys(fromBin), ['demo_delay', 'pair']);
  assert.equal(fromBin.entries[1].kind, 'chain');
  assert.equal(hex(draftBytes(fromBin).bytes), hex(bytes));
  assert.equal(hex(draftBytes(openFile('again.json', utf8(JSON.stringify(draftJson(fromBin).json))).draft).bytes), hex(bytes));
});

test('a file that cannot be opened says why', () => {
  assert.match(openFile('x.bin', new Uint8Array([9, 9])).problems[0], /not a configuration file this app can read/);
  assert.match(openFile('x.json', utf8('{ nope')).problems[0], /not a JSON file/);
  const r = openFile('x.json', utf8(JSON.stringify({ name: 'K', chains: [{ chain: 'pair' }] })));
  assert.match(r.problems[0], /“pair”, is named only by its key\. Write the chain out in full/);
  assert.equal(r.draft, null);
});

test('a chain saved on its own goes into another configuration as it was', () => {
  const d = open();
  const saved = chainFile(d, 1);
  assert.deepEqual(saved.problems, []);
  assert.equal(saved.json.key, 'pair');
  const into = addChainFile(addEffect(newDraft(), 'demo_delay'), utf8(JSON.stringify(saved.json)), ['demo_tremolo']);
  assert.deepEqual(into.problems, []);
  assert.equal(into.renamedFrom, null);
  assert.deepEqual(keys(into.draft), ['demo_delay', 'pair']);
  const rec = (j) => hex(encodeChainRecord(compileChain(j).record));
  assert.equal(rec(into.draft.entries[1].json), rec(d.entries[1].json), 'the same chain record');
  // A single effect is not a chain file
  assert.match(chainFile(d, 0).problems[0], /Only a chain written as JSON/);
});

test('a chain’s credits stay with it: added, edited, renamed and saved', () => {
  const pair = { ...sample().chains[1].chain, author: 'Zoë Example', licence: 'CC-BY-4.0', format: 1, requires: '1.1.0' };
  const r = addChainFile(newDraft(), utf8(JSON.stringify(pair)));
  assert.deepEqual(r.problems, []);
  const renamed = renameEntry(/** @type {any} */ (r.draft), 0, { name: 'Pair Two' });
  const saved = chainFile(renamed, 0).json;
  assert.deepEqual(Object.keys(saved).slice(0, 6), ['key', 'name', 'author', 'licence', 'format', 'requires'], 'after the name, in one order');
  assert.equal(saved.author, 'Zoë Example');
  const whole = draftJson(renamed).json;
  assert.equal(whole.chains[0].chain.licence, 'CC-BY-4.0', 'and in a configuration file');
});

test('a chain from a file whose key is taken gets a free one', () => {
  const pair = sample().chains[1].chain;
  const r = addChainFile(open(), utf8(JSON.stringify(pair)));
  assert.equal(r.renamedFrom, 'pair');
  assert.deepEqual(keys(r.draft), ['demo_delay', 'pair', 'pair_2']);
  assert.equal(r.draft.entries[2].json.name, 'Pair', 'its name is kept');
  // Nor a key of `reserved`, such as an effect type's
  const typed = addChainFile(newDraft(), utf8(JSON.stringify({ ...pair, key: 'demo_tremolo' })), ['demo_tremolo']);
  assert.equal(typed.renamedFrom, 'demo_tremolo');
  assert.deepEqual(keys(typed.draft), ['demo_tremolo_2']);
});

test('a file that is not a chain is not added, and says why', () => {
  const d = open();
  assert.match(addChainFile(d, utf8('{ nope')).problems[0], /not a JSON file/);
  assert.match(addChainFile(d, utf8(JSON.stringify(sample()))).problems[0], /a configuration, not a chain\. Open it with Open file in editor/);
  const bad = addChainFile(d, utf8(JSON.stringify({ key: 'x', name: 'X', tree: { series: [{ effect: 'demo_delay', as: 'd' }] }, fixed: [{ node: 'nope', id: 0, value: 1 }] })));
  assert.equal(bad.draft, null);
  assert.ok(bad.problems.length > 0);
});

test('a chain the JSON form cannot hold is kept as its record, and saved only as .bin', () => {
  const pair = compileChain(sample().chains[1].chain).record;
  const odd = { ...pair, key: 'odd', flags: 1 };
  const d = draftFromConfiguration({ name: 'R', chains: [{ kind: 'chain', key: 'odd', chain: odd }], sounds: [] });
  assert.equal(d.entries[0].kind, 'record');
  assert.match(d.entries[0].reasons[0], /flags byte is 1/);
  assert.ok(draftBytes(d).bytes);
  assert.match(draftJson(d).problems[0].text, /“odd” can be saved only as a \.bin file/);
  const renamed = renameEntry(d, 0, { key: 'odder', name: 'Odder' });
  assert.deepEqual([renamed.entries[0].record.key, renamed.entries[0].record.name, renamed.entries[0].record.flags], ['odder', 'Odder', 1]);
});

test('adding, duplicating and renaming; sounds follow a new key', () => {
  let d = open();
  assert.throws(() => addEffect(d, 'demo_delay'), /already has “demo_delay”/);
  d = addEffect(d, 'demo_tremolo', 0);
  d = addChain(d, 'demo_tremolo', 'New one', ['demo_tremolo', 'demo_delay']);
  assert.deepEqual(keys(d), ['demo_tremolo', 'demo_delay', 'pair', 'demo_trem_chain']);
  assert.deepEqual(d.entries[3].json.tree, { series: [{ effect: 'demo_tremolo', as: 'demo_tremolo' }] });
  d = duplicateEntry(d, 2);
  assert.deepEqual([entryKey(d.entries[3]), d.entries[3].json.name], ['pair_2', 'Pair copy']);
  assert.equal(d.sounds.filter((s) => s.chain === 'pair_2').length, 0, 'sounds stay with the original');
  assert.throws(() => renameEntry(d, 2, { key: 'pair_2' }), /already used/);
  assert.throws(() => renameEntry(d, 0, { name: 'X' }), /single effect keeps/);
  d = renameEntry(d, 2, { key: 'duo', name: 'Duo' });
  assert.deepEqual(d.sounds.map((s) => s.chain), ['demo_delay', 'duo', 'duo']);
  d = setName(d, 'Edited');
  assert.equal(hex(draftBytes(d).bytes).length > 0, true);
  assert.equal(freeKey(newDraft(), 'a_very_long_key_name'), 'a_very_long_key');
  assert.equal(freeKey(newDraft(), 'delay', ['delay', 'delay_2']), 'delay_3');
});

test('moving and deleting; deleted chains take their sounds, counted', () => {
  let d = moveEntry(open(), 1, 0);
  assert.deepEqual(keys(d), ['pair', 'demo_delay']);
  const r = removeEntry(d, 0);
  assert.equal(r.removedSounds, 2);
  assert.equal(r.draft.removedSounds, 2);
  assert.deepEqual(r.draft.sounds.map((s) => s.name), ['Slap']);
  d = removeEntry(r.draft, 0).draft;
  assert.equal(d.removedSounds, 3);
  assert.deepEqual(draftProblems(d, null).problems.map((p) => p.text), ['It has no chains; the pedal refuses a configuration without any.']);
});

test('history: undo, redo, and whether the draft is saved', () => {
  const h = new DraftHistory(open());
  assert.equal(h.dirty, false);
  h.push(setName(h.current, 'One'));
  h.push(setName(h.current, 'Two'));
  assert.deepEqual([h.current.name, h.dirty, h.canRedo], ['Two', true, false]);
  assert.equal(h.undo().name, 'One');
  h.markSaved();
  assert.equal(h.dirty, false);
  assert.equal(h.redo().name, 'Two');
  assert.equal(h.dirty, true);
  h.undo();
  h.push(setName(h.current, 'Three'));
  assert.deepEqual([h.canRedo, h.dirty], [false, true], 'a new edit drops the redo');
  h.undo();
  assert.equal(h.dirty, false, 'back at the saved draft');
});

test('editing a chain moves its sounds’ values to the nodes’ new numbers', () => {
  const d0 = open();
  // Soft: control 0, then values on t (node 1) and d (node 2).
  d0.sounds[1].values.push({ node: 1, id: 1, value: 2 }, { node: 2, id: 1, value: 300 });
  const h = new DraftHistory(d0);
  const wrapped = editChain(h.current, 1, (c) => wrapNode(c, [0], 'parallel'));
  assert.equal(wrapped.droppedValues, 0);
  h.push(wrapped.draft);
  assert.deepEqual(h.current.sounds[1].values.map((v) => v.node), [0, 2, 3], 't is now node 2, d node 3');
  assert.equal(h.current.sounds[0], d0.sounds[0], 'other chains’ sounds are untouched');
  const gone = editChain(h.current, 1, (c) => removeNode(c, [1]).chain);
  assert.deepEqual([gone.droppedValues, gone.draft.removedValues], [1, 1]);
  h.push(gone.draft);
  assert.deepEqual(h.current.sounds[1].values.map((v) => `${v.node}:${v.id}`), ['0:0', '2:1']);
  const renamed = editChain(h.current, 1, (c) => renameNode(c, [0, 0], 'trem'), { renumber: false });
  assert.deepEqual(renamed.draft.sounds[1].values, h.current.sounds[1].values, 'a rename leaves values alone');
  assert.equal(h.undo().sounds[1].values.length, 3, 'undo brings the value back');
  h.undo();
  assert.deepEqual(h.current.sounds[1].values.map((v) => v.node), [0, 1, 2]);
  assert.equal(h.dirty, false);
  assert.throws(() => editChain(open(), 0, (c) => c), /only a chain/);
});

test('sounds’ values on controls follow a new ID, go with a deleted control, and are checked against its range', () => {
  const d0 = open();
  const soft = (d) => d.sounds[1].values.map((v) => `${v.node}:${v.id}=${v.value}`);
  let r = editChain(d0, 1, (c) => replaceControl(c, 0, { ...c.controls[0], id: 5 }), { controlIds: new Map([[0, 5]]) });
  assert.deepEqual([soft(r.draft), r.droppedValues], [['0:5=0.25'], 0]);
  assert.deepEqual(soundFitWarnings(r.draft), []);
  const narrow = editChain(r.draft, 1, (c) => replaceControl(c, 5, { ...c.controls[0], min: 0.5, default: 0.5 })).draft;
  assert.deepEqual(soundFitWarnings(narrow), ['Sound “Soft” has values that no longer fit Pair: Mix (0.25, now 0.5 to 1). The pedal keeps the sound but shows it as Invalid and passes the signal through unchanged. Change the control back if the sound should still play.']);
  const raised = editChain(narrow, 1, (c) => ({ ...c, schema: 2 }), { renumber: false }).draft;
  assert.deepEqual(soundFitWarnings(raised), [], 'a sound on another schema version is the pedal’s to mark Invalid');
  r = editChain(narrow, 1, (c) => removeControl(c, 5).chain);
  assert.deepEqual([soft(r.draft), r.droppedValues, r.draft.removedValues], [[], 1, 1]);
});

test('a chain is saved with its fields in chain-json.md’s order, however it was edited', () => {
  const d = editChain(open(), 1, (c) => setValue(c, 'start', 't', 1, 2), { renumber: false }).draft;
  assert.deepEqual(Object.keys(d.entries[1].json), ['key', 'name', 'tree', 'controls', 'start'], 'edited: start added last');
  assert.deepEqual(Object.keys(draftJson(d).json.chains[1].chain), ['key', 'name', 'tree', 'start', 'controls']);
  const c = editChain(d, 1, (ch) => replaceControl(ch, 0, { map: [{ id: 3, to: 'd' }], default: 0, kind: 'enum', options: ['a', 'b'], name: 'M', id: 0 })).draft;
  const control = draftJson(c).json.chains[1].chain.controls[0];
  assert.deepEqual([Object.keys(control), Object.keys(control.map[0])], [['id', 'name', 'kind', 'default', 'options', 'map'], ['to', 'id']]);
});

test('problems: what the record cannot hold, sounds without a chain, and the pedal’s limits', () => {
  let d = open();
  d = { ...d, sounds: [...d.sounds, { chain: 'gone', name: 'Lost', flags: 0, schemaVersion: 0, values: [] }] };
  d = setName(d, '');
  const texts = draftProblems(d, null).problems.map((p) => p.text);
  assert.ok(texts.some((t) => /name must be 1 to 23/.test(t)));
  assert.ok(texts.some((t) => /Sound 4 \(Lost\) is on “gone”/.test(t)));

  const types = [
    { key: 'demo_delay', limit: 1, used: 0, heap: 600, external: 4000, defaultCost: 50, maxCost: 60 },
    { key: 'demo_tremolo', limit: 255, used: 0, heap: 200, external: 0, defaultCost: 20, maxCost: 22 },
  ];
  const limits = { blockMicros: 1333, warn: 700, refuse: 850, heapFree: 10000, heapReserve: 2000, maxChains: 48, maxSounds: 64, maxValues: 64, maxNodes: 32, maxMappings: 64, maxConfigurationBytes: 65535 };
  const pedal = { limits, types, chains: null };
  const p = draftProblems(open(), pedal).problems.map((x) => x.text);
  assert.deepEqual(p, ['It uses demo_delay 2 times; the pedal has room for 1.']);
  const unknown = addEffect(open(), 'demo_fuzz');
  assert.ok(draftProblems(unknown, pedal).problems.some((x) => /This firmware has no effect demo_fuzz/.test(x.text)));
});

test('the estimate: the pedal’s own figures for unchanged chains, sums for others', () => {
  const d0 = open();
  const cfg = decodeConfiguration(draftBytes(d0).bytes);
  const d = draftFromConfiguration(cfg, { fromPedal: true });
  const types = [
    { key: 'demo_delay', limit: 4, used: 2, heap: 600, external: 4000, defaultCost: 50, maxCost: 60 },
    { key: 'demo_tremolo', limit: 255, used: 1, heap: 200, external: 0, defaultCost: 20, maxCost: 22 },
  ];
  const limits = { warn: 700, refuse: 850, heapFree: 10000, heapReserve: 2000 };
  const chains = [
    { key: 'demo_delay', heap: 640, external: 4000, defaultCost: 51, maxCost: 61 },
    { key: 'pair', heap: 900, external: 4000, defaultCost: 80, maxCost: 75 },
  ];
  let cap = capacity(d, { limits, types, chains });
  assert.deepEqual(cap.chains.map((c) => [c.key, c.cpu, c.heap, c.measured]), [['demo_delay', 61, 640, true], ['pair', 80, 900, true]]);
  assert.deepEqual(cap.types, [{ key: 'demo_delay', uses: 2, limit: 4, over: false }, { key: 'demo_tremolo', uses: 1, limit: 255, over: false }]);
  assert.equal(cap.heapNeeded, 1540);
  assert.equal(cap.heapAvailable, 10000 + 640 + 900 - 2000);

  const edited = renameEntry(d, 1, { name: 'Pair, renamed' });
  cap = capacity(edited, { limits, types, chains });
  assert.deepEqual([cap.chains[1].cpu, cap.chains[1].heap, cap.chains[1].measured], [22 + 60, 800, false], 'changed: summed from its types');
  cap = capacity(d0, { limits: { ...limits, warn: 70 }, types, chains: null });
  assert.deepEqual(cap.chains.map((c) => c.level), ['ok', 'warn']);
  assert.equal(cap.heapAvailable, null);
});

test('the estimate counts an effect inside a split at its mono figures; one added makes the file format 2', () => {
  let d = open();
  d = editChain(d, 1, (c) => ({ ...c, tree: { series: [{ effect: 'demo_tremolo', as: 't' }, { split: [{ effect: 'demo_tremolo', as: 'l' }, { series: [{ effect: 'demo_delay', as: 'r' }], as: 's' }], as: 'sp' }] }, fixed: undefined, controls: undefined })).draft;
  assert.equal(d.entries[1].json.format, 2);
  const t = (key, defaultCost, monoDefaultCost) => ({ key, limit: 255, used: 0, heap: 1, external: 0, defaultCost, maxCost: defaultCost, monoDefaultCost, monoMaxCost: monoDefaultCost });
  const limits = { warn: 700, refuse: 850, heapFree: 10000, heapReserve: 2000 };
  const types = [t('demo_delay', 300, 200), t('demo_tremolo', 50, 30)];
  assert.equal(capacity(d, { limits, types, chains: null }).chains[1].cpu, 50 + 30 + 200);
  const record = draftFromConfiguration(decodeConfiguration(encodeConfiguration({ name: 'x', sounds: [], chains: [{ kind: 'chain', key: 'p', chain: compileChain({ key: 'p', name: 'P', format: 2, tree: { split: [{ effect: 'demo_delay' }, { effect: 'demo_tremolo' }] } }).record }] })), { fromPedal: false });
  assert.equal(capacity(record, { limits, types, chains: null }).chains[0].cpu, 230);
  types[0].monoMaxCost = 0xffff;
  assert.equal(capacity(d, { limits, types, chains: null }).chains[1].level, 'unmeasured');
  const back = editChain(d, 1, (c) => ({ ...c, tree: { series: [{ effect: 'demo_tremolo', as: 't' }] } })).draft;
  assert.equal(back.entries[1].json.format, 1);
});

test('the running configuration from the fake pedal opens, and saves to the same bytes', async () => {
  const { client } = await connect();
  await client.hello();
  const { bytes } = await getConfiguration(client);
  const d = draftFromConfiguration(decodeConfiguration(bytes), { fromPedal: true });
  assert.ok(d.entries.some((e) => e.kind === 'chain'), 'the demo chain is held as JSON');
  assert.equal(hex(draftBytes(d).bytes), hex(bytes));
  assert.deepEqual([...chainsByKey(decodeConfiguration(bytes)).keys()], d.entries.filter((e) => e.kind !== 'effect').map(entryKey));
});

const skipNoFx = skipWithoutDaisyFx('configs');

test('each of DaisyFX’s standard chains goes into a configuration from its file in DaisyChains', { skip: skipWithoutDaisyChains('chains') }, () => {
  const dir = path.join(daisyChains, 'chains');
  let d = newDraft();
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const r = addChainFile(d, fs.readFileSync(path.join(dir, f)));
    assert.deepEqual(r.problems, [], f);
    assert.equal(r.renamedFrom, null, f);
    d = r.draft;
  }
  assert.deepEqual(draftBytes(d).problems, []);
  assert.ok(d.entries.length >= 5);
});

test('DaisyFX’s example configurations open and save as JSON and .bin unchanged', { skip: skipNoFx }, () => {
  const dir = path.join(daisyFx, 'configs', 'examples');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const r = openFile(f, fs.readFileSync(path.join(dir, f)));
    assert.deepEqual(r.problems, [], f);
    const bytes = draftBytes(r.draft).bytes;
    const again = openFile('again.bin', bytes).draft;
    assert.equal(hex(draftBytes(again).bytes), hex(bytes), `${f} as .bin`);
    const json = draftJson(again).json;
    assert.equal(hex(draftBytes(openFile('again.json', utf8(JSON.stringify(json))).draft).bytes), hex(bytes), `${f} as JSON`);
    assert.equal(hex(encodeConfiguration(decodeConfiguration(bytes))), hex(bytes));
  }
});

test('the effects missing from the list are those with no entry of their own', () => {
  const types = ['demo_tremolo', 'demo_delay', 'demo_drive'];
  assert.deepEqual(missingEffects(open(), types), ['demo_tremolo', 'demo_drive'], 'an effect inside a chain does not count');
  assert.deepEqual(missingEffects(newDraft(), types), types);
  assert.deepEqual(missingEffects(types.reduce((d, k) => addEffect(d, k), newDraft()), types), []);
});

test('an open chain is followed through an edit, and its undo', () => {
  const d = open(); // demo_delay, pair
  const moved = moveEntry(d, 1, 0);
  assert.equal(followEntry(d, moved, 1), 0);
  assert.equal(followEntry(moved, d, 0), 1);
  const gone = removeEntry(d, 0).draft;
  assert.equal(followEntry(d, gone, 1), 0, 'the entry above it deleted');
  assert.equal(followEntry(gone, d, 0), 1);
  assert.equal(followEntry(d, removeEntry(d, 1).draft, 1), -1, 'itself deleted');
  const added = addEffect(d, 'demo_tremolo', 0);
  assert.equal(followEntry(d, added, 1), 2);
  const renamed = renameEntry(d, 1, { key: 'two' });
  assert.equal(followEntry(d, renamed, 1), 1, 'its key changed');
  assert.equal(followEntry(renamed, d, 1), 1);
  const copied = duplicateEntry(d, 1);
  assert.equal(followEntry(d, copied, 1), 1);
  assert.equal(followEntry(copied, d, 2), -1, 'the copy undone');
  assert.equal(followEntry(d, d, 7), -1);
});
