// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { droppedText, formatPedalTime, levelName } from '../src/ui/log-panel.js';
import { buttonStates, statusText } from '../src/ui/connect-panel.js';
import { infoRows } from '../src/ui/info-panel.js';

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
