// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSupport } from '../src/ui/support.js';

/**
 * A minimal stand-in for the browser window.
 * @param {boolean} secure
 * @param {object} navigator
 */
function fakeWindow(secure, navigator) {
  return /** @type {any} */ ({ isSecureContext: secure, navigator });
}

test('reports everything available in a secure page with both APIs', () => {
  const checks = checkSupport(fakeWindow(true, { serial: {}, usb: {} }));
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c) => c.ok));
});

test('reports each missing item', () => {
  const checks = checkSupport(fakeWindow(false, {}));
  assert.deepEqual(checks.map((c) => c.ok), [false, false, false]);
  for (const c of checks) assert.ok(c.needed.length > 0);
});

test('Web Serial without WebUSB', () => {
  const checks = checkSupport(fakeWindow(true, { serial: {} }));
  assert.deepEqual(checks.map((c) => [c.name, c.ok]), [
    ['Secure page (HTTPS or localhost)', true],
    ['Web Serial', true],
    ['WebUSB', false],
  ]);
});
