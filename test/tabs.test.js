// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAB_IDS, hashFor, tabForKey, tabFromHash, unseenText } from '../src/ui/tabs.js';

test('the tabs, in order', () => {
  assert.deepEqual([...TAB_IDS], ['pedal', 'sounds', 'chains', 'configuration', 'cab', 'settings', 'log']);
});

test('the address names the open tab, and the first has no name', () => {
  for (const id of TAB_IDS) assert.equal(tabFromHash(hashFor(id)), id);
  assert.equal(hashFor('pedal'), '');
  assert.equal(hashFor('sounds'), '#sounds');
  assert.equal(tabFromHash('#Log'), 'log');
  assert.equal(tabFromHash('settings'), 'settings');
  assert.equal(tabFromHash(''), 'pedal');
  assert.equal(tabFromHash('#effect-section'), 'pedal', 'anything else opens the first tab');
});

test('arrow keys wrap round, Home and End go to the ends, other keys do nothing', () => {
  assert.equal(tabForKey('pedal', 'ArrowRight'), 'sounds');
  assert.equal(tabForKey('log', 'ArrowRight'), 'pedal');
  assert.equal(tabForKey('pedal', 'ArrowLeft'), 'log');
  assert.equal(tabForKey('configuration', 'Home'), 'pedal');
  assert.equal(tabForKey('sounds', 'End'), 'log');
  assert.equal(tabForKey('configuration', 'ArrowRight'), 'cab');
  const without = TAB_IDS.filter((id) => id !== 'cab');
  assert.equal(tabForKey('configuration', 'ArrowRight', without), 'settings', 'a tab not in the bar is passed over');
  assert.equal(tabForKey('settings', 'ArrowLeft', without), 'configuration');
  assert.equal(tabForKey('sounds', 'ArrowDown'), null);
  assert.equal(tabForKey('sounds', 'Enter'), null);
});

test('the count of new warnings on the Log tab', () => {
  assert.equal(unseenText(0), '');
  assert.equal(unseenText(3), '3');
  assert.equal(unseenText(100), '99+');
});
