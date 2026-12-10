// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BackupError, backupFileName, makeBackup, parseBackup } from '../src/model/sound-backup.js';

const info = { firmwareName: 'FakePedal', firmwareVersion: 'v0.0.0', platform: 1, protocolVersion: 11 };
const sounds = [
  { chain: 'demo_delay', name: 'Slapback', flags: 1, schemaVersion: 1, values: [{ node: 0, id: 1, value: Math.fround(0.3) }] },
  { chain: 'demo_chain', name: '', flags: 0, schemaVersion: 1, values: [{ node: 3, id: 6, value: 2 }] },
];
const names = { demo_delay: 'Demo Delay', demo_chain: 'Demo Chain' };

test('round trip: what is backed up is what is restored, 32-bit values exact', () => {
  const text = makeBackup(sounds, info, (k) => names[k] ?? null, new Date('2026-12-10T12:00:00Z'));
  const file = JSON.parse(text);
  assert.equal(file.format, 'daisycontrol-sounds');
  assert.equal(file.version, 1);
  assert.equal(file.created, '2026-12-10T12:00:00.000Z');
  assert.deepEqual(file.pedal, { firmwareName: 'FakePedal', firmwareVersion: 'v0.0.0', platform: 'Stereo', protocolVersion: 11 });
  assert.equal(file.sounds[0].chainName, 'Demo Delay');
  const back = parseBackup(text);
  assert.deepEqual(back.sounds, sounds);
  assert.equal(back.created, '2026-12-10T12:00:00.000Z');
});

test('file name carries the date', () => {
  assert.equal(backupFileName(new Date(2026, 11, 9)), 'daisycontrol-sounds-2026-12-09.json');
});

test('unknown fields are ignored; flags default to 0', () => {
  const text = JSON.stringify({
    format: 'daisycontrol-sounds', version: 1, extra: true,
    sounds: [{ chain: 'demo_delay', name: 'A', schemaVersion: 1, values: [], colour: 'red' }],
  });
  assert.deepEqual(parseBackup(text).sounds, [{ chain: 'demo_delay', name: 'A', flags: 0, schemaVersion: 1, values: [] }]);
});

test('files that cannot be used are refused with a plain reason', () => {
  const file = (over) => JSON.stringify({ format: 'daisycontrol-sounds', version: 1, sounds, ...over });
  const s = (over) => file({ sounds: [{ ...sounds[0], ...over }] });
  const cases = [
    ['not json', /not a JSON file/],
    [JSON.stringify({ format: 'daisycontrol-presets', version: 1 }), /preset backup from an older DaisyControl/],
    [JSON.stringify({ format: 'something' }), /not a DaisyControl sound backup/],
    [file({ version: 2 }), /newer DaisyControl \(file version 2\)/],
    [file({ version: 'x' }), /no valid version/],
    [file({ sounds: null }), /no list of sounds/],
    [file({ sounds: [] }), /0 sounds; a pedal holds 1 to 64/],
    [file({ sounds: Array(65).fill(sounds[0]) }), /65 sounds/],
    [s({ chain: 5 }), /^Sound 1 in the file cannot be used: it is missing/],
    [s({ flags: 256 }), /flags are not a byte/],
    [s({ values: [{ node: 0, id: 1 }] }), /values is malformed/],
    [s({ values: [{ node: 300, id: 1, value: 0 }] }), /values is malformed/],
    [s({ name: 'x'.repeat(24) }), /name must be at most 23/],
    [s({ chain: 'Bad Key' }), /chain key/],
    [s({ values: [{ node: 0, id: 1, value: 0 }, { node: 0, id: 1, value: 1 }] }), /given twice/],
  ];
  for (const [text, re] of cases) {
    assert.throws(() => parseBackup(text), (err) => err instanceof BackupError && re.test(err.message), String(re));
  }
});
