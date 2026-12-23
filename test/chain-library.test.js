// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LIBRARY_INDEX_FORMAT, LibraryLimits, chainFileProblem, offerChain, readIndex,
} from '../src/model/chain-library.js';
import { compileChain } from '../src/model/chain-json.js';
import { addChainFile, chainFile, newDraft } from '../src/model/config-draft.js';
import { copyLibrary } from '../tools/copy-library.js';
import { daisyChains, skipWithoutDaisyChains } from './helpers.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const libraryDir = path.join(root, 'library');
const utf8 = (s) => new TextEncoder().encode(s);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const entry = (over = {}) => ({
  file: 'chains/fly.json', key: 'fly', name: 'Fly', note: 'A wah into a delay.', author: 'Perspective Amplification',
  licence: 'CC-BY-4.0', effects: ['autowah_v2', 'delay'], format: 1, requires: '1.0.0', sha256: 'a'.repeat(64), ...over,
});
const index = (chains = [entry()], over = {}) => utf8(JSON.stringify({ format: 1, name: 'Test chains', description: 'For tests.', chains, ...over }));

test('an index is read as the library format lays it out, unknown fields ignored', () => {
  const { library, problems } = readIndex(index([{ ...entry(), extra: 1 }], { future: true }));
  assert.deepEqual(problems, []);
  assert.equal(library.name, 'Test chains');
  assert.equal(library.description, 'For tests.');
  assert.deepEqual(library.chains, [entry()]);
  assert.equal(LIBRARY_INDEX_FORMAT, 1);
});

test('an index that cannot be read gives no library, with the reason', () => {
  const cases = [
    [new Uint8Array(LibraryLimits.indexBytes + 1), /more than an index may be/],
    [utf8('{ nope'), /not JSON/],
    [utf8('[]'), /not a JSON object/],
    [index(undefined, { format: 2 }), /format 2, newer than this app reads \(1\): update DaisyControl/],
    [index(undefined, { format: 'one' }), /no format number/],
    [index(undefined, { name: '' }), /name is missing/],
    [index(undefined, { chains: {} }), /no list of chains/],
    [index(Array.from({ length: LibraryLimits.chains + 1 }, (_, i) => entry({ key: `c${i}`, file: `chains/c${i}.json` }))), /more than a library may/],
  ];
  for (const [bytes, pattern] of cases) {
    const r = readIndex(bytes);
    assert.equal(r.library, null, String(pattern));
    assert.match(r.problems.join(' '), pattern);
  }
});

test('an entry that is not as the format says is left out, and the rest kept', () => {
  const bad = [
    [entry({ key: 'Fly!' }), /key is not a type key/],
    [entry({ file: '../elsewhere.json' }), /file must be chains\/fly\.json/],
    [entry({ file: 'https://example.org/chains/fly.json' }), /file must be/],
    [entry({ name: 'x'.repeat(24) }), /name is not 1 to 23/],
    [entry({ note: 5 }), /note is not text/],
    [entry({ author: 'a\u0007' }), /author is not/],
    [entry({ licence: 'CC BY' }), /SPDX/],
    [entry({ effects: [] }), /effects are not/],
    [entry({ effects: ['Delay'] }), /effects are not/],
    [entry({ format: 0 }), /format is not/],
    [entry({ requires: 'v1.0.0' }), /requires is not/],
    [entry({ sha256: 'A'.repeat(64) }), /SHA-256 is not/],
  ];
  for (const [e, pattern] of bad) {
    const { library, problems } = readIndex(index([e, entry({ key: 'ok', file: 'chains/ok.json' })]));
    assert.deepEqual(library.chains.map((c) => c.key), ['ok'], String(pattern));
    assert.match(problems[0], pattern);
  }
  const twice = readIndex(index([entry(), entry()]));
  assert.equal(twice.library.chains.length, 1);
  assert.match(twice.problems[0], /listed twice/);
});

test('a chain file is used only if its SHA-256 is the index’s and it is within the limit', async () => {
  const bytes = utf8('{"key":"fly"}');
  assert.equal(await chainFileProblem(entry({ sha256: sha(bytes) }), bytes), null);
  assert.match(await chainFileProblem(entry(), bytes), /not the file the library lists/);
  assert.match(await chainFileProblem(entry(), new Uint8Array(LibraryLimits.chainBytes + 1)), /more than a chain file may be/);
});

test('a chain is offered if the pedal has its effect types and firmware, and says why not', () => {
  const fly = entry({ requires: '1.1.0' });
  assert.deepEqual(offerChain(fly, { types: ['delay', 'autowah_v2', 'reverb'], firmwareVersion: 'v1.1.0' }), { ok: true, reasons: [], note: null });
  assert.equal(offerChain(fly, { types: ['delay', 'autowah_v2'], firmwareVersion: 'v1.1.0-3-g1a2b3c4' }).ok, true, 'a build after the release');
  const lacking = offerChain(fly, { types: ['delay'], firmwareVersion: 'v1.0.0' });
  assert.equal(lacking.ok, false);
  assert.deepEqual(lacking.reasons, [
    'It needs the effect type autowah_v2, which this pedal does not have.',
    'It needs DaisyFX v1.1.0 or later; the pedal has v1.0.0.',
  ]);
  assert.match(offerChain(fly, { types: [], firmwareVersion: null }).reasons[0], /the effect types autowah_v2, delay/);
  // Without a pedal it can be added, unchecked
  const alone = offerChain(fly, null);
  assert.equal(alone.ok, true);
  assert.match(alone.note, /Not checked against a pedal/);
  // What could not be checked is said
  assert.match(offerChain(fly, { types: null, firmwareVersion: 'v1.1.0' }).note, /effect types have not been read/);
  assert.match(offerChain(fly, { types: ['delay', 'autowah_v2'], firmwareVersion: 'abc123' }).note, /could not be compared/);
  assert.match(offerChain(entry({ format: 3 }), null).reasons[0], /chain file format 3, newer than this app reads: update DaisyControl/);
});

// ---------------------------------------------------------------- the app's copy

test('the app’s library is read whole, and every chain file matches its hash and compiles', async () => {
  const { library, problems } = readIndex(new Uint8Array(fs.readFileSync(path.join(libraryDir, 'index.json'))));
  assert.deepEqual(problems, []);
  assert.equal(library.name, 'Perspective Amplification chains');
  assert.deepEqual(library.chains.map((c) => c.key), ['ducked', 'exciter', 'fly', 'how_soon', 'mysterious', 'parallel_delay', 'sandman', 'slide_harmony', 'streets', 'synth_lead', 'waterfall', 'wet_dry_wet']);
  assert.deepEqual(fs.readdirSync(path.join(libraryDir, 'chains')).sort(), library.chains.map((c) => `${c.key}.json`));
  let d = newDraft();
  for (const c of library.chains) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(libraryDir, c.file)));
    assert.equal(await chainFileProblem(c, bytes), null, c.file);
    const json = JSON.parse(new TextDecoder().decode(bytes));
    assert.deepEqual(compileChain(json).problems, [], c.key);
    assert.equal(json.author, c.author);
    const r = addChainFile(d, bytes, []);
    assert.deepEqual(r.problems, [], c.key);
    d = r.draft;
    assert.equal(chainFile(d, d.entries.length - 1).json.author, c.author, 'the credit stays with the chain');
  }
});

test('the app’s library is DaisyChains’ base set, byte for byte', { skip: skipWithoutDaisyChains('chains') }, () => {
  for (const f of fs.readdirSync(path.join(libraryDir, 'chains'))) {
    assert.deepEqual(fs.readFileSync(path.join(libraryDir, 'chains', f)), fs.readFileSync(path.join(daisyChains, 'chains', f)), f);
  }
  assert.deepEqual(fs.readdirSync(path.join(libraryDir, 'chains')).sort(),
    fs.readdirSync(path.join(daisyChains, 'chains')).filter((f) => f.endsWith('.json')).sort(), 'every chain of the library');
});

test('the copy script copies a checked site and refuses a file that is not the index’s', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'daisycontrol-library-'));
  try {
    const site = path.join(tmp, 'site');
    fs.mkdirSync(path.join(site, 'chains'), { recursive: true });
    fs.copyFileSync(path.join(libraryDir, 'index.json'), path.join(site, 'index.json'));
    for (const f of fs.readdirSync(path.join(libraryDir, 'chains'))) fs.copyFileSync(path.join(libraryDir, 'chains', f), path.join(site, 'chains', f));
    const out = path.join(tmp, 'out');
    fs.mkdirSync(path.join(out, 'chains'), { recursive: true });
    fs.writeFileSync(path.join(out, 'chains', 'old.json'), '{}');
    assert.equal(copyLibrary(site, out).length, 12);
    assert.deepEqual(fs.readdirSync(path.join(out, 'chains')).sort(), fs.readdirSync(path.join(libraryDir, 'chains')).sort(), 'and nothing else');
    fs.appendFileSync(path.join(site, 'chains', 'fly.json'), ' ');
    assert.throws(() => copyLibrary(site, out), /chains\/fly\.json: its SHA-256 is not the index.s/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
