// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { droppedText, formatPedalTime, levelName } from '../src/ui/log-panel.js';
import { buttonStates, shortStatus, statusText } from '../src/ui/connect-panel.js';
import { infoRows } from '../src/ui/info-panel.js';
import { soundOptions } from '../src/ui/sound-picker.js';
import { fullListText, rowStatus } from '../src/ui/sounds-panel.js';
import { numberedName, stateSummary } from '../src/ui/effect-panel.js';
import { settingMeta } from '../src/ui/settings-panel.js';
import { valueText } from '../src/ui/param-row.js';

test('pedal time formatting', () => {
  assert.equal(formatPedalTime(0), '0:00.000');
  assert.equal(formatPedalTime(61_005), '1:01.005');
  assert.equal(formatPedalTime(3_723_456), '1:02:03.456');
});

test('log level names and the dropped-message line', () => {
  assert.equal(levelName(0), 'Error');
  assert.equal(levelName(3), 'Debug');
  assert.equal(levelName(9), 'Level 9');
  assert.equal(droppedText(1), '1 message was lost here.');
  assert.equal(droppedText(4), '4 messages were lost here.');
});

test('buttons follow the connection state', () => {
  assert.deepEqual(buttonStates('disconnected', true), { connect: true, choosePort: true, demo: true, disconnect: false });
  assert.deepEqual(buttonStates('connected', true), { connect: false, choosePort: false, demo: false, disconnect: true });
  assert.deepEqual(buttonStates('lost', true), { connect: true, choosePort: true, demo: true, disconnect: true });
  assert.equal(buttonStates('disconnected', false).connect, false, 'no Web Serial: no Connect');
  assert.equal(buttonStates('disconnected', false).demo, true, 'the demo still works');
  assert.equal(buttonStates('connecting', true).disconnect, true, 'cancels the wait');
  assert.equal(buttonStates('connecting', true).connect, false);
});

test('status text names the demo pedal', () => {
  assert.equal(statusText('connected', 'demo'), 'Connected to the demo pedal.');
  assert.equal(statusText('unresponsive', 'serial'), 'Connected to the pedal, but it is not answering.');
});

test('the short status in the tab bar', () => {
  assert.equal(shortStatus('disconnected', null), 'Not connected');
  assert.equal(shortStatus('connected', 'serial'), 'Connected');
  assert.equal(shortStatus('connected', 'demo'), 'Demo pedal');
  assert.equal(shortStatus('lost', 'serial'), 'Connection lost');
  assert.equal(shortStatus('unresponsive', 'serial'), 'Not answering');
});

test('a full sound list says why Add sound is disabled', () => {
  assert.equal(fullListText(63), null);
  assert.match(fullListText(64) ?? '', /^The list is full: the pedal holds 64 sounds\. Delete a sound to add or duplicate one\.$/);
});

test('firmware rows', () => {
  const rows = infoRows({ firmwareName: 'DaisyFX', firmwareVersion: 'v0.4.0', platform: 2, bootloader: 3, protocolVersion: 4 });
  assert.deepEqual(rows, [
    ['Firmware', 'DaisyFX'],
    ['Version', 'v0.4.0'],
    ['Platform', 'Amp'],
    ['Bootloader', 'Daisy bootloader v6.1 or later'],
    ['Protocol version', '4'],
  ]);
});

test('sound rows: playing, edited, invalid, new, changed, refused and tempo, as sentences', () => {
  const effects = [{ index: 0, key: 'demo_delay', name: 'Demo Delay', flags: 0, schemaVersion: 1, chain: false }];
  const s = (over = {}) => ({ chain: 'demo_delay', name: 'A', flags: 0, schemaVersion: 1, values: [], ...over });
  const sounds = [s(), s({ name: 'B' })];
  const ctx = (over = {}) => ({
    sounds, effects, state: { mode: 0, soundIndex: 0, edited: false }, live: true, problem: null, moved: new Set(), ...over,
  });
  assert.deepEqual(rowStatus({ origin: 0, sound: s() }, ctx()), ['Playing.']);
  assert.deepEqual(rowStatus({ origin: 0, sound: s() }, ctx({ state: { mode: 0, soundIndex: 0, edited: true } })),
    ['Playing, edited and not saved.']);
  assert.deepEqual(rowStatus({ origin: 0, sound: s() }, ctx({ live: false })), []);
  assert.deepEqual(rowStatus({ origin: 1, sound: s({ name: 'B' }) }, ctx()), []);
  assert.deepEqual(rowStatus({ origin: 1, sound: s({ name: 'C' }) }, ctx()), ['Changed, not yet on the pedal.']);
  assert.deepEqual(rowStatus({ origin: 1, sound: s({ name: 'B' }) }, ctx({ moved: new Set([1]) })), ['Changed, not yet on the pedal.']);
  assert.deepEqual(rowStatus({ origin: null, sound: s({ chain: 'demo_gone', flags: 1 }) }, ctx({ problem: 'X.' })), [
    'Invalid: This pedal has no chain “demo_gone”.', 'New, not yet on the pedal.', 'The pedal would refuse it: X.', 'Uses its own tempo.',
  ]);
});

test('state summary: the sound and its count, or the mode', () => {
  assert.equal(stateSummary({ mode: 0, soundIndex: 2, soundCount: 6, edited: true, bypassed: true }), 'Sound 3 of 6, edited, not saved, bypassed');
  assert.equal(stateSummary({ mode: 2, soundIndex: 0, soundCount: 6 }), 'Tuner');
});

test('inner nodes that share a name are numbered, as in the chain view', () => {
  const n = (node, name) => ({ node, name, key: 'k', children: [], params: [] });
  const nodes = [n(0, 'Chain'), n(1, 'Delay'), n(2, 'Tremolo'), n(3, 'Delay')];
  const effect = { nodes };
  assert.deepEqual(nodes.map((x) => numberedName(effect, x)), ['Chain', 'Delay 1', 'Tremolo', 'Delay 2']);
});

test('settings: short name and settings menu row; units only where given', () => {
  const s = (over) => ({ name: 'Tuner reference', displayName: 'Tuner ref', displayRow: 0, ...over });
  assert.equal(settingMeta(s()), '“Tuner ref” · Settings menu row 1');
  assert.equal(settingMeta(s({ displayName: 'Tuner reference', displayRow: 255 })), 'Not in the settings menu');
  assert.equal(settingMeta(s({ displayName: '', displayRow: 254 })), '');
  const value = { kind: 0, step: 1, options: [] };
  assert.equal(valueText(value, 440, 'Hz'), '440 Hz');
  assert.equal(valueText(value, 440), '440');
  assert.equal(valueText({ kind: 1, options: ['Pass', 'True'] }, 1, 'Hz'), 'True', 'no unit on a list');
  assert.equal(valueText({ kind: 2 }, 300, 'Hz'), '300 ms', 'a time keeps ms');
});

test('the Pedal tab’s list of sounds: numbered, by name or chain, before the list is read too', () => {
  const effects = [{ index: 0, key: 'fly', name: 'Fly' }];
  const sounds = [{ name: 'Lead', chain: 'fly' }, { name: '', chain: 'fly' }, { name: '', chain: 'gone' }];
  assert.deepEqual(soundOptions(sounds, effects, 4), ['1. Lead', '2. Fly', '3. gone', 'Sound 4']);
  assert.deepEqual(soundOptions(null, effects, 2), ['Sound 1', 'Sound 2']);
  assert.deepEqual(soundOptions(sounds, effects, 0), []);
});
