// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

// The oldest file formats the app reads, from DaisyFX v1.0.0 on: the files in
// test/fixtures were written by this app from the demo pedal (2026-12-13) and
// are never changed. A later app must still read them; if it writes a newer
// format, add a file of that format beside them (see fixtures/README.md).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAIN_FORMATS, CONFIGURATION_FORMAT, SOUND_LIST_FORMAT } from '../src/link/protocol.js';
import { decodeConfiguration, encodeConfiguration } from '../src/link/records.js';
import { CHAIN_FILE_FORMAT, compileChain, compileConfiguration } from '../src/model/chain-json.js';
import { addChainFile, chainFile, draftBytes, newDraft, openFile } from '../src/model/config-draft.js';
import { BACKUP_VERSION, parseBackup } from '../src/model/sound-backup.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name) => new Uint8Array(fs.readFileSync(path.join(dir, name)));

test('the formats this app writes are those of the test files', () => {
  // If one of these changes, the app writes a newer format: see
  // fixtures/README.md. Chain files are written as format 2 only with a split.
  assert.equal(BACKUP_VERSION, 1);
  assert.equal(CONFIGURATION_FORMAT, 1);
  assert.equal(SOUND_LIST_FORMAT, 1);
  assert.equal(CHAIN_FILE_FORMAT, 2);
  assert.deepEqual([...CHAIN_FORMATS], [1, 2]);
});

test('a sound backup of version 1 is read', () => {
  const backup = parseBackup(new TextDecoder().decode(read('sounds-v1.json')));
  assert.equal(backup.created, '2026-12-13T12:00:00.000Z');
  assert.equal(backup.sounds.length, 5);
  assert.deepEqual(backup.sounds.map((s) => s.chain), ['demo_delay', 'demo_delay', 'demo_tremolo', 'demo_chain', 'demo_chain']);
  assert.ok(backup.sounds.some((s) => s.values.length), 'with values');
});

test('a configuration record of format 1, with chain records of formats 1 and 2, is read and opens in the editor', () => {
  const bytes = read('configuration-format-1.bin');
  const cfg = decodeConfiguration(bytes);
  assert.equal(cfg.name, 'Demo');
  assert.deepEqual(cfg.chains.map((e) => (e.kind === 'effect' ? e.key : `${e.key} format ${e.chain.format}`)),
    ['demo_delay', 'demo_tremolo', 'demo_chain format 2', 'demo_plain format 1']);
  assert.equal(cfg.sounds.length, 6);
  const { draft, problems } = openFile('configuration-format-1.bin', bytes);
  assert.deepEqual(problems, []);
  assert.deepEqual(draftBytes(/** @type {any} */ (draft)).bytes, bytes, 'and saves as the same bytes');
});

test('a configuration in the JSON form is read, and gives the same record', () => {
  const bytes = read('configuration.json');
  const { draft, problems } = openFile('configuration.json', bytes);
  assert.deepEqual(problems, []);
  assert.equal(draft?.entries.length, 4);
  const compiled = compileConfiguration(JSON.parse(new TextDecoder().decode(bytes)));
  assert.deepEqual(compiled.problems, []);
  assert.deepEqual(encodeConfiguration(/** @type {any} */ (compiled.configuration)), read('configuration-format-1.bin'));
});

test('a chain file of format 1, with credits, is read, adds to a configuration and keeps them', () => {
  const bytes = read('chain-format-1.json');
  const json = JSON.parse(new TextDecoder().decode(bytes));
  const compiled = compileChain(json);
  assert.deepEqual(compiled.problems, []);
  const cfg = decodeConfiguration(read('configuration-format-1.bin'));
  const demo = cfg.chains.find((e) => e.kind === 'chain' && e.key === 'demo_chain');
  assert.deepEqual(encodeConfiguration({ name: 'x', chains: [{ kind: 'chain', key: 'demo_chain', chain: /** @type {any} */ (compiled.record) }], sounds: [] }),
    encodeConfiguration({ name: 'x', chains: [/** @type {any} */ (demo)], sounds: [] }), 'the same chain record as the configuration’s');
  const added = addChainFile(newDraft(), bytes);
  assert.deepEqual(added.problems, []);
  const saved = chainFile(/** @type {any} */ (added.draft), 0).json;
  for (const f of ['author', 'licence', 'format', 'requires']) assert.equal(saved[f], json[f], f);
});

test('a chain file of format 2, with a split, is read, checks and keeps its format while it has the split', () => {
  const bytes = read('chain-format-2.json');
  const json = JSON.parse(new TextDecoder().decode(bytes));
  const compiled = compileChain(json);
  assert.deepEqual(compiled.problems, []);
  assert.deepEqual(/** @type {any} */ (compiled.record).nodes.map((/** @type {any} */ n) => n.kind), [1, 0, 3, 1, 0, 1]);
  const added = addChainFile(newDraft(), bytes);
  assert.deepEqual(added.problems, []);
  const saved = chainFile(/** @type {any} */ (added.draft), 0).json;
  assert.deepEqual(saved, json);
});
